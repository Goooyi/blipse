/**
 * Data layer: TanStack Query.
 *
 * What it buys Blipse (the cheap half of Linear's "feels instant"):
 * - Every list and item is cached in memory and in localStorage, so a revisit or a reload draws
 *   from the cache at once and refreshes in the background.
 * - Edits (note, boards, delete, suggestions) change the screen first and the server second,
 *   and roll back if the server says no.
 * - The library loads 60 saves at a time as you scroll.
 */
import { keepPreviousData, MutationCache, QueryCache, QueryClient, useInfiniteQuery, useMutation, useQuery, type InfiniteData } from '@tanstack/react-query'
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister'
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

export const persister = createSyncStoragePersister({ storage: window.localStorage, key: 'blipse-cache', throttleTime: 1000 })
/** Only lists and items go to localStorage; usage numbers are always read fresh. */
export const PERSISTED = new Set(['me', 'items', 'item', 'vocab', 'tags', 'boards'])
export const CACHE_BUSTER = 'v2'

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

export const useItems = (f: Filters) =>
  useInfiniteQuery({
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

export const useItem = (id: string) =>
  useQuery({
    queryKey: keys.item(id),
    queryFn: () => api<{ item: Item }>(`/api/items/${id}`).then((r) => r.item),
    placeholderData: () => findCached(id),
    refetchInterval: (q) => (q.state.data?.ai_status === 'pending' ? 2500 : false),
  })

/** Warm an item's detail on hover, so the drawer opens with boards and all. */
export const prefetchItem = (id: string) =>
  queryClient.prefetchQuery({ queryKey: keys.item(id), queryFn: () => api<{ item: Item }>(`/api/items/${id}`).then((r) => r.item) })

// ---- optimistic writes ----

type Snapshot = [readonly unknown[], unknown][]

const snapshot = (): Snapshot => [
  ...queryClient.getQueriesData({ queryKey: keys.allItems }),
  ...queryClient.getQueriesData({ queryKey: ['item'] }),
  ...queryClient.getQueriesData({ queryKey: keys.boards }),
  ...queryClient.getQueriesData({ queryKey: keys.suggestions }),
]
const restore = (s?: Snapshot) => s?.forEach(([k, v]) => queryClient.setQueryData(k, v))

/** Change one item everywhere it is cached: every list page and its own entry. */
const patchItem = (id: string, fn: (i: Item) => Item | null) => {
  queryClient.setQueriesData<InfiniteData<ItemsPage>>({ queryKey: keys.allItems }, (d) =>
    d && {
      ...d,
      pages: d.pages.map((pg) => ({
        ...pg,
        items: pg.items.flatMap((i) => {
          if (i.id !== id) return [i]
          const n = fn(i)
          return n ? [n] : []
        }),
      })),
    },
  )
  queryClient.setQueryData<Item>(keys.item(id), (i) => (i ? (fn(i) ?? undefined) : i))
}

const optimistic = async (apply: () => void) => {
  await Promise.all([queryClient.cancelQueries({ queryKey: keys.allItems }), queryClient.cancelQueries({ queryKey: ['item'] })])
  const snap = snapshot()
  apply()
  return snap
}

export const useSaveNote = (id: string) =>
  useMutation({
    mutationFn: (note: string) => api(`/api/items/${id}`, { method: 'PATCH', body: JSON.stringify({ note }) }),
    onMutate: (note) => optimistic(() => patchItem(id, (i) => ({ ...i, note }))),
    onError: (_e, _v, snap) => restore(snap),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.item(id) }),
  })

export const useToggleBoard = (id: string) =>
  useMutation({
    mutationFn: ({ board, add }: { board: string; add: boolean }) =>
      add ? post(`/api/boards/${board}/items`, { item_ids: [id] }) : api(`/api/boards/${board}/items/${id}`, { method: 'DELETE' }),
    onMutate: ({ board, add }) =>
      optimistic(() => {
        patchItem(id, (i) => ({ ...i, boards: add ? [...new Set([...(i.boards ?? []), board])] : (i.boards ?? []).filter((b) => b !== board) }))
        queryClient.setQueryData<Board[]>(keys.boards, (bs) => bs?.map((b) => (b.id === board ? { ...b, count: Math.max(0, b.count + (add ? 1 : -1)) } : b)))
      }),
    onError: (_e, _v, snap) => restore(snap),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: keys.boards }), queryClient.invalidateQueries({ queryKey: keys.item(id) })]),
  })

export const useNewBoard = (id: string) =>
  useMutation({
    mutationFn: (name: string) => post<{ id: string }>('/api/boards', { name, item_ids: [id] }),
    onSuccess: ({ id: board }, name) => {
      queryClient.setQueryData<Board[]>(keys.boards, (bs) => [{ id: board, name, description: null, origin: 'user', count: 1, cover_id: id }, ...(bs ?? [])])
      patchItem(id, (i) => ({ ...i, boards: [...(i.boards ?? []), board] }))
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.boards }),
  })

export const useDeleteItem = () =>
  useMutation({
    mutationFn: (id: string) => api(`/api/items/${id}`, { method: 'DELETE' }),
    onMutate: (id) => optimistic(() => patchItem(id, () => null)),
    onError: (_e, _v, snap) => restore(snap),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: keys.tags }), queryClient.invalidateQueries({ queryKey: keys.boards })]),
  })

export const useRetag = (id: string) =>
  useMutation({
    mutationFn: () => post(`/api/items/${id}/retag`, {}),
    onMutate: () => optimistic(() => patchItem(id, (i) => ({ ...i, ai_status: 'pending', ai_error: null }))),
    onError: (_e, _v, snap) => restore(snap),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: keys.item(id) }), queryClient.invalidateQueries({ queryKey: keys.allItems })]),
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
      ]),
  })

export const useRunCurator = () =>
  useMutation({
    mutationFn: () => post('/api/curator/run', {}),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: keys.suggestions }), queryClient.invalidateQueries({ queryKey: keys.usage })]),
  })

/** After a new save: refresh lists and counts. */
export const afterSave = () =>
  Promise.all([queryClient.invalidateQueries({ queryKey: keys.allItems }), queryClient.invalidateQueries({ queryKey: keys.tags })])

/** Sign-out: drop every cached byte of the library from this browser. */
export const clearCache = () => {
  queryClient.clear()
  persister.removeClient()
}
