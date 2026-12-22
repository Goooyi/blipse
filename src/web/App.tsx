import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { Badge, Banner, Button, Dialog, DialogHeader, Drawer, DrawerHeader, EmptyState, HStack, Heading, SegmentedControl, SegmentedControlItem, Spinner, Text, TextArea, TextInput, Token, VStack } from './ui'
import { ApiError, post, uploadFile, type Board, type Item } from './api'
import {
  afterSave,
  clearCache,
  keys,
  prefetchItem,
  queryClient,
  useBoards,
  useDeleteItem,
  useItem,
  useItems,
  useMe,
  useNewBoard,
  useResolveSuggestion,
  useRetag,
  useRunCurator,
  useSaveNote,
  useSuggestions,
  useTagCounts,
  useToggleBoard,
  useUsage,
  useVocab,
} from './queries'

type View = 'library' | 'boards' | 'curator'

export function App() {
  // Render-first: a cached "signed in" draws the library at once; the check runs behind it.
  const me = useMe()
  const [signedOut, setSignedOut] = useState(false)
  useEffect(() => {
    const out = () => (clearCache(), setSignedOut(true))
    window.addEventListener('blipse:signed-out', out)
    return () => window.removeEventListener('blipse:signed-out', out)
  }, [])
  const unauthorized = me.error instanceof ApiError && me.error.status === 401
  if (signedOut || unauthorized || (me.isError && !me.data)) {
    return <Login onDone={() => (setSignedOut(false), queryClient.setQueryData(keys.me, { ok: true }))} />
  }
  if (!me.data) return <div className="center"><Spinner size="xl" /></div>
  return <Library onSignOut={async () => (await post('/api/logout', {}).catch(() => {}), clearCache(), setSignedOut(true))} />
}

