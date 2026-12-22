import type { Env } from './env'
import { expandQuery } from './vocab'
import { newId, parseJson } from './util'

export type ItemRow = {
  id: string
  created_at: number
  updated_at: number
  kind: string | null
  section: string | null
  source: string
  source_url: string | null
  page_url: string | null
  title: string | null
  note: string | null
  media_key: string | null
  thumb_key: string | null
  media_type: string | null
  media_size: number | null
  width: number | null
  height: number | null
  description: string | null
  colors: string | null
  extracted: string | null
  ai_status: string
  ai_error: string | null
  ai_raw: string | null
}

export type TagRow = { item_id: string; tag: string; origin: string; score: number | null }

export type Item = Omit<ItemRow, 'colors' | 'extracted' | 'ai_raw'> & {
  colors: string[]
  extracted: Record<string, unknown>
  tags: { tag: string; origin: string; score: number | null }[]
  media_url: string | null
  poster_url: string | null
  /** Small image for the grid: the thumbnail if one was made, else the poster or the image itself. */
  thumb_url: string | null
  boards?: string[]
}

export const toItem = ({ ai_raw: _raw, ...r }: ItemRow, tags: TagRow[]): Item => ({
  ...r,
  colors: parseJson<string[]>(r.colors, []),
  extracted: parseJson<Record<string, unknown>>(r.extracted, {}),
  tags: tags
    .filter((t) => t.item_id === r.id)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map(({ tag, origin, score }) => ({ tag, origin, score })),
  media_url: r.media_key ? `/media/${r.id}` : null,
  poster_url: r.media_type?.startsWith('video/') ? `/media/${r.id}?poster=1` : null,
  thumb_url: r.thumb_key
    ? `/media/${r.id}?thumb=1`
    : r.media_type?.startsWith('video/')
      ? `/media/${r.id}?poster=1`
      : r.media_key
        ? `/media/${r.id}`
        : null,
})

/** Board ids per item, for many items at once (chunked like tagsFor). */
const boardsFor = async (env: Env, ids: string[]): Promise<Map<string, string[]>> => {
  const out = new Map<string, string[]>()
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    const { results } = await env.DB.prepare(`SELECT item_id, board_id FROM board_items WHERE item_id IN (${chunk.map(() => '?').join(',')})`)
      .bind(...chunk)
      .all<{ item_id: string; board_id: string }>()
    for (const r of results) out.set(r.item_id, [...(out.get(r.item_id) ?? []), r.board_id])
  }
  return out
}

const tagsFor = async (env: Env, ids: string[]): Promise<TagRow[]> => {
  if (ids.length === 0) return []
  const out: TagRow[] = []
  // D1 caps bound parameters per statement; chunk.
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    const { results } = await env.DB.prepare(
      `SELECT item_id, tag, origin, score FROM tags WHERE item_id IN (${chunk.map(() => '?').join(',')})`,
    )
      .bind(...chunk)
      .all<TagRow>()
    out.push(...results)
  }
  return out
}

export const getItem = async (env: Env, id: string): Promise<Item | null> => {
  const row = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first<ItemRow>()
  if (!row) return null
  const [tags, boards] = await Promise.all([
    tagsFor(env, [id]),
    env.DB.prepare('SELECT b.id, b.name FROM board_items bi JOIN boards b ON b.id = bi.board_id WHERE bi.item_id = ?')
      .bind(id)
      .all<{ id: string; name: string }>(),
  ])
  return { ...toItem(row, tags), boards: boards.results.map((b) => b.id) }
}

/** Rebuild one item's row in the FTS5 index (title, description, tags, extracted text, note, url). */
export const reindex = async (env: Env, id: string) => {
  const item = await getItem(env, id)
  const del = env.DB.prepare('DELETE FROM items_fts WHERE id = ?').bind(id)
  if (!item) {
    await del.run()
    return
  }
  const extractedText = Object.values(item.extracted)
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .join(' ')
  await env.DB.batch([
    del,
    env.DB.prepare('INSERT INTO items_fts (id, title, description, tags, extracted, note, url) VALUES (?,?,?,?,?,?,?)').bind(
      id,
      item.title ?? '',
      [item.description ?? '', item.colors.join(' '), item.kind ?? '', item.section ?? ''].join(' '),
      item.tags.map((t) => t.tag.replace(/-/g, ' ') + ' ' + t.tag).join(' '),
      extractedText,
      item.note ?? '',
      [item.source, item.page_url ?? '', item.source_url ?? ''].join(' '),
    ),
  ])
}

