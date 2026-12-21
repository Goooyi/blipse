export const newId = () => {
  const t = Date.now().toString(36).padStart(9, '0')
  const r = crypto.getRandomValues(new Uint8Array(8))
  return t + Array.from(r, (b) => (b % 36).toString(36)).join('')
}

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10)

export const toBase64 = (bytes: Uint8Array): string => {
  const anyBytes = bytes as Uint8Array & { toBase64?: () => string }
  if (typeof anyBytes.toBase64 === 'function') return anyBytes.toBase64()
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export const sourceFromUrl = (url?: string | null): string => {
  if (!url) return 'upload'
  let host = ''
  try {
    host = new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return 'web'
  }
  if (host === 'x.com' || host === 'twitter.com' || host.endsWith('twimg.com')) return 'x'
  if (host.includes('instagram') || host.includes('cdninstagram') || host.includes('fbcdn')) return 'instagram'
  if (host.includes('tiktok')) return 'tiktok'
  if (host.includes('pinterest') || host.includes('pinimg')) return 'pinterest'
  if (host.includes('dribbble')) return 'dribbble'
  if (host.includes('behance')) return 'behance'
  if (host.includes('youtube') || host === 'youtu.be' || host.includes('ytimg')) return 'youtube'
  if (host.includes('are.na')) return 'are.na'
  return 'web'
}

export const json = (v: unknown) => JSON.stringify(v)
export const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}