function Login({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('')
  const [err, setErr] = useState('')
  const submit = async () => {
    setErr('')
    try {
      await post('/api/login', { token: token.trim() })
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <div className="center">
      <form onSubmit={(e) => (e.preventDefault(), submit())} style={{ width: 340 }}>
        <VStack gap={4}>
          <div className="brand"><span className="brand-dot" />Blipse</div>
          <Text type="supporting">Your private taste library. Paste your Blipse token to open it.</Text>
          <TextInput label="Token" value={token} onChange={setToken} type="password" hasAutoFocus />
          {err && <Text type="supporting" style={{ color: 'var(--color-text-error)' }}>{err}</Text>}
          <Button label="Open" variant="primary" type="submit" />
        </VStack>
      </form>
    </div>
  )
}

function Library({ onSignOut }: { onSignOut: () => void }) {
  const [view, setView] = useState<View>('library')
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [feel, setFeel] = useState<string[]>([])
  const [kind, setKind] = useState<string | null>(null)
  const [board, setBoard] = useState<Board | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200)
    return () => clearTimeout(t)
  }, [q])

  const vocab = useVocab().data
  const tagCounts = useTagCounts().data ?? []
  const filters = useMemo(() => ({ q: debounced, feel, kind, board: board?.id ?? null }), [debounced, feel, kind, board])
  const list = useItems(filters)
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data])
  const expanded = list.data?.pages[0]?.expanded ?? []

  // Paste an image anywhere to save it.
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, textarea')) return
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/') || f.type.startsWith('video/'))
      if (!file) return
      e.preventDefault()
      setToast('Saving pasted image…')
      try {
        await uploadFile(file, { source: 'upload' })
        setToast('Saved. Tagging it now.')
        afterSave()
      } catch (err) {
        setToast(err instanceof Error ? err.message : String(err))
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(t)
  }, [toast])

  const feelChips = useMemo(() => {
    const counts = new Map(tagCounts.filter((t) => t.origin === 'feel').map((t) => [t.tag, t.n]))
    const terms = vocab?.feel.map((f) => f.term) ?? [...counts.keys()]
    return terms.map((t) => ({ tag: t, n: counts.get(t) ?? 0 })).sort((a, b) => b.n - a.n)
  }, [tagCounts, vocab])

  const toggleFeel = (t: string) => setFeel((f) => (f.includes(t) ? f.filter((x) => x !== t) : [...f, t]))
  const filtered = !!(debounced || feel.length || kind || board)

  return (
    <div className="shell">
      <div className="bar">
        <div className="brand"><span className="brand-dot" />Blipse</div>
        <SegmentedControl value={view} onChange={(v) => setView(v as View)} label="View" size="sm">
          <SegmentedControlItem value="library" label="Library" />
          <SegmentedControlItem value="boards" label="Boards" />
          <SegmentedControlItem value="curator" label="Curator" />
        </SegmentedControl>
        <div className="grow">
          {view === 'library' && (
            <TextInput label="Search" isLabelHidden value={q} onChange={setQ} hasClear placeholder="Search by feel: moody packaging, chunky serif, pastel…" />
          )}
        </div>
        <Button label="Save" variant="primary" onClick={() => setSaving(true)} />
        <Button label="Sign out" variant="ghost" size="sm" onClick={onSignOut} />
      </div>

      {view === 'library' && (
        <>
          <div className="chips">
            {board && <button className="chip on" onClick={() => setBoard(null)}>Board: {board.name} ✕</button>}
            {vocab && Object.keys(vocab.kinds).map((k) => (
              <button key={k} className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(kind === k ? null : k)} title={vocab.kinds[k]}>{k}</button>
            ))}
          </div>
          <div className="chips" style={{ marginTop: -8 }}>
            {feelChips.map(({ tag, n }) => (
              <button key={tag} className={`chip ${feel.includes(tag) ? 'on' : ''}`} onClick={() => toggleFeel(tag)} title={vocab?.feel.find((f) => f.term === tag)?.means}>
                {tag}{n ? <span className="n">{n}</span> : null}
              </button>
            ))}
          </div>
          {debounced && expanded.length > 0 && (
            <Text type="supporting" as="p" style={{ marginBottom: 10 }}>Also matching feel: {expanded.join(', ')}</Text>
          )}
          {list.isPending ? (
            <div className="center"><Spinner size="lg" /></div>
          ) : list.isError && !items.length ? (
            <Banner status="error" title="Couldn't load your library" description={list.error.message} collapsible={false} />
          ) : items.length === 0 ? (
            <EmptyState
              title={filtered ? 'Nothing matches yet' : 'Your library is empty'}
              description={filtered ? 'Try fewer filters, or another word for the feel.' : 'Save an image or video: drop a file, paste one anywhere on this page, give a link, or use the browser extension.'}
              actions={<Button label="Save something" variant="primary" onClick={() => setSaving(true)} />}
            />
          ) : (
            <>
              <Masonry
                items={items}
                stale={list.isPlaceholderData}
                onOpen={setOpen}
                onNearEnd={() => list.hasNextPage && !list.isFetchingNextPage && list.fetchNextPage()}
              />
              <div className="sentinel">{list.isFetchingNextPage && <Spinner size="sm" />}</div>
            </>
          )}
        </>
      )}
      {view === 'boards' && <Boards onPick={(b) => (setBoard(b), setView('library'))} />}
      {view === 'curator' && <Curator />}

      {open && (
        <Detail
          id={open}
          onClose={() => setOpen(null)}
          onSearch={(t) => (setOpen(null), setFeel([t]), setQ(''), setView('library'))}
        />
      )}
      <SaveDialog isOpen={saving} onClose={() => setSaving(false)} onSaved={() => (afterSave(), setToast('Saved. Tagging it now.'))} />
      {toast && <div className="toast"><Badge label={toast} variant="neutral" /></div>}
    </div>
  )
}

const GAP = 14
const MIN_COL = 240
const META = 2 // card border

/** Card height before it is measured: the saved width and height give it exactly, so lanes don't move later. */
const estimateHeight = (it: Item, colW: number) => {
  const inner = colW - META
  if (it.width && it.height) return Math.round((inner * it.height) / it.width) + META
  if (it.media_type?.startsWith('video/')) return Math.round((inner * 9) / 16) + META
  return Math.round((inner * 3) / 4) + META
}

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}

/**
 * Pinterest-style grid with TanStack Virtual: each card goes into the shortest column, in order,
 * so loading more only adds to the bottom. Only the cards near the screen are in the page.
 */
