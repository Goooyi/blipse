import { Data, Effect, Schedule } from 'effect'
import type { Env } from './env'
import { VOCAB, FEEL_TERMS, KINDS, SECTIONS, canonicalFeel, contractText } from './vocab'
import { toBase64, utcDay } from './util'
import { emitEvent, reindex, setTags, type ItemRow } from './db'
import { mediaStore } from './media'

/** USD per million tokens, read from the Workers AI model catalog on 2026-12-21. 1,000 neurons = $0.011. */
const PRICES: Record<string, { in: number; out: number }> = {
  '@cf/cloudflare/clef-2': { in: 0.24, out: 0 },
  '@cf/cloudflare/clef': { in: 0.24, out: 0 },
  '@cf/cloudflare/clef-flash': { in: 0.038, out: 0 },
  '@cf/cloudflare/clairic': { in: 0.1, out: 0 },
  '@cf/cloudflare/clairic-flash': { in: 0.1, out: 0 },
  '@cf/google/gemma-4-26b-a4b-it': { in: 0.1, out: 0.3 },
  '@cf/zai-org/glm-4.7-flash': { in: 0.0605, out: 0.4 },
}
const neuronsFor = (model: string, inTok: number, outTok: number) => {
  const p = PRICES[model] ?? { in: 0.5, out: 1.5 }
  return ((inTok * p.in + outTok * p.out) / 1e6 / 0.011) * 1000
}
/** Rough pre-call estimates, so the guard can stop before spending. */
export const ESTIMATE = { decide: 45, extract: 20, describe: 25 }

export class AiError extends Data.TaggedError('AiError')<{ step: string; message: string }> {}
export class BudgetExceeded extends Data.TaggedError('BudgetExceeded')<{ used: number; budget: number }> {}

export const budget = (env: Env) => Number(env.AI_DAILY_NEURON_BUDGET ?? '6000')

export const neuronsUsedToday = async (env: Env) => {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(neurons),0) AS n FROM usage WHERE day = ?').bind(utcDay()).first<{ n: number }>()
  return r?.n ?? 0
}

const record = (env: Env, model: string, neurons: number) =>
  env.DB.prepare(
    'INSERT INTO usage (day, model, calls, neurons) VALUES (?,?,1,?) ON CONFLICT(day, model) DO UPDATE SET calls = calls + 1, neurons = neurons + excluded.neurons',
  )
    .bind(utcDay(), model, neurons)
    .run()

/** One guarded, metered, retried Workers AI call. */
const runModel = <T>(env: Env, step: string, model: string, input: Record<string, unknown>, estimate: number) =>
  Effect.gen(function* () {
    const used = yield* Effect.promise(() => neuronsUsedToday(env))
    if (used + estimate > budget(env)) return yield* Effect.fail(new BudgetExceeded({ used, budget: budget(env) }))
    const out = yield* Effect.tryPromise({
      try: () => env.AI.run(model as never, input as never) as Promise<unknown>,
      catch: (e) => new AiError({ step, message: e instanceof Error ? e.message : String(e) }),
    }).pipe(
      Effect.timeout('25 seconds'),
      Effect.catchTag('TimeoutError', () => Effect.fail(new AiError({ step, message: 'timed out' }))),
      Effect.retry({ times: 1, schedule: Schedule.exponential('400 millis') }),
    )
    const u = (out as { usage?: Record<string, number> }).usage ?? {}
    const inTok = u.input_tokens ?? u.prompt_tokens ?? 0
    const outTok = u.output_tokens ?? u.completion_tokens ?? 0
    const neurons = typeof u.neurons === 'number' ? u.neurons : inTok || outTok ? neuronsFor(model, inTok, outTok) : estimate
    yield* Effect.promise(() => record(env, model, neurons))
    return out as T
  })

type ClefAnswer =
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: 'noul'; noul: number }
type ClefOut = { answers: Record<string, ClefAnswer> }
type ClairicOut = { answers: Record<string, { value: unknown; confidence?: number; valid?: boolean }> }
type ChatOut = { choices?: { message?: { content?: string | null } }[]; response?: unknown }

const VISION_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_VISION_BYTES = 3.8 * 1024 * 1024

const stateText = (it: ItemRow) =>
  [
    it.title && `Title: ${it.title}`,
    it.note && `Owner's note: ${it.note}`,
    it.page_url && `Saved from: ${it.page_url}`,
    `Source: ${it.source}`,
    it.media_type && `Media: ${it.media_type}`,
  ]
    .filter(Boolean)
    .join('\n') || 'An image saved to a mood board.'

