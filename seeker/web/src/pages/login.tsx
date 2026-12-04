import { useEffect, useState } from 'react'
import type { AuthState } from '../../../shared/types.ts'
import { Button, Input } from '../components/ui.tsx'
import { api } from '../lib/api.ts'

export function LoginPage({ auth, onLoggedIn }: { auth?: AuthState; onLoggedIn: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(() => new URLSearchParams(window.location.search).get('auth_error'))
  const [busy, setBusy] = useState(false)

  const methods = auth?.methods ?? { password: true, oidc: null, proxy: false }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (!params.has('auth_error')) return
    params.delete('auth_error')
    const query = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`)
  }, [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.post('/auth/login', { password })
      onLoggedIn()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center px-6">
      <div className="w-full max-w-80">
        <div className="mb-8 flex flex-col items-center gap-3">
          <svg viewBox="0 0 64 64" className="size-10" aria-hidden>
            <rect width="64" height="64" rx="14" className="fill-fg" />
            <circle cx="29" cy="29" r="14" fill="none" strokeWidth="5" className="stroke-inverse" />
            <circle cx="29" cy="29" r="3.5" className="fill-inverse" />
            <path d="M39.5 39.5l9 9" strokeWidth="5" strokeLinecap="round" className="stroke-inverse" />
          </svg>
          <h1 className="text-lg font-semibold tracking-tight">Sign in to Seeker</h1>
        </div>

        {methods.oidc && (
          <a
            href="/api/auth/oidc/login"
            className="inline-flex h-8.5 w-full items-center justify-center rounded-md bg-fg px-3.5 text-13 font-medium text-inverse transition-opacity hover:opacity-90"
          >
            Sign in with {methods.oidc.name}
          </a>
        )}

        {methods.oidc && methods.password && (
          <div className="my-5 flex items-center gap-3 text-12 text-subtle">
            <span className="h-px flex-1 bg-line" />
            <span>or</span>
            <span className="h-px flex-1 bg-line" />
          </div>
        )}

        {methods.password && (
          <form onSubmit={submit}>
            <label className="mb-1.5 block text-12.5 font-medium text-muted" htmlFor="password">
              Password
            </label>
            <Input
              id="password"
              type="password"
              autoFocus={!methods.oidc}
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Button
              type="submit"
              variant={methods.oidc ? 'secondary' : 'primary'}
              className="mt-4 w-full"
              loading={busy}
              disabled={!password}
            >
              Sign in
            </Button>
          </form>
        )}

        {!methods.oidc && !methods.password && methods.proxy && (
          <p className="text-center text-13 text-muted">Sign in through your authentication proxy to continue.</p>
        )}

        {error && <p className="mt-3 text-center text-12.5 text-bad">{error}</p>}
      </div>
    </div>
  )
}
