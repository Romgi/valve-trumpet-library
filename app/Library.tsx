'use client'
import { useEffect, useMemo, useState, useRef } from 'react'
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CalendarCheck,
  CalendarDays,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Ellipsis,
  Headphones,
  Info,
  Download,
  FileMusic,
  Files,
  LayoutGrid,
  List,
  ListMusic,
  Maximize,
  Music2,
  Metronome as Metro,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  UserRound,
  Users,
  UsersRound,
  X,
} from 'lucide-react'
import {
  imageURL,
  assignedPart,
  partsOf,
  partFor,
  partBookmark,
  normalize,
  compareStrings,
  compareDates,
  dateLabel,
  today,
  plural,
  AccessDenied,
  RecordConflict,
  request,
  sample,
  type Piece,
  type ScorePart,
  type RecordItem,
  type Resource,
  type Setlist,
} from './music'
import Stand, { enterFull } from './Stand'
import { Modal, Select, errorText } from './Common'
import Editor from './Editor'
import RecordingPlayer, { stopAudio } from './RecordingPlayer'
import { RecordingManager } from './RecordingEditor'
import SetEditor from './SetEditor'
import Metronome from './Metronome'
import { Cover } from './Print'
import { downloadPDF } from './media'
import { indexParts } from './parts'
import { submitRecord } from './changes'
import ResourceShelf from './ResourceShelf'
import Account from './Account'
import type { Viewer } from './permissions'
import { asScore, asResource, categories, lastPage, type ReadingHistory } from './resources'

const sorts = [
  ['new', 'Recently added'],
  ['used', 'Recently opened'],
  ['received', 'Date received · Newest first'],
  ['received-asc', 'Date received · Oldest first'],
  ['lastPlayed', 'Last played · Newest first'],
  ['lastPlayed-asc', 'Last played · Oldest first'],
  ['abc', 'Title A–Z'],
  ['cba', 'Title Z–A'],
  ['by', 'Composer'],
  ['band', 'Band'],
  ['part', 'Instrument part'],
  ['pages', 'Most pages'],
]
const readerSorts = sorts.filter(([value]) =>
  ['used', 'abc', 'cba', 'by', 'band', 'part', 'pages'].includes(value),
)
const pages = ['Library', 'Favorites', 'Setlists', 'Resources'] as const
type Tab = (typeof pages)[number]
type Panel =
  | { type: 'none' | 'account' | 'metro' | 'clear' | 'help' }
  | { type: 'piece'; p?: Piece; partId?: string }
  | { type: 'recordings'; p: Piece; partId: string; files?: File[] }
  | { type: 'resource'; original?: Resource }
  | { type: 'resource-details'; id: string }
  | { type: 'set'; s?: Setlist; p?: Piece }
  | { type: 'details'; id: string; partId: string }
  | { type: 'add'; p: Piece }
  | { type: 'delete'; item: RecordItem }
const dotColors = ['#456fdb', '#ca5134', '#14866e', '#9659b7', '#db7a18', '#a85778']
function color(s: string) {
  const common = ['Concert Band', 'Jazz Band', 'Brass Ensemble']
  return dotColors[
    common.includes(s) ? common.indexOf(s) : [...s].reduce((a, b) => a + b.charCodeAt(0), 0) % 6
  ]
}

function OpenPart({
  admin,
  piece,
  score,
  open,
}: {
  admin: boolean
  piece: Piece
  score: ScorePart
  open: (id: string) => void
}) {
  const mine = assignedPart(piece)
  const parts = partsOf(piece)
  return (
    <label
      className="open-part"
      title={admin ? 'Open a part · My part is ' + mine.part : 'Open a part'}
    >
      <Music2 size={15} />
      <strong>{score.part}</strong>
      <small>+{parts.length - 1}</small>
      <ChevronDown size={15} />
      <select
        aria-label={'Open a part of ' + piece.title}
        value=""
        onChange={(e) => {
          if (e.target.value) open(e.target.value)
        }}
      >
        <option value="" disabled>
          Choose a part to view
        </option>
        {parts.map((s) => (
          <option key={s.id} value={s.id}>
            {s.part}
            {admin && s.id === mine.id ? ' · My part' : ''} · {plural(s.pages.length, 'page')}
          </option>
        ))}
      </select>
    </label>
  )
}

