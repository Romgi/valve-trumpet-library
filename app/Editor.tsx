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
  UserRoundCheck,
  UserRound,
} from 'lucide-react'
import {
  type Piece,
  type ScorePart,
  partsOf,
  assignedPart,
  partFor,
  withParts,
  normalize,
  move,
  imageURL,
  plural,
  request,
} from './music'
import { Modal, errorText } from './Common'
import { RecordingFields, useRecordingDraft } from './RecordingEditor'
import { importFile, rotatePage } from './media'
import { Print, Cover } from './Print'
import { coverPhoto } from './cover'
import { partKey, partLabel, partPresets } from './parts'

// Suggest the next available seat in the current section, leaving custom names editable.
function suggestName(current: string, scores: ScorePart[]) {
  const used = new Set(scores.map((s) => partKey(s.part)))
  const name = partLabel(current) || 'Trumpet'
  const match = name.match(/^(.+?)\s+(\d{1,3})$/)
  const section = (match?.[1] ?? name).slice(0, 114).trim()
  let n = match ? Number(match[2]) + 1 : 1
  while (used.has(partKey(section + ' ' + n))) n++
  return section + ' ' + n
}

export default function Editor({
  original,
  resource = false,
  initialPartId,
  close,
  save,
  bands,
  composers,
  parts,
  nextCover,
}: {
  original?: Piece
  resource?: boolean
  initialPartId?: string
  close: () => void
  save: (p: Piece) => Promise<void>
  bands: string[]
  composers: string[]
  parts: string[]
  nextCover: number
}) {
  const itemName = resource ? 'resource' : 'piece'
  const notesLabel = resource ? 'Practice notes' : 'Rehearsal notes'
  const [p, set] = useState<Piece>(
    () =>
      original || {
        kind: 'piece',
        id: crypto.randomUUID(),
        title: '',
        part: resource ? 'Study book' : 'B♭ Trumpet',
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
  const audio = useRecordingDraft(p)
  const [scores, setScores] = useState(() => partsOf(p))
  const [mine, setMine] = useState(() => assignedPart(p).id)
  const [editing, setEditing] = useState(() => partFor(p, initialPartId).id)
  const score = scores.find((s) => s.id === editing)!
  const multiple = scores.length > 1
  const otherNames = new Set(scores.filter((s) => s.id !== editing).map((s) => partKey(s.part)))
  const [removing, setRemoving] = useState(false)
  const currentButton = useRef<HTMLButtonElement>(null)
  const partField = useRef<HTMLInputElement>(null)
  const [band, setBand] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const coverPicker = useRef<HTMLInputElement>(null)
  const blobs = useRef(new Map<string, Blob>())
  const keys = useRef(new Map<string, string>())
  const abort = useRef(new AbortController())
  const [task, setTask] = useState('')
  const [saving, setSaving] = useState(false)
  const submitting = useRef(false)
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
  function changePart(diff: Partial<Pick<ScorePart, 'part' | 'pages'>>) {
    dirty(true)
    setError('')
    setScores((prev) => prev.map((s) => (s.id === editing ? { ...s, ...diff } : s)))
  }
  function selectPart(id: string) {
    setEditing(id)
    setShowPages(true)
    setError('')
  }
  function addPart() {
    const next = { id: crypto.randomUUID(), part: suggestName(score.part, scores), pages: [] }
    setScores([...scores, next])
    selectPart(next.id)
    dirty(true)
  }
  function removePart() {
    const remaining = scores.filter((s) => s.id !== editing)
    const assigned = mine === editing ? remaining[0].id : mine
    setScores(remaining)
    setMine(assigned)
    selectPart(assigned)
    setRemoving(false)
    dirty(true)
  }
  useEffect(() => {
    currentButton.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [editing])
  function cancel() {
    if (saving) return
    if (removing) return setRemoving(false)
    if (discard) return setDiscard(false)
    if (changed || audio.changed || task || band) {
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
  // Release temporary scans as parts are removed or pages replaced, including large PDFs.
  useEffect(() => {
    if (task) return
    const used = new Set([...scores.flatMap((s) => s.pages), p.customCover?.key])
    for (const url of blobs.current.keys()) {
      if (used.has(url)) continue
      URL.revokeObjectURL(url)
      blobs.current.delete(url)
      keys.current.delete(url)
    }
  }, [task, scores, p.customCover])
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
            if (score.pages.length + added.length >= 500)
              throw Error(
                resource
                  ? 'A resource can hold up to 500 pages. Split the book into smaller volumes.'
                  : 'Each part can hold up to 500 pages. Try a smaller group of files.',
              )
            added.push(local(blob))
            setTask('Reading page ' + (score.pages.length + added.length) + '…')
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
        changePart({ pages: [...score.pages, ...added] })
        set((prev) => ({
          ...prev,
          title:
            prev.title ||
            (/^(img|scan|image|untitled|dsc|photo|screenshot|page)[-\d_ ]/i.test(name) ? '' : name),
        }))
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
      const blob = await rotatePage(imageURL(score.pages[i]))
      if (!abort.current.signal.aborted)
        changePart({ pages: score.pages.map((v, j) => (i === j ? local(blob) : v)) })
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
    if (task || saving || submitting.current) return
    if (!p.title.trim()) return setError('Give the ' + itemName + ' a title.')
    const names = new Set<string>()
    for (const [i, s] of scores.entries()) {
      if (resource && !s.part.trim()) {
        partField.current?.focus()
        return setError('Choose or type a category for your resource.')
      }
      const name = partKey(s.part)
      if ((multiple && !name) || names.has(name)) {
        selectPart(s.id)
        partField.current?.focus()
        return setError(
          !name
            ? 'Give part ' + (i + 1) + ' a name so you can tell the parts apart.'
            : 'This part is already listed. Choose a different name or combine the pages.',
        )
      }
      names.add(name)
      if (!s.pages.length) {
        if (resource) return setError('Add at least one PDF or image to your resource.')
        selectPart(s.id)
        partField.current?.scrollIntoView({ block: 'center' })
        return setError('Add a PDF or photo for ' + (s.part.trim() || 'this part') + '.')
      }
    }
    submitting.current = true
    setSaving(true)
    setError('')
    try {
      const uploaded: ScorePart[] = []
      const total = scores.reduce((n, s) => n + s.pages.length, 0)
      let count = 0
      for (const s of scores) {
        const pages = []
        for (const page of s.pages) {
          pages.push(await uploadImage(page, 'Uploading page ' + ++count + ' of ' + total + '…'))
        }
        uploaded.push({ ...s, part: s.part.trim(), pages })
      }
      const customCover = p.customCover && {
        ...p.customCover,
        key: await uploadImage(p.customCover.key, 'Uploading cover…'),
      }
      const recordings = resource ? undefined : await audio.upload(setTask)
      setTask('Saving ' + itemName + '…')
      await save(
        withParts({ ...p, recordings, customCover, bands: appliedBands() }, uploaded, mine),
      )
    } catch (e) {
      submitting.current = false
      setError(errorText(e))
      setSaving(false)
      setTask('')
    }
  }
  const locked = !!task || saving
  return (
    <Modal title={(original ? 'Edit ' : 'Add ') + itemName} close={cancel} busy={saving} wide>
      {discard ? (
        <div className="discard">
          <h3>Discard your changes?</h3>
          <p>
            {audio.changed
              ? 'Your edits, new pages and recording changes will be lost.'
              : 'Your edits and any new pages will be lost.'}
          </p>
          <div className="row-end">
            <button className="secondary" onClick={() => setDiscard(false)}>
              Keep editing
            </button>
            <button className="danger" onClick={close}>
              Discard
            </button>
          </div>
        </div>
      ) : removing ? (
        <div className="discard">
          <h3>Remove {score.part.trim() || 'this part'}?</h3>
          <p>
            {score.pages.length
              ? 'Saving this piece will remove this part and its ' +
                plural(score.pages.length, 'page') +
                '.'
              : 'The other parts and their pages will stay in this piece.'}
            {mine === editing &&
              ' Your part will switch to ' +
                (scores.find((s) => s.id !== editing)?.part.trim() || 'the first remaining part') +
                '.'}
          </p>
          <div className="row-end">
            <button className="secondary" onClick={() => setRemoving(false)}>
              Keep part
            </button>
            <button className="danger" onClick={removePart}>
              Remove part
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit}>
          <div className="editor-body">
            <fieldset disabled={saving} className="edit-fields">
              <label className={resource ? 'field span' : 'field'}>
                {resource ? 'Resource title' : 'Piece title'}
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
                {resource ? 'Author' : 'Composer'}
                <input
                  list="composers"
                  maxLength={200}
                  placeholder={resource ? 'Author name' : 'Composer name'}
                  value={p.composer}
                  onChange={(e) => update({ composer: e.target.value })}
                />
              </label>
              <datalist id="composers">
                {composers.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {resource && (
                <div className="field">
                  <label htmlFor="resource-category">Category</label>
                  <div className="part-input">
                    <input
                      id="resource-category"
                      ref={partField}
                      maxLength={60}
                      required
                      placeholder="Choose or type a category"
                      value={score.part}
                      onChange={(e) => changePart({ part: e.target.value })}
                    />
                    <label className="part-picker" title="Choose a category">
                      <ChevronDown size={17} />
                      <select
                        aria-label="Choose a category"
                        value={score.part}
                        onChange={(e) => {
                          changePart({ part: e.target.value })
                          if (!e.target.value) partField.current?.focus()
                        }}
                      >
                        {[...new Set([...parts, score.part])].filter(Boolean).map((name) => (
                          <option value={name} key={name}>
                            {name}
                          </option>
                        ))}
                        <option value="">Custom category</option>
                      </select>
                    </label>
                  </div>
                </div>
              )}
            </fieldset>
            {!resource && (
              <section className="part-editor" aria-label="Instrument parts">
                <div className="part-heading">
                  <h3>{multiple ? 'Instrument parts' : 'Instrument part'}</h3>
                  <button
                    type="button"
                    className="secondary"
                    disabled={locked || scores.length >= 100}
                    onClick={addPart}
                  >
                    <Plus size={17} /> Add part
                  </button>
                </div>
                {multiple && (
                  <div className="part-list" role="group" aria-label="Select part to edit">
                    {scores.map((s, i) => (
                      <button
                        type="button"
                        key={s.id}
                        ref={editing === s.id ? currentButton : null}
                        aria-pressed={editing === s.id}
                        disabled={locked}
                        onClick={() => selectPart(s.id)}
                      >
                        <strong>{s.part.trim() || 'Part ' + (i + 1)}</strong>
                        <small>
                          {s.id === mine && 'My part · '}
                          {plural(s.pages.length, 'page')}
                        </small>
                      </button>
                    ))}
                  </div>
                )}
                <fieldset disabled={locked} className="part-fields">
                  <div className="part-input">
                    <input
                      ref={partField}
                      aria-label="Instrument part"
                      maxLength={120}
                      placeholder="Choose or type a part"
                      value={score.part}
                      onChange={(e) => changePart({ part: e.target.value })}
                    />
                    <label className="part-picker" title="Choose an instrument part">
                      <ChevronDown size={17} />
                      <select
                        aria-label="Choose an instrument part"
                        value={score.part}
                        onChange={(e) => changePart({ part: e.target.value })}
                      >
                        <option value="">{multiple ? 'Custom name' : 'No part'}</option>
                        {[...new Set([...partPresets, ...parts, score.part])]
                          .filter(Boolean)
                          .map((v) => (
                            <option key={v} value={v} disabled={otherNames.has(partKey(v))}>
                              {v}
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>
                  {mine === editing ? (
                    <span className="mine-part">
                      <UserRoundCheck size={18} /> My part
                    </span>
                  ) : (
                    <button
                      className="plain"
                      type="button"
                      onClick={() => {
                        setMine(editing)
                        dirty(true)
                      }}
                    >
                      <UserRound size={18} /> Set as my part
                    </button>
                  )}
                  {multiple && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Remove part"
                      title="Remove part"
                      onClick={() => setRemoving(true)}
                    >
                      <Trash2 size={18} />
                    </button>
                  )}
                </fieldset>
              </section>
            )}
            <input
              ref={picker}
              type="file"
              aria-label={resource ? 'Upload resource pages' : 'Upload sheet music'}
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
              className={
                'drop' + (drag ? ' dragging' : '') + (score.pages.length ? ' compact' : '')
              }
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
              {score.pages.length ? <Plus /> : <UploadCloud size={26} />}
              <strong>{score.pages.length ? 'Add more pages' : 'Choose PDFs or images'}</strong>
              {!score.pages.length && (
                <span>
                  {resource
                    ? 'Combine PDFs and photos into one resource, up to 500 pages.'
                    : 'Drop files here or select multiple photos for this part.'}
                </span>
              )}
            </button>
            {score.pages.length > 0 && (
              <div className="uploaded" key={score.id}>
                <button
                  type="button"
                  className="more-fields"
                  aria-expanded={showPages}
                  onClick={() => setShowPages(!showPages)}
                >
                  <ChevronDown size={18} />
                  {showPages ? 'Hide pages' : 'Manage pages'} ({score.pages.length})
                </button>
                {showPages && (
                  <div className="thumbnails">
                    {score.pages.map((s, i) => (
                      <div
                        className="thumb"
                        key={s}
                        draggable={!locked}
                        onDragOver={(e) => e.preventDefault()}
                        onDragStart={(e) =>
                          e.dataTransfer.setData('application/x-valve', String(i))
                        }
                        onDrop={(e) => {
                          const num = e.dataTransfer.getData('application/x-valve')
                          if (/^\d+$/.test(num) && +num < score.pages.length && !locked) {
                            e.preventDefault()
                            changePart({ pages: move(score.pages, +num, i) })
                          }
                        }}
                      >
                        <div className="thumb-image">
                          <img
                            draggable={false}
                            src={imageURL(s)}
                            alt={'Page ' + (i + 1)}
                            loading="lazy"
                            decoding="async"
                          />
                          <span>{i + 1}</span>
                        </div>
                        <div>
                          {[
                            {
                              icon: ChevronLeft,
                              title: 'Move earlier',
                              fn: () => changePart({ pages: move(score.pages, i, i - 1) }),
                              disabled: !i,
                            },
                            {
                              icon: ChevronRight,
                              title: 'Move later',
                              fn: () => changePart({ pages: move(score.pages, i, i + 1) }),
                              disabled: i === score.pages.length - 1,
                            },
                            { icon: RotateCw, title: 'Rotate', fn: () => rotate(i) },
                            {
                              icon: Trash2,
                              title: 'Remove',
                              fn: () => changePart({ pages: score.pages.filter((v) => v !== s) }),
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
                )}
              </div>
            )}
            {!resource && <RecordingFields draft={audio} disabled={locked} />}
            <fieldset disabled={saving} className="edit-fields">
              {!resource && (
                <>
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
                </>
              )}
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
                {notesLabel}
              </button>
              {expand && (
                <>
                  <label className="field span">
                    <textarea
                      aria-label={notesLabel}
                      rows={3}
                      maxLength={8000}
                      placeholder={
                        resource
                          ? 'Page numbers, exercises, practice goals…'
                          : 'Cues, cuts, tempo changes…'
                      }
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
              {original ? 'Save changes' : 'Save ' + itemName}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
