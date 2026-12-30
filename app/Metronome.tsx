'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Hand, Minus, Play, Plus, Square } from 'lucide-react'
import './metronome.css'

const minBpm = 30
const maxBpm = 250

function click(context: AudioContext, time: number, strong: boolean) {
  const tone = context.createOscillator()
  const gain = context.createGain()
  tone.type = 'sine'
  tone.frequency.value = strong ? 1480 : 980
  gain.gain.setValueAtTime(0, time)
  gain.gain.linearRampToValueAtTime(strong ? 0.52 : 0.34, time + 0.002)
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.065)
  tone.connect(gain).connect(context.destination)
  tone.onended = () => {
    tone.disconnect()
    gain.disconnect()
  }
  tone.start(time)
  tone.stop(time + 0.07)
}

export default function Metronome() {
  const [bpm, setBpm] = useState(100)
  const [beats, setBeats] = useState(4)
  const [accent, setAccent] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [active, setActive] = useState(-1)
  const [message, setMessage] = useState('')
  const settings = useRef({ bpm, beats, accent })
  const taps = useRef<number[]>([])
  const cancel = useRef<(() => void) | null>(null)

  useEffect(() => () => cancel.current?.(), [])

  function stop() {
    cancel.current?.()
    setPlaying(false)
    setActive(-1)
  }

  async function start() {
    if (cancel.current) return
    setMessage('')
    let disposed = false
    try {
      const context = new AudioContext()
      let loop = 0
      let visual = 0
      cancel.current = () => {
        disposed = true
        window.clearInterval(loop)
        window.clearTimeout(visual)
        cancel.current = null
        if (context.state !== 'closed') void context.close().catch(() => {})
      }
      setPlaying(true)
      await context.resume()
      if (disposed) return
      let lastTime = context.currentTime + 0.035
      let index = 0
      let first = true
      // Schedule sound on the audio clock. Browser timers only refill the
      // short lookahead and show the beat, so layout work cannot drift the tempo.
      const schedule = () => {
        const state = settings.current
        const now = context.currentTime
        const next = first ? lastTime : lastTime + 60 / state.bpm
        if (next > now + 0.105) return
        // After background throttling, skip missed clicks instead of bursting.
        lastTime = Math.max(now + 0.005, next)
        first = false
        const beat = index % state.beats
        click(context, lastTime, state.accent && beat === 0)
        index = beat + 1
        window.clearTimeout(visual)
        visual = window.setTimeout(() => setActive(beat), (lastTime - now) * 1000)
      }
      schedule()
      loop = window.setInterval(schedule, 25)
    } catch {
      if (disposed) return
      stop()
      setMessage('Audio could not start. Check your browser’s sound settings and try again.')
    }
  }

  function changeTempo(n: number) {
    const value = Math.max(minBpm, Math.min(maxBpm, Math.round(n)))
    settings.current.bpm = value
    setBpm(value)
  }

  function tap() {
    const now = performance.now()
    const dates = taps.current
    const interval = now - dates[dates.length - 1]
    if (interval < 120) return
    if (interval > 2200) dates.length = 0
    dates.push(now)
    if (dates.length > 5) dates.shift()
    if (dates.length > 1) changeTempo((60000 * (dates.length - 1)) / (now - dates[0]))
  }

  return (
    <div className="metro">
      <div className="metro-tempo">
        <button
          type="button"
          aria-label="Decrease tempo"
          disabled={bpm === minBpm}
          onClick={() => changeTempo(bpm - 1)}
        >
          <Minus size={20} />
        </button>
        <div className="metro-value" aria-live="polite" aria-atomic="true">
          {bpm}
          <span>BPM</span>
        </div>
        <button
          type="button"
          aria-label="Increase tempo"
          disabled={bpm === maxBpm}
          onClick={() => changeTempo(bpm + 1)}
        >
          <Plus size={20} />
        </button>
      </div>
      <input
        className="metro-range"
        type="range"
        aria-label="Tempo"
        aria-valuetext={bpm + ' beats per minute'}
        min={minBpm}
        max={maxBpm}
        value={bpm}
        onChange={(e) => changeTempo(Number(e.target.value))}
      />
      <div className="metro-pulse" aria-hidden="true">
        {Array.from({ length: beats }, (_, i) => (
          <span key={i} data-active={active === i} data-accent={accent && i === 0} />
        ))}
      </div>
      <label className="metro-setting">
        Beats per bar
        <span className="metro-count">
          <select
            value={beats}
            onChange={(e) => {
              settings.current.beats = Number(e.target.value)
              setBeats(settings.current.beats)
            }}
          >
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i}>{i + 1}</option>
            ))}
          </select>
          <ChevronDown aria-hidden="true" size={16} />
        </span>
      </label>
      <label className="metro-setting">
        Accent first beat
        <input
          type="checkbox"
          role="switch"
          checked={accent}
          onChange={(e) => {
            settings.current.accent = e.target.checked
            setAccent(e.target.checked)
          }}
        />
      </label>
      <div className="metro-actions">
        <button type="button" onClick={tap}>
          <Hand size={17} />
          Tap tempo
        </button>
        <button type="button" className="metro-play" onClick={playing ? stop : start}>
          {playing ? (
            <>
              <Square size={14} fill="currentColor" />
              Stop
            </>
          ) : (
            <>
              <Play size={16} fill="currentColor" />
              Start
            </>
          )}
        </button>
      </div>
      {message && (
        <p className="metro-error" role="alert">
          {message}
        </p>
      )}
    </div>
  )
}
