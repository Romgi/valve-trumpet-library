import type { Metadata } from 'next'
import { ArrowLeft } from 'lucide-react'
import styles from './privacy.module.css'

export const metadata: Metadata = {
  title: 'Privacy policy · Valve',
  description: 'How Valve handles library access, Google sign-in and reading preferences.',
}

export default function Privacy() {
  return (
    <>
      <header className={styles.header}>
        <div className="wrap">
          <span className="brand">
            <img src="/favicon.svg" alt="" />
            Valve
          </span>
          <a href="/">
            <ArrowLeft size={18} aria-hidden="true" />
            Back to library
          </a>
        </div>
      </header>
      <main className={styles.policy}>
        <h1>Privacy policy</h1>
        <p>
          Valve is a trumpet sheet music library. The owner controls who can read it. Only the owner
          can add, edit or delete material and change access settings.
        </p>
        <section>
          <h2>Who can see the music</h2>
          <p>
            When the library is public, anyone with the link can view all scores, instrument parts,
            setlists and resources without signing in. When the owner restricts access, readers must
            sign in with an approved Google account. Personal notes, dates received and dates last
            played are hidden from readers.
          </p>
          <p>
            The owner manages a private list of approved reader email addresses. Removing an address
            from the list only limits access while the library is restricted.
          </p>
        </section>
        <section>
          <h2>Recordings</h2>
          <p>
            Recordings are private to the owner by default. The owner can share individual
            recordings with everyone who can view the piece. Listeners can then see the recording
            name and play the stored audio file, which may contain embedded information such as
            artist names. Valve converts WAV and FLAC files to MP3 on your device before upload when
            this reduces their size. Turning off sharing blocks new requests. It cannot recall audio
            already received by a listener.
          </p>
        </section>
        <section>
          <h2>Google sign-in</h2>
          <p>
            Valve checks your email address, its verification status and your Google account ID to
            identify you and determine your access. Valve does not store your Google sign-in
            credential. Signing in does not give Valve access to your email messages or Google Drive
            files.
          </p>
          <p>
            A temporary cookie connects your sign-in attempt to this browser for up to 10 minutes.
            After sign-in, a signed session cookie holds your email address and Google account ID
            for up to seven days. Choosing <strong>Sign out</strong> clears the session in this
            browser.
          </p>
        </section>
        <section>
          <h2>What stays on this device</h2>
          <p>
            Valve saves your library layout, sorting preferences, reader settings and last page for
            each score in this browser. These stay here when you sign out. To remove them, clear
            site data for Valve in your browser settings. This also signs you out.
          </p>
        </section>
        <section>
          <h2>Service providers</h2>
          <p>
            Vercel hosts Valve and handles requests for the library. Google provides sign-in and
            private cloud storage for scores, recordings, the catalog and access settings. For
            details on how each provider handles information, see the{' '}
            <a href="https://vercel.com/legal/privacy-notice">Vercel Privacy Notice</a> and the{' '}
            <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.
          </p>
        </section>
        <section>
          <h2>Questions and removal requests</h2>
          <p>
            To ask a privacy question or request removal of your email address from the approved
            reader list, contact the library owner using the support email shown on Valve’s Google
            consent screen.
          </p>
        </section>
      </main>
    </>
  )
}
