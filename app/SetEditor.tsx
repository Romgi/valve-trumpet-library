import { useRef, useState } from 'react'
import { ChevronUp, ChevronDown, Plus, X, Search } from 'lucide-react'
import { Modal, errorText } from './Common'
import { assignedPart, move, normalize, partsOf, type Piece, type Setlist } from './music'
import { Cover } from './Print'
import { partLabel } from './parts'

export default function SetEditor({
  original,
  pieces,
  include,
  close,
  save,
}: {
  original?: Setlist
  pieces: Piece[]
  include?: Piece
  close: () => void
  save: (s: Setlist) => Promise<void>
}) {
  // Keep retries on the same record if the save response gets interrupted.
  const [identity] = useState(() => ({
    id: original?.id ?? crypto.randomUUID(),
    added: original?.added ?? Date.now(),
    revision: original?.revision ?? 0,
  }))
  const [title, setTitle] = useState(original?.title || '')
  const [selected, setSelected] = useState(
    () =>
      original?.items.filter((id) => pieces.some((p) => p.id === id)) ||
      (include ? [include.id] : []),
  )
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState('')
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (saving.current) return
    if (!title.trim() || !selected.length) {
      setError('Give your setlist a name and choose at least one piece.')
      return
    }
    saving.current = true
    setBusy(true)
    setError('')
    try {
      await save({
        kind: 'set',
        ...identity,
        title,
        items: selected,
      })
    } catch (e) {
      saving.current = false
      setError(errorText(e))
      setBusy(false)
    }
  }
  const matches = pieces.filter(
    (p) =>
      !selected.includes(p.id) &&
      normalize(
        [
          p.title,
          p.composer,
          ...partsOf(p).flatMap((s) => [s.part, partLabel(s.part)]),
          ...p.bands,
        ].join(' '),
      ).includes(normalize(query)),
  )
  return (
    <Modal wide title={original ? 'Edit setlist' : 'New setlist'} close={close} busy={busy}>
      <form onSubmit={submit}>
        <div className="editor-body" inert={busy}>
          <label className="field">
            Setlist name
            <input
              required
              value={title}
              maxLength={220}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Spring concert"
            />
          </label>
          {selected.length > 0 && (
            <div className="set-section">
              <h3>Playing order</h3>
              {selected.map((id, i) => {
                const p = pieces.find((p) => p.id === id)!
                return (
                  <div className="set-edit" key={id}>
                    <span>{i + 1}</span>
                    <Cover piece={p} />
                    <strong>
                      {p.title}
                      <small>{assignedPart(p).part}</small>
                    </strong>
                    <button
                      className="icon-btn"
                      type="button"
                      aria-label="Move up"
                      disabled={!i}
                      onClick={() => setSelected(move(selected, i, i - 1))}
                    >
                      <ChevronUp />
                    </button>
                    <button
                      className="icon-btn"
                      type="button"
                      aria-label="Move down"
                      disabled={i === selected.length - 1}
                      onClick={() => setSelected(move(selected, i, i + 1))}
                    >
                      <ChevronDown />
                    </button>
                    <button
                      className="icon-btn"
                      type="button"
                      aria-label={'Remove ' + p.title}
                      onClick={() => setSelected(selected.filter((v) => v !== id))}
                    >
                      <X />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          <div className="set-section">
            <h3>Add music</h3>
            <label className="search">
              <Search />
              <input
                aria-label="Search pieces"
                value={query}
                placeholder="Search pieces"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault()
                }}
              />
            </label>
            {matches.map((p) => (
              <button
                type="button"
                key={p.id}
                className="set-edit add"
                onClick={() => {
                  setSelected([...selected, p.id])
                  setQuery('')
                }}
              >
                <Cover piece={p} />
                <strong>
                  {p.title}
                  <small>{[p.composer, assignedPart(p).part].filter(Boolean).join(' · ')}</small>
                </strong>
                <Plus />
              </button>
            ))}
            {!matches.length && (
              <p>
                {pieces.length === selected.length
                  ? 'All library pieces selected.'
                  : 'No matching pieces.'}
              </p>
            )}
          </div>
        </div>
        <div className="dialog-footer">
          {error && <span role="alert">{error}</span>}
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Save setlist
          </button>
        </div>
      </form>
    </Modal>
  )
}
