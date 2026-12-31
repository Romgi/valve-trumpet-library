'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, LoaderCircle, Play, Plus, Square, Trash2 } from 'lucide-react'
import { Modal, errorText } from './Common'
import { move, plural, type Piece, type Recording } from './music'
import { audioAccept, audioType, audioUrl, losslessRecording, maxAudioBytes } from './audioFiles'
import './recording-editor.css'

type Track = Recording & { file?: File }
const maxTracks = 50
const sizeLimit = Math.round(maxAudioBytes / 1024 ** 2) + ' MB'

export function useRecordingDraft(piece: Piece) {
  const [tracks, setTracks] = useState<Track[]>(() => piece.recordings ?? [])
  const uploaded = useRef(new WeakMap<File, string>())
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const saved = piece.recordings ?? []
  const removed = saved.filter((r) => !tracks.some((t) => t.key === r.key)).length
  const changed =
    tracks.length !== saved.length ||
    tracks.some((track, index) => {
      const original = saved[index]
      return (
        track.key !== original.key ||
        track.name !== original.name ||
        (track.private === false) !== (original.private === false)
      )
    })

  // File references and temporary row IDs stay in the editor. Only completed
  // upload keys reach the catalog, even if saving the piece needs a retry.
  async function upload(progress: (task: string) => void) {
    if (!changed) return piece.recordings
    const result: Recording[] = []
    const abort = new AbortController()
    controller.current = abort
    const pending = tracks.filter((t) => t.file && !uploaded.current.has(t.file)).length
    let count = 0
    for (const track of tracks) {
      let key = track.key
      const { file } = track
      if (file) {
        const cached = uploaded.current.get(file)
        if (cached) key = cached
        else {
          const which = ++count + ' of ' + pending
          const label = 'Uploading audio ' + which
          progress((losslessRecording(file.name) ? 'Converting ' + which + ' to MP3' : label) + '…')
          const { uploadAudio } = await import('./uploadAudio')
          key = await uploadAudio(
            piece.id,
            file,
            (percent) => {
              progress(label + ' · ' + Math.round(percent) + '%')
            },
            abort.signal,
            (percent) => progress('Converting ' + which + ' to MP3' + ' · ' + percent + '%'),
          )
          uploaded.current.set(file, key)
        }
      }
      result.push({ key, name: track.name.trim(), private: track.private !== false })
    }
    return result
  }
  return { tracks, setTracks, changed, removed, upload }
}

