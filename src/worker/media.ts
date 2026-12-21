import type { Env } from './env'

/**
 * Where image and video bytes live. R2 is the intended home (10 GB free);
 * until R2 is enabled on the account, Workers KV holds them (1 GB free, 25 MiB per value).
 */
export interface MediaStore {
  readonly backend: 'r2' | 'kv'
  put(key: string, bytes: ArrayBuffer | Uint8Array, contentType: string): Promise<void>
  get(key: string): Promise<{ body: ReadableStream | ArrayBuffer; contentType: string } | null>
  read(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>
  delete(key: string): Promise<void>
}

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024

export const mediaStore = (env: Env): MediaStore => {
  if (env.MEDIA_R2) {
    const b = env.MEDIA_R2
    return {
      backend: 'r2',
      put: async (key, bytes, contentType) => {
        await b.put(key, bytes, { httpMetadata: { contentType } })
      },
      get: async (key) => {
        const o = await b.get(key)
        return o ? { body: o.body, contentType: o.httpMetadata?.contentType ?? 'application/octet-stream' } : null
      },
      read: async (key) => {
        const o = await b.get(key)
        return o ? { bytes: new Uint8Array(await o.arrayBuffer()), contentType: o.httpMetadata?.contentType ?? '' } : null
      },
      delete: async (key) => b.delete(key),
    }
  }
  const kv = env.MEDIA_KV
  if (!kv) throw new Error('No media store bound: add MEDIA_R2 or MEDIA_KV')
  return {
    backend: 'kv',
    put: async (key, bytes, contentType) => {
      await kv.put(key, bytes, { metadata: { contentType } })
    },
    get: async (key) => {
      const { value, metadata } = await kv.getWithMetadata<{ contentType: string }>(key, 'arrayBuffer')
      return value ? { body: value, contentType: metadata?.contentType ?? 'application/octet-stream' } : null
    },
    read: async (key) => {
      const { value, metadata } = await kv.getWithMetadata<{ contentType: string }>(key, 'arrayBuffer')
      return value ? { bytes: new Uint8Array(value), contentType: metadata?.contentType ?? '' } : null
    },
    delete: async (key) => kv.delete(key),
  }
}
