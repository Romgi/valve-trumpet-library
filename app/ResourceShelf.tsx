import { useEffect, useState, type RefObject, type ReactNode } from 'react'
import {
  ArrowDownWideNarrow,
  BookOpen,
  Ellipsis,
  Files,
  LibraryBig,
  Pin,
  Search,
  X,
} from 'lucide-react'
import { Select } from './Common'
import { compareStrings, normalize, plural, type Resource } from './music'
import { Cover } from './Print'
import { asScore, categories, findResources, lastPage, type ReadingHistory } from './resources'

const sorts = [
  ['new', 'Newest first'],
  ['used', 'Last opened'],
  ['title', 'Title A–Z'],
  ['author', 'Author'],
  ['pages', 'Most pages'],
]

function Books() {
  return (
    <svg aria-hidden="true" viewBox="0 0 206 124" className="book-print">
      <rect x="19" y="38" width="25" height="74" rx="3" fill="#f34624" />
      <path d="M19 54h25m-25 42h25" stroke="#fff1cf" strokeWidth="4" />
      <rect x="44" y="9" width="38" height="103" rx="3" fill="#19191b" />
      <path d="M44 27h38m-38 66h38" stroke="#ffbd29" strokeWidth="3" />
      <path d="M68 68V43l7 7" stroke="#fff1cf" strokeWidth="3" fill="none" />
      <ellipse cx="62" cy="69" rx="8" ry="5.7" fill="#fff1cf" transform="rotate(-23 62 69)" />
      <rect x="82" y="23" width="20" height="89" rx="2" fill="#ffbd29" />
      <path d="M86 36h12m-12 5h12m-12 5h12" stroke="#19191b" strokeWidth="2" />
      <g transform="translate(101 26) rotate(-20)">
        <rect width="30" height="92" rx="3" fill="#2b837f" />
        <circle cx="15" cy="21" r="8" fill="#fff1cf" />
        <path d="M0 63h30M0 73h30" stroke="#19191b" strokeWidth="5" />
      </g>
      <path d="M150 43l24-6 16 69-24 6z" fill="#533e9b" />
      <path d="M155 54l17-4-12 17zM161 81l17-4-12 17z" fill="#f1b0b8" />
      <path d="M7 113h192" stroke="#19191b" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export default function Resources({
  admin,
  resources,
  recent,
  search,
  changeSearch,
  category,
  changeCategory,
  reset,
  searchRef,
  grid,
  views,
  busy,
  open,
  details,
  pin,
  add,
}: {
  admin: boolean
  resources: Resource[]
  recent: ReadingHistory
  search: string
  changeSearch: (value: string) => void
  category: string
  changeCategory: (value: string) => void
  reset: () => void
  searchRef: RefObject<HTMLInputElement | null>
  grid: boolean
  views: ReactNode
  busy: boolean
  open: (r: Resource) => void
  details: (r: Resource) => void
  pin: (r: Resource) => void
  add: () => void
}) {
  const sortKey = admin ? 'valve-resource-sort' : 'valve-reader-resource-sort'
  const sortChoices = admin ? sorts : sorts.filter(([key]) => key !== 'new')
  const [sort, setSort] = useState(admin ? 'new' : 'title')
  useEffect(() => {
    try {
      const saved = localStorage.getItem(sortKey)
      if (saved && sortChoices.some(([id]) => id === saved)) setSort(saved)
    } catch {}
  }, [])
  const types = categories(resources).sort(compareStrings)
  const selected = types.find((name) => normalize(name) === normalize(category)) || ''
  const results = findResources(resources, search, selected, sort, recent)
  if (!resources.length)
    return (
      <section className="empty resource-empty">
        <Books />
        <h2>{admin ? 'Study books, scales and more' : 'No resources yet'}</h2>
        {!admin && <p>Shared study books and scale sheets will appear here.</p>}
        {admin && (
          <>
            <p>
              Keep your practice materials together. Add PDFs or photos and pick up where you left
              off on this device.
            </p>
            <button className="secondary" onClick={add}>
              Add your first resource
            </button>
          </>
        )}
      </section>
    )
  return (
    <>
      <div className="toolbar resource-toolbar">
        <div className="search">
          <Search size={21} />
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(e) => changeSearch(e.target.value)}
            aria-label="Search resources"
            placeholder={admin ? 'Search by title, author or notes' : 'Search by title or author'}
          />
          {search && (
            <button
              className="icon-btn"
              aria-label="Clear search"
              onClick={() => {
                changeSearch('')
                searchRef.current?.focus()
              }}
            >
              <X size={17} />
            </button>
          )}
        </div>
        <Select
          label="Filter by category"
          value={selected}
          change={changeCategory}
          icon={<LibraryBig size={19} />}
          options={[['', 'All types'], ...types.map((name) => [name, name])]}
        />
        <Select
          label="Sort resources"
          value={sort}
          change={(v) => {
            setSort(v)
            try {
              localStorage.setItem(sortKey, v)
            } catch {}
          }}
          icon={<ArrowDownWideNarrow size={19} />}
          options={sortChoices}
        />
        {views}
      </div>
      {(search || selected) && (
        <div className="result-bar">
          <span role="status">
            {plural(results.length, 'resource')}
            {selected && ' · ' + selected}
          </span>
          <button onClick={reset}>
            Clear filters <X size={15} />
          </button>
        </div>
      )}
      {!results.length ? (
        <section className="empty">
          <Search />
          <h2>No matching resources</h2>
          <p>Try a different title, author or category.</p>
          <button className="secondary" onClick={reset}>
            Clear filters
          </button>
        </section>
      ) : (
        <div className={(grid ? 'gallery' : 'rows') + ' resources'}>
          {!grid && (
            <div className="columns">
              <span>Resource</span>
              <span>Author</span>
              <span>Category</span>
              <span>Pages</span>
            </div>
          )}
          {results.map((r) => {
            const page = lastPage(r, recent)
            const action = page ? 'Resume on page ' + (page + 1) : 'Open resource'
            const pinLabel = r.favorite ? 'Unpin' : 'Pin to top'
            return (
              <article key={r.id} className="entry">
                <button
                  className="play"
                  aria-label={action + ' · ' + r.title}
                  title={action}
                  onClick={() => open(r)}
                >
                  <span className="cover">
                    <Cover piece={asScore(r)} />
                    <span className={'perform-hint' + (page ? ' resume' : '')}>
                      <BookOpen size={16} /> {page ? 'Page ' + (page + 1) : 'Open'}
                    </span>
                  </span>
                  <strong>{r.title}</strong>
                  <span className="byline">{r.author}</span>
                </button>
                <button
                  className="icon-btn more"
                  aria-label={'Options for ' + r.title}
                  title="Resource details and options"
                  onClick={() => details(r)}
                >
                  <Ellipsis size={22} />
                </button>
                {admin && (
                  <button
                    className="icon-btn star pin"
                    disabled={busy}
                    aria-pressed={r.favorite}
                    aria-label={pinLabel + ' · ' + r.title}
                    title={pinLabel}
                    onClick={() => pin(r)}
                  >
                    <Pin size={17} fill={r.favorite ? 'currentColor' : 'none'} />
                  </button>
                )}
                <div className="meta">
                  <button
                    className="band"
                    title={'Filter by ' + r.category}
                    onClick={() =>
                      changeCategory(
                        normalize(selected) === normalize(r.category) ? '' : r.category,
                      )
                    }
                  >
                    <BookOpen size={15} />
                    <span>{r.category}</span>
                  </button>
                  <span className="count">
                    <Files size={15} />
                    {grid
                      ? plural(r.pages.length, 'page')
                      : page
                        ? page + 1 + ' / ' + r.pages.length
                        : r.pages.length}
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </>
  )
}
