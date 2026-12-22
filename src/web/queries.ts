/**
 * Data layer: TanStack Query.
 *
 * What it buys Blipse (the cheap half of Linear's "feels instant"):
 * - Every list and item is cached in memory and in IndexedDB, so a revisit or a reload draws
 *   from the cache at once and refreshes in the background.
 * - Edits (note, boards, delete, suggestions) change the screen first and the server second,
 *   and roll back if the server says no.
 * - The library loads 60 saves at a time as you scroll.
 */
import { keepPreviousData, MutationCache, QueryCache, QueryClient, useInfiniteQuery, useMutation, useQuery, type InfiniteData } from '@tanstack/react-query'
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { del, get, set } from 'idb-keyval'
import { createCollection } from '@tanstack/react-db'
import { queryCollectionOptions } from '@tanstack/query-db-collection'
import { api, ApiError, post, type Board, type Item, type Suggestion, type Usage, type Vocab } from './api'

const PAGE = 60

export type ItemsPage = { items: Item[]; expanded: string[]; next_offset: number | null }
export type Filters = { q: string; feel: string[]; kind: string | null; board: string | null }
export type TagCount = { tag: string; origin: string; n: number }

/** Any 401 means the cookie is gone: tell the app to show the sign-in screen. */
const onError = (e: unknown) => {
  if (e instanceof ApiError && e.status === 401) window.dispatchEvent(new Event('blipse:signed-out'))
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 24 * 3600_000,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
})

/**
 * The browser copy lives in IndexedDB (via idb-keyval), not localStorage: localStorage holds
 * about 5 MB of text and blocks the page while it writes; IndexedDB holds hundreds of MB and
 * writes in the background, and it stores the cache as an object, with no JSON string step.
 */
export const persister = createAsyncStoragePersister({
  storage: { getItem: (k) => get(k), setItem: (k, v) => set(k, v), removeItem: (k) => del(k) },
  key: 'blipse-cache',
  throttleTime: 1000,
  serialize: (data) => data as never,
  deserialize: (data) => data as never,
})
/** Only lists and items are kept in the browser; usage numbers are always read fresh. */
export const PERSISTED = new Set(['me', 'library', 'items', 'item', 'vocab', 'tags', 'boards'])
export const CACHE_BUSTER = 'v4'

export const keys = {
  me: ['me'] as const,
  items: (f: Filters) => ['items', f] as const,
  allItems: ['items'] as const,
  item: (id: string) => ['item', id] as const,
  vocab: ['vocab'] as const,
  tags: ['tags'] as const,
  boards: ['boards'] as const,
  suggestions: ['suggestions'] as const,
  usage: ['usage'] as const,
}

// ---- reads ----

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api<{ ok: boolean }>('/api/me'), retry: false, staleTime: 5 * 60_000 })

export const useVocab = () => useQuery({ queryKey: keys.vocab, queryFn: () => api<Vocab>('/api/vocab'), staleTime: Infinity })

export const useTagCounts = () => useQuery({ queryKey: keys.tags, queryFn: () => api<{ tags: TagCount[] }>('/api/tags').then((r) => r.tags) })

export const useBoards = () => useQuery({ queryKey: keys.boards, queryFn: () => api<{ boards: Board[] }>('/api/boards').then((r) => r.boards) })

export const useSuggestions = () => useQuery({ queryKey: keys.suggestions, queryFn: () => api<{ suggestions: Suggestion[] }>('/api/suggestions').then((r) => r.suggestions) })

export const useUsage = () => useQuery({ queryKey: keys.usage, queryFn: () => api<Usage>('/api/usage'), staleTime: 0 })

const itemsUrl = (f: Filters, offset: number) => {
  const p = new URLSearchParams()
  if (f.q) p.set('q', f.q)
  f.feel.forEach((t) => p.append('tag', t))
  if (f.kind) p.set('kind', f.kind)
  if (f.board) p.set('board', f.board)
  p.set('limit', String(PAGE))
  if (offset) p.set('offset', String(offset))
  return `/api/items?${p}`
}

