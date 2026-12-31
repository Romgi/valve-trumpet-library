'use client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Maximize,
  Minimize,
  Minus,
  Plus,
  Play,
  Pause,
  X,
  ArrowDownToLine,
  MousePointerClick,
  SkipBack,
  SkipForward,
  RefreshCw,
} from 'lucide-react'
import RecordingPlayer, { stopAudio, type AudioRef } from './RecordingPlayer'
import { assignedPart, imageURL, partBookmark, partFor, partsOf, type Piece } from './music'

export function enterFull() {
  if (document.fullscreenEnabled && !document.fullscreenElement)
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {})
}
function Sheet({
  src,
  n,
  onReady,
}: {
  src: string
  n: number
  onReady?: (image: HTMLImageElement) => void
}) {
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  return error ? (
    <button
      className="reload-page"
      onClick={(e) => {
        e.stopPropagation()
        setError(false)
        setRetry((i) => i + 1)
      }}
    >
      <RefreshCw />
      Retry page {n}
    </button>
  ) : (
    <img
      key={retry}
      alt={'Page ' + n}
      src={imageURL(src)}
      draggable={false}
      onLoad={onReady && ((e) => onReady(e.currentTarget))}
      onError={() => setError(true)}
    />
  )
}
function pref(name: string, value?: string) {
  try {
    const key = 'valve-' + name
    if (value !== undefined) localStorage.setItem(key, value)
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
type Show = { pieces: Piece[]; index: number; start: number }

export default function Stand({
  admin,
  show,
  resource = false,
  initialPartId,
  media,
  close,
  remember,
}: {
  admin: boolean
  show: Show
  resource?: boolean
  initialPartId?: string
  media: AudioRef
  close: (pieceId: string, partId: string) => void
  remember: (id: string, n: number, bookmark: string) => void
}) {
  const [index, setIndex] = useState(show.index)
  const piece = show.pieces[index]
  // A change at the stand is temporary, including when moving back through a setlist.
  const [selections, setSelections] = useState(() => {
    const map = new Map<string, string>()
    if (initialPartId) map.set(show.pieces[show.index].id, initialPartId)
    return map
  })
  const parts = partsOf(piece)
  const assignedId = admin ? assignedPart(piece).id : undefined
  const activePart = partFor(piece, selections.get(piece.id))
  const bookmark = partBookmark(piece, activePart)
  const pages = activePart.pages
  const total = pages.length
  const [page, setPage] = useState(show.start)
  const [scroll, setScroll] = useState(() => pref('scroll') === 'yes')
  const [spread, setSpread] = useState(() => pref('spread') === 'yes')
  const [auto, setAuto] = useState(false)
  const [speed, setSpeed] = useState(() => Number(pref('speed')) || 4)
  const [zoom, setZoom] = useState(100)
  const [bars, setBars] = useState(true)
  const [listening, setListening] = useState(false)
  const [full, setFull] = useState(!!document.fullscreenElement)
  const [animate, setAnimate] = useState(false)
  const [hint, setHint] = useState(() => !pref('reader-tip'))
  const [end, setEnd] = useState('')
  const [tick, setTick] = useState(0)
  const stage = useRef<HTMLDivElement>(null)
  const reader = useRef<HTMLDivElement>(null)
  const press = useRef<{ x: number; y: number } | null>(null)
  const endTimer = useRef<number>(0)
  const two = spread && total > 1
  const visible = two ? 2 : 1
  const max = scroll ? total - 1 : total - visible
  const p = Math.min(max, Math.max(0, page))
  const from = scroll ? Math.floor(p / visible) * visible : p
  const playingSet = show.pieces.length > 1
  function reveal() {
    setBars(true)
    setTick((t) => t + 1)
  }
  function notify(label: string) {
    setEnd(label)
    clearTimeout(endTimer.current)
    endTimer.current = window.setTimeout(() => setEnd(''), 1400)
  }
  function exit() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    close(piece.id, activePart.id)
  }
  function jump(n: number, slide = false) {
    const next = Math.min(max, Math.max(n, 0))
    setAnimate(slide)
    setPage(next)
    const frame = stage.current
    if (!frame) return
    if (scroll) {
      const tile = frame.querySelector<HTMLElement>('[data-page="' + next + '"]')
      if (tile) frame.scrollTop = tile.offsetTop
    } else frame.scrollTop = 0
  }
  function resetScore() {
    setAnimate(false)
    setPage(0)
    setAuto(false)
    setZoom(100)
    setHint(false)
    setEnd('')
    press.current = null
  }
  function choose(i: number) {
    if (i < 0 || i >= show.pieces.length) return
    stopAudio(media)
    setListening(false)
    resetScore()
    setIndex(i)
    setBars(false)
  }
  function choosePart(id: string) {
    if (id === activePart.id) return
    resetScore()
    setSelections((current) => new Map(current).set(piece.id, id))
    reader.current?.focus({ preventScroll: true })
    reveal()
  }
  function flip(dir: number) {
    setHint(false)
    if (scroll) {
      const area = stage.current!
      const atEdge =
        dir > 0 ? area.scrollTop + area.clientHeight >= area.scrollHeight - 1 : area.scrollTop < 1
      if (!atEdge) {
        area.scrollBy({
          top: dir * area.clientHeight * 0.84,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        })
        return
      }
    } else if (dir + p >= 0 && dir + p <= max) {
      jump(p + dir, true)
      setBars(false)
      return
    }
    if (playingSet && show.pieces[index + dir]) {
      choose(index + dir)
      return
    }
    notify(dir > 0 ? (resource ? 'Last page' : 'End of piece') : 'First page')
    reveal()
  }
  useLayoutEffect(() => {
    reader.current?.focus()
    pref('reader-tip', 'seen')
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    let active = true,
      lock: WakeLockSentinel | undefined
    async function wake() {
      if (document.visibilityState !== 'visible' || !navigator.wakeLock) return
      try {
        const next = await navigator.wakeLock.request('screen')
        if (active) lock = next
        else await next.release()
      } catch {
        /* The device decides whether a wake lock is available. */
      }
    }
    wake()
    const change = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', change)
    document.addEventListener('visibilitychange', wake)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      document.removeEventListener('visibilitychange', wake)
      active = false
      lock?.release().catch(() => {})
      clearTimeout(endTimer.current)
      document.body.style.overflow = overflow
    }
  }, [])
  useEffect(() => {
    remember(piece.id, p, bookmark)
  }, [piece.id, p, bookmark])
  useEffect(() => {
    if (!bars || listening) return
    const timer = window.setTimeout(
      () => {
        if (
          !reader.current?.querySelector('button:focus-visible,input:focus-visible,select:focus')
        ) {
          setBars(false)
          setHint(false)
        }
      },
      hint ? 4500 : 2800,
    )
    return () => clearTimeout(timer)
  }, [bars, tick, hint, listening])
  useLayoutEffect(() => {
    setAnimate(false)
    pref('scroll', scroll ? 'yes' : 'no')
    pref('spread', spread ? 'yes' : 'no')
    const frame = stage.current!
    setPage(from)
    frame.scrollLeft = (frame.scrollWidth - frame.clientWidth) / 2
    const tile = scroll && frame.querySelector<HTMLElement>('[data-page="' + from + '"]')
    frame.scrollTop = tile ? tile.offsetTop : 0
  }, [scroll, two, zoom, bookmark])
  useEffect(() => {
    pref('speed', String(speed))
    if (!auto || !scroll) return
    const frame = stage.current!
    let last = 0,
      buffer = 0,
      id = 0
    function run(now: number) {
      if (last) {
        buffer += Math.min(80, now - last) * speed * speed * 0.0013
        if (buffer >= 1) {
          frame.scrollTop += Math.floor(buffer)
          buffer %= 1
          if (frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 1) {
            setAuto(false)
            reveal()
            return
          }
        }
      }
      last = now
      id = requestAnimationFrame(run)
    }
    id = requestAnimationFrame(run)
    return () => cancelAnimationFrame(id)
  }, [auto, speed, scroll])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        if (listening) {
          setListening(false)
          reveal()
          return
        }
        exit()
        return
      }
      if (e.key === 'Tab' && !bars) {
        reveal()
        return
      }
      if (
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLInputElement ||
        (e.target instanceof HTMLButtonElement && ['Enter', ' '].includes(e.key))
      )
        return
      const key = e.key
      if (
        listening &&
        [
          'ArrowRight',
          'PageDown',
          'ArrowDown',
          ' ',
          'ArrowLeft',
          'PageUp',
          'ArrowUp',
          'Backspace',
          'Enter',
        ].includes(key)
      )
        setListening(false)
      if (['ArrowRight', 'PageDown', 'ArrowDown', ' '].includes(key)) flip(1)
      else if (['ArrowLeft', 'PageUp', 'ArrowUp', 'Backspace'].includes(key)) flip(-1)
      else if (key === 'Home') jump(0)
      else if (key === 'End') jump(max)
      else if (key === 'Enter') bars ? setBars(false) : reveal()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  // Mount only nearby scans. Private sheet responses cannot be cached for later turns.
  // Keep a full-height slot for every page. As each scan loads, preserve the
  // reader's position relative to the active row, even in mixed-size books.
  function fitScan(image: HTMLImageElement) {
    const frame = stage.current
    const tile = image.parentElement
    if (!frame || !tile || !image.naturalHeight) return
    const anchor = frame.querySelector<HTMLElement>('[data-page="' + from + '"]')
    const before = anchor?.offsetTop
    const top = frame.scrollTop
    tile.style.aspectRatio = image.naturalWidth + ' / ' + image.naturalHeight
    if (anchor && before !== undefined && anchor.offsetTop !== before)
      frame.scrollTop = top + anchor.offsetTop - before
  }
  function measure() {
    if (!scroll) return
    const frame = stage.current!
    const tiles = frame.firstElementChild?.children
    if (!tiles?.length) return
    // On a portrait tablet the last spread can be shorter than the viewport.
    const atEnd =
      frame.scrollTop > 0 && frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 1
    const line = atEnd
      ? frame.scrollHeight
      : frame.scrollTop + Math.min(frame.clientHeight * 0.36, frame.clientWidth / visible / 2)
    let low = 0,
      high = Math.ceil(tiles.length / visible)
    while (low + 1 < high) {
      const row = Math.floor((low + high) / 2)
      if ((tiles[row * visible] as HTMLElement).offsetTop <= line) low = row
      else high = row
    }
    setPage(low * visible)
  }
  return (
    <div
      className="reader"
      ref={reader}
      role="dialog"
      aria-label={resource ? 'Resource reader' : 'Performance view'}
      aria-modal="true"
      tabIndex={-1}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' && e.clientY < 24) reveal()
      }}
    >
      <div
        className={
          'stage ' +
          (scroll ? 'continuous' : 'turning') +
          (two ? ' spread' : '') +
          (zoom > 100 ? ' zoomed' : '')
        }
        ref={stage}
        onScroll={measure}
        onWheel={() => setAuto(false)}
        onPointerDown={(e) => {
          if (listening) {
            setListening(false)
            setBars(false)
            press.current = null
            return
          }
          press.current = { x: e.clientX, y: e.clientY }
          if (auto) setAuto(false)
        }}
        onPointerCancel={() => (press.current = null)}
        onPointerUp={(e) => {
          const start = press.current
          press.current = null
          if (!start || e.button !== 0 || (e.target as HTMLElement).closest('button')) return
          const dx = e.clientX - start.x,
            dy = e.clientY - start.y
          if (Math.abs(dx) > 55 && Math.abs(dy) < Math.abs(dx) * 0.75 && !scroll && zoom === 100) {
            flip(dx < 0 ? 1 : -1)
            return
          }
          if (Math.hypot(dx, dy) > 12) return
          const x = e.clientX / e.currentTarget.clientWidth
          if (scroll || (x > 0.35 && x < 0.65) || (!playingSet && total === 1)) {
            setHint(false)
            bars ? setBars(false) : reveal()
          } else flip(x > 0.5 ? 1 : -1)
        }}
      >
        {scroll ? (
          <div className="roll" key={bookmark} style={{ width: zoom + '%' }}>
            {pages.map((src, i) => (
              <div key={i + src} data-page={i}>
                {i >= from - 2 * visible && i < from + 4 * visible && (
                  <Sheet src={src} n={i + 1} onReady={fitScan} />
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="sheets" key={bookmark} style={{ width: zoom + '%', height: zoom + '%' }}>
            <div
              className={'track' + (animate ? ' sliding' : '')}
              style={{ transform: 'translate3d(-' + p * (100 / visible) + '%,0,0)' }}
            >
              {pages.map((src, i) => (
                <div key={i + src} className="paper">
                  {Math.abs(i - p) <= 3 && <Sheet src={src} n={i + 1} />}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {end && <output className="end-tag">{end}</output>}
      {bars && (
        <div
          className="controls"
          onPointerDown={reveal}
          onKeyDown={reveal}
          onFocus={() => setHint(false)}
        >
          <div className="read-top">
            <button
              onClick={exit}
              aria-label={resource ? 'Close resource' : 'Close performance view'}
              title={resource ? 'Back to resources' : 'Back to library'}
            >
              <X />
            </button>
            <div className="playing">
              <strong>{piece.title}</strong>
              <small>
                {[piece.composer, parts.length === 1 && activePart.part]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
            {parts.length > 1 && (
              <label className="read-part">
                <span>{activePart.part || 'Unnamed part'}</span>
                {activePart.id === assignedId && <small>My part</small>}
                <ChevronDown />
                <select
                  aria-label="Switch instrument part"
                  value={activePart.id}
                  onFocus={() => setAuto(false)}
                  onChange={(e) => choosePart(e.target.value)}
                >
                  {parts.map((part) => (
                    <option key={part.id} value={part.id}>
                      {part.part || 'Unnamed part'}
                      {part.id === assignedId ? ' · My part' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {playingSet && (
              <div className="progress">
                <button title="Previous piece" disabled={!index} onClick={() => choose(index - 1)}>
                  <SkipBack />
                </button>
                <span>
                  {index + 1} / {show.pieces.length}
                </span>
                <button
                  title="Next piece"
                  disabled={index === show.pieces.length - 1}
                  onClick={() => choose(index + 1)}
                >
                  <SkipForward />
                </button>
              </div>
            )}
            {!!piece.recordings?.length && (
              <button
                title="Recordings"
                aria-label="Recordings"
                aria-expanded={listening}
                onClick={() => {
                  setListening(!listening)
                  setHint(false)
                  reveal()
                }}
              >
                <Headphones />
              </button>
            )}
            {document.fullscreenEnabled && (
              <button
                title={full ? 'Exit full screen' : 'Full screen'}
                onClick={() => (full ? document.exitFullscreen() : enterFull())}
              >
                {full ? <Minimize /> : <Maximize />}
              </button>
            )}
          </div>
          {listening && piece.recordings?.length ? (
            <aside className="stand-recordings">
              <RecordingPlayer admin={admin} media={media} tracks={piece.recordings} />
            </aside>
          ) : null}
          {hint && (
            <div className="tip">
              {total === 1 && !playingSet
                ? 'Tap the page to hide or show controls.'
                : scroll
                  ? 'Scroll through the pages. Tap to show controls.'
                  : 'Tap the edges to turn pages. Tap the center for controls.'}
            </div>
          )}
          <div className="read-bottom" hidden={listening}>
            <div className="read-row">
              <div className="read-group">
                <button
                  aria-pressed={!scroll}
                  onClick={() => {
                    setScroll(false)
                    setAuto(false)
                    setZoom(100)
                  }}
                >
                  <MousePointerClick />
                  Tap
                </button>
                <button
                  aria-pressed={scroll}
                  onClick={() => {
                    setScroll(true)
                    setZoom(100)
                  }}
                >
                  <ArrowDownToLine />
                  Scroll
                </button>
              </div>
              <button
                className="dual"
                aria-pressed={two}
                disabled={total === 1}
                onClick={() => setSpread(!spread)}
              >
                <BookOpen />
                Two pages
              </button>
              <div className="read-group zoom-tools">
                <button title="Zoom out" disabled={zoom <= 100} onClick={() => setZoom(zoom - 25)}>
                  <Minus />
                </button>
                <button title="Reset zoom" onClick={() => setZoom(100)}>
                  {zoom}%
                </button>
                <button title="Zoom in" disabled={zoom >= 250} onClick={() => setZoom(zoom + 25)}>
                  <Plus />
                </button>
              </div>
              <div className="read-group page-control">
                <button
                  aria-label="Previous page"
                  onClick={() => flip(-1)}
                  disabled={!scroll && !from && (!playingSet || !index)}
                >
                  <ChevronLeft />
                </button>
                <label>
                  {from + 1}
                  {two && from + 1 < total ? '–' + (from + 2) : ''} / {total}
                  <select
                    aria-label="Jump to page"
                    value={from}
                    onChange={(e) => {
                      jump(+e.target.value)
                      setAuto(false)
                      reader.current?.focus({ preventScroll: true })
                      reveal()
                    }}
                  >
                    {pages.map((_, i) => (
                      <option value={i} key={i}>
                        Page {i + 1}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  aria-label="Next page"
                  onClick={() => flip(1)}
                  disabled={!scroll && from >= max && index === show.pieces.length - 1}
                >
                  <ChevronRight />
                </button>
              </div>
            </div>
            {scroll && (
              <div className="read-row auto">
                <button
                  onClick={() => {
                    if (!auto) setBars(false)
                    setAuto(!auto)
                  }}
                >
                  {auto ? <Pause /> : <Play />}
                  {auto ? 'Pause' : 'Auto-scroll'}
                </button>
                <input
                  aria-label="Auto-scroll speed"
                  type="range"
                  min="1"
                  max="10"
                  value={speed}
                  onChange={(e) => setSpeed(+e.target.value)}
                />
                <span>Speed {speed}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
