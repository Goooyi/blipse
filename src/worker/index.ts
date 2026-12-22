import { Hono } from 'hono'
import type { Env } from './env'
import { addToBoard, changesSince, createBoard, getItem, listBoards, reindex, searchItems, setTags, tagCounts, touchItems } from './db'
import { deleteItem, IngestError, saveFromUrl, saveUpload } from './ingest'
import { budget, neuronsUsedToday, runTagItem } from './ai'
import { listSuggestions, resolveSuggestion, runCurator } from './curator'
import { mediaStore } from './media'
import { mcpHandler } from './mcp'
import { VOCAB } from './vocab'

type App = { Bindings: Env }
const app = new Hono<App>()

const COOKIE = 'blipse_token'

const safeEqual = (a: string, b: string) => {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  if (ea.byteLength !== eb.byteLength) return false
  return crypto.subtle.timingSafeEqual(ea, eb)
}

const presented = (req: Request) => {
  const h = req.headers.get('authorization')
  if (h?.startsWith('Bearer ')) return h.slice(7).trim()
  const c = req.headers.get('cookie') ?? ''
  const m = c.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))
  return m ? decodeURIComponent(m[1]!) : ''
}

const authed = (req: Request, env: Env) => !!env.BLIPSE_TOKEN && safeEqual(presented(req), env.BLIPSE_TOKEN)

// CORS for the browser extension (it also works without, via host permissions).
app.use('/api/*', async (c, next) => {
  const origin = c.req.header('origin') ?? ''
  const allowed = origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')
  if (c.req.method === 'OPTIONS' && allowed) {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
        'access-control-allow-headers': 'authorization,content-type',
        'access-control-max-age': '86400',
      },
    })
  }
  await next()
  if (allowed) c.res.headers.set('access-control-allow-origin', origin)
})

app.get('/api/health', async (c) => c.json({ ok: true, media: c.env.MEDIA_R2 ? 'r2' : 'kv', version: '0.1.0' }))