const anyPending = (d?: InfiniteData<ItemsPage>) => !!d?.pages.some((pg) => pg.items.some((i) => i.ai_status === 'pending'))

export const useItems = (f: Filters, enabled = true) =>
  useInfiniteQuery({
    enabled,
    queryKey: keys.items(f),
    queryFn: ({ pageParam }) => api<ItemsPage>(itemsUrl(f, pageParam)),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset ?? undefined,
    // While you type a search, keep showing the last results instead of a spinner.
    placeholderData: keepPreviousData,
    // Saves still being tagged: look again every 3 s until the tags arrive.
    refetchInterval: (q) => (anyPending(q.state.data) ? 3000 : false),
  })

/** Find an item in any cached list, so the drawer can draw before its own request returns. */
const findCached = (id: string): Item | undefined => {
  for (const [, data] of queryClient.getQueriesData<InfiniteData<ItemsPage>>({ queryKey: keys.allItems })) {
    for (const pg of data?.pages ?? []) {
      const hit = pg.items.find((i) => i.id === id)
      if (hit) return hit
    }
  }
}

export const useItem = (id: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: keys.item(id),
    queryFn: () => api<{ item: Item }>(`/api/items/${id}`).then((r) => r.item),
    placeholderData: () => findCached(id),
    refetchInterval: (q) => (q.state.data?.ai_status === 'pending' ? 2500 : false),
  })

// ---- optimistic writes ----

type Snapshot = [readonly unknown[], unknown][]

const snapshot = (): Snapshot => [
  ...queryClient.getQueriesData({ queryKey: keys.allItems }),
  ...queryClient.getQueriesData({ queryKey: ['item'] }),
  ...queryClient.getQueriesData({ queryKey: keys.boards }),
  ...queryClient.getQueriesData({ queryKey: keys.suggestions }),
]
const restore = (s?: Snapshot) => s?.forEach(([k, v]) => queryClient.setQueryData(k, v))

export const useNewBoard = (id: string) =>
  useMutation({
    mutationFn: (name: string) => post<{ id: string }>('/api/boards', { name, item_ids: [id] }),
    onSuccess: ({ id: board }, name) => {
      queryClient.setQueryData<Board[]>(keys.boards, (bs) => [{ id: board, name, description: null, origin: 'user', count: 1, cover_id: id }, ...(bs ?? [])])
      const it = itemsCollection.get(id)
      if (it) itemsCollection.utils.writeUpdate({ id, boards: [...(it.boards ?? []), board] })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.boards }),
  })

export const useResolveSuggestion = () =>
  useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) => post(`/api/suggestions/${id}`, { accept }),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: keys.suggestions })
      const snap = snapshot()
      queryClient.setQueryData<Suggestion[]>(keys.suggestions, (s) => s?.filter((x) => x.id !== id))
      return snap
    },
    onError: (_e, _v, snap) => restore(snap),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.suggestions }),
        queryClient.invalidateQueries({ queryKey: keys.boards }),
        queryClient.invalidateQueries({ queryKey: keys.tags }),
        queryClient.invalidateQueries({ queryKey: keys.allItems }),
        itemsCollection.utils.refetch(),
      ]),
  })

export const useRunCurator = () =>
  useMutation({
    mutationFn: () => post('/api/curator/run', {}),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: keys.suggestions }), queryClient.invalidateQueries({ queryKey: keys.usage })]),
  })

/** After a new save: refresh lists and counts. */
export const afterSave = () =>
  Promise.all([refreshRecent(), queryClient.invalidateQueries({ queryKey: keys.allItems }), queryClient.invalidateQueries({ queryKey: keys.tags })])

/** Sign-out: drop every cached byte of the library from this browser. */
export const clearCache = async () => {
  queryClient.clear()
  await persister.removeClient()
  localStorage.removeItem('blipse-cache') // the old localStorage copy, from before Dec 22
}