/** Fixed fields: Clef picks from the vocabulary with probabilities (kind, section, and one yes/no per feel word). */
const decide = (env: Env, it: ItemRow, image?: { content_type: string; base64: string }) => {
  const model = env.MODEL_DECIDE ?? '@cf/cloudflare/clef-2'
  const questions: Record<string, unknown> = {
    kind: { type: 'choice', instructions: 'What is the main reason someone saved this to their inspiration board?', criteria: VOCAB.kinds },
    section: {
      type: 'choice',
      instructions: 'Which part of a product-building notebook does this inspiration best feed?',
      criteria: VOCAB.sections,
    },
  }
  for (const f of VOCAB.feel) questions[`feel.${f.term}`] = { type: 'noul', instructions: `Does this feel ${f.term}: ${f.means}?` }
  return runModel<ClefOut>(env, 'decide', model, {
    model: model.split('/').pop(),
    state: stateText(it),
    questions,
    ...(image ? { images: [image] } : {}),
  }, ESTIMATE.decide)
}

/** Text that is printed in the image or post: brand, product, price, handle, caption. */
const extract = (env: Env, it: ItemRow, image?: { content_type: string; base64: string }) => {
  const model = env.MODEL_EXTRACT ?? '@cf/cloudflare/clairic'
  return runModel<ClairicOut>(env, 'extract', model, {
    model: 'clairic',
    state: stateText(it),
    fields: {
      brand: { type: 'text', instructions: 'Brand, studio or maker name shown in the image or text' },
      product: { type: 'text', instructions: 'Product or work name, if one is shown' },
      price: { type: 'number', decimals: 2, instructions: 'Price shown, if any' },
      currency: { type: 'text', instructions: 'Currency of that price as an ISO code, if shown' },
      handle: { type: 'text', instructions: 'Social media handle or username shown, like @name' },
      visible_text: { type: 'text', maxLength: 280, instructions: 'The main words printed in the image (headline, caption or label), verbatim' },
    },
    ...(image ? { images: [image] } : {}),
  }, ESTIMATE.extract)
}

const DESCRIBE_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string', description: 'One or two plain sentences on what it looks like' },
    feel: { type: 'array', items: { type: 'string' }, description: '3 to 6 lowercase feel words' },
    colors: { type: 'array', items: { type: 'string' }, description: 'Up to 5 plain color names, most dominant first' },
  },
  required: ['description', 'feel', 'colors'],
}

/** Free description + free feel words, from a small vision LLM, steered by the vocabulary contract. */
const describe = (env: Env, it: ItemRow, dataUrl?: string) => {
  const model = env.MODEL_DESCRIBE ?? '@cf/google/gemma-4-26b-a4b-it'
  const system = [
    'You tag inspiration saved to a private mood board. Describe what the image looks like so it can be found later by feel.',
    'Write the description as one or two concrete sentences: subject, materials, shapes, palette, type and composition. No hype, no guessing at brands.',
    'For feel words, prefer the vocabulary below. You may add a new single word or short phrase only when no vocabulary word fits.',
    contractText(),
    'Answer as JSON only.',
  ].join('\n\n')
  const content: unknown[] = [{ type: 'text', text: stateText(it) }]
  if (dataUrl) content.unshift({ type: 'image_url', image_url: { url: dataUrl, detail: 'low' } })
  return runModel<ChatOut>(env, 'describe', model, {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content },
    ],
    max_tokens: 300,
    temperature: 0.3,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { type: 'json_schema', json_schema: { name: 'blipse_tags', schema: DESCRIBE_SCHEMA, strict: true } },
  }, ESTIMATE.describe)
}

const parseDescribe = (out: ChatOut): { description: string; feel: string[]; colors: string[] } | null => {
  const raw = out.choices?.[0]?.message?.content ?? (typeof out.response === 'string' ? out.response : out.response ? JSON.stringify(out.response) : '')
  if (!raw) return null
  const m = raw.match(/\{[\s\S]*\}/)
  try {
    const v = JSON.parse(m ? m[0] : raw)
    return {
      description: String(v.description ?? '').slice(0, 600),
      feel: Array.isArray(v.feel) ? v.feel.map(String).slice(0, 8) : [],
      colors: Array.isArray(v.colors) ? v.colors.map(String).slice(0, 5) : [],
    }
  } catch {
    return null
  }
}

/**
 * The tagging pipeline for one item. The three model calls run in parallel and fail independently:
 * a broken step leaves its fields empty instead of failing the save.
 */