function Masonry({ items, stale, onOpen, onNearEnd }: { items: Item[]; stale: boolean; onOpen: (id: string) => void; onNearEnd: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const cols = Math.max(1, Math.min(6, Math.floor((width + GAP) / (MIN_COL + GAP))))
  const colW = width ? (width - GAP * (cols - 1)) / cols : MIN_COL
  const v = useWindowVirtualizer({
    count: items.length,
    estimateSize: (i) => estimateHeight(items[i]!, colW),
    getItemKey: (i) => items[i]!.id,
    lanes: cols,
    gap: GAP,
    overscan: 6,
    scrollMargin: ref.current?.offsetTop ?? 0,
  })
  // Column width changed: every height changes with it.
  useEffect(() => v.measure(), [v, colW])
  const rows = v.getVirtualItems()
  const last = rows[rows.length - 1]?.index ?? -1
  useEffect(() => {
    if (items.length && last >= items.length - 1 - cols * 4) onNearEnd()
  }, [last, items.length, cols, onNearEnd])
  return (
    <div ref={ref} className={`vgrid ${stale ? 'stale' : ''}`} style={{ height: v.getTotalSize() }}>
      {width > 0 && rows.map((r) => {
        const it = items[r.index]!
        return (
          <div
            key={r.key}
            data-index={r.index}
            ref={v.measureElement}
            className="vcell"
            style={{ width: colW, transform: `translate(${r.lane * (colW + GAP)}px, ${r.start - v.options.scrollMargin}px)` }}
          >
            <Card item={it} onOpen={() => onOpen(it.id)} />
          </div>
        )
      })}
    </div>
  )
}

function Card({ item, onOpen }: { item: Item; onOpen: () => void }) {
  const feel = item.tags.filter((t) => t.origin === 'feel').slice(0, 4)
  const isVideo = item.media_type?.startsWith('video/')
  const ratio = item.width && item.height ? `${item.width} / ${item.height}` : undefined
  return (
    <div
      className="card"
      tabIndex={0}
      role="button"
      aria-label={item.title ?? item.description ?? 'Saved item'}
      onClick={onOpen}
      onPointerEnter={() => prefetchItem(item.id)}
      onFocus={() => prefetchItem(item.id)}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
    >
      {item.thumb_url ? (
        <img src={item.thumb_url} alt={item.description ?? ''} loading="lazy" decoding="async" style={{ aspectRatio: ratio }} />
      ) : isVideo && item.media_url ? (
        <video src={item.media_url} muted playsInline preload="metadata" />
      ) : (
        <div className="noimg">{item.title ?? item.page_url}</div>
      )}
      {item.ai_status === 'pending' && <span className="status">tagging…</span>}
      {isVideo && <span className="status" style={{ left: 'auto', right: 8 }}>video</span>}
      <div className="meta">
        {item.kind && <span>{item.kind}</span>}
        {feel.map((t) => <span key={t.tag}>{t.tag}</span>)}
      </div>
    </div>
  )
}

function Detail({ id, onClose, onSearch }: { id: string; onClose: () => void; onSearch: (tag: string) => void }) {
  const { data: item } = useItem(id)
  const boards = useBoards().data ?? []
  const saveNote = useSaveNote(id)
  const toggleBoard = useToggleBoard(id)
  const newBoard = useNewBoard(id)
  const del = useDeleteItem()
  const retag = useRetag(id)
  const [note, setNote] = useState<string | null>(null)
  const [boardName, setBoardName] = useState('')
  const shownNote = note ?? item?.note ?? ''

  const feel = item?.tags.filter((t) => t.origin === 'feel') ?? []
  const free = item?.tags.filter((t) => t.origin !== 'feel') ?? []
  const extracted = Object.entries(item?.extracted ?? {})
  const failed = saveNote.error ?? toggleBoard.error ?? newBoard.error ?? del.error ?? retag.error

  return (
    <Drawer isOpen onOpenChange={(o) => !o && onClose()} label="Saved item" width={520}>
      <DrawerHeader title={item?.title || (item?.kind ? `A ${item.kind} save` : 'Saved item')} subtitle={item ? `${item.source} · ${new Date(item.created_at).toLocaleString()}` : undefined} onOpenChange={(o) => !o && onClose()} hasDivider />
      {!item ? (
        <div className="center"><Spinner /></div>
      ) : (
        <VStack gap={4} padding={4}>
          {item.media_url && (item.media_type?.startsWith('video/') ? (
            <video className="detail-media" src={item.media_url} poster={item.poster_url ?? undefined} controls playsInline />
          ) : (
            <a href={item.media_url} target="_blank" rel="noreferrer">
              {/* The grid thumbnail is already in the browser cache: show it at once, then the full image over it. */}
              <img className="detail-media" src={item.media_url} alt={item.description ?? ''} style={item.thumb_url ? { backgroundImage: `url(${item.thumb_url})`, backgroundSize: 'cover' } : undefined} />
            </a>
          ))}
          {failed && <Banner status="error" title="That change didn't save" description={failed.message} collapsible={false} />}
          {item.ai_status === 'pending' ? (
            <HStack gap={2}><Spinner size="sm" /><Text type="supporting">Clef, Clairic and Gemma are looking at it…</Text></HStack>
          ) : item.ai_error ? (
            <Banner status="warning" title="Some tagging steps did not finish" description={item.ai_error} collapsible={false} />
          ) : null}
          {item.description && <Text as="p">{item.description}</Text>}
          <HStack gap={2}>
            {item.kind && <Badge label={item.kind} variant="blue" />}
            {item.section && <Badge label={item.section} variant="purple" />}
            {item.colors.slice(0, 5).map((c) => <Badge key={c} label={c} />)}
          </HStack>
          {feel.length > 0 && (
            <VStack gap={1.5}>
              <Text type="label">Feel</Text>
              <div className="tokens">
                {feel.map((t) => (
                  <button key={t.tag} className="chip" onClick={() => onSearch(t.tag)} title={t.score ? `${Math.round(t.score * 100)}% sure` : undefined}>
                    {t.tag}{t.score ? <span className="n">{Math.round(t.score * 100)}</span> : null}
                  </button>
                ))}
              </div>
            </VStack>
          )}
          {free.length > 0 && (
            <VStack gap={1.5}>
              <Text type="label">Other tags</Text>
              <div className="tokens">{free.map((t) => <Token key={t.tag} label={t.tag} size="sm" color={t.origin === 'user' ? 'green' : 'default'} />)}</div>
            </VStack>
          )}
          {extracted.length > 0 && (
            <VStack gap={1.5}>
              <Text type="label">Read from the image</Text>
              <dl className="kv">
                {extracted.map(([k, v]) => <Fragment key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd>{String(v)}</dd></Fragment>)}
              </dl>
            </VStack>
          )}
          {item.page_url && (
            <Text type="supporting"><a href={item.page_url} target="_blank" rel="noreferrer">Open where it was saved from ↗</a></Text>
          )}
          <TextArea label="Your note" value={shownNote} onChange={setNote} />
          {note !== null && note !== (item.note ?? '') && (
            <Button label="Save note" size="sm" onClick={() => (saveNote.mutate(note), setNote(null))} />
          )}
          <VStack gap={1.5}>
            <Text type="label">Boards</Text>
            <div className="tokens">
              {boards.map((b) => {
                const inIt = !!item.boards?.includes(b.id)
                return (
                  <button key={b.id} className={`chip ${inIt ? 'on' : ''}`} onClick={() => toggleBoard.mutate({ board: b.id, add: !inIt })}>
                    {b.name}
                  </button>
                )
              })}
            </div>
            <form onSubmit={(e) => (e.preventDefault(), boardName.trim() && (newBoard.mutate(boardName.trim()), setBoardName('')))}>
              <TextInput label="New board" isLabelHidden placeholder="New board with this save…" value={boardName} onChange={setBoardName} size="sm" />
            </form>
          </VStack>
          <HStack gap={2}>
            <Button label={item.ai_status === 'pending' ? 'Tagging…' : 'Tag again'} size="sm" onClick={() => retag.mutate()} />
            <Button label="Delete" size="sm" variant="destructive" onClick={() => confirm('Delete this save?') && (del.mutate(id), onClose())} />
          </HStack>
        </VStack>
      )}
    </Drawer>
  )
}

function SaveDialog({ isOpen, onClose, onSaved }: { isOpen: boolean; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState('')
  const [note, setNote] = useState('')
  const [over, setOver] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const reset = () => (setFile(null), setUrl(''), setNote(''), setErr(''))

  const save = async () => {
    setErr('')
    setBusy(true)
    try {
      if (file) await uploadFile(file, { note, source: 'upload' })
      else if (url.trim()) await post('/api/items', { url: url.trim(), note })
      else return setErr('Pick a file or paste a link.')
      reset()
      onSaved()
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(o) => !o && (reset(), onClose())} width={480}>
      <DialogHeader title="Save to Blipse" subtitle="An image or video file, or a link to one" onOpenChange={(o) => !o && (reset(), onClose())} />
      <VStack gap={4} padding={4}>
        <div
          className={`drop ${over ? 'over' : ''}`}
          onClick={() => input.current?.click()}
          onDragOver={(e) => (e.preventDefault(), setOver(true))}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setOver(false)
            const f = e.dataTransfer.files[0]
            if (f) setFile(f)
            else {
              const u = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
              if (u) setUrl(u.trim())
            }
          }}
        >
          {file && preview ? (
            file.type.startsWith('video/') ? <video className="preview" src={preview} muted /> : <img className="preview" src={preview} alt="" />
          ) : (
            <>Drop an image or video here, or click to pick one</>
          )}
          <input ref={input} type="file" accept="image/*,video/*" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        {!file && <TextInput label="Or a link" value={url} onChange={setUrl} placeholder="https://… (an image, or a page with a preview image)" />}
        <TextArea label="Note" isOptional value={note} onChange={setNote} />
        <Text type="supporting">X, Instagram and TikTok block servers, so save posts from those with the browser extension.</Text>
        {err && <Banner status="error" title="Not saved" description={err} collapsible={false} />}
        <HStack gap={2}>
          <Button label={busy ? 'Saving…' : 'Save'} variant="primary" onClick={save} />
          <Button label="Cancel" variant="ghost" onClick={() => (reset(), onClose())} />
        </HStack>
      </VStack>
    </Dialog>
  )
}

