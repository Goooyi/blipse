export type Tag = { tag: string; origin: string; score: number | null }
export type Item = {
  id: string
  created_at: number
  updated_at?: number
  kind: string | null
  section: string | null
  source: string
  source_url: string | null
  page_url: string | null
  title: string | null
  note: string | null
  media_type: string | null
  media_size: number | null
  width: number | null
  height: number | null
  description: string | null
  colors: string[]
  extracted: Record<string, unknown>
  ai_status: string
  ai_error: string | null
  tags: Tag[]
  media_url: string | null
  poster_url: string | null
  thumb_url: string | null
  boards?: string[]
}
export type Board = { id: string; name: string; description: string | null; origin: string; count: number; cover_id: string | null }
export type Suggestion = { id: string; kind: string; title: string; payload: Record<string, any>; created_at: number }
export type Usage = { neurons_today: number; neuron_budget: number; free_neurons_per_day: number; items: number; bytes: number; pending: number; media: string }
export type Vocab = { kinds: Record<string, string>; sections: Record<string, string>; feel: { term: string; means: string; synonyms: string[] }[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export const api = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const res = await fetch(path, { credentials: 'same-origin', ...init, headers: { ...(init.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...init.headers } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `HTTP ${res.status}`, res.status)
  return body as T
}

export const post = <T>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) })

/** Downscale big images in the browser before upload: saves storage, and keeps them under the vision models' 4 MB limit. */
export const prepareImage = async (file: File, maxSide = 2048, maxBytes = 1.5 * 1024 * 1024): Promise<{ file: File; width: number; height: number }> => {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') return { file, width: 0, height: 0 }
  const bmp = await createImageBitmap(file)
  const { width, height } = bmp
  const scale = Math.min(1, maxSide / Math.max(width, height))
  if (scale === 1 && file.size <= maxBytes && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    bmp.close()
    return { file, width, height }
  }
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  const canvas = new OffscreenCanvas(w, h)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.86 })
  return { file: new File([blob], file.name.replace(/\.\w+$/, '') + '.webp', { type: 'image/webp' }), width: w, height: h }
}

/** A small WebP for the grid: about 480 px wide, usually 15-40 KB. */
export const makeThumb = async (blob: Blob, width = 480): Promise<File | null> => {
  try {
    const bmp = await createImageBitmap(blob)
    const scale = Math.min(1, width / bmp.width)
    const w = Math.max(1, Math.round(bmp.width * scale))
    const h = Math.max(1, Math.round(bmp.height * scale))
    const canvas = new OffscreenCanvas(w, h)
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
    bmp.close()
    const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
    return new File([out], 'thumb.webp', { type: 'image/webp' })
  } catch {
    return null // e.g. SVG or a format the browser can't decode: the grid falls back to the full image
  }
}

/** For videos: grab a frame as the poster the AI looks at. */
export const videoPoster = (file: File): Promise<File | null> =>
  new Promise((resolve) => {
    const v = document.createElement('video')
    v.muted = true
    v.preload = 'auto'
    v.src = URL.createObjectURL(file)
    v.onloadeddata = () => {
      v.currentTime = Math.min(1, (v.duration || 2) / 3)
    }
    v.onseeked = () => {
      const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight))
      const c = document.createElement('canvas')
      c.width = Math.round(v.videoWidth * scale)
      c.height = Math.round(v.videoHeight * scale)
      c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
      c.toBlob((b) => resolve(b ? new File([b], 'poster.jpg', { type: 'image/jpeg' }) : null), 'image/jpeg', 0.85)
      URL.revokeObjectURL(v.src)
    }
    v.onerror = () => resolve(null)
  })

export const uploadFile = async (raw: File, fields: Record<string, string>) => {
  const fd = new FormData()
  if (raw.type.startsWith('video/')) {
    fd.set('file', raw)
    const poster = await videoPoster(raw)
    if (poster) {
      fd.set('poster', poster)
      const thumb = await makeThumb(poster)
      if (thumb) fd.set('thumb', thumb)
    }
  } else {
    const { file, width, height } = await prepareImage(raw)
    fd.set('file', file)
    if (raw.type !== 'image/gif') {
      const thumb = await makeThumb(file)
      if (thumb) fd.set('thumb', thumb)
    }
    if (width) fd.set('width', String(width))
    if (height) fd.set('height', String(height))
  }
  for (const [k, v] of Object.entries(fields)) if (v) fd.set(k, v)
  return api<{ item: Item }>('/api/items', { method: 'POST', body: fd })
}
