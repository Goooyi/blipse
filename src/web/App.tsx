import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { TextInput } from '@astryxdesign/core/TextInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Token } from '@astryxdesign/core/Token'
import { Badge } from '@astryxdesign/core/Badge'
import { Text } from '@astryxdesign/core/Text'
import { Heading } from '@astryxdesign/core/Heading'
import { VStack } from '@astryxdesign/core/VStack'
import { HStack } from '@astryxdesign/core/HStack'
import { Spinner } from '@astryxdesign/core/Spinner'
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { Banner } from '@astryxdesign/core/Banner'
import { api, ApiError, post, uploadFile, type Board, type Item, type Suggestion, type Usage, type Vocab } from './api'

type View = 'library' | 'boards' | 'curator'

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null)
  useEffect(() => {
    api('/api/me').then(() => setAuthed(true), () => setAuthed(false))
  }, [])
  if (authed === null) return <div className="center"><Spinner size="xl" /></div>
  if (!authed) return <Login onDone={() => setAuthed(true)} />
  return <Library onSignedOut={() => setAuthed(false)} />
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


function Library({ onSignedOut }: { onSignedOut: () => void }) {
  const [view, setView] = useState<View>('library')
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [feel, setFeel] = useState<string[]>([])
  const [kind, setKind] = useState<string | null>(null)
  const [board, setBoard] = useState<Board | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [expanded, setExpanded] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [tagCounts, setTagCounts] = useState<{ tag: string; origin: string; n: number }[]>([])
  const [vocab, setVocab] = useState<Vocab | null>(null)
  const [open, setOpen] = useState<Item | null>(null)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 220)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    api<Vocab>('/api/vocab').then(setVocab).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    const p = new URLSearchParams()
    if (debounced) p.set('q', debounced)
    feel.forEach((f) => p.append('tag', f))
    if (kind) p.set('kind', kind)
    if (board) p.set('board', board.id)
    p.set('limit', '120')
    try {
      const r = await api<{ items: Item[]; expanded: string[] }>(`/api/items?${p}`)
      setItems(r.items)
      setExpanded(r.expanded)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onSignedOut()
    } finally {
      setLoading(false)
    }
  }, [debounced, feel, kind, board, onSignedOut])

  useEffect(() => {
    load()
  }, [load, refresh])

  useEffect(() => {
    api<{ tags: { tag: string; origin: string; n: number }[] }>('/api/tags').then((r) => setTagCounts(r.tags)).catch(() => {})
  }, [refresh])

  // Keep polling while anything is still being tagged.
  useEffect(() => {
    if (!items.some((i) => i.ai_status === 'pending')) return
    const t = setTimeout(() => setRefresh((n) => n + 1), 3000)
    return () => clearTimeout(t)
  }, [items])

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
        setRefresh((n) => n + 1)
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
        <Button label="Sign out" variant="ghost" size="sm" onClick={async () => (await post('/api/logout', {}), onSignedOut())} />
      </div>

      {view === 'library' && (
        <>
          <div className="chips">
            {board && (
              <button className="chip on" onClick={() => setBoard(null)}>Board: {board.name} ✕</button>
            )}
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
          {loading ? (
            <div className="center"><Spinner size="lg" /></div>
          ) : items.length === 0 ? (
            <EmptyState
              title={debounced || feel.length || kind || board ? 'Nothing matches yet' : 'Your library is empty'}
              description={debounced || feel.length || kind || board ? 'Try fewer filters, or another word for the feel.' : 'Save an image or video: drop a file, paste one anywhere on this page, give a link, or use the browser extension.'}
              actions={<Button label="Save something" variant="primary" onClick={() => setSaving(true)} />}
            />
          ) : (
            <div className="masonry">
              {items.map((it) => <Card key={it.id} item={it} onOpen={() => setOpen(it)} />)}
            </div>
          )}
        </>
      )}
      {view === 'boards' && <Boards onPick={(b) => (setBoard(b), setView('library'))} />}
      {view === 'curator' && <Curator onChanged={() => setRefresh((n) => n + 1)} />}

      {open && (
        <Detail
          id={open.id}
          onClose={() => setOpen(null)}
          onChanged={() => setRefresh((n) => n + 1)}
          onSearch={(t) => (setOpen(null), setFeel([t]), setQ(''), setView('library'))}
        />
      )}
      <SaveDialog isOpen={saving} onClose={() => setSaving(false)} onSaved={() => (setRefresh((n) => n + 1), setToast('Saved. Tagging it now.'))} />
      {toast && <div className="toast"><Badge label={toast} variant="neutral" /></div>}
    </div>
  )
}

