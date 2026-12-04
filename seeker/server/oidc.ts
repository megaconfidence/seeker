import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKeyInput } from 'node:crypto'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { config } from './config.ts'
import { logger } from './log.ts'
import { errorMessage } from './util.ts'

const log = logger('oidc')
const STATE_COOKIE = 'seeker_oidc'
const STATE_TTL_MS = 10 * 60_000
const CACHE_TTL_MS = 15 * 60_000
const CLOCK_SKEW_S = 60

interface Discovery {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  userinfo_endpoint?: string
}

type Jwk = JsonWebKeyInput['key'] & {
  kid?: string
  use?: string
  alg?: string
  kty?: string
}

interface PendingLogin {
  nonce: string
  verifier: string
  redirectUri: string
  expiresAt: number
}

const discoveryCache = new Map<string, { doc: Discovery; expiresAt: number }>()
const jwksCache = new Map<string, { keys: Jwk[]; expiresAt: number }>()
const pending = new Map<string, PendingLogin>()

export class OidcError extends Error {}

function normalizedIssuer(url: string): string {
  return url.replace(/\/+$/, '')
}

function originOf(c: Context): string {
  if (config.publicUrl) return config.publicUrl
  const url = new URL(c.req.url)
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || url.protocol.replace(/:$/, '')
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host')?.trim() || url.host
  return `${proto}://${host}`
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) })
  const text = await response.text()
  if (!response.ok) throw new OidcError(`Provider returned HTTP ${response.status}`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new OidcError('Provider returned invalid JSON')
  }
}

async function discover(): Promise<Discovery> {
  const issuer = normalizedIssuer(config.oidc.issuer)
  const cached = discoveryCache.get(issuer)
  if (cached && cached.expiresAt > Date.now()) return cached.doc
  const doc = await fetchJson<Discovery>(`${issuer}/.well-known/openid-configuration`, {
    headers: { Accept: 'application/json' },
  })
  if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new OidcError('OIDC discovery document is missing required endpoints')
  }
  // Authentik includes a trailing slash in its issuer; Keycloak and Authelia usually don't.
  if (normalizedIssuer(doc.issuer) !== issuer) {
    throw new OidcError(`OIDC issuer mismatch: expected ${issuer}, got ${doc.issuer}`)
  }
  discoveryCache.set(issuer, { doc, expiresAt: Date.now() + CACHE_TTL_MS })
  return doc
}

async function loadJwks(uri: string, force = false): Promise<Jwk[]> {
  const cached = jwksCache.get(uri)
  if (!force && cached && cached.expiresAt > Date.now()) return cached.keys
  const data = await fetchJson<{ keys?: Jwk[] }>(uri, { headers: { Accept: 'application/json' } })
  if (!Array.isArray(data.keys)) throw new OidcError('JWKS response has no keys')
  jwksCache.set(uri, { keys: data.keys, expiresAt: Date.now() + CACHE_TTL_MS })
  return data.keys
}

const HASH_ALGS: Record<string, { digest: string | null; ecdsa?: boolean; kty: string }> = {
  RS256: { digest: 'sha256', kty: 'RSA' },
  RS384: { digest: 'sha384', kty: 'RSA' },
  RS512: { digest: 'sha512', kty: 'RSA' },
  ES256: { digest: 'sha256', ecdsa: true, kty: 'EC' },
  ES384: { digest: 'sha384', ecdsa: true, kty: 'EC' },
  ES512: { digest: 'sha512', ecdsa: true, kty: 'EC' },
  EdDSA: { digest: null, kty: 'OKP' },
}

function decodeJsonSegment<T>(segment: string): T {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T
  } catch {
    throw new OidcError('Invalid ID token encoding')
  }
}

function pickKey(keys: Jwk[], kid: string | undefined, kty: string): Jwk | undefined {
  const sigKeys = keys.filter((key) => (!key.use || key.use === 'sig') && key.kty === kty)
  if (kid) return sigKeys.find((key) => key.kid === kid)
  return sigKeys.length === 1 ? sigKeys[0] : undefined
}

interface IdClaims {
  iss?: string
  sub?: string
  aud?: string | string[]
  azp?: string
  exp?: number
  nbf?: number
  nonce?: string
  email?: string
  preferred_username?: string
  name?: string
  groups?: unknown
}