export function RecordingFields({
  draft,
  disabled,
  title = 'Recordings',
  files,
}: {
  draft: ReturnType<typeof useRecordingDraft>
  disabled: boolean
  title?: string
  files?: File[]
}) {
  const { tracks, setTracks, removed } = draft
  const picker = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [playing, setPlaying] = useState('')
  const player = useRef<HTMLAudioElement | null>(null)

  function stop() {
    const audio = player.current
    if (!audio) return
    player.current = null
    audio.pause()
    if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src)
    audio.removeAttribute('src')
    audio.load()
  }
  useEffect(() => stop, [])
  useEffect(() => {
    if (disabled) {
      stop()
      setPlaying('')
    }
  }, [disabled])
  function preview(track: Track) {
    stop()
    setPlaying('')
    setError('')
    if (playing === track.key) return
    const audio = new Audio(track.file ? URL.createObjectURL(track.file) : audioUrl(track.key))
    player.current = audio
    setPlaying(track.key)
    audio.onended = () => {
      if (player.current === audio) {
        stop()
        setPlaying('')
      }
    }
    const failed = () => {
      if (player.current !== audio) return
      stop()
      setPlaying('')
      setError('Couldn’t play this recording. Check your connection or try an MP3 file.')
    }
    audio.onerror = failed
    audio.play().catch(failed)
  }

  function add(files: File[]) {
    if (disabled || !files.length) return
    if (files.length + tracks.length > maxTracks)
      return setError('A piece can hold up to ' + maxTracks + ' recordings. Choose fewer files.')
    const additions: Track[] = []
    for (const file of files) {
      const filename = file.name
      if (!audioType(filename))
        return setError(
          'Choose a supported audio file instead of “' + filename + '”. Try MP3, M4A or WAV.',
        )
      if (!file.size) return setError('“' + filename + '” is empty. Choose another file.')
      if (file.size > maxAudioBytes)
        return setError('“' + filename + '” is too large. Choose a file up to ' + sizeLimit + '.')
      const name = filename
        .replace(/\.[^.]+$/, '')
        .replace(/_+/g, ' ')
        .trim()
        .slice(0, 160)
      additions.push({
        key: crypto.randomUUID(),
        private: true,
        name: name || 'Recording ' + (tracks.length + additions.length + 1),
        file,
      })
    }
    setTracks([...tracks, ...additions])
    setError('')
  }

  // A first batch can be chosen directly from the piece menu.
  const firstBatch = useRef(files)
  useEffect(() => {
    if (!firstBatch.current) return
    add(firstBatch.current)
    firstBatch.current = undefined
  }, [])
  function edit(key: string, patch: Partial<Recording>) {
    setTracks(tracks.map((t) => (t.key === key ? { ...t, ...patch } : t)))
  }
  function remove(key: string) {
    if (key === playing) {
      stop()
      setPlaying('')
    }
    setError('')
    setTracks(tracks.filter((t) => t.key !== key))
  }

  return (
    <fieldset
      className={'recording-editor' + (dragging ? ' dropping' : '')}
      disabled={disabled}
      aria-label="Audio recordings"
      onDragOver={(e) => {
        e.preventDefault()
        if (!disabled && e.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        add(Array.from(e.dataTransfer.files))
      }}
    >
      <div className="part-heading">
        <h3>{title}</h3>
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={audioAccept}
          aria-label="Choose audio files"
          onChange={(e) => {
            add(Array.from(e.currentTarget.files || []))
            e.currentTarget.value = ''
          }}
        />
        <button
          className="secondary"
          type="button"
          disabled={tracks.length >= maxTracks}
          onClick={() => picker.current?.click()}
        >
          <Plus size={17} /> Add audio
        </button>
      </div>
      <p className="caption">
        Recordings stay private unless you share them. Valve converts WAV and FLAC to MP3 on this
        device when it saves space.
        {!tracks.length && ' Choose one or more files up to ' + sizeLimit + ' each.'}
      </p>
      {error && <p role="alert">{error}</p>}
      {tracks.map((track, i) => {
        const label = track.name.trim() || 'recording ' + (i + 1)
        const active = playing === track.key
        return (
          <div className="recording-row" key={track.key}>
            <button
              type="button"
              className="icon-btn recording-preview"
              aria-label={(active ? 'Stop preview of ' : 'Preview ') + label}
              title={active ? 'Stop preview' : 'Preview recording'}
              onClick={() => preview(track)}
            >
              {active ? (
                <Square size={15} fill="currentColor" />
              ) : (
                <Play size={17} fill="currentColor" />
              )}
            </button>
            <label className="field">
              <input
                aria-label={'Recording name ' + (i + 1)}
                placeholder="Recording name"
                required
                pattern=".*\S.*"
                title="Enter a recording name"
                maxLength={160}
                value={track.name}
                onChange={(e) => edit(track.key, { name: e.currentTarget.value })}
              />
            </label>
            <label className="share-recording">
              <input
                type="checkbox"
                checked={track.private === false}
                onChange={(e) => edit(track.key, { private: !e.currentTarget.checked })}
                aria-label={'Share with viewers · ' + label}
              />
              Share with viewers
            </label>
            <div className="recording-actions">
              {tracks.length > 1 && (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={'Move ' + label + ' up'}
                    title="Move up"
                    disabled={!i}
                    onClick={() => setTracks(move(tracks, i, i - 1))}
                  >
                    <ArrowUp size={18} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={'Move ' + label + ' down'}
                    title="Move down"
                    disabled={i === tracks.length - 1}
                    onClick={() => setTracks(move(tracks, i, i + 1))}
                  >
                    <ArrowDown size={18} />
                  </button>
                </>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label={'Remove ' + label}
                title="Remove recording"
                onClick={() => remove(track.key)}
              >
                <Trash2 size={18} />
              </button>
            </div>
          </div>
        )
      })}
      {removed > 0 && (
        <p role="status" className="caption">
          Saving will remove {plural(removed, 'recording')} from this piece.
        </p>
      )}
    </fieldset>
  )
}

export function RecordingManager({
  piece,
  files,
  save,
  close,
}: {
  piece: Piece
  files?: File[]
  save: (next: Piece) => Promise<void>
  close: () => void
}) {
  const draft = useRecordingDraft(piece)
  const [task, setTask] = useState('')
  const [error, setError] = useState('')
  const [discard, setDiscard] = useState(false)
  const saving = useRef(false)

  function cancel() {
    if (saving.current) return
    if (draft.changed) setDiscard(!discard)
    else close()
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!draft.changed || saving.current) return
    saving.current = true
    setError('')
    setTask('Saving recordings…')
    try {
      const recordings = await draft.upload(setTask)
      setTask('Saving recordings…')
      await save({ ...piece, recordings })
    } catch (e) {
      saving.current = false
      setTask('')
      setError(errorText(e))
    }
  }

  return (
    <Modal title="Manage recordings" busy={!!task} close={cancel} wide>
      {discard ? (
        <div className="discard">
          <h3>Discard recording changes?</h3>
          <p>The saved recordings will stay as they are.</p>
          <div className="row-end">
            <button className="secondary" onClick={() => setDiscard(false)}>
              Keep editing
            </button>
            <button className="danger" onClick={close}>
              Discard
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit}>
          <div className="editor-body">
            <RecordingFields draft={draft} disabled={!!task} title={piece.title} files={files} />
          </div>
          <div className="dialog-footer">
            {error && <span role="alert">{error}</span>}
            {task && (
              <span role="status">
                <LoaderCircle className="spin" size={18} />
                {task}
              </span>
            )}
            {!task && (
              <button type="button" className="secondary" onClick={cancel}>
                Cancel
              </button>
            )}
            <button type="submit" className="primary" disabled={!!task || !draft.changed}>
              Save changes
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
