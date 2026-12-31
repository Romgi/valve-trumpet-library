'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  Globe,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react'
import type { Recording } from './music'
import { audioAccept, audioUrl } from './audioFiles'

export type AudioRef = RefObject<HTMLAudioElement | null>

export function stopAudio(ref: AudioRef) {
  const audio = ref.current
  if (!audio?.hasAttribute('src')) return
  audio.pause()
  audio.removeAttribute('src')
  delete audio.dataset.track
  audio.loop = false
  audio.defaultPlaybackRate = 1
  audio.load()
}

function timeLabel(seconds: number) {
  if (!Number.isFinite(seconds)) return '–:––'
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

const speeds = [0.5, 0.65, 0.75, 0.85, 0.9, 1, 1.1, 1.25, 1.5, 2]

// The media element lives in Library. Entering the stand or hiding its controls
// never starts a new request or interrupts a backing track.
export default function RecordingPlayer({
  tracks,
  media,
  manage,
  busy,
  admin,
}: {
  tracks: Recording[]
  media: AudioRef
  manage?: (files?: File[]) => void
  busy?: boolean
  admin: boolean
}) {
  const picker = useRef<HTMLInputElement>(null)
  const [active, setActive] = useState('')
  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [failed, setFailed] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(NaN)
  const [loop, setLoop] = useState(false)
  const [speed, setSpeed] = useState(1)
  const track = tracks.find((t) => t.key === active)
  useEffect(() => {
    const audio = media.current
    if (!audio) return
    function sync() {
      if (!audio) return
      setActive(audio.dataset.track ?? '')
      setFailed(!!audio.error)
      setPlaying(!audio.paused && !audio.ended)
      setWaiting(!audio.paused && audio.readyState < 3)
      setPosition(audio.currentTime || 0)
      setDuration(audio.duration)
      setSpeed(audio.playbackRate)
      setLoop(audio.loop)
    }
    const events = [
      'play',
      'playing',
      'waiting',
      'timeupdate',
      'ended',
      'pause',
      'loadedmetadata',
      'durationchange',
      'ratechange',
      'error',
      'emptied',
      'seeking',
      'seeked',
    ]
    events.forEach((name) => audio.addEventListener(name, sync))
    sync()
    return () => events.forEach((name) => audio.removeEventListener(name, sync))
  }, [media])
  const toggle = (r: Recording) => {
    const audio = media.current
    if (!audio) return
    const same = r.key === audio.dataset.track
    if (same && !audio.paused && !audio.error) {
      audio.pause()
      return
    }
    setFailed(false)
    if (!same || audio.error) {
      audio.dataset.track = r.key
      audio.src = audioUrl(r.key)
      audio.playbackRate = speed
      setActive(r.key)
      setDuration(NaN)
      setPosition(0)
    }
    void audio.play().catch((e) => {
      if (audio.dataset.track === r.key && e.name !== 'AbortError') setFailed(true)
    })
  }
  const seek = (time: number) => {
    const audio = media.current
    if (!audio || !Number.isFinite(duration)) return
    audio.currentTime = Math.min(duration, Math.max(0, time))
    setPosition(audio.currentTime)
  }
  const canSeek = Number.isFinite(duration) && duration > 0
  return (
    <section className="listening" aria-label="Recordings">
      <div className="listening-heading">
        <h3>Recordings</h3>
        {manage && (
          <>
            {!tracks.length && (
              <input
                type="file"
                ref={picker}
                hidden
                multiple
                accept={audioAccept}
                aria-label="Choose recordings"
                onChange={(e) => {
                  const files = Array.from(e.currentTarget.files ?? [])
                  e.currentTarget.value = ''
                  if (files.length) manage(files)
                }}
              />
            )}
            <button
              type="button"
              onClick={() => (tracks.length ? manage() : picker.current?.click())}
              disabled={busy}
            >
              {tracks.length ? <SlidersHorizontal size={16} /> : <Plus size={18} />}
              {tracks.length ? 'Manage audio' : 'Add audio'}
            </button>
          </>
        )}
      </div>
      {!!tracks.length && (
        <div className="listening-queue">
          {tracks.map((r) => {
            const current = r.key === active
            const pause = current && playing && !failed
            return (
              <button
                type="button"
                key={r.key}
                className="track-row"
                aria-label={
                  (pause ? 'Pause ' : 'Play ') +
                  r.name +
                  (admin ? (r.private === false ? ', shared with viewers' : ', only me') : '')
                }
                aria-current={current ? 'true' : undefined}
                onClick={() => toggle(r)}
              >
                <span className="track-play">
                  {pause ? (
                    <Pause size={16} fill="currentColor" />
                  ) : (
                    <Play size={16} fill="currentColor" />
                  )}
                </span>
                <span className="track-name">{r.name}</span>
                {admin && (
                  <span
                    className="track-access"
                    title={r.private === false ? 'Shared with viewers' : 'Only me'}
                  >
                    {r.private === false ? <Globe size={16} /> : <LockKeyhole size={16} />}
                    <span>{r.private === false ? 'Shared' : 'Only me'}</span>
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
      {track && !failed && (
        <div className="transport" role="group" aria-label={'Playback for ' + track.name}>
          <div className="track-seek">
            <span>{timeLabel(position)}</span>
            <input
              type="range"
              aria-label="Seek recording"
              aria-valuetext={timeLabel(position) + ' of ' + timeLabel(duration)}
              min="0"
              max={canSeek ? duration : 1}
              step="0.1"
              value={canSeek ? Math.min(duration, position) : 0}
              disabled={!canSeek}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <span>{timeLabel(duration)}</span>
          </div>
          <div className="track-tools">
            <button
              aria-label="Back 10 seconds"
              title="Back 10 seconds"
              disabled={!canSeek}
              onClick={() => seek(position - 10)}
            >
              <RotateCcw size={17} />
              10s
            </button>
            <label title="Playback speed">
              {speed}×
              <select
                aria-label="Playback speed"
                value={speed}
                onChange={(e) => {
                  const audio = media.current
                  if (audio) audio.defaultPlaybackRate = audio.playbackRate = Number(e.target.value)
                }}
              >
                {speeds.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </label>
            <button
              aria-label="Loop recording"
              title="Loop recording"
              aria-pressed={loop}
              onClick={() => {
                if (media.current) media.current.loop = !loop
                setLoop(!loop)
              }}
            >
              <Repeat size={17} />
              Loop
            </button>
          </div>
          {waiting && <p role="status">Loading recording…</p>}
        </div>
      )}
      {track && failed && (
        <p role="alert">
          Couldn’t play this recording. Tap play to retry or try a browser that supports this file.
        </p>
      )}
    </section>
  )
}
