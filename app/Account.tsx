'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CircleHelp, Metronome, Plus, Trash2 } from 'lucide-react'
import { errorText, Modal, Select } from './Common'
import { request } from './music'
import type { Viewer } from './permissions'

type GoogleButton = {
  initialize: (options: {
    client_id: string
    nonce: string
    ux_mode: 'redirect' | 'popup'
    login_uri: string
    callback: (response: { credential: string }) => void
  }) => void
  renderButton: (
    parent: HTMLElement,
    options: { theme: 'outline'; size: 'large'; width: number },
  ) => void
}

let googleScript: Promise<GoogleButton> | undefined

// Load the Google client only on a sign-in surface.
function loadGoogle() {
  if (googleScript) return googleScript
  googleScript = new Promise<GoogleButton>((resolve, reject) => {
    const script = document.createElement('script')
    const failed = () => {
      clearTimeout(timer)
      script.remove()
      googleScript = undefined
      reject(new Error('Google sign-in couldn’t load. Check your connection and try again.'))
    }
    const timer = window.setTimeout(failed, 15000)
    script.src = 'https://accounts.google.com/gsi/client'
    script.referrerPolicy = 'strict-origin-when-cross-origin'
    script.async = true
    script.onerror = failed
    script.onload = () => {
      clearTimeout(timer)
      const google = (window as Window & { google?: { accounts?: { id?: GoogleButton } } }).google
      if (google?.accounts?.id) resolve(google.accounts.id)
      else failed()
    }
    document.head.appendChild(script)
  })
  return googleScript
}

type Lock = { busy: boolean; setBusy: (value: boolean) => void }

function SignIn({ busy, setBusy, retry }: Lock & { retry?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const button = host.current!
    const ctrl = new AbortController()
    let submitted = false
    setReady(false)
    setError('')
    async function connect() {
      const { clientId, nonce } = await request<{ clientId: string; nonce: string }>(
        '/api/session',
        {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl.signal,
        },
      )
      if (ctrl.signal.aborted) return
      if (!clientId || !nonce) throw new Error('Google sign-in is temporarily unavailable.')
      const google = await loadGoogle()
      if (ctrl.signal.aborted) return
      google.initialize({
        client_id: clientId,
        ux_mode: retry ? 'popup' : 'redirect',
        login_uri: window.location.origin + '/api/session/google',
        nonce,
        callback: async ({ credential }) => {
          if (ctrl.signal.aborted || submitted) return
          submitted = true
          setBusy(true)
          try {
            await request('/api/session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ credential }),
            })
            window.location.replace('/')
          } catch (e) {
            setError(errorText(e))
            setBusy(false)
          }
        },
      })
      google.renderButton(button, {
        theme: 'outline',
        size: 'large',
        width: Math.min(400, button.clientWidth),
      })
      setReady(true)
    }
    connect().catch((e) => {
      if (!ctrl.signal.aborted) setError(errorText(e))
    })
    return () => {
      ctrl.abort()
      button.replaceChildren()
    }
  }, [attempt, setBusy, retry])
  return (
    <div className="account-login">
      {retry && !busy && !error && (
        <p role="alert">
          Google couldn’t complete sign-in. Try again in a pop-up with a Gmail or Google Workspace
          account.
        </p>
      )}
      <div ref={host} hidden={busy || !!error} />
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button className="secondary" onClick={() => setAttempt((i) => i + 1)}>
            Try again
          </button>
        </>
      ) : busy || !ready ? (
        <p className="caption" role="status">
          {busy ? 'Signing in…' : 'Loading Google sign-in…'}
        </p>
      ) : null}
    </div>
  )
}

type Access = { readers: string[]; publicRead: boolean }
type Change =
  { action: 'add' | 'remove'; email: string } | { action: 'visibility'; publicRead: boolean }

