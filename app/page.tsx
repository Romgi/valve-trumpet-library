import { notFound } from 'next/navigation'
import Account from './Account'
import Library from './Library'
import { libraryAccess, audience, visibleLibrary } from './access'
import { fetchLibrary } from './storage'

export const dynamic = 'force-dynamic'

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[]; signin?: string | string[] }>
}) {
  if (!(await libraryAccess())) notFound()
  const { user, allowed } = await audience()
  const params = await searchParams
  const retry = !user.email && params.signin === 'retry'
  return (
    <>
      {allowed ? (
        <Library
          user={user}
          initial={visibleLibrary(await fetchLibrary(), user)}
          startInResources={params.view === 'resources'}
          retry={retry}
        />
      ) : (
        <main className="sign-in-page">
          <div className="brand">
            <img src="/favicon.svg" alt="" /> Valve
          </div>
          <Account user={user} required retry={retry} />
        </main>
      )}
      <div className="privacy-link">
        <a href="/privacy">Privacy policy</a>
      </div>
    </>
  )
}