// ---- TanStack DB: the whole library as a local collection ----
//
// Like Linear's object pool: every save is loaded once into the browser (and kept in
// IndexedDB through the Query cache), filters run locally, and edits apply at once.
// Each edit goes to the server in the handlers below; if the server refuses, TanStack DB
// rolls the edit back by itself. Text search still runs on the server (FTS5 + BM25).

const LIBRARY_CAP = 20000
const PAGE_SIZE = 100 // keeps each request well inside the Worker's 10 ms CPU allowance on the free plan
type Changes = { items: Item[]; deleted: string[]; more: boolean; now: number }

const fetchAllPages = async (signal?: AbortSignal) => {
  const out: Item[] = []
  let offset: number | null = 0
  while (offset !== null && out.length < LIBRARY_CAP) {
    const page: ItemsPage = await api<ItemsPage>(`/api/items?limit=${PAGE_SIZE}${offset ? `&offset=${offset}` : ''}`, { signal })
    out.push(...page.items)
    offset = page.next_offset
  }
  return out
}

/**
 * The first visit loads every save (100 per request). After that the copy in IndexedDB is used,
 * and each refresh only asks the server what changed since the newest change it has seen.
 */
const fetchLibrary = async ({ signal }: { signal?: AbortSignal }): Promise<Item[]> => {
  const prev = queryClient.getQueryData<Item[]>(['library'])
  const cursor = prev?.length ? Math.max(...prev.map((i) => i.updated_at ?? i.created_at)) : 0
  if (!prev || !cursor) return fetchAllPages(signal)
  const ch = await api<Changes>(`/api/items/changes?since=${cursor - 2000}`, { signal }) // 2 s overlap; merging is idempotent
  if (ch.more) return fetchAllPages(signal)
  if (!ch.items.length && !ch.deleted.length) return prev
  const byId = new Map(prev.map((i) => [i.id, i]))
  for (const i of ch.items) byId.set(i.id, i)
  for (const id of ch.deleted) byId.delete(id)
  return [...byId.values()]
}

export const itemsCollection = createCollection(
  queryCollectionOptions<Item>({
    id: 'library',
    queryKey: ['library'],
    queryFn: fetchLibrary,
    queryClient,
    getKey: (i) => i.id,
    staleTime: 60_000,
    onUpdate: async ({ transaction, collection }) => {
      for (const m of transaction.mutations) {
        const before = m.original as Item
        const after = m.modified as Item
        if ((after.note ?? '') !== (before.note ?? '')) {
          await api(`/api/items/${m.key}`, { method: 'PATCH', body: JSON.stringify({ note: after.note ?? '' }) })
        }
        const was = new Set(before.boards ?? [])
        const now = new Set(after.boards ?? [])
        for (const b of now) if (!was.has(b)) await post(`/api/boards/${b}/items`, { item_ids: [m.key] })
        for (const b of was) if (!now.has(b)) await api(`/api/boards/${b}/items/${m.key}`, { method: 'DELETE' })
        if (after.ai_status === 'pending' && before.ai_status !== 'pending') await post(`/api/items/${m.key}/retag`, {})
      }
      // Confirm: the server took it, so the change becomes the synced row.
      collection.utils.writeBatch(() => transaction.mutations.forEach((m) => collection.utils.writeUpdate(m.modified as Item)))
      if (transaction.mutations.some((m) => (m.original as Item).boards?.join() !== (m.modified as Item).boards?.join())) {
        queryClient.invalidateQueries({ queryKey: keys.boards })
      }
    },
    onDelete: async ({ transaction, collection }) => {
      for (const m of transaction.mutations) await api(`/api/items/${m.key}`, { method: 'DELETE' })
      collection.utils.writeDelete(transaction.mutations.map((m) => m.key as string))
      queryClient.invalidateQueries({ queryKey: keys.boards })
    },
  }),
)

/** Pull the newest saves into the collection: after a save, and while some are still being tagged. */
export const refreshRecent = async () => {
  const page = await api<ItemsPage>('/api/items?limit=60')
  itemsCollection.utils.writeBatch(() => page.items.forEach((i) => itemsCollection.utils.writeUpsert(i)))
}