function AccessControl({ admin, busy, setBusy }: Lock & { admin: string }) {
  const [access, setAccess] = useState<Access>()
  const list = access?.readers
  const [publish, setPublish] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [email, setEmail] = useState('')
  const [removing, setRemoving] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const pending = useRef(false)
  useEffect(() => {
    const ctrl = new AbortController()
    setError('')
    request<Access>('/api/access', { method: 'GET', cache: 'no-store', signal: ctrl.signal })
      .then((settings) => {
        if (!ctrl.signal.aborted) setAccess(settings)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorText(e))
      })
    return () => ctrl.abort()
  }, [attempt])

  async function update(change: Change) {
    if (busy || pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    setMessage('Updating access…')
    try {
      const result = await request<Access>('/api/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      })
      setAccess(result)
      setRemoving('')
      setPublish(false)
      if (change.action === 'visibility') {
        setMessage(
          result.publicRead
            ? 'Anyone with the link can now view the library.'
            : 'Only approved accounts can now view the library.',
        )
      } else if (change.action === 'add') {
        setEmail('')
        setMessage('Approved ' + change.email + ' for read-only access.')
      } else {
        setMessage('Removed ' + change.email + ' from approved accounts.')
      }
    } catch (e) {
      setError(errorText(e))
      setMessage('')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!list || busy || publish) return
    const address = email.trim().toLowerCase()
    setMessage('')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))
      return setError('Enter a valid Google account email.')
    if (address === admin.toLowerCase())
      return setError('This account is already the administrator.')
    if (list.includes(address)) return setError('This account is already approved.')
    void update({ email: address, action: 'add' })
  }
  return (
    <section className="account-readers" aria-labelledby="reader-heading">
      <h3 id="reader-heading">Who can view</h3>
      {access && (
        <>
          <div className="account-visibility" inert={busy || publish}>
            <Select
              label="Who can view"
              value={access.publicRead ? 'public' : 'restricted'}
              options={[
                ['public', 'Anyone with the link'],
                ['restricted', 'Only approved accounts'],
              ]}
              change={(value) => {
                setError('')
                setMessage('')
                setRemoving('')
                if (value === 'public') setPublish(true)
                else void update({ action: 'visibility', publicRead: false })
              }}
            />
          </div>
          {publish ? (
            <div className="account-confirm" role="group" aria-label="Confirm public access">
              <p className="caption">
                Anyone with the link will be able to view the library without signing in. Only you
                can edit.
              </p>
              <div className="row-end">
                <button className="secondary" disabled={busy} onClick={() => setPublish(false)}>
                  Cancel
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => update({ action: 'visibility', publicRead: true })}
                >
                  Make public
                </button>
              </div>
            </div>
          ) : (
            <p className="caption">
              {access.publicRead
                ? 'Anyone can read without signing in. The approved list only applies when access is restricted.'
                : 'Only you and approved readers can view the library after signing in.'}{' '}
              Only you can edit.
            </p>
          )}
        </>
      )}
      {list && !publish && (
        <>
          <h3 className="account-list-title">Approved readers</h3>
          <p className="caption">
            Add a Gmail or Google Workspace address. No invitation email is sent.
          </p>
          <form onSubmit={submit} className="account-add">
            <label className="field">
              Google account email
              <input
                type="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="name@example.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setError('')
                  setMessage('')
                  setRemoving('')
                }}
                disabled={busy}
                required
                maxLength={254}
              />
            </label>
            <button className="primary" aria-label="Add reader" disabled={busy || !email.trim()}>
              <Plus size={17} /> Add
            </button>
          </form>
        </>
      )}
      {!!error && (
        <>
          <p role="alert">{error}</p>
          {!list && (
            <button className="secondary" onClick={() => setAttempt((i) => i + 1)}>
              Try again
            </button>
          )}
        </>
      )}
      <p role="status" className="caption">
        {message ||
          (!list && !error
            ? 'Loading access settings…'
            : list?.length === 0 && !publish && !error
              ? 'No approved readers yet.'
              : '')}
      </p>
      {!!list?.length && !publish && (
        <ul className="reader-list">
          {list.map((address) => (
            <li key={address}>
              <span>{address}</span>
              {removing === address ? (
                <div className="account-confirm">
                  <p className="caption">
                    {access?.publicRead
                      ? 'Remove this account from the list? They can still view the library while it’s public.'
                      : 'Remove library access for this Google account?'}
                  </p>
                  <div className="row-end">
                    <button disabled={busy} className="secondary" onClick={() => setRemoving('')}>
                      Cancel
                    </button>
                    <button
                      disabled={busy}
                      className="danger"
                      aria-label={'Confirm removal of ' + address}
                      onClick={() => update({ email: address, action: 'remove' })}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="plain red"
                  disabled={busy}
                  aria-label={'Remove reader ' + address}
                  onClick={() => {
                    setRemoving(address)
                    setMessage('')
                    setError('')
                  }}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

type AccountProps = {
  user: Viewer
  retry?: boolean
} & (
  | { required: true }
  | {
      close: () => void
      help: () => void
      metronome: () => void
      clearSamples?: () => void
      required?: false
    }
)

export default function Account(props: AccountProps) {
  const { user, required } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function signOut() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await request('/api/session', { method: 'DELETE' })
      try {
        localStorage.setItem('valve-signed-out', String(Date.now()))
      } catch {}
      window.location.reload()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const role = {
    admin: 'Administrator',
    reader: 'Reader · View only',
    viewer: required ? 'Access required' : 'View only',
  }[user.role]
  const title = user.email ? role : required ? 'Sign in to Valve' : 'View only'
  const identity = (
    <>
      <div className="account-heading">
        <div>
          {required ? <h2>{title}</h2> : <h3>{title}</h3>}
          {user.email && <p className="caption">{user.email}</p>}
        </div>
        {user.email && !required && (
          <button disabled={busy} className="secondary" onClick={signOut}>
            Sign out
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!user.email ? (
        <>
          <p className="caption">
            {required
              ? 'Use the Gmail or Google Workspace account approved by the library owner.'
              : 'Anyone with the link can view the library. Only the administrator can edit.'}
          </p>
          <SignIn busy={busy} setBusy={setBusy} retry={props.retry} />
        </>
      ) : user.role === 'viewer' && required ? (
        <p className="caption">
          Ask the library owner to approve this email, or sign out and try a different Google
          account.
        </p>
      ) : null}
    </>
  )
  if (required) {
    return (
      <section className="account account-gate" aria-label="Library access">
        {identity}
        {user.email && (
          <button disabled={busy} className="secondary full" onClick={signOut}>
            Sign out
          </button>
        )}
      </section>
    )
  }
  const { close, help, metronome, clearSamples } = props
  return (
    <Modal title="Library settings" close={close} busy={busy}>
      <div className="account">
        {identity}
        {user.role === 'admin' && user.email && (
          <AccessControl admin={user.email} busy={busy} setBusy={setBusy} />
        )}
        <div className="action-list">
          <button disabled={busy} onClick={help}>
            <CircleHelp /> Performance controls
          </button>
          <button disabled={busy} onClick={metronome}>
            <Metronome /> Metronome
          </button>
          {user.role === 'admin' && clearSamples && (
            <button disabled={busy} onClick={clearSamples}>
              <Trash2 /> Remove practice arrangements
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