export default function Library({
  initial,
  user,
  startInResources = false,
  retry = false,
}: {
  initial: RecordItem[]
  user: Viewer
  startInResources?: boolean
  retry?: boolean
}) {
  const admin = user.role === 'admin'
  const accountLabel = admin ? 'Manage access' : user.email ? 'Account settings' : 'Sign in'
  const sortChoices = admin ? sorts : readerSorts
  const recentKey = admin ? 'valve-recent' : 'valve-reader-recent'
  const sortKey = admin ? 'valve-sort' : 'valve-reader-sort'
  const [data, setData] = useState(initial)
  const [tab, setTab] = useState<Tab>(startInResources ? 'Resources' : 'Library')
  const [search, setSearch] = useState('')
  const [field, setField] = useState('All')
  const [composer, setComposer] = useState('')
  const [band, setBand] = useState('')
  const [category, setCategory] = useState('')
  const [part, setPart] = useState('')
  const [onlyMine, setOnlyMine] = useState(false)
  const [sort, setSort] = useState(admin ? 'new' : 'abc')
  const [grid, setGrid] = useState(true)
  const [filters, setFilters] = useState(false)
  const [panel, setPanel] = useState<Panel>(retry ? { type: 'account' } : { type: 'none' })
  const [message, say] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [err, setErr] = useState('')
  const [recent, setRecent] = useState<ReadingHistory>({})
  const [show, setShow] = useState<{
    pieces: Piece[]
    index: number
    start: number
    initialPartId?: string
    resource?: boolean
  } | null>(null)
  const media = useRef<HTMLAudioElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const filterBox = useRef<HTMLDivElement>(null)
  const toastTimeout = useRef<number>(0)
  const pop = (v: Panel) => {
    setPanel(v)
    setErr('')
    setFilters(false)
  }
  const close = () => pop({ type: 'none' })
  function toast(text: string) {
    window.clearTimeout(toastTimeout.current)
    say(text)
    toastTimeout.current = window.setTimeout(() => say(''), 3200)
  }
  function reset() {
    setSearch('')
    setBand('')
    setCategory('')
    setPart('')
    setOnlyMine(false)
    setField('All')
    setComposer('')
    setFilters(false)
  }
  function navigate(next: Tab) {
    reset()
    setTab(next)
    if ((next === 'Resources') !== (tab === 'Resources')) {
      const url = new URL(window.location.href)
      if (next === 'Resources') url.searchParams.set('view', 'resources')
      else url.searchParams.delete('view')
      window.history.replaceState(null, '', url)
    }
    window.scrollTo(0, 0)
  }
  const pieces = data.filter((v): v is Piece => v.kind === 'piece')
  const resources = data.filter((v): v is Resource => v.kind === 'resource')
  const resource =
    panel.type === 'resource-details' ? resources.find((r) => r.id === panel.id) : undefined
  const resumeAt = resource ? lastPage(resource, recent) : 0
  const inResources = tab === 'Resources'
  const dateField = !admin
    ? null
    : sort.startsWith('received')
      ? 'received'
      : sort.startsWith('lastPlayed')
        ? 'lastPlayed'
        : null
  const dateHeading =
    dateField === 'received'
      ? 'Date received'
      : dateField === 'lastPlayed'
        ? 'Last played'
        : undefined
  const oldestFirst = sort.endsWith('-asc')
  const lists = data
    .filter((v): v is Setlist => v.kind === 'set')
    .sort((a, b) => (admin ? b.added - a.added : compareStrings(a.title, b.title)))
  const practice = pieces.filter((p) => sample(p.id))
  const bands = Array.from(new Set(pieces.flatMap((p) => p.bands))).sort(compareStrings)
  const composers = Array.from(new Set(pieces.map((p) => p.composer).filter(Boolean))).sort(
    compareStrings,
  )
  const parts = useMemo(
    () =>
      indexParts(
        data.flatMap((item) => (item.kind === 'piece' ? partsOf(item).map((s) => s.part) : [])),
      ),
    [data],
  )
  const selectedPart = parts.choices.get(part)
  const searchWords = normalize(search).split(/\s+/)
  const results = (inResources ? [] : pieces)
    .flatMap((p) => {
      if (tab === 'Favorites' && !p.favorite) return []
      if (band && (band === '__none' ? p.bands.length !== 0 : !p.bands.includes(band))) return []
      if (composer && composer !== p.composer) return []
      const mine = assignedPart(p)
      const scores = partsOf(p)
      const matches = (s: ScorePart) => {
        const info = parts.entries.get(s.part)!
        if (selectedPart && (info.key !== part || (admin && onlyMine && s.id !== mine.id)))
          return false
        if (!search) return true
        const text =
          field === 'Title'
            ? p.title
            : field === 'Composer'
              ? p.composer
              : [p.title, p.composer, s.part, info.label, ...p.bands].join(' ')
        const haystack = normalize(text)
        return searchWords.every((word) => haystack.includes(word))
      }
      // One result per piece. Prefer the assigned part unless the search calls for another.
      const score = matches(mine) ? mine : scores.find(matches)
      return score ? [{ p, score }] : []
    })
    .sort(({ p: a, score: aPart }, { p: b, score: bPart }) => {
      const title = compareStrings(a.title, b.title)
      if (dateField) return compareDates(a[dateField], b[dateField], oldestFirst) || title
      switch (sort) {
        case 'abc':
          return title
        case 'cba':
          return -title
        case 'by':
          return compareStrings(a.composer || '￿', b.composer || '￿') || title
        case 'band':
          return compareStrings(a.bands.join(' ') || '￿', b.bands.join(' ') || '￿') || title
        case 'part':
          return (
            parts.entries.get(aPart.part)!.order - parts.entries.get(bPart.part)!.order || title
          )
        case 'used':
          return (
            (recent[b.id]?.time || 0) - (recent[a.id]?.time || 0) ||
            (admin ? b.added - a.added : title)
          )
        case 'pages':
          return bPart.pages.length - aPart.pages.length || title
        default:
          return b.added - a.added
      }
    })
  const filtered = !!(band || search || composer || selectedPart || field !== 'All')
  const showPartColumn = sort === 'part' || results.some(({ p }) => p.additionalParts?.length)
  const detailHeading = dateHeading ?? (showPartColumn ? 'Part' : undefined)
  useEffect(() => {
    // Clear the previous account's view in other tabs on shared tablets.
    function signedOut(event: StorageEvent) {
      if (event.key === 'valve-signed-out') window.location.reload()
    }
    window.addEventListener('storage', signedOut)
    return () => window.removeEventListener('storage', signedOut)
  }, [])
  useEffect(() => {
    try {
      setGrid(localStorage.getItem('valve-layout') !== 'list')
      const savedSort = localStorage.getItem(sortKey)
      if (savedSort && sortChoices.some(([key]) => key === savedSort)) setSort(savedSort)
      setRecent(JSON.parse(localStorage.getItem(recentKey) || '{}'))
    } catch {}
    return () => clearTimeout(toastTimeout.current)
  }, [])
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!filterBox.current?.contains(e.target as Node)) setFilters(false)
    }
    function shortcuts(e: KeyboardEvent) {
      if (show || panel.type !== 'none') return
      if (e.key === 'Escape') {
        setFilters(false)
        return
      }
      if (tab === 'Setlists') return
      if (
        (e.key === '/' && !(e.target instanceof HTMLInputElement)) ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')
      ) {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', shortcuts)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', shortcuts)
    }
  }, [show, panel.type, tab])
  useEffect(() => {
    if (busy || panel.type === 'account' || (admin && (panel.type !== 'none' || show))) return
    let active: AbortController | undefined
    const refresh = () => {
      active?.abort()
      if (document.visibilityState !== 'visible') return
      active = new AbortController()
      const { signal } = active
      request<RecordItem[]>('/api/records', { signal, headers: { 'X-Valve-Role': user.role } })
        .then((list) => {
          if (!signal.aborted && panel.type === 'none' && !show) setData(list)
        })
        .catch((error) => {
          if (!signal.aborted && error instanceof AccessDenied) window.location.reload()
        })
    }
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active?.abort()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [admin, panel, show, busy, user.role])
  function layout(g: boolean) {
    setGrid(g)
    try {
      localStorage.setItem('valve-layout', g ? 'grid' : 'list')
    } catch {}
  }
  function remember(id: string, n: number, bookmark: string) {
    setRecent((prev) => {
      const time = Date.now()
      const next = {
        ...prev,
        [id]: { page: prev[id]?.page ?? 0, time },
        [bookmark]: { page: n, time },
      }
      try {
        localStorage.setItem(recentKey, JSON.stringify(next))
      } catch {}
      return next
    })
  }
  function perform(sequence: Piece[], index = 0, start = 0, initialPartId?: string) {
    close()
    say('')
    enterFull()
    setShow({ pieces: sequence, index, start, initialPartId })
  }
  function readResource(r: Resource, start = lastPage(r, recent)) {
    close()
    say('')
    enterFull()
    setShow({ pieces: [asScore(r)], index: 0, start, resource: true })
  }
  async function store(item: RecordItem, del = false) {
    if (!admin) throw new Error('Only the library owner can save changes.')
    // Editors retain the snapshot they opened with, even if a newer save arrives.
    const base =
      panel.type === 'piece' || panel.type === 'recordings'
        ? panel.p
        : panel.type === 'resource'
          ? panel.original
          : panel.type === 'set'
            ? panel.s
            : data.find((v) => v.id === item.id)
    try {
      const saved = await submitRecord(item, del, base)
      setData((prev) => [...prev.filter((v) => v.id !== item.id), ...(del ? [] : [saved])])
      return saved
    } catch (error) {
      if (error instanceof RecordConflict && error.current.id === item.id) {
        // Leave drafts in place. Reopening the piece will show the newer saved version.
        setData((prev) => [...prev.filter((v) => v.id !== item.id), error.current])
      }
      throw error
    }
  }
  async function run(job: () => Promise<unknown>) {
    if (busy || running.current) return
    running.current = true
    setBusy(true)
    setErr('')
    try {
      await job()
    } catch (e) {
      panel.type === 'none' ? toast(errorText(e)) : setErr(errorText(e))
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  function favorite(p: Piece) {
    run(async () => {
      await store({ ...p, favorite: !p.favorite })
      if (tab === 'Favorites') toast('Removed from favorites')
    })
  }
  function add() {
    if (!admin) return
    if (inResources) pop({ type: 'resource' })
    else if (tab === 'Setlists' && pieces.length) pop({ type: 'set' })
    else pop({ type: 'piece' })
  }
  function contents(s: Setlist) {
    return s.items.map((id) => pieces.find((p) => p.id === id)).filter((p): p is Piece => !!p)
  }
  // Options can open while a favorite is saving. Always act on the latest saved piece.
  const details = panel.type === 'details' ? pieces.find((p) => p.id === panel.id) : undefined
  const detailPart =
    details && panel.type === 'details' ? partFor(details, panel.partId) : undefined
  const last = details && detailPart ? recent[partBookmark(details, detailPart)]?.page || 0 : 0
  const multiple = !!details?.additionalParts?.length
  useEffect(() => {
    if (!show && !details) stopAudio(media)
  }, [show, details])
  const none = !inResources && (tab === 'Setlists' ? !lists.length : !results.length)
  const deleteItem = panel.type === 'delete' ? panel.item : undefined
  const filterOptions = [
    ['', 'All bands'],
    ...bands.map((b) => [b, b]),
    ...(pieces.some((p) => !p.bands.length) ? [['__none', 'No band']] : []),
  ]
  const views = (
    <div className="switch views">
      <button
        title="Grid view"
        aria-label="Grid view"
        aria-pressed={grid}
        onClick={() => layout(true)}
      >
        <LayoutGrid size={19} />
      </button>
      <button
        title="List view"
        aria-label="List view"
        aria-pressed={!grid}
        onClick={() => layout(false)}
      >
        <List size={21} />
      </button>
    </div>
  )
  return (
    <>
      <audio ref={media} preload="none" hidden />
      <div inert={!!show} className={admin ? 'library' : 'library read-only'}>
        <header className="top">
          <div className="wrap">
            <button className="brand" onClick={() => navigate('Library')} aria-label="Valve home">
              <img alt="" src="/favicon.svg" />
              Valve
            </button>
            <nav aria-label="Music">
              {pages
                .filter((t) => admin || t !== 'Favorites')
                .map((t) => (
                  <button
                    key={t}
                    aria-current={tab === t ? 'page' : undefined}
                    onClick={() => navigate(t)}
                  >
                    {t}
                  </button>
                ))}
            </nav>
            <div className="utilities">
              <button
                className="icon-btn"
                title="Metronome"
                aria-label="Metronome"
                onClick={() => pop({ type: 'metro' })}
              >
                <Metro />
              </button>
              <button
                className="icon-btn help"
                aria-label="Reader help"
                title="Reader help"
                onClick={() => pop({ type: 'help' })}
              >
                <CircleHelp />
              </button>
              <button
                className={admin || user.email ? 'profile' : 'secondary sign-in'}
                title={accountLabel}
                aria-label={accountLabel}
                onClick={() => pop({ type: 'account' })}
              >
                {admin ? <UsersRound /> : user.email ? <UserRound /> : 'Sign in'}
              </button>
            </div>
          </div>
        </header>
        <main className="wrap">
          <div className="title-row">
            <h1>{tab === 'Library' ? 'Music library' : tab}</h1>
            {admin && (
              <button className="primary add-piece" onClick={add}>
                <Plus size={21} />
                {inResources
                  ? 'Add resource'
                  : tab === 'Setlists' && pieces.length
                    ? 'New setlist'
                    : 'Add piece'}
              </button>
            )}
          </div>
          {inResources && (
            <ResourceShelf
              admin={admin}
              resources={resources}
              recent={recent}
              search={search}
              changeSearch={setSearch}
              searchRef={searchRef}
              category={category}
              changeCategory={setCategory}
              reset={reset}
              grid={grid}
              views={views}
              busy={busy}
              add={add}
              open={readResource}
              details={(r) => pop({ type: 'resource-details', id: r.id })}
              pin={(r) =>
                run(async () => {
                  await store({ ...r, favorite: !r.favorite })
                  toast(r.favorite ? 'Resource unpinned' : 'Pinned to the top of Resources')
                })
              }
            />
          )}
          {!inResources && tab !== 'Setlists' && (
            <>
              <div className="toolbar">
                <div className="search" ref={filterBox}>
                  <Search size={21} />
                  <input
                    type="search"
                    ref={searchRef}
                    value={search}
                    aria-label="Search music"
                    placeholder={
                      field === 'All'
                        ? 'Search by piece or composer'
                        : field === 'Title'
                          ? 'Search by piece title'
                          : 'Search by composer'
                    }
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {search && (
                    <button
                      className="icon-btn"
                      aria-label="Clear search"
                      onClick={() => {
                        setSearch('')
                        searchRef.current?.focus()
                      }}
                    >
                      <X size={17} />
                    </button>
                  )}
                  <button
                    className="search-options icon-btn"
                    title="Search options"
                    aria-label="Search options"
                    aria-expanded={filters}
                    data-active={field !== 'All' || !!composer || !!selectedPart}
                    onClick={() => setFilters((s) => !s)}
                  >
                    <SlidersHorizontal size={18} />
                  </button>
                  {filters && (
                    <div className="filter-menu">
                      <strong>Search in</strong>
                      <div className="switch">
                        {['All', 'Title', 'Composer'].map((x) => (
                          <button key={x} aria-pressed={field === x} onClick={() => setField(x)}>
                            {x}
                          </button>
                        ))}
                      </div>
                      <strong>Composer</strong>
                      <Select
                        value={composer}
                        options={[['', 'All composers'], ...composers.map((c) => [c, c])]}
                        label="Filter by composer"
                        change={setComposer}
                      />
                      <strong>Instrument part</strong>
                      <Select
                        label="Filter by instrument part"
                        value={selectedPart ? part : ''}
                        options={[['', 'All parts'], ...parts.choices]}
                        change={(v) => {
                          setPart(v)
                          if (!v) setOnlyMine(false)
                        }}
                      />
                      {admin && selectedPart && pieces.some((p) => p.additionalParts?.length) && (
                        <label className="only-mine">
                          <input
                            type="checkbox"
                            checked={onlyMine}
                            onChange={(e) => setOnlyMine(e.target.checked)}
                          />
                          Only when it’s my part
                        </label>
                      )}
                      <div className="row-end">
                        <button
                          className="plain"
                          onClick={() => {
                            setComposer('')
                            setPart('')
                            setOnlyMine(false)
                            setField('All')
                          }}
                        >
                          Reset
                        </button>
                        <button
                          className="primary"
                          onClick={() => {
                            setFilters(false)
                            searchRef.current?.focus()
                          }}
                        >
                          Done
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <Select
                  label="Filter by band"
                  icon={<Users size={19} />}
                  value={band}
                  change={setBand}
                  options={filterOptions}
                />
                <Select
                  label="Sort music"
                  icon={
                    oldestFirst || sort === 'part' ? (
                      <ArrowUpNarrowWide size={19} />
                    ) : (
                      <ArrowDownWideNarrow size={19} />
                    )
                  }
                  compact={
                    dateField === 'received' ? 'Received' : sort === 'part' ? 'Part' : dateHeading
                  }
                  value={sort}
                  change={(v) => {
                    setSort(v)
                    try {
                      localStorage.setItem(sortKey, v)
                    } catch {}
                  }}
                  options={sortChoices}
                />
                {views}
              </div>
              {filtered && (
                <div className="result-bar">
                  <span role="status">
                    {plural(results.length, 'piece')}
                    {composer ? ' by ' + composer : ''}
                    {selectedPart && ' · ' + selectedPart}
                    {admin && selectedPart && onlyMine && ' · My part'}
                  </span>
                  <button onClick={reset}>
                    Clear filters <X size={15} />
                  </button>
                </div>
              )}
              {results.length > 0 && (
                <div
                  className={(grid ? 'gallery' : 'rows') + (detailHeading ? ' with-detail' : '')}
                >
                  {!grid && (
                    <div className="columns">
                      <span>Piece</span>
                      <span>Composer</span>
                      <span>Band</span>
                      <span>Pages</span>
                      {detailHeading && <span>{detailHeading}</span>}
                    </div>
                  )}
                  {results.map(({ p, score }) => (
                    <article className="entry" key={p.id}>
                      <button
                        className="play"
                        aria-label={
                          'Open ' +
                          p.title +
                          (p.recordings?.length
                            ? ', ' + plural(p.recordings.length, 'recording')
                            : '')
                        }
                        aria-haspopup="dialog"
                        title={['Open ' + p.title, score.part].filter(Boolean).join(' · ')}
                        onClick={() => pop({ type: 'details', id: p.id, partId: score.id })}
                      >
                        <span className="cover">
                          <Cover piece={p} />
                          {!!p.recordings?.length && (
                            <span
                              className="cover-audio"
                              title={plural(p.recordings.length, 'recording')}
                            >
                              <Headphones size={16} />
                              {p.recordings.length}
                            </span>
                          )}
                          <span className="perform-hint">
                            <Info size={16} />
                            Details
                          </span>
                        </span>
                        <strong>{p.title}</strong>
                        <span className="byline">{p.composer || 'Unknown composer'}</span>
                      </button>
                      <button
                        className="more icon-btn"
                        aria-label={'Options for ' + p.title}
                        title="Piece details and options"
                        onClick={() => pop({ type: 'details', id: p.id, partId: score.id })}
                      >
                        <Ellipsis size={22} />
                      </button>
                      {admin && (
                        <button
                          className="star icon-btn"
                          aria-pressed={p.favorite}
                          title={p.favorite ? 'Remove from favorites' : 'Add to favorites'}
                          aria-label={'Favorite ' + p.title}
                          disabled={busy}
                          onClick={() => favorite(p)}
                        >
                          <Star size={18} fill={p.favorite ? 'currentColor' : 'none'} />
                        </button>
                      )}
                      <div className="meta">
                        {!p.bands.length ? (
                          <span>No band</span>
                        ) : (
                          <button
                            className="band"
                            title={p.bands.join(', ')}
                            onClick={() => setBand(band === p.bands[0] ? '' : p.bands[0])}
                          >
                            <i style={{ background: color(p.bands[0]) }} />
                            <span>{p.bands[0]}</span>
                            {p.bands.length > 1 && <em>+{p.bands.length - 1}</em>}
                          </button>
                        )}
                        <span className="count">
                          <Files size={15} />
                          {grid ? plural(score.pages.length, 'page') : score.pages.length}
                        </span>
                      </div>
                      <div className="catalog-extra">
                        {!!p.additionalParts?.length && (
                          <OpenPart
                            admin={admin}
                            piece={p}
                            score={score}
                            open={(id) => pop({ type: 'details', id: p.id, partId: id })}
                          />
                        )}
                        {!p.additionalParts?.length &&
                          !dateField &&
                          (sort === 'part' || (!grid && showPartColumn)) && (
                            <div className="catalog-detail catalog-part">
                              <span>
                                <Music2 size={15} />
                              </span>
                              {score.part.trim() ? <b>{score.part}</b> : <em>No part</em>}
                            </div>
                          )}
                        {dateField && (
                          <div className="catalog-detail">
                            {p[dateField] && (
                              <span>
                                {dateField === 'received' ? (
                                  <CalendarDays size={15} />
                                ) : (
                                  <CalendarCheck size={15} />
                                )}
                                {dateField === 'received' ? 'Received' : 'Last played'}
                              </span>
                            )}
                            {p[dateField] ? (
                              <time dateTime={p[dateField]}>{dateLabel(p[dateField])}</time>
                            ) : (
                              <em>No date set</em>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
          {tab === 'Setlists' &&
            lists.map((s) => {
              const seq = contents(s)
              return (
                <section className="set" key={s.id}>
                  <div className="set-heading">
                    <h2>{s.title}</h2>
                    {admin && (
                      <>
                        <button
                          className="icon-btn"
                          title="Edit setlist"
                          aria-label="Edit setlist"
                          onClick={() => pop({ type: 'set', s })}
                        >
                          <Pencil size={19} />
                        </button>
                        <button
                          className="icon-btn"
                          title="Delete setlist"
                          aria-label="Delete setlist"
                          onClick={() => pop({ type: 'delete', item: s })}
                        >
                          <Trash2 size={19} />
                        </button>
                      </>
                    )}
                    <button
                      className="secondary"
                      disabled={!seq.length}
                      onClick={() => perform(seq)}
                    >
                      <Maximize size={17} />
                      Perform
                    </button>
                  </div>
                  {seq.map((p, i) => (
                    <button key={p.id} className="set-edit add" onClick={() => perform(seq, i)}>
                      <span>{i + 1}</span>
                      <Cover piece={p} />
                      <strong>
                        {p.title}
                        <small>
                          {[p.composer, assignedPart(p).part].filter(Boolean).join(' · ')}
                        </small>
                      </strong>
                      <span>{plural(assignedPart(p).pages.length, 'page')}</span>
                      <ChevronRight />
                    </button>
                  ))}
                  {!seq.length && (
                    <p>{admin ? 'Edit the setlist to add music.' : 'This setlist is empty.'}</p>
                  )}
                </section>
              )
            })}
          {none && !admin && !filtered && (
            <section className="empty">
              {tab === 'Setlists' ? <ListMusic /> : <FileMusic />}
              <h2>{tab === 'Setlists' ? 'No setlists yet' : 'No pieces yet'}</h2>
              <p>
                {tab === 'Setlists'
                  ? 'Shared setlists will appear here.'
                  : 'Shared pieces will appear here.'}
              </p>
            </section>
          )}
          {none && (admin || filtered) && (
            <section className="empty">
              {tab === 'Setlists' ? (
                <ListMusic />
              ) : filtered ? (
                <Search />
              ) : tab === 'Favorites' ? (
                <Star />
              ) : (
                <FileMusic />
              )}
              <h2>
                {tab === 'Setlists'
                  ? 'Plan your next performance'
                  : filtered
                    ? 'No matching pieces'
                    : tab === 'Favorites'
                      ? 'No favorites yet'
                      : 'Add your first piece'}
              </h2>
              <p>
                {tab === 'Setlists'
                  ? 'Put your music in concert order and play through the set without returning to the library.'
                  : filtered
                    ? 'Try another title, composer, part or band.'
                    : tab === 'Favorites'
                      ? 'Star a piece in your library to keep it here.'
                      : 'Combine PDFs and photos into a single trumpet part.'}
              </p>
              <button
                className="secondary"
                onClick={() =>
                  tab === 'Setlists'
                    ? add()
                    : filtered
                      ? reset()
                      : tab === 'Favorites'
                        ? navigate('Library')
                        : add()
                }
              >
                {tab === 'Setlists'
                  ? pieces.length
                    ? 'Create setlist'
                    : 'Add music'
                  : filtered
                    ? 'Clear filters'
                    : tab === 'Favorites'
                      ? 'Browse library'
                      : 'Choose files'}
              </button>
            </section>
          )}
          {!!practice.length && tab === 'Library' && !filtered && (
            <footer>
              <span>
                Includes {plural(practice.length, 'practice arrangement')} with example bands.
              </span>
              {admin && <button onClick={() => pop({ type: 'clear' })}>Remove examples</button>}
            </footer>
          )}
        </main>
      </div>
      {admin && panel.type === 'recordings' && (
        <RecordingManager
          piece={panel.p}
          files={panel.files}
          save={async (next) => {
            await store(next)
            pop({ type: 'details', id: panel.p.id, partId: panel.partId })
          }}
          close={() => pop({ type: 'details', id: panel.p.id, partId: panel.partId })}
        />
      )}
      {admin && panel.type === 'piece' && (
        <Editor
          original={panel.p}
          initialPartId={panel.partId}
          save={async (p) => {
            await store(p)
            navigate('Library')
            close()
            toast(panel.p ? 'Changes saved' : 'Piece added to your library')
          }}
          close={close}
          bands={bands}
          composers={composers}
          parts={parts.names}
          nextCover={pieces.length % 16}
        />
      )}
      {admin && panel.type === 'resource' && (
        <Editor
          resource
          original={panel.original && asScore(panel.original)}
          bands={[]}
          composers={Array.from(new Set(resources.map((r) => r.author).filter(Boolean))).sort(
            compareStrings,
          )}
          parts={categories(resources, true)}
          nextCover={(resources.length + 2) % 16}
          close={close}
          save={async (draft) => {
            await store(asResource(draft))
            navigate('Resources')
            close()
            toast(panel.original ? 'Changes saved' : 'Resource added')
          }}
        />
      )}
      {admin && panel.type === 'set' && (
        <SetEditor
          original={panel.s}
          include={panel.p}
          pieces={pieces}
          close={close}
          save={async (s) => {
            await store(s)
            navigate('Setlists')
            close()
            toast('Setlist saved')
          }}
        />
      )}
      {panel.type === 'metro' && (
        <Modal title="Metronome" close={close}>
          <Metronome />
        </Modal>
      )}
      {panel.type === 'help' && (
        <Modal title="Playing from a stand" close={close}>
          <div className="prose">
            <h3>Open a piece</h3>
            <p>
              Tap the cover or title, choose a part, then tap Perform. Tap the center of the score
              to show or hide the controls.
            </p>
            <h3>Play along</h3>
            <p>
              {admin &&
                'Use Add audio or Manage audio in piece details. Recordings are private until you share them. '}
              Tap a recording to play it. Adjust the speed or loop it, then tap Perform to keep
              listening. On the stand, tap the headphones to control playback.
            </p>
            <h3>Choose your part</h3>
            <p>
              {admin &&
                'The first part you add becomes My part. Use Edit piece and parts to add another score or change your assignment. '}
              Tap a part name in the library or on the stand to switch scores.
              {admin && ' Setlists start with My part.'}
            </p>
            <h3>Turn a page</h3>
            <p>
              Tap the right or left edge, swipe sideways, or use the arrow keys. Pedals that send
              arrow keys, Page Up or Page Down work too.
            </p>
            <h3>Two pages</h3>
            <p>
              Turn your tablet sideways. Choose Two pages to keep the right page in sight as it
              slides to the left.
            </p>
            <h3>Scroll</h3>
            <p>
              Drag to move through the part, or start auto-scroll and adjust the speed. Touch the
              music to pause.
            </p>
            <h3>Find your place</h3>
            <p>
              Tap the page count to jump. Use a piece’s options to resume your last page on this
              device. In a setlist, turning past the end opens the next piece.
            </p>
            <h3>Practice with resources</h3>
            <p>
              {admin &&
                'Add a book, scale sheet or exercise in Resources. Choose a category or type your own. '}
              Tap a resource cover to resume on this device. Open its options to start from page 1.
            </p>
            <h3>Before a performance</h3>
            <p>
              Open the music while connected. The reader asks supported devices to stay awake.
              {admin && ' For a backup, use Download PDF in the piece options.'}
            </p>
          </div>
        </Modal>
      )}
      {panel.type === 'account' && (
        <Account
          user={user}
          retry={retry}
          close={close}
          help={() => pop({ type: 'help' })}
          metronome={() => pop({ type: 'metro' })}
          clearSamples={admin && practice.length ? () => pop({ type: 'clear' }) : undefined}
        />
      )}
      {resource && (
        <Modal title="Resource details" close={close} busy={busy}>
          <div className="identity piece-summary">
            <Cover piece={asScore(resource)} />
            <div>
              <h3>{resource.title}</h3>
              {resource.author && <p>{resource.author}</p>}
              <small>
                {resource.category} · {plural(resource.pages.length, 'page')}
              </small>
            </div>
          </div>
          {admin && resource.notes && <p className="notes">{resource.notes}</p>}
          <button className="primary full" disabled={busy} onClick={() => readResource(resource)}>
            <BookOpen size={19} />
            {resumeAt ? 'Resume on page ' + (resumeAt + 1) : 'Open resource'}
          </button>
          <div className="action-list">
            {resumeAt > 0 && (
              <button disabled={busy} onClick={() => readResource(resource, 0)}>
                <BookOpen /> Start from page 1
              </button>
            )}
            {admin && (
              <>
                <button
                  disabled={busy}
                  onClick={() => pop({ type: 'resource', original: resource })}
                >
                  <Pencil />
                  Edit resource
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await downloadPDF(resource.title, resource.pages.map(imageURL))
                      close()
                    })
                  }
                >
                  <Download />
                  {busy ? 'Working…' : 'Download PDF'}
                </button>
                <button
                  className="red"
                  disabled={busy}
                  onClick={() => pop({ type: 'delete', item: resource })}
                >
                  <Trash2 />
                  Delete resource
                </button>
              </>
            )}
          </div>
          {err && <p role="alert">{err}</p>}
        </Modal>
      )}
      {details && detailPart && (
        <Modal title="Piece details" close={close} busy={busy}>
          <div className="identity piece-summary">
            <Cover piece={details} />
            <div>
              <h3>{details.title}</h3>
              <p>{details.composer}</p>
              <small>
                {multiple
                  ? plural(partsOf(details).length, 'part') +
                    (admin ? ' · My part is ' + assignedPart(details).part : '')
                  : [detailPart.part, plural(detailPart.pages.length, 'page')]
                      .filter(Boolean)
                      .join(' · ')}
              </small>
            </div>
          </div>
          {!!details.bands.length && <p className="caption">{details.bands.join(' · ')}</p>}
          {multiple && (
            <div className="detail-parts" inert={busy}>
              <Select
                label="Selected instrument part"
                icon={<Music2 size={18} />}
                value={detailPart.id}
                options={partsOf(details).map((s) => [
                  s.id,
                  s.part +
                    ' · ' +
                    plural(s.pages.length, 'page') +
                    (admin && s.id === assignedPart(details).id ? ' · My part' : ''),
                ])}
                change={(partId) => pop({ type: 'details', id: details.id, partId })}
              />
              {admin && detailPart.id !== assignedPart(details).id && (
                <button
                  className="plain"
                  disabled={busy}
                  onClick={() => run(() => store({ ...details, assignedPartId: detailPart.id }))}
                >
                  <Check size={16} /> Set as my part
                </button>
              )}
            </div>
          )}
          <div className="performance-actions">
            <button
              className="primary full"
              disabled={busy}
              onClick={() => perform([details], 0, 0, detailPart.id)}
            >
              <Maximize size={19} />
              <span className="perform-part">Perform{multiple && ' ' + detailPart.part}</span>
            </button>
            {last > 0 && last < detailPart.pages.length && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() => perform([details], 0, last, detailPart.id)}
              >
                <BookOpen size={17} /> Resume p. {last + 1}
              </button>
            )}
          </div>
          {admin && (
            <dl className="piece-dates">
              <div>
                <dt>Date received</dt>
                <dd>{dateLabel(details.received)}</dd>
              </div>
              <div>
                <dt>Last played</dt>
                <dd>{dateLabel(details.lastPlayed)}</dd>
              </div>
            </dl>
          )}
          {admin && details.notes && (
            <section className="piece-notes">
              <h3>Notes</h3>
              <p className="notes">{details.notes}</p>
            </section>
          )}
          {(admin || !!details.recordings?.length) && (
            <RecordingPlayer
              media={media}
              admin={admin}
              tracks={details.recordings ?? []}
              busy={busy}
              manage={
                admin
                  ? (files) => pop({ type: 'recordings', p: details, partId: detailPart.id, files })
                  : undefined
              }
            />
          )}
          {sample(details.id) && <p className="caption">Practice arrangement · Example library</p>}
          {admin && (
            <>
              <div className="piece-maintenance">
                <button
                  className="plain"
                  disabled={busy || details.lastPlayed === today()}
                  onClick={() => run(() => store({ ...details, lastPlayed: today() }))}
                >
                  {details.lastPlayed === today() ? (
                    <Check size={17} />
                  ) : (
                    <CalendarCheck size={17} />
                  )}
                  {details.lastPlayed === today() ? 'Played today' : 'Mark played today'}
                </button>
                <button
                  className="plain"
                  disabled={busy}
                  onClick={() => pop({ type: 'piece', p: details, partId: detailPart.id })}
                >
                  <Pencil size={17} />
                  Edit piece and parts
                </button>
              </div>
              <details className="piece-options">
                <summary>
                  More options <ChevronDown size={17} />
                </summary>
                <div className="action-list">
                  <button disabled={busy} onClick={() => pop({ type: 'add', p: details })}>
                    <ListMusic />
                    Add to setlist
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const title = multiple
                          ? details.title + ' - ' + detailPart.part
                          : details.title
                        await downloadPDF(title, detailPart.pages.map(imageURL))
                        close()
                      })
                    }
                  >
                    <Download />
                    {busy
                      ? 'Working…'
                      : multiple
                        ? 'Download selected part as PDF'
                        : 'Download PDF'}
                  </button>
                  <button
                    className="red"
                    disabled={busy}
                    onClick={() => pop({ type: 'delete', item: details })}
                  >
                    <Trash2 />
                    Delete piece
                  </button>
                </div>
              </details>
            </>
          )}
          {err && <p role="alert">{err}</p>}
        </Modal>
      )}
      {admin && panel.type === 'add' && (
        <Modal title="Add to setlist" close={close} busy={busy}>
          <div className="action-list">
            <button disabled={busy} onClick={() => pop({ type: 'set', p: panel.p })}>
              <Plus />
              New setlist
            </button>
            {lists.map((s) => (
              <button
                disabled={busy || s.items.includes(panel.p.id)}
                key={s.id}
                onClick={() =>
                  run(async () => {
                    await store({ ...s, items: [...s.items, panel.p.id] })
                    close()
                    toast('Added to ' + s.title)
                  })
                }
              >
                {s.items.includes(panel.p.id) ? <Check /> : <ListMusic />}
                {s.title}
              </button>
            ))}
          </div>
          {err && <p role="alert">{err}</p>}
        </Modal>
      )}
      {admin && (deleteItem || panel.type === 'clear') && (
        <Modal
          title={
            deleteItem
              ? deleteItem.kind === 'set'
                ? 'Delete setlist?'
                : deleteItem.kind === 'resource'
                  ? 'Delete resource?'
                  : 'Delete piece?'
              : 'Remove examples?'
          }
          close={close}
          busy={busy}
        >
          <p className="confirm">
            {deleteItem
              ? deleteItem.kind === 'set'
                ? 'Delete “' + deleteItem.title + '”? All of its pieces will stay in the library.'
                : deleteItem.kind === 'resource'
                  ? 'Delete “' +
                    deleteItem.title +
                    '” and all its pages from Resources? This can’t be undone.'
                  : '“' +
                    deleteItem.title +
                    '” and all its parts, pages and recordings will be removed from your library and setlists. This can’t be undone.'
              : 'Remove all ' +
                practice.length +
                ' practice arrangements, including any changes you made to them? Pieces you created will stay in your library.'}
          </p>
          {err && <p role="alert">{err}</p>}
          <div className="row-end">
            <button className="secondary" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  for (const item of deleteItem ? [deleteItem] : practice) await store(item, true)
                  reset()
                  close()
                  toast(deleteItem ? 'Deleted' : 'Examples removed')
                })
              }
            >
              {busy ? 'Removing…' : deleteItem ? 'Delete' : 'Remove examples'}
            </button>
          </div>
        </Modal>
      )}
      {show && (
        <Stand
          admin={admin}
          show={show}
          resource={show.resource}
          initialPartId={show.initialPartId}
          media={media}
          close={(pieceId, partId) => {
            media.current?.pause()
            if (show.initialPartId && !show.resource) pop({ type: 'details', id: pieceId, partId })
            setShow(null)
          }}
          remember={remember}
        />
      )}
      {message && (
        <output className="toast" onClick={() => say('')}>
          {message}
        </output>
      )}
    </>
  )
}