function Card({ item, onOpen }: { item: Item; onOpen: () => void }) {
  const feel = item.tags.filter((t) => t.origin === 'feel').slice(0, 4)
  const isVideo = item.media_type?.startsWith('video/')
  const ratio = item.width && item.height ? `${item.width} / ${item.height}` : undefined
  return (
    <div className="card" tabIndex={0} role="button" aria-label={item.title ?? item.description ?? 'Saved item'} onClick={onOpen} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
      {item.media_url ? (
        isVideo ? (
          item.poster_url ? <img src={item.poster_url} alt="" loading="lazy" style={{ aspectRatio: ratio }} /> : <video src={item.media_url} muted playsInline preload="metadata" />
        ) : (
          <img src={item.media_url} alt={item.description ?? ''} loading="lazy" style={{ aspectRatio: ratio }} />
        )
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

function Detail({ id, onClose, onChanged, onSearch }: { id: string; onClose: () => void; onChanged: () => void; onSearch: (tag: string) => void }) {
  const [item, setItem] = useState<Item | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [boards, setBoards] = useState<Board[]>([])
  const [newBoard, setNewBoard] = useState('')

  const load = useCallback(async () => {
    const r = await api<{ item: Item }>(`/api/items/${id}`)
    setItem(r.item)
    setNote(r.item.note ?? '')
  }, [id])
  useEffect(() => {
    load()
    api<{ boards: Board[] }>('/api/boards').then((r) => setBoards(r.boards)).catch(() => {})
  }, [load])
  useEffect(() => {
    if (item?.ai_status !== 'pending') return
    const t = setTimeout(load, 2500)
    return () => clearTimeout(t)
  }, [item, load])

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label)
    try {
      await fn()
      await load()
      onChanged()
    } finally {
      setBusy('')
    }
  }

  const feel = item?.tags.filter((t) => t.origin === 'feel') ?? []
  const free = item?.tags.filter((t) => t.origin !== 'feel') ?? []
  const extracted = Object.entries(item?.extracted ?? {})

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
            <a href={item.media_url} target="_blank" rel="noreferrer"><img className="detail-media" src={item.media_url} alt={item.description ?? ''} /></a>
          ))}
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
          <TextArea label="Your note" value={note} onChange={setNote} />
          {note !== (item.note ?? '') && <Button label="Save note" size="sm" onClick={() => act('note', () => api(`/api/items/${id}`, { method: 'PATCH', body: JSON.stringify({ note }) }))} />}
          <VStack gap={1.5}>
            <Text type="label">Boards</Text>
            <div className="tokens">
              {boards.map((b) => {
                const inIt = item.boards?.includes(b.id)
                return (
                  <button key={b.id} className={`chip ${inIt ? 'on' : ''}`} onClick={() => act('board', () => inIt ? api(`/api/boards/${b.id}/items/${id}`, { method: 'DELETE' }) : post(`/api/boards/${b.id}/items`, { item_ids: [id] }))}>
                    {b.name}
                  </button>
                )
              })}
            </div>
            <form onSubmit={(e) => (e.preventDefault(), newBoard.trim() && act('newboard', async () => { await post('/api/boards', { name: newBoard.trim(), item_ids: [id] }); setNewBoard(''); const r = await api<{ boards: Board[] }>('/api/boards'); setBoards(r.boards) }))}>
              <TextInput label="New board" isLabelHidden placeholder="New board with this save…" value={newBoard} onChange={setNewBoard} size="sm" />
            </form>
          </VStack>
          <HStack gap={2}>
            <Button label={busy === 'retag' ? 'Tagging…' : 'Tag again'} size="sm" onClick={() => act('retag', () => post(`/api/items/${id}/retag`, {}))} />
            <Button label="Delete" size="sm" variant="destructive" onClick={() => confirm('Delete this save?') && act('delete', async () => { await api(`/api/items/${id}`, { method: 'DELETE' }); onClose() })} />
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
  const [boards, setBoards] = useState<Board[] | null>(null)
  useEffect(() => {
    api<{ boards: Board[] }>('/api/boards').then((r) => setBoards(r.boards))
  }, [])
  if (!boards) return <div className="center"><Spinner /></div>
  if (!boards.length) return <EmptyState title="No boards yet" description="Open a save and add it to a new board, or accept a board the curator suggests." />
  return (
    <div className="boards">
      {boards.map((b) => (
        <button key={b.id} className="board" onClick={() => onPick(b)}>
          <div className="cover" style={{ backgroundImage: b.cover_id ? `url(/media/${b.cover_id})` : undefined }} />
          <div className="body">
            <Text type="label">{b.name}</Text>
            <div className="muted">{b.count} saves{b.origin !== 'user' ? ` · made by ${b.origin}` : ''}</div>
          </div>
        </button>
      ))}
    </div>
  )
}

function Curator({ onChanged }: { onChanged: () => void }) {
  const [list, setList] = useState<Suggestion[] | null>(null)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const [s, u] = await Promise.all([api<{ suggestions: Suggestion[] }>('/api/suggestions'), api<Usage>('/api/usage')])
    setList(s.suggestions)
    setUsage(u)
  }, [])
  useEffect(() => {
    load()
  }, [load])
  const resolve = async (id: string, accept: boolean) => {
    await post(`/api/suggestions/${id}`, { accept })
    await load()
    onChanged()
  }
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
        <Button label={busy ? 'Looking…' : 'Look for themes now'} size="sm" onClick={async () => { setBusy(true); try { await post('/api/curator/run', {}); await load() } finally { setBusy(false) } }} />
      </HStack>
      <Text type="supporting">The curator runs every 6 hours. It spots tags that keep appearing together and suggests a board, and it suggests merging duplicate tags. Each suggestion is also an MCP event your agents can poll.</Text>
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
                <div className="thumbs">{(s.payload.item_ids as string[]).slice(0, 5).map((iid) => <img key={iid} src={`/media/${iid}`} alt="" />)}</div>
              )}
              <HStack gap={2}>
                <Button label="Accept" size="sm" variant="primary" onClick={() => resolve(s.id, true)} />
                <Button label="Dismiss" size="sm" variant="ghost" onClick={() => resolve(s.id, false)} />
              </HStack>
            </div>
          ))}
        </VStack>
      )}
    </VStack>
  )
}