async function verifyIdToken(token: string, doc: Discovery, expectedNonce: string): Promise<IdClaims> {
  const parts = token.split('.')
  if (parts.length !== 3) throw new OidcError('Malformed ID token')
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string]
  const header = decodeJsonSegment<{ alg?: string; kid?: string }>(headerB64)
  const spec = header.alg ? HASH_ALGS[header.alg] : undefined
  if (!spec) throw new OidcError(`Unsupported ID token algorithm: ${header.alg ?? 'none'}`)

  let keys = await loadJwks(doc.jwks_uri)
  let jwk = pickKey(keys, header.kid, spec.kty)
  if (!jwk) {
    // Retry once in case the provider rotated its signing keys since the cache warmed.
    keys = await loadJwks(doc.jwks_uri, true)
    jwk = pickKey(keys, header.kid, spec.kty)
  }
  if (!jwk) throw new OidcError('No matching signing key in provider JWKS')

  const key = createPublicKey({ key: jwk, format: 'jwk' })
  const data = Buffer.from(`${headerB64}.${payloadB64}`)
  const sig = Buffer.from(sigB64, 'base64url')
  const valid = spec.ecdsa
    ? verify(spec.digest, data, { key, dsaEncoding: 'ieee-p1363' }, sig)
    : verify(spec.digest, data, key, sig)
  if (!valid) throw new OidcError('ID token signature check failed')

  const claims = decodeJsonSegment<IdClaims>(payloadB64)
  if (claims.iss !== doc.issuer) throw new OidcError('ID token issuer mismatch')
  const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : []
  if (!audiences.includes(config.oidc.clientId)) throw new OidcError('ID token audience mismatch')
  if (audiences.length > 1 && claims.azp && claims.azp !== config.oidc.clientId) {
    throw new OidcError('ID token authorized party mismatch')
  }
  const now = Math.floor(Date.now() / 1000)
  if (typeof claims.exp !== 'number' || now >= claims.exp + CLOCK_SKEW_S) throw new OidcError('ID token expired')
  if (typeof claims.nbf === 'number' && now + CLOCK_SKEW_S < claims.nbf) throw new OidcError('ID token not yet valid')
  if (!claims.nonce || claims.nonce !== expectedNonce) throw new OidcError('ID token nonce mismatch')
  if (!claims.sub) throw new OidcError('ID token missing subject')
  return claims
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function prunePending(now: number) {
  for (const [state, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(state)
  }
  while (pending.size >= 500) {
    const oldest = pending.keys().next().value
    if (oldest === undefined) break
    pending.delete(oldest)
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export async function startOidcLogin(c: Context): Promise<string> {
  const doc = await discover()
  const now = Date.now()
  prunePending(now)
  const state = randomBytes(24).toString('base64url')
  const nonce = randomBytes(24).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const redirectUri = `${originOf(c)}/api/auth/oidc/callback`
  pending.set(state, { nonce, verifier, redirectUri, expiresAt: now + STATE_TTL_MS })

  const secure = originOf(c).startsWith('https://')
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'Lax',
    secure,
    path: '/api/auth/oidc',
    maxAge: STATE_TTL_MS / 1000,
  })

  const url = new URL(doc.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.oidc.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', config.oidc.scopes)
  url.searchParams.set('state', state)
  url.searchParams.set('nonce', nonce)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

export async function finishOidcLogin(c: Context): Promise<{ user: string }> {
  const providerError = c.req.query('error')
  const providerDesc = c.req.query('error_description')
  const state = c.req.query('state') ?? ''
  const code = c.req.query('code') ?? ''
  const cookieState = getCookie(c, STATE_COOKIE) ?? ''
  deleteCookie(c, STATE_COOKIE, { path: '/api/auth/oidc' })

  if (providerError) throw new OidcError(providerDesc || providerError)
  if (!state || !cookieState || !sameText(state, cookieState)) {
    throw new OidcError('Sign-in state expired or did not match. Try signing in again.')
  }
  const entry = pending.get(state)
  pending.delete(state)
  if (!entry || entry.expiresAt <= Date.now()) {
    throw new OidcError('Sign-in expired. Try signing in again.')
  }
  if (!code) throw new OidcError('Provider did not return an authorization code')

  const doc = await discover()
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: entry.redirectUri,
    client_id: config.oidc.clientId,
    code_verifier: entry.verifier,
  })
  if (config.oidc.clientSecret) form.set('client_secret', config.oidc.clientSecret)

  const tokenRes = await fetchJson<{ id_token?: string; access_token?: string }>(doc.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
  })
  if (!tokenRes.id_token) throw new OidcError('Provider did not return an ID token')

  const claims = await verifyIdToken(tokenRes.id_token, doc, entry.nonce)
  let groups = stringList(claims.groups)
  let email = claims.email?.trim()
  let username = claims.preferred_username?.trim()
  let name = claims.name?.trim()

  // Some providers omit groups or profile claims from the ID token and return them on userinfo.
  const needGroups = config.oidc.allowedGroups.length > 0 && groups.length === 0
  const needUser = !email && !username && !name
  if ((needGroups || needUser) && tokenRes.access_token && doc.userinfo_endpoint) {
    try {
      const info = await fetchJson<IdClaims>(doc.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${tokenRes.access_token}`, Accept: 'application/json' },
      })
      if (!info.sub || info.sub === claims.sub) {
        if (!groups.length) groups = stringList(info.groups)
        email ||= info.email?.trim()
        username ||= info.preferred_username?.trim()
        name ||= info.name?.trim()
      }
    } catch (error) {
      log.warn(`OIDC userinfo request failed: ${errorMessage(error)}`)
    }
  }

  if (config.oidc.allowedUsers.length > 0) {
    const allowed = new Set(config.oidc.allowedUsers.map((item) => item.toLowerCase()))
    const identities = [email, username, claims.sub].filter((item): item is string => !!item).map((item) => item.toLowerCase())
    if (!identities.some((item) => allowed.has(item))) {
      throw new OidcError('Your account isn’t allowed to access Seeker.')
    }
  }
  if (config.oidc.allowedGroups.length > 0) {
    const allowed = new Set(config.oidc.allowedGroups.map((item) => item.toLowerCase()))
    if (!groups.some((group) => allowed.has(group.toLowerCase()))) {
      throw new OidcError('Your account isn’t in an allowed group.')
    }
  }

  const user = (username || name || email || claims.sub!).slice(0, 120)
  return { user }
}

// Tests that swap config.oidc.issuer between runs can clear cached discovery/JWKS state.
export function clearOidcCache() {
  discoveryCache.clear()
  jwksCache.clear()
  pending.clear()
}
