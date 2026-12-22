import type { Env } from './env'
import { emitEvent, reindex } from './db'
import { MAX_MEDIA_BYTES, mediaStore } from './media'
import { newId, sourceFromUrl } from './util'

export type SaveFields = {
  source_url?: string | null
  page_url?: string | null
  title?: string | null
  note?: string | null
  width?: number | null
  height?: number | null
  source?: string | null
}

export class IngestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

const clean = (s: unknown, max = 500) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : null)
const num = (s: unknown) => {
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

const insertItem = async (
  env: Env,
  id: string,
  f: SaveFields,
  media: { key: string | null; type: string | null; size: number | null; thumb?: string | null },
) => {
  const now = Date.now()
  const source = clean(f.source, 20) ?? sourceFromUrl(f.page_url ?? f.source_url)
  await env.DB.prepare(
    `INSERT INTO items (id, created_at, updated_at, source, source_url, page_url, title, note, media_key, thumb_key, media_type, media_size, width, height, ai_status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending')`,
  )
    .bind(id, now, now, source, clean(f.source_url, 2000), clean(f.page_url, 2000), clean(f.title, 300), clean(f.note, 2000), media.key, media.thumb ?? null, media.type, media.size, num(f.width), num(f.height))
    .run()
  await reindex(env, id)
  await emitEvent(env, 'item.saved', { id, source, title: clean(f.title, 120), page_url: clean(f.page_url, 300) })
}

/** Save bytes sent by the web app or the browser extension (multipart: file, optional poster, fields). */
export const saveUpload = async (env: Env, form: FormData) => {
  const file = form.get('file')
  if (!(file instanceof File)) throw new IngestError('Send the image or video as the "file" field.')
  if (file.size > MAX_MEDIA_BYTES) throw new IngestError(`That file is ${(file.size / 1048576).toFixed(1)} MB; the limit is 20 MB.`, 413)
  const type = file.type || 'application/octet-stream'
  if (!type.startsWith('image/') && !type.startsWith('video/')) throw new IngestError(`Only images and videos can be saved (got ${type}).`, 415)
  const id = newId()
  const store = mediaStore(env)
  await store.put(`m/${id}`, await file.arrayBuffer(), type)
  const poster = form.get('poster')
  if (type.startsWith('video/') && poster instanceof File && poster.size < 4 * 1048576) {
    await store.put(`p/${id}`, await poster.arrayBuffer(), poster.type || 'image/jpeg')
  }
  // A small thumbnail for the grid, made by the client (no image resizing needed on the server).
  let thumb: string | null = null
  const t = form.get('thumb')
  if (t instanceof File && t.size > 0 && t.size < 512 * 1024 && t.type.startsWith('image/')) {
    await store.put(`t/${id}`, await t.arrayBuffer(), t.type)
    thumb = `t/${id}`
  }
  const f: SaveFields = Object.fromEntries(['source_url', 'page_url', 'title', 'note', 'width', 'height', 'source'].map((k) => [k, form.get(k) as string | null]))
  await insertItem(env, id, f, { key: `m/${id}`, type, size: file.size, thumb })
  return id
}

const fetchWithTimeout = (url: string, ms = 12000) =>
  fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; Blipse/0.1; +https://github.com/Goooyi/blipse)', accept: 'text/html,image/*,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(ms),
  })

/** Read og:image / twitter:image / title from a page without a DOM, using HTMLRewriter. */
const readPageMeta = async (res: Response) => {
  const meta: { image?: string; title?: string; description?: string } = {}
  let titleText = ''
  await new HTMLRewriter()
    .on('meta', {
      element(el) {
        const k = (el.getAttribute('property') ?? el.getAttribute('name') ?? '').toLowerCase()
        const v = el.getAttribute('content') ?? ''
        if (!v) return
        if ((k === 'og:image' || k === 'og:image:url' || k === 'twitter:image' || k === 'twitter:image:src') && !meta.image) meta.image = v
        if ((k === 'og:title' || k === 'twitter:title') && !meta.title) meta.title = v
        if ((k === 'og:description' || k === 'description') && !meta.description) meta.description = v
      },
    })
    .on('title', {
      text(t) {
        titleText += t.text
      },
    })
    .transform(res)
    .arrayBuffer()
  meta.title ??= titleText.trim() || undefined
  return meta
}

const WALLED = ['x', 'instagram', 'tiktok']

/** Save from a URL: a direct image link, or a page whose preview image (og:image) we take. */
export const saveFromUrl = async (env: Env, f: SaveFields & { url: string }) => {
  let url: URL
  try {
    url = new URL(f.url)
  } catch {
    throw new IngestError('That is not a valid URL.')
  }
  if (!/^https?:$/.test(url.protocol)) throw new IngestError('Only http(s) links can be saved.')
  const res = await fetchWithTimeout(url.toString()).catch((e) => {
    throw new IngestError(`Could not reach that page (${e instanceof Error ? e.message : e}).`, 502)
  })
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim()
  const source = sourceFromUrl(url.toString())
  const walledHint = WALLED.includes(source)
    ? ' This site blocks servers; save it with the Blipse browser extension from a tab where you are signed in.'
    : ''
  if (!res.ok) throw new IngestError(`The site answered ${res.status}.${walledHint}`, 502)

  let imageUrl = url.toString()
  let imageRes = res
  let title = f.title ?? null
  let pageUrl = f.page_url ?? null
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    const meta = await readPageMeta(res)
    if (!meta.image) throw new IngestError(`That page has no preview image to save.${walledHint}`, 422)
    imageUrl = new URL(meta.image, url).toString()
    title ??= meta.title ?? null
    pageUrl ??= url.toString()
    imageRes = await fetchWithTimeout(imageUrl).catch(() => {
      throw new IngestError('Found a preview image but could not download it.', 502)
    })
    if (!imageRes.ok) throw new IngestError(`The preview image answered ${imageRes.status}.${walledHint}`, 502)
  }
  const mediaType = (imageRes.headers.get('content-type') ?? '').split(';')[0]!.trim()
  if (!mediaType.startsWith('image/') && !mediaType.startsWith('video/')) {
    throw new IngestError(`That link is ${mediaType || 'not an image'}, not an image or video.${walledHint}`, 415)
  }
  const len = Number(imageRes.headers.get('content-length') ?? 0)
  if (len > MAX_MEDIA_BYTES) throw new IngestError('That file is over the 20 MB limit.', 413)
  const bytes = await imageRes.arrayBuffer()
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new IngestError('That file is over the 20 MB limit.', 413)

  const id = newId()
  await mediaStore(env).put(`m/${id}`, bytes, mediaType)
  await insertItem(env, id, { ...f, source_url: imageUrl, page_url: pageUrl, title, source: f.source ?? source }, { key: `m/${id}`, type: mediaType, size: bytes.byteLength })
  return id
}

export const deleteItem = async (env: Env, id: string) => {
  const store = mediaStore(env)
  await Promise.allSettled([store.delete(`m/${id}`), store.delete(`p/${id}`), store.delete(`t/${id}`)])
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tags WHERE item_id = ?').bind(id),
    env.DB.prepare('DELETE FROM board_items WHERE item_id = ?').bind(id),
    env.DB.prepare('DELETE FROM items_fts WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id),
  ])
  await emitEvent(env, 'item.deleted', { id })
}
