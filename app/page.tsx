import { notFound } from 'next/navigation'
import Library from './Library'
import { libraryAccess } from './access'
import { fetchLibrary } from './storage'

export const dynamic = 'force-dynamic'

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[] }>
}) {
  if (!(await libraryAccess())) notFound()
  const startInResources = (await searchParams).view === 'resources'
  const name = process.env.VALVE_OWNER_NAME?.trim() || 'Library owner'
  const initials = name
    .split(/[. _-]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
  return (
    <Library
      name={name}
      initials={initials}
      initial={await fetchLibrary()}
      startInResources={startInResources}
    />
  )
}