export type SearchParams = {
  q?: string
  kind?: string
  section?: string
  source?: string
  tags?: string[]
  board?: string
  limit?: number
  before?: number
  offset?: number
}

/**
 * Keyword search: SQLite FTS5 ranked by BM25, with the feel vocabulary folded in
 * ("moody" also finds items tagged dark). No vector store.
 */
export const searchItems = async (env: Env, p: SearchParams): Promise<{ items: Item[]; expanded: string[]; next_offset: number | null }> => {
  const limit = Math.min(Math.max(p.limit ?? 60, 1), 200)
  const offset = Math.min(Math.max(Math.floor(p.offset ?? 0), 0), 100_000)
  const where: string[] = []
  const binds: unknown[] = []
  let from = 'items i'
  let order = 'i.created_at DESC'
  let expanded: string[] = []

  if (p.q && p.q.trim()) {
    const { words, feel } = expandQuery(p.q)
    expanded = feel
    const terms = [...new Set([...words.filter((w) => w.length > 1), ...feel])]
      .slice(0, 24)
      .map((t) => `"${t.replace(/"/g, '')}"*`)
    if (terms.length) {
      from = `items_fts f JOIN items i ON i.id = f.id`
      where.push('items_fts MATCH ?')
      binds.push(terms.join(' OR '))
      // weights: id, title, description, tags, extracted, note, url
      order = 'bm25(items_fts, 0.0, 3.0, 2.0, 4.0, 1.5, 2.0, 0.5), i.created_at DESC'
    }
  }
  if (p.kind) where.push('i.kind = ?'), binds.push(p.kind)
  if (p.section) where.push('i.section = ?'), binds.push(p.section)
  if (p.source) where.push('i.source = ?'), binds.push(p.source)
  for (const t of p.tags ?? []) where.push('EXISTS (SELECT 1 FROM tags t WHERE t.item_id = i.id AND t.tag = ?)'), binds.push(t)
  if (p.board) where.push('EXISTS (SELECT 1 FROM board_items b WHERE b.item_id = i.id AND b.board_id = ?)'), binds.push(p.board)
  if (p.before) where.push('i.created_at < ?'), binds.push(p.before)

  const sql = `SELECT i.* FROM ${from} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ${limit + 1} OFFSET ${offset}`
  const { results: rows } = await env.DB.prepare(sql).bind(...binds).all<ItemRow>()
  const results = rows.slice(0, limit)
  const ids = results.map((r) => r.id)
  const [tags, boards] = await Promise.all([tagsFor(env, ids), boardsFor(env, ids)])
  return {
    items: results.map((r) => ({ ...toItem(r, tags), boards: boards.get(r.id) ?? [] })),
    expanded,
    next_offset: rows.length > limit ? offset + limit : null,
  }
}

export const tagCounts = async (env: Env) => {
  const { results } = await env.DB.prepare(
    'SELECT tag, origin, COUNT(*) AS n FROM tags GROUP BY tag, origin ORDER BY n DESC LIMIT 200',
  ).all<{ tag: string; origin: string; n: number }>()
  return results
}

