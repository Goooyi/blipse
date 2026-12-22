export const getConfig = async () => {
  const { server = '', token = '' } = await chrome.storage.local.get(['server', 'token'])
  return { server: server.replace(/\/+$/, ''), token }
}

/** Shrink big images so they stay light and under the vision models' 4 MB limit. */
export const shrink = async (blob, maxSide = 2048, maxBytes = 1.5 * 1024 * 1024) => {
  if (!blob.type.startsWith('image/') || blob.type === 'image/gif' || blob.type === 'image/svg+xml') return { blob }
  const bmp = await createImageBitmap(blob)
  const { width, height } = bmp
  const scale = Math.min(1, maxSide / Math.max(width, height))
  if (scale === 1 && blob.size <= maxBytes && ['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) {
    bmp.close()
    return { blob, width, height }
  }
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  const c = new OffscreenCanvas(w, h)
  c.getContext('2d').drawImage(bmp, 0, 0, w, h)
  bmp.close()
  return { blob: await c.convertToBlob({ type: 'image/webp', quality: 0.86 }), width: w, height: h }
}

export const dataUrlToBlob = async (dataUrl) => (await fetch(dataUrl)).blob()

/** A small WebP for the grid, about 480 px wide. */
export const thumbOf = async (blob, width = 480) => {
  try {
    const bmp = await createImageBitmap(blob)
    const scale = Math.min(1, width / bmp.width)
    const w = Math.max(1, Math.round(bmp.width * scale))
    const h = Math.max(1, Math.round(bmp.height * scale))
    const c = new OffscreenCanvas(w, h)
    c.getContext('2d').drawImage(bmp, 0, 0, w, h)
    bmp.close()
    return await c.convertToBlob({ type: 'image/webp', quality: 0.8 })
  } catch {
    return null
  }
}

export const upload = async ({ blob, poster, fields }) => {
  const { server, token } = await getConfig()
  if (!server || !token) throw new Error('Set your Blipse address and token in the extension options first.')
  const fd = new FormData()
  const ext = (blob.type.split('/')[1] || 'bin').replace('jpeg', 'jpg')
  fd.set('file', blob, `save.${ext}`)
  if (poster) fd.set('poster', poster, 'poster.jpg')
  const thumb = await thumbOf(poster ?? (blob.type.startsWith('image/') && blob.type !== 'image/gif' ? blob : null)).catch(() => null)
  if (thumb) fd.set('thumb', thumb, 'thumb.webp')
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && v !== '') fd.set(k, String(v))
  const res = await fetch(`${server}/api/items`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: fd })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `Blipse answered ${res.status}`)
  return body.item
}