export const tagItem = (env: Env, id: string) =>
  Effect.gen(function* () {
    const it = yield* Effect.promise(() => env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first<ItemRow>())
    if (!it) return { status: 'missing' as const }

    // Pick the bytes the models should see: the poster for videos, the image itself otherwise.
    const key = it.media_type?.startsWith('video/') ? `p/${it.id}` : it.media_key
    let image: { content_type: string; base64: string } | undefined
    if (key) {
      const store = mediaStore(env)
      const got = yield* Effect.promise(() => store.read(key))
      if (got && VISION_TYPES.includes(got.contentType) && got.bytes.byteLength <= MAX_VISION_BYTES) {
        image = { content_type: got.contentType, base64: toBase64(got.bytes) }
      }
    }
    const dataUrl = image ? `data:${image.content_type};base64,${image.base64}` : undefined

    const [d, x, s] = yield* Effect.all(
      [Effect.result(decide(env, it, image)), Effect.result(extract(env, it, image)), Effect.result(describe(env, it, dataUrl))],
      { concurrency: 3 },
    )

    const errors: string[] = []
    const raw: Record<string, unknown> = { vision: !!image }
    let kind: string | null = it.kind
    let section: string | null = it.section
    const feelScores = new Map<string, number>()
    const free = new Map<string, number>()

    if (d._tag === 'Success') {
      const a = d.success.answers
      const k = a.kind
      if (k?.type === 'choice' && KINDS.includes(k.choice)) kind = k.choice
      const sec = a.section
      if (sec?.type === 'choice' && SECTIONS.includes(sec.choice)) section = sec.choice
      raw.kind = k?.type === 'choice' ? k.probabilities : undefined
      raw.section = sec?.type === 'choice' ? sec.probabilities : undefined
      const feelP: Record<string, number> = {}
      for (const term of FEEL_TERMS) {
        const ans = a[`feel.${term}`]
        if (ans?.type === 'noul') feelP[term] = Math.round(ans.noul * 1000) / 1000
      }
      raw.feel = feelP
      Object.entries(feelP)
        .filter(([, p]) => p >= 0.6)
        .sort((x1, x2) => x2[1] - x1[1])
        .slice(0, 6)
        .forEach(([t, p]) => feelScores.set(t, p))
    } else errors.push(`decide: ${failText(d.failure)}`)

    let extracted: Record<string, unknown> = {}
    if (x._tag === 'Success') {
      for (const [k, v] of Object.entries(x.success.answers)) {
        if (v && v.value !== null && v.value !== undefined && v.value !== '' && (v.confidence ?? 1) >= 0.45) extracted[k] = v.value
      }
    } else errors.push(`extract: ${failText(x.failure)}`)

    let description: string | null = it.description
    let colors: string[] = []
    if (s._tag === 'Success') {
      const parsed = parseDescribe(s.success)
      if (parsed) {
        description = parsed.description || description
        colors = parsed.colors.map((c) => c.toLowerCase())
        for (const w of parsed.feel) {
          const canon = canonicalFeel(w)
          if (canon) feelScores.set(canon, Math.max(feelScores.get(canon) ?? 0, 0.55))
          else free.set(w.toLowerCase().trim(), 0.5)
        }
      } else errors.push('describe: unreadable JSON')
    } else errors.push(`describe: ${failText(s.failure)}`)

    const budgetHit = [d, x, s].some((r) => r._tag === 'Failure' && (r.failure as { _tag?: string })._tag === 'BudgetExceeded')
    const allFailed = [d, x, s].every((r) => r._tag === 'Failure')
    const status = allFailed ? (budgetHit ? 'pending' : 'error') : errors.length ? 'partial' : 'done'

    yield* Effect.promise(() =>
      env.DB.prepare(
        'UPDATE items SET kind = ?, section = ?, description = ?, colors = ?, extracted = ?, ai_status = ?, ai_error = ?, ai_raw = ?, updated_at = ? WHERE id = ?',
      )
        .bind(kind, section, description, JSON.stringify(colors), JSON.stringify(extracted), status, errors.join(' | ') || null, JSON.stringify(raw), Date.now(), id)
        .run(),
    )
    yield* Effect.promise(() =>
      setTags(
        env,
        id,
        [
          ...[...feelScores].map(([tag, score]) => ({ tag, origin: 'feel', score })),
          ...[...free].filter(([t]) => t && t.length <= 40).slice(0, 4).map(([tag, score]) => ({ tag, origin: 'free', score })),
        ],
        { replaceOrigins: ['feel', 'free'] },
      ),
    )
    yield* Effect.promise(() => reindex(env, id))
    if (status !== 'pending') {
      yield* Effect.promise(() =>
        emitEvent(env, 'item.tagged', { id, kind, section, feel: [...feelScores.keys()], status }),
      )
    }
    return { status, errors }
  })

const failText = (e: unknown) => {
  const t = e as { _tag?: string; message?: string; used?: number; budget?: number }
  if (t._tag === 'BudgetExceeded') return `daily AI budget reached (${Math.round(t.used ?? 0)}/${t.budget} neurons)`
  return t.message ?? String(e)
}

export const runTagItem = (env: Env, id: string) => Effect.runPromise(tagItem(env, id))