export const setTags = async (
  env: Env,
  id: string,
  tags: { tag: string; origin: string; score?: number | null }[],
  opts: { replaceOrigins?: string[] } = {},
) => {
  const stmts: D1PreparedStatement[] = []
  if (opts.replaceOrigins?.length) {
    stmts.push(
      env.DB.prepare(
        `DELETE FROM tags WHERE item_id = ? AND origin IN (${opts.replaceOrigins.map(() => '?').join(',')})`,
      ).bind(id, ...opts.replaceOrigins),
    )
  }
  for (const t of tags) {
    stmts.push(
      env.DB.prepare(
        'INSERT INTO tags (item_id, tag, origin, score) VALUES (?,?,?,?) ON CONFLICT(item_id, tag) DO UPDATE SET score = MAX(COALESCE(tags.score,0), COALESCE(excluded.score,0))',
      ).bind(id, t.tag.toLowerCase().trim().slice(0, 48), t.origin, t.score ?? null),
    )
  }
  stmts.push(env.DB.prepare('UPDATE items SET updated_at = ? WHERE id = ?').bind(Date.now(), id))
  await env.DB.batch(stmts)
}

/**
 * Mark items as changed, so browsers that sync with /api/items/changes pick them up.
 * Call after any write that changes what an item shows (tags, boards) without touching its row.
 */
export const touchItems = async (env: Env, ids: string[]) => {
  const now = Date.now()
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    if (chunk.length) await env.DB.prepare(`UPDATE items SET updated_at = ? WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(now, ...chunk).run()
  }
}

/** What changed since a point in time: rows updated after it, and ids deleted after it. */
export const changesSince = async (env: Env, since: number, limit = 500) => {
  const { results } = await env.DB.prepare('SELECT * FROM items WHERE updated_at > ? ORDER BY updated_at ASC LIMIT ?').bind(since, limit + 1).all<ItemRow>()
  const rows = results.slice(0, limit)
  const ids = rows.map((r) => r.id)
  const [tags, boards, deleted] = await Promise.all([
    tagsFor(env, ids),
    boardsFor(env, ids),
    env.DB.prepare("SELECT data FROM events WHERE name = 'item.deleted' AND created_at > ?").bind(since).all<{ data: string }>(),
  ])
  return {
    items: rows.map((r) => ({ ...toItem(r, tags), boards: boards.get(r.id) ?? [] })),
    deleted: deleted.results.map((d) => (parseJson<{ id?: string }>(d.data, {}).id ?? '')).filter(Boolean),
    // Too many changes for one answer: the browser should load the whole library again.
    more: results.length > limit,
  }
}

/** Append to the event log that MCP clients poll (events extension). */
export const emitEvent = async (env: Env, name: string, data: Record<string, unknown>) => {
  await env.DB.prepare('INSERT INTO events (event_id, name, created_at, data) VALUES (?,?,?,?)')
    .bind(newId(), name, Date.now(), JSON.stringify(data))
    .run()
}

export const listBoards = async (env: Env) => {
  const { results } = await env.DB.prepare(
    `SELECT b.*, COUNT(bi.item_id) AS count,
       (SELECT bi2.item_id FROM board_items bi2 WHERE bi2.board_id = b.id ORDER BY bi2.added_at DESC LIMIT 1) AS cover_id
     FROM boards b LEFT JOIN board_items bi ON bi.board_id = b.id GROUP BY b.id ORDER BY b.created_at DESC`,
  ).all<{ id: string; name: string; description: string | null; origin: string; created_at: number; count: number; cover_id: string | null }>()
  return results
}

export const createBoard = async (env: Env, name: string, description: string | null, itemIds: string[], origin = 'user') => {
  const id = newId()
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('INSERT INTO boards (id, name, description, origin, created_at) VALUES (?,?,?,?,?)').bind(id, name, description, origin, now),
    ...itemIds.map((iid) => env.DB.prepare('INSERT OR IGNORE INTO board_items (board_id, item_id, added_at) VALUES (?,?,?)').bind(id, iid, now)),
  ])
  await touchItems(env, itemIds)
  return id
}

export const addToBoard = async (env: Env, boardId: string, itemIds: string[]) => {
  const now = Date.now()
  if (!itemIds.length) return
  await env.DB.batch(
    itemIds.map((iid) => env.DB.prepare('INSERT OR IGNORE INTO board_items (board_id, item_id, added_at) VALUES (?,?,?)').bind(boardId, iid, now)),
  )
  await touchItems(env, itemIds)
}
