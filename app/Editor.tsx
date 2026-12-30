'use client'
import { useState, useEffect, useRef } from 'react'
import {
  RotateCw,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Plus,
  UploadCloud,
  X,
  Check,
  LoaderCircle,
  ChevronDown,
  ImagePlus,
  Palette,
} from 'lucide-react'
import { type Piece, normalize, move, imageURL, request } from './music'
import { Modal, errorText } from './Common'
import { importFile, rotatePage } from './media'
import { Print, Cover } from './Print'
import { coverPhoto } from './cover'
import { partPresets } from './parts'

export default function Editor({
  original,
  close,
  save,
  bands,
  composers,
  parts,
  nextCover,
}: {
  original?: Piece
  close: () => void
  save: (p: Piece) => Promise<void>
  bands: string[]
  composers: string[]
  parts: string[]
  nextCover: number
}) {
  const [p, set] = useState<Piece>(
    () =>
      original || {
        kind: 'piece',
        id: crypto.randomUUID(),
        title: '',
        part: 'B♭ Trumpet',
        composer: '',
        bands: [],
        pages: [],
        added: Date.now(),
        favorite: false,
        cover: nextCover,
        notes: '',
        revision: 0,
      },
  )
  const [band, setBand] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const coverPicker = useRef<HTMLInputElement>(null)
  const blobs = useRef(new Map<string, Blob>())
  const keys = useRef(new Map<string, string>())
  const abort = useRef(new AbortController())
  const [task, setTask] = useState('')
  const [saving, setSaving] = useState(false)
  const [drag, setDrag] = useState(false)
  const [error, setError] = useState('')
  const [changed, dirty] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [showArtwork, setShowArtwork] = useState(false)
  const [showPages, setShowPages] = useState(!original)
  const [dragCover, setDragCover] = useState(false)
  const [expand, setExpand] = useState(!!original?.notes)
  function update(diff: Partial<Piece>) {
    dirty(true)
    set((prev) => ({ ...prev, ...diff }))
  }
  function cancel() {
    if (saving) return
    if (changed || task || band) {
      setDiscard(true)
      return
    }
    close()
  }
  useEffect(() => {
    abort.current = new AbortController()
    const controller = abort.current,
      refs = blobs.current
    return () => {
      controller.abort()
      refs.forEach((_, url) => URL.revokeObjectURL(url))
    }
  }, [])
  function local(blob: Blob) {
    const url = URL.createObjectURL(blob)
    blobs.current.set(url, blob)
    return url
  }
  async function chooseCover(file?: File) {
    if (!file || task || saving) return
    setTask('Preparing cover…')
    setError('')
    const signal = abort.current.signal
    try {
      const blob = await coverPhoto(file)
      if (signal.aborted) return
      update({ customCover: { key: local(blob), position: 50 } })
      setShowArtwork(false)
    } catch (e) {
      if (!signal.aborted) setError(errorText(e))
    } finally {
      if (!signal.aborted) setTask('')
    }
  }
  async function append(files: File[]) {
    if (task || saving || !files.length) return
    setTask('Reading pages…')
    setError('')
    const signal = abort.current.signal
    const added: string[] = []
    try {
      for (const f of files) {
        await importFile(
          f,
          (blob) => {
            if (p.pages.length + added.length >= 500)
              throw Error('This piece can hold up to 500 pages. Try a smaller group of files.')
            added.push(local(blob))
            setTask('Reading page ' + (p.pages.length + added.length) + '…')
          },
          signal,
        )
      }
      const name = files[0].name
        .replace(/\.[^.]+$/, '')
        .replace(/[_]+/g, ' ')
        .trim()
        .slice(0, 220)
      if (!signal.aborted) {
        setShowPages(true)
        set((prev) => ({
          ...prev,
          pages: [...prev.pages, ...added],
          title:
            prev.title ||
            (/^(img|scan|image|untitled|dsc|photo|screenshot|page)[-\d_ ]/i.test(name) ? '' : name),
        }))
        dirty(true)
      }
    } catch (e) {
      for (const url of added) {
        URL.revokeObjectURL(url)
        blobs.current.delete(url)
      }
      if (!signal.aborted) setError(errorText(e))
    } finally {
      if (!signal.aborted) setTask('')
    }
  }
  async function rotate(i: number) {
    setTask('Rotating page…')
    setError('')
    try {
      const blob = await rotatePage(imageURL(p.pages[i]))
      if (!abort.current.signal.aborted)
        update({ pages: p.pages.map((v, j) => (i === j ? local(blob) : v)) })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setTask('')
    }
  }
  function appliedBands() {
    const all = p.bands.slice()
    band
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean)
      .forEach((b) => {
        if (!all.some((v) => normalize(v) === normalize(b)))
          all.push(bands.find((v) => normalize(v) === normalize(b)) || b)
      })
    return all
  }
  function addBand() {
    if (!band.trim()) return
    update({ bands: appliedBands() })
    setBand('')
  }
  async function uploadImage(url: string, progress: string) {
    const blob = blobs.current.get(url)
    if (!blob) return url
    const saved = keys.current.get(url)
    if (saved) return saved
    setTask(progress)
    const uploaded = await request<{ key: string }>('/api/sheet?piece=' + p.id, {
      method: 'POST',
      body: blob,
    })
    keys.current.set(url, uploaded.key)
    return uploaded.key
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (task || saving) return
    if (!p.title.trim()) return setError('Give the piece a title.')
    if (!p.pages.length) return setError('Add at least one PDF or photo of your music.')
    setSaving(true)
    setError('')
    try {
      const pages = []
      for (const [i, page] of p.pages.entries()) {
        pages.push(await uploadImage(page, 'Uploading page ' + (i + 1) + ' of ' + p.pages.length + '…'))
      }
      const customCover = p.customCover && {
        ...p.customCover,
        key: await uploadImage(p.customCover.key, 'Uploading cover…'),
      }
      setTask('Saving piece…')
      await save({ ...p, pages, customCover, bands: appliedBands() })
    } catch (e) {
      setError(errorText(e))
      setSaving(false)
      setTask('')
    }
  }
  const locked = !!task || saving
  return (
    <Modal title={original ? 'Edit piece' : 'Add piece'} close={cancel} busy={saving} wide>
      {discard ? (
        <div className="discard">
          <h3>Discard your changes?</h3>
          <p>Your edits and any new pages will be lost.</p>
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
            <input
              ref={picker}
              type="file"
              aria-label="Upload sheet music"
              multiple
              hidden
              accept="application/pdf,.pdf,image/*"
              onChange={(e) => {
                append(Array.from(e.currentTarget.files || []))
                e.currentTarget.value = ''
              }}
            />
            <button
              type="button"
              disabled={locked}
              className={'drop' + (drag ? ' dragging' : '') + (p.pages.length ? ' compact' : '')}
              onClick={() => picker.current?.click()}
              onDragOver={(e) => {
                e.preventDefault()
                setDrag(true)
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDrag(false)
                append(Array.from(e.dataTransfer.files))
              }}
            >
              {p.pages.length ? <Plus /> : <UploadCloud size={26} />}
              <strong>{p.pages.length ? 'Add more pages' : 'Choose PDFs or images'}</strong>
              {!p.pages.length && <span>Drop files here or select multiple photos for one piece.</span>}
            </button>
            {p.pages.length > 0 && (
              <div className="uploaded">
                <button
                  type="button"
                  className="more-fields"
                  aria-expanded={showPages}
                  onClick={() => setShowPages(!showPages)}
                >
                  <ChevronDown size={18} />
                  {showPages ? 'Hide pages' : 'Manage pages'} ({p.pages.length})
                </button>
                <div className="thumbnails" hidden={!showPages}>
                  {p.pages.map((s, i) => (
                    <div
                      className="thumb"
                      key={s}
                      draggable={!locked}
                      onDragOver={(e) => e.preventDefault()}
                      onDragStart={(e) => e.dataTransfer.setData('application/x-valve', String(i))}
                      onDrop={(e) => {
                        const num = e.dataTransfer.getData('application/x-valve')
                        if (num !== '' && !locked) {
                          e.preventDefault()
                          update({ pages: move(p.pages, +num, i) })
                        }
                      }}
                    >
                      <div className="thumb-image">
                        <img
                          draggable={false}
                          src={imageURL(s)}
                          alt={'Page ' + (i + 1)}
                          loading="lazy"
                        />
                        <span>{i + 1}</span>
                      </div>
                      <div>
                        {[
                          {
                            icon: ChevronLeft,
                            title: 'Move earlier',
                            fn: () => update({ pages: move(p.pages, i, i - 1) }),
                            disabled: !i,
                          },
                          {
                            icon: ChevronRight,
                            title: 'Move later',
                            fn: () => update({ pages: move(p.pages, i, i + 1) }),
                            disabled: i === p.pages.length - 1,
                          },
                          { icon: RotateCw, title: 'Rotate', fn: () => rotate(i) },
                          {
                            icon: Trash2,
                            title: 'Remove',
                            fn: () => update({ pages: p.pages.filter((v) => v !== s) }),
                          },
                        ].map(({ icon: Icon, title, fn, disabled }) => (
                          <button
                            type="button"
                            key={title}
                            disabled={locked || disabled}
                            title={title + ' · Page ' + (i + 1)}
                            aria-label={title + ' page ' + (i + 1)}
                            onClick={fn}
                          >
                            <Icon size={16} />
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <fieldset disabled={saving} className="edit-fields">
              <label className="field span">
                Piece title
                <input
                  type="text"
                  required
                  maxLength={220}
                  placeholder="Enter a title"
                  value={p.title}
                  onChange={(e) => update({ title: e.target.value })}
                />
              </label>
              <label className="field">
                Composer
                <input
                  list="composers"
                  maxLength={200}
                  placeholder="Composer name"
                  value={p.composer}
                  onChange={(e) => update({ composer: e.target.value })}
                />
              </label>
              <datalist id="composers">
                {composers.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              <div className="field">
                <label htmlFor="part">Instrument part</label>
                <div className="part-input">
                  <input
                    id="part"
                    maxLength={120}
                    placeholder="Choose or type a part"
                    value={p.part}
                    onChange={(e) => update({ part: e.target.value })}
                  />
                  <label className="part-picker" title="Choose an instrument part">
                    <ChevronDown size={17} />
                    <select
                      aria-label="Choose an instrument part"
                      value={p.part}
                      onChange={(e) => update({ part: e.target.value })}
                    >
                      <option value="">No part</option>
                      {[...new Set([...partPresets, ...parts, p.part])].filter(Boolean).map((v) => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
              <div className="field span">
                <label htmlFor="band">Bands</label>
                <div className="band-edit">
                  {p.bands.map((b) => (
                    <button
                      type="button"
                      key={b}
                      aria-label={'Remove ' + b}
                      onClick={() => update({ bands: p.bands.filter((v) => v !== b) })}
                    >
                      {b}
                      <X size={15} />
                    </button>
                  ))}
                  <input
                    id="band"
                    value={band}
                    maxLength={120}
                    list="bands"
                    placeholder={p.bands.length ? 'Another band' : 'Choose or type a band name'}
                    onChange={(e) => setBand(e.target.value)}
                    onKeyDown={(e) => {
                      if (['Enter', ','].includes(e.key)) {
                        e.preventDefault()
                        addBand()
                      }
                    }}
                  />
                  {band.trim() && (
                    <button type="button" onClick={addBand}>
                      <Plus size={16} />
                      Add
                    </button>
                  )}
                  <datalist id="bands">
                    {bands
                      .filter((v) => !p.bands.includes(v))
                      .map((b) => (
                        <option key={b} value={b} />
                      ))}
                  </datalist>
                </div>
              </div>
              {(['received', 'lastPlayed'] as const).map((field) => {
                const title = field === 'received' ? 'Date received' : 'Last played'
                return (
                  <div className="field date-field" key={field}>
                    <label htmlFor={field}>{title}</label>
                    <div className="date-input">
                      <input
                        id={field}
                        type="date"
                        min="0001-01-01"
                        max="9999-12-31"
                        value={p[field] || ''}
                        onChange={(e) => update({ [field]: e.target.value || undefined })}
                      />
                      {p[field] && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={'Clear ' + title.toLowerCase()}
                          onClick={() => update({ [field]: undefined })}
                        >
                          <X size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
              <div className="field span cover-field">
                Cover image
                <input
                  hidden
                  ref={coverPicker}
                  type="file"
                  accept="image/*"
                  aria-label="Choose a cover image"
                  onChange={(e) => {
                    chooseCover(e.currentTarget.files?.[0])
                    e.currentTarget.value = ''
                  }}
                />
                <div
                  className={'cover-options' + (dragCover ? ' drag-cover' : '')}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragCover(true)
                  }}
                  onDragLeave={() => setDragCover(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDragCover(false)
                    chooseCover(e.dataTransfer.files[0])
                  }}
                >
                  <button
                    className="preview-cover"
                    type="button"
                    aria-label="Choose cover photo"
                    disabled={locked}
                    onClick={() => coverPicker.current?.click()}
                  >
                    <Cover piece={p} preview />
                  </button>
                  <div className="cover-buttons">
                    <button
                      type="button"
                      className="secondary"
                      disabled={locked}
                      onClick={() => coverPicker.current?.click()}
                    >
                      <ImagePlus size={18} />
                      {p.customCover ? 'Replace image' : 'Upload image'}
                    </button>
                    {p.customCover ? (
                      <button
                        type="button"
                        className="plain"
                        disabled={locked}
                        onClick={() => {
                          update({ customCover: undefined })
                          setError('')
                        }}
                      >
                        <Trash2 size={17} />
                        Remove image
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="plain"
                        aria-expanded={showArtwork}
                        disabled={locked}
                        onClick={() => setShowArtwork(!showArtwork)}
                      >
                        <Palette size={18} />
                        {showArtwork ? 'Hide artwork' : 'Choose artwork'}
                      </button>
                    )}
                    {p.customCover && (
                      <label className="cover-position">
                        Position
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={p.customCover.position}
                          onChange={(e) =>
                            update({
                              customCover: { key: p.customCover!.key, position: +e.target.value },
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                </div>
                {showArtwork && (
                  <div className="swatches">
                    {Array.from({ length: 16 }, (_, i) => (
                      <button
                        type="button"
                        aria-label={'Cover ' + (i + 1)}
                        aria-pressed={p.cover === i}
                        key={i}
                        onClick={() => update({ cover: i, customCover: undefined })}
                      >
                        <Print number={i} />
                        {p.cover === i && <Check />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                className="more-fields span"
                type="button"
                aria-expanded={expand}
                onClick={() => setExpand(!expand)}
              >
                <ChevronDown size={18} />
                Rehearsal notes
              </button>
              {expand && (
                <>
                  <label className="field span">
                    <textarea
                      aria-label="Rehearsal notes"
                      rows={3}
                      maxLength={8000}
                      placeholder="Cues, cuts, tempo changes…"
                      value={p.notes}
                      onChange={(e) => update({ notes: e.target.value })}
                    />
                  </label>
                </>
              )}
            </fieldset>
          </div>
          <div className="dialog-footer">
            {error && <span role="alert">{error}</span>}
            {task && (
              <span role="status">
                <LoaderCircle className="spin" size={18} />
                {task}
              </span>
            )}
            {!saving && (
              <button className="secondary" type="button" onClick={cancel}>
                Cancel
              </button>
            )}
            <button className="primary" type="submit" disabled={locked}>
              {original ? 'Save changes' : 'Save piece'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
