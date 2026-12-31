import type { Metadata, Viewport } from 'next'
import './globals.css'
import './editor.css'
import './account.css'
import './stand.css'
import './recordings.css'

export const metadata: Metadata = {
  title: 'Valve · Trumpet Library',
  description: 'Organize your trumpet sheet music and perform from a full-screen music stand.',
  icons: { icon: '/favicon.svg', apple: '/favicon.svg' },
  appleWebApp: { capable: true, title: 'Valve', statusBarStyle: 'default' },
}
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
