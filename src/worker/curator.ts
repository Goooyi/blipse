import { Effect } from 'effect'
import type { Env } from './env'
import { addToBoard, createBoard, emitEvent, reindex, touchItems } from './db'
import { canonicalFeel } from './vocab'
import { newId, parseJson } from './util'
import { budget, ESTIMATE, neuronsUsedToday, tagItem } from './ai'

/**
 * The background curator. It runs on a cron trigger, never on a request, and it only *suggests*:
 * new boards for themes it sees forming, and merges for duplicate tags. Each suggestion is also an
 * event (`suggestion.created`) that MCP clients can poll, so an outside agent can act on it.
 */
export const runCurator = async (env: Env) => {
  const report = { tagged: 0, suggestions: 0 }

  // 1. Finish tagging that was skipped (budget reached, or a model was down). A few per run.
  const { results: pending } = await env.DB.prepare(
    "SELECT id FROM items WHERE ai_status IN ('pending','error') ORDER BY created_at ASC LIMIT 5",
  ).all<{ id: string }>()
  for (const p of pending) {
    const used = await neuronsUsedToday(env)
    if (used + ESTIMATE.decide + ESTIMATE.extract + ESTIMATE.describe > budget(env)) break
    await Effect.runPromise(tagItem(env, p.id))
    report.tagged++
  }

  const open = await env.DB.prepare("SELECT title FROM suggestions WHERE status IN ('open','dismissed')").all<{ title: string }>()
  const seen = new Set(open.results.map((r) => r.title))
  const boards = await env.DB.prepare('SELECT name FROM boards').all<{ name: string }>()
  const boardNames = new Set(boards.results.map((b) => b.name.toLowerCase()))

  const suggest = async (kind: string, title: string, payload: unknown) => {
    if (seen.has(title)) return
    seen.add(title)
    const id = newId()
    await env.DB.prepare('INSERT INTO suggestions (id, kind, title, payload, status, created_at) VALUES (?,?,?,?,?,?)')
      .bind(id, kind, title, JSON.stringify(payload), 'open', Date.now())
      .run()
    await emitEvent(env, 'suggestion.created', { id, kind, title })
    report.suggestions++
  }

  // 2. Themes: pairs of tags that keep showing up together in the last 30 days.
  const since = Date.now() - 30 * 864e5
  const { results: pairs } = await env.DB.prepare(
    `SELECT a.tag AS t1, b.tag AS t2, COUNT(*) AS n, group_concat(a.item_id) AS ids
     FROM tags a JOIN tags b ON a.item_id = b.item_id AND a.tag < b.tag
     JOIN items i ON i.id = a.item_id
     WHERE i.created_at > ?
     GROUP BY a.tag, b.tag HAVING n >= 3 ORDER BY n DESC LIMIT 6`,
  )
    .bind(since)
    .all<{ t1: string; t2: string; n: number; ids: string }>()
  for (const p of pairs) {
    const name = `${cap(p.t1)} × ${p.t2}`
    if (boardNames.has(name.toLowerCase())) continue
    await suggest('board', name, { name, description: `${p.n} saves that are both ${p.t1} and ${p.t2}.`, item_ids: p.ids.split(',') })
  }

  // 3. Duplicate tags: free words the vocabulary already covers, and spelling variants of each other.
  const { results: free } = await env.DB.prepare("SELECT tag, COUNT(*) AS n FROM tags WHERE origin = 'free' GROUP BY tag").all<{ tag: string; n: number }>()
  const byKey = new Map<string, string[]>()
  for (const f of free) {
    const canon = canonicalFeel(f.tag)
    if (canon && canon !== f.tag) await suggest('merge', `Merge "${f.tag}" into "${canon}"`, { from: [f.tag], to: canon })
    const k = f.tag.replace(/[-\s]+/g, '').replace(/s$/, '')
    byKey.set(k, [...(byKey.get(k) ?? []), f.tag])
  }
  for (const variants of byKey.values()) {
    if (variants.length > 1) {
      const [to, ...from] = variants.sort((a, b) => a.length - b.length)
      await suggest('merge', `Merge ${from.map((f) => `"${f}"`).join(', ')} into "${to}"`, { from, to })
    }
  }
  return report
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const listSuggestions = async (env: Env, status = 'open') => {
  const { results } = await env.DB.prepare('SELECT * FROM suggestions WHERE status = ? ORDER BY created_at DESC LIMIT 50')
    .bind(status)
    .all<{ id: string; kind: string; title: string; payload: string; status: string; created_at: number }>()
  return results.map((r) => ({ ...r, payload: parseJson<Record<string, unknown>>(r.payload, {}) }))
}

/** Accept or dismiss a suggestion. Accepting a board creates it; accepting a merge renames the tags. */
export const resolveSuggestion = async (env: Env, id: string, accept: boolean) => {
  const s = await env.DB.prepare('SELECT * FROM suggestions WHERE id = ?').bind(id).first<{ kind: string; payload: string; status: string }>()
  if (!s) return { ok: false, error: 'not found' }
  if (s.status !== 'open') return { ok: false, error: `already ${s.status}` }
  let result: Record<string, unknown> = {}
  if (accept) {
    const p = parseJson<Record<string, unknown>>(s.payload, {})
    if (s.kind === 'board') {
      const boardId = await createBoard(env, String(p.name), (p.description as string) ?? null, (p.item_ids as string[]) ?? [], 'curator')
      result = { board_id: boardId }
    } else if (s.kind === 'merge') {
      const to = String(p.to)
      const from = (p.from as string[]) ?? []
      const touched = new Set<string>()
      for (const f of from) {
        const { results } = await env.DB.prepare('SELECT item_id FROM tags WHERE tag = ?').bind(f).all<{ item_id: string }>()
        results.forEach((r) => touched.add(r.item_id))
        await env.DB.batch([
          env.DB.prepare(
            `INSERT OR IGNORE INTO tags (item_id, tag, origin, score) SELECT item_id, ?, CASE WHEN ? THEN 'feel' ELSE origin END, score FROM tags WHERE tag = ?`,
          ).bind(to, canonicalFeel(to) === to ? 1 : 0, f),
          env.DB.prepare('DELETE FROM tags WHERE tag = ?').bind(f),
        ])
      }
      for (const iid of touched) await reindex(env, iid)
      await touchItems(env, [...touched])
      result = { merged: from, into: to, items: touched.size }
    }
  }
  await env.DB.prepare('UPDATE suggestions SET status = ? WHERE id = ?').bind(accept ? 'accepted' : 'dismissed', id).run()
  await emitEvent(env, 'suggestion.resolved', { id, accepted: accept, ...result })
  return { ok: true, ...result }
}

export { addToBoard }