app.post('/api/login', async (c) => {
  const { token } = await c.req.json<{ token?: string }>().catch(() => ({ token: '' }))
  if (!token || !c.env.BLIPSE_TOKEN || !safeEqual(token, c.env.BLIPSE_TOKEN)) return c.json({ error: 'Wrong token' }, 401)
  c.header('set-cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`)
  return c.json({ ok: true })
})
app.post('/api/logout', (c) => {
  c.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`)
  return c.json({ ok: true })
})

// Everything below needs the token (bearer header for the extension and MCP, cookie for the web app).
for (const path of ['/api/*', '/media/*', '/mcp']) {
  app.use(path, async (c, next) => {
    if (c.req.method === 'OPTIONS') return next()
    if (!authed(c.req.raw, c.env)) return c.json({ error: 'Sign in with your Blipse token' }, 401)
    await next()
  })
}

app.get('/api/me', (c) => c.json({ ok: true }))
app.get('/api/vocab', (c) => c.json(VOCAB))

app.get('/api/usage', async (c) => {
  const [used, counts] = await Promise.all([
    neuronsUsedToday(c.env),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS items, COALESCE(SUM(media_size),0) AS bytes, SUM(ai_status='pending') AS pending FROM items",
    ).first<{ items: number; bytes: number; pending: number }>(),
  ])
  return c.json({ neurons_today: Math.round(used), neuron_budget: budget(c.env), free_neurons_per_day: 10000, ...counts, media: c.env.MEDIA_R2 ? 'r2' : 'kv' })
})

// Delta sync for the browser's local library: only what changed since its last look.
app.get('/api/items/changes', async (c) => {
  const since = Number(c.req.query('since') ?? 0)
  if (!Number.isFinite(since) || since <= 0) return c.json({ error: 'Pass since (ms)' }, 400)
  return c.json({ ...(await changesSince(c.env, since)), now: Date.now() })
})

app.get('/api/items', async (c) => {
  const q = c.req.query()
  const tags = c.req.queries('tag') ?? []
  const res = await searchItems(c.env, {
    q: q.q,
    kind: q.kind,
    section: q.section,
    source: q.source,
    tags,
    board: q.board,
    limit: q.limit ? Number(q.limit) : undefined,
    before: q.before ? Number(q.before) : undefined,
    offset: q.offset ? Number(q.offset) : undefined,
  })
  return c.json(res)
})

app.post('/api/items', async (c) => {
  try {
    const ct = c.req.header('content-type') ?? ''
    let id: string
    if (ct.includes('multipart/form-data')) id = await saveUpload(c.env, await c.req.formData())
    else {
      const b = await c.req.json<Record<string, string>>()
      if (!b.url) return c.json({ error: 'Send a file (multipart) or {"url": "..."}' }, 400)
      id = await saveFromUrl(c.env, { url: b.url, page_url: b.page_url, title: b.title, note: b.note })
    }
    c.executionCtx.waitUntil(runTagItem(c.env, id).catch((e) => console.error('tagging failed', id, e)))
    return c.json({ item: await getItem(c.env, id) }, 201)
  } catch (e) {
    if (e instanceof IngestError) return c.json({ error: e.message }, e.status as 400)
    throw e
  }
})

app.get('/api/items/:id', async (c) => {
  const it = await getItem(c.env, c.req.param('id'))
  return it ? c.json({ item: it }) : c.json({ error: 'Not found' }, 404)
})

app.patch('/api/items/:id', async (c) => {
  const id = c.req.param('id')
  const b = await c.req.json<{ title?: string; note?: string; tags?: string[]; kind?: string; section?: string }>()
  const it = await getItem(c.env, id)
  if (!it) return c.json({ error: 'Not found' }, 404)
  await c.env.DB.prepare('UPDATE items SET title = ?, note = ?, kind = ?, section = ?, updated_at = ? WHERE id = ?')
    .bind(b.title ?? it.title, b.note ?? it.note, b.kind ?? it.kind, b.section ?? it.section, Date.now(), id)
    .run()
  if (b.tags) await setTags(c.env, id, b.tags.slice(0, 20).map((tag) => ({ tag, origin: 'user', score: 1 })), { replaceOrigins: ['user'] })
  await reindex(c.env, id)
  return c.json({ item: await getItem(c.env, id) })
})

app.delete('/api/items/:id', async (c) => {
  await deleteItem(c.env, c.req.param('id'))
  return c.json({ ok: true })
})

app.post('/api/items/:id/retag', async (c) => {
  const r = await runTagItem(c.env, c.req.param('id'))
  return c.json({ ...r, item: await getItem(c.env, c.req.param('id')) })
})

app.get('/api/tags', async (c) => c.json({ tags: await tagCounts(c.env) }))

app.get('/api/boards', async (c) => c.json({ boards: await listBoards(c.env) }))
app.post('/api/boards', async (c) => {
  const b = await c.req.json<{ name: string; description?: string; item_ids?: string[] }>()
  if (!b.name?.trim()) return c.json({ error: 'Name the board' }, 400)
  return c.json({ id: await createBoard(c.env, b.name.trim().slice(0, 80), b.description ?? null, b.item_ids ?? []) }, 201)
})
app.post('/api/boards/:id/items', async (c) => {
  const b = await c.req.json<{ item_ids: string[] }>()
  await addToBoard(c.env, c.req.param('id'), b.item_ids ?? [])
  return c.json({ ok: true })
})
app.delete('/api/boards/:id/items/:item', async (c) => {
  await c.env.DB.prepare('DELETE FROM board_items WHERE board_id = ? AND item_id = ?').bind(c.req.param('id'), c.req.param('item')).run()
  await touchItems(c.env, [c.req.param('item')])
  return c.json({ ok: true })
})
app.delete('/api/boards/:id', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT item_id FROM board_items WHERE board_id = ?').bind(c.req.param('id')).all<{ item_id: string }>()
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM board_items WHERE board_id = ?').bind(c.req.param('id')),
    c.env.DB.prepare('DELETE FROM boards WHERE id = ?').bind(c.req.param('id')),
  ])
  await touchItems(c.env, results.map((r) => r.item_id))
  return c.json({ ok: true })
})

app.get('/api/suggestions', async (c) => c.json({ suggestions: await listSuggestions(c.env) }))
app.post('/api/suggestions/:id', async (c) => {
  const b = await c.req.json<{ accept: boolean }>()
  return c.json(await resolveSuggestion(c.env, c.req.param('id'), !!b.accept))
})
app.post('/api/curator/run', async (c) => c.json(await runCurator(c.env)))

app.get('/media/:id', async (c) => {
  const id = c.req.param('id')
  // ?thumb=1 falls back to the video poster, then the full file, so old saves still show.
  const chain = c.req.query('thumb') ? [`t/${id}`, `p/${id}`, `m/${id}`] : c.req.query('poster') ? [`p/${id}`] : [`m/${id}`]
  const store = mediaStore(c.env)
  let got: Awaited<ReturnType<typeof store.get>> = null
  for (const key of chain) if ((got = await store.get(key))) break
  if (!got) return c.text('Not found', 404)
  return new Response(got.body, {
    headers: {
      'content-type': got.contentType,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
    },
  })
})

app.all('/mcp', (c) => mcpHandler(c.req.raw, c.env, c.executionCtx as unknown as ExecutionContext))

// The web app (static assets with SPA fallback).
app.all('*', async (c) => {
  if (c.env.ASSETS) return c.env.ASSETS.fetch(c.req.raw)
  return c.text('Blipse API is running. The web app is not bundled in this deployment.', 200)
})

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: err.message || 'Server error' }, 500)
})

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runCurator(env).then((r) => console.log('curator', r)))
  },
} satisfies ExportedHandler<Env>