function Boards({ onPick }: { onPick: (b: Board) => void }) {
  const { data: boards } = useBoards()
  if (!boards) return <div className="center"><Spinner /></div>
  if (!boards.length) return <EmptyState title="No boards yet" description="Open a save and add it to a new board, or accept a board the curator suggests." />
  return (
    <div className="boards">
      {boards.map((b) => (
        <button key={b.id} className="board" onClick={() => onPick(b)}>
          <div className="cover" style={{ backgroundImage: b.cover_id ? `url(/media/${b.cover_id}?thumb=1)` : undefined }} />
          <div className="body">
            <Text type="label">{b.name}</Text>
            <div className="muted">{b.count} saves{b.origin !== 'user' ? ` · made by ${b.origin}` : ''}</div>
          </div>
        </button>
      ))}
    </div>
  )
}

function Curator() {
  const { data: list } = useSuggestions()
  const { data: usage } = useUsage()
  const run = useRunCurator()
  const resolve = useResolveSuggestion()
  return (
    <VStack gap={5}>
      {usage && (
        <VStack gap={2}>
          <Heading level={3}>Today's AI use</Heading>
          <div className="meter"><div style={{ width: `${Math.min(100, (usage.neurons_today / usage.neuron_budget) * 100)}%` }} /></div>
          <Text type="supporting">
            {usage.neurons_today.toLocaleString()} of the {usage.neuron_budget.toLocaleString()} neuron daily cap set here (Cloudflare's free allowance is {usage.free_neurons_per_day.toLocaleString()} a day, reset at 00:00 UTC). {usage.items} saves, {(usage.bytes / 1048576).toFixed(1)} MB in {usage.media.toUpperCase()}{usage.pending ? `, ${usage.pending} waiting for tagging` : ''}.
          </Text>
        </VStack>
      )}
      <HStack gap={3}>
        <Heading level={3}>Suggestions</Heading>
        <Button label={run.isPending ? 'Looking…' : 'Look for themes now'} size="sm" onClick={() => run.mutate()} />
      </HStack>
      <Text type="supporting">The curator runs every 6 hours. It spots tags that keep appearing together and suggests a board, and it suggests merging duplicate tags. Each suggestion is also an MCP event your agents can poll.</Text>
      {resolve.error && <Banner status="error" title="That suggestion didn't save" description={resolve.error.message} collapsible={false} />}
      {!list ? <Spinner /> : list.length === 0 ? <EmptyState title="Nothing to suggest yet" description="Themes appear once a few saves share the same feel." isCompact /> : (
        <VStack gap={3}>
          {list.map((s) => (
            <div className="sugg" key={s.id}>
              <Badge label={s.kind === 'board' ? 'New board' : 'Merge tags'} variant={s.kind === 'board' ? 'teal' : 'orange'} />
              <div style={{ flex: '1 1 240px' }}>
                <Text type="label">{s.title}</Text>
                {s.payload.description && <div className="muted">{s.payload.description}</div>}
              </div>
              {Array.isArray(s.payload.item_ids) && (
                <div className="thumbs">{(s.payload.item_ids as string[]).slice(0, 5).map((iid) => <img key={iid} src={`/media/${iid}?thumb=1`} alt="" />)}</div>
              )}
              <HStack gap={2}>
                <Button label="Accept" size="sm" variant="primary" onClick={() => resolve.mutate({ id: s.id, accept: true })} />
                <Button label="Dismiss" size="sm" variant="ghost" onClick={() => resolve.mutate({ id: s.id, accept: false })} />
              </HStack>
            </div>
          ))}
        </VStack>
      )}
    </VStack>
  )
}
