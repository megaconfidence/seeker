// Authentication is opt-in: without SEEKER_PASSWORD, OIDC, or a proxy header, the web app and MCP
// need no login or token. Setting any of them enables authentication for the web app and MCP.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { rmSync } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { Hono } from 'hono'

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'seeker-auth-')))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
const dirs = {
  data: path.join(root, 'data'),
  downloads: path.join(root, 'downloads'),
  music: path.join(root, 'music'),
  import: path.join(root, 'import'),
}
await Promise.all(Object.values(dirs).map((dir) => fs.mkdir(dir, { recursive: true })))

delete process.env.SEEKER_PASSWORD
delete process.env.SEEKER_OIDC_ISSUER
delete process.env.SEEKER_OIDC_CLIENT_ID
delete process.env.SEEKER_AUTH_HEADER
Object.assign(process.env, {
  SEEKER_DATA_DIR: dirs.data,
  SEEKER_DOWNLOADS_DIR: dirs.downloads,
  SEEKER_MUSIC_DIR: dirs.music,
  SEEKER_IMPORT_DIR: dirs.import,
  SLSKD_URL: 'http://127.0.0.1:9',
  SLSKD_API_KEY: 'test-key',
  SEEKER_LOG_LEVEL: process.env.SEEKER_LOG_LEVEL || 'error',
})

const { config } = await import('../server/config.ts')
const { getMeta } = await import('../server/db.ts')
const { announceAuth, authEnabled, checkPassword, createToken, requireToken, revokeToken } = await import('../server/auth.ts')
const { clearOidcCache } = await import('../server/oidc.ts')
const { apiRoutes } = await import('../server/routes.ts')

const app = new Hono()
app.route('/api', apiRoutes())
app.all('/mcp', requireToken, (c) => c.json({ ok: true }))

function resetAuthConfig() {
  config.password = ''
  config.publicUrl = ''
  config.oidc.issuer = ''
  config.oidc.clientId = ''
  config.oidc.clientSecret = ''
  config.oidc.name = 'SSO'
  config.oidc.scopes = 'openid profile email'
  config.oidc.allowedUsers = []
  config.oidc.allowedGroups = []
  config.proxyAuth.header = ''
  config.proxyAuth.logoutUrl = ''
  clearOidcCache()
}

test('without any auth configured, API and MCP work without authentication and no password is generated', async () => {
  resetAuthConfig()
  assert.equal(authEnabled(), false)
  assert.equal(checkPassword(''), false)
  assert.equal(checkPassword('anything'), false)
  announceAuth()
  assert.equal(getMeta('generated_password'), undefined)

  const me = await app.request('/api/auth/me')
  assert.equal(me.status, 200)
  assert.deepEqual(await me.json(), {
    loggedIn: true,
    authEnabled: false,
    user: null,
    via: 'none',
    methods: { password: false, oidc: null, proxy: false },
    logoutUrl: null,
  })

  const info = await app.request('/api/info')
  assert.equal(info.status, 200)
  assert.equal(((await info.json()) as { authEnabled: boolean }).authEnabled, false)

  const login = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(login.status, 200)

  const mcp = await app.request('/mcp', { method: 'POST' })
  assert.equal(mcp.status, 200)

  const mcpStale = await app.request('/mcp', { method: 'POST', headers: { authorization: 'Bearer stale' } })
  assert.equal(mcpStale.status, 200)
})

test('with SEEKER_PASSWORD set, API requires a session and MCP requires a Bearer token', async () => {
  resetAuthConfig()
  config.password = 'secret-pass'
  try {
    assert.equal(authEnabled(), true)
    assert.equal(checkPassword('wrong'), false)
    assert.equal(checkPassword('secret-pass'), true)

    const meBefore = await app.request('/api/auth/me')
    assert.deepEqual(await meBefore.json(), {
      loggedIn: false,
      authEnabled: true,
      user: null,
      via: null,
      methods: { password: true, oidc: null, proxy: false },
      logoutUrl: null,
    })
    assert.equal((await app.request('/api/info')).status, 401)

    const badLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    })
    assert.equal(badLogin.status, 401)

    const okLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret-pass' }),
    })
    assert.equal(okLogin.status, 200)
    const cookie = okLogin.headers.get('set-cookie')?.split(';')[0] ?? ''
    assert.match(cookie, /^seeker_session=/)

    const meAfter = await app.request('/api/auth/me', { headers: { cookie } })
    assert.deepEqual(await meAfter.json(), {
      loggedIn: true,
      authEnabled: true,
      user: null,
      via: 'session',
      methods: { password: true, oidc: null, proxy: false },
      logoutUrl: null,
    })

    const info = await app.request('/api/info', { headers: { cookie } })
    assert.equal(info.status, 200)
    assert.equal(((await info.json()) as { authEnabled: boolean }).authEnabled, true)

    const logout = await app.request('/api/auth/logout', { method: 'POST', headers: { cookie } })
    assert.equal(logout.status, 200)
    assert.equal((await app.request('/api/info', { headers: { cookie } })).status, 401)

    const mcpNoToken = await app.request('/mcp', { method: 'POST' })
    assert.equal(mcpNoToken.status, 401)
    assert.equal(mcpNoToken.headers.get('www-authenticate'), 'Bearer realm="seeker"')

    const mcpBadToken = await app.request('/mcp', { method: 'POST', headers: { authorization: 'Bearer nope' } })
    assert.equal(mcpBadToken.status, 401)

    const { token, info: tokenInfo } = createToken('Test')
    const mcpOk = await app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } })
    assert.equal(mcpOk.status, 200)

    revokeToken(tokenInfo.id)
    const mcpRevoked = await app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } })
    assert.equal(mcpRevoked.status, 401)
  } finally {
    resetAuthConfig()
  }
})

test('with SEEKER_AUTH_HEADER set, requests fail closed without the header and trust the user when present', async () => {
  resetAuthConfig()
  config.proxyAuth.header = 'x-authentik-username'
  config.proxyAuth.logoutUrl = '/outpost.goauthentik.io/sign_out'
  try {
    assert.equal(authEnabled(), true)

    // Without the header, both API and MCP fail closed.
    const meMissing = await app.request('/api/auth/me')
    assert.deepEqual(await meMissing.json(), {
      loggedIn: false,
      authEnabled: true,
      user: null,
      via: null,
      methods: { password: false, oidc: null, proxy: true },
      logoutUrl: '/outpost.goauthentik.io/sign_out',
    })
    assert.equal((await app.request('/api/info')).status, 401)
    assert.equal((await app.request('/mcp', { method: 'POST' })).status, 401)

    // With the proxy header, the user is signed in.
    const meProxy = await app.request('/api/auth/me', { headers: { 'x-authentik-username': 'alice' } })
    assert.deepEqual(await meProxy.json(), {
      loggedIn: true,
      authEnabled: true,
      user: 'alice',
      via: 'proxy',
      methods: { password: false, oidc: null, proxy: true },
      logoutUrl: '/outpost.goauthentik.io/sign_out',
    })
    assert.equal((await app.request('/api/info', { headers: { 'x-authentik-username': 'alice' } })).status, 200)
    assert.equal((await app.request('/mcp', { method: 'POST', headers: { 'x-authentik-username': 'alice' } })).status, 200)

    // MCP also accepts a Bearer token directly when bypassing the forward-auth proxy.
    const { token, info: tokenInfo } = createToken('Direct MCP')
    assert.equal((await app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status, 200)
    revokeToken(tokenInfo.id)
  } finally {
    resetAuthConfig()
  }
})

// ---------- Local fake OIDC provider (Authentik-style issuer with trailing slash) ----------

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const rsaJwk = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', use: 'sig', alg: 'RS256' }
const ecJwk = { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1', use: 'sig', alg: 'ES256' }

interface IssuedCode {
  challenge: string
  nonce: string
  redirectUri: string
  alg: 'RS256' | 'ES256'
  claims: Record<string, unknown>
  userinfo?: Record<string, unknown>
  tamperSig?: boolean
}
const codes = new Map<string, IssuedCode>()
const accessTokens = new Map<string, Record<string, unknown>>()
let nextScenario: Partial<IssuedCode> = {}

function signJwt(alg: 'RS256' | 'ES256', claims: Record<string, unknown>, tamper = false): string {
  const kid = alg === 'RS256' ? 'rsa-1' : 'ec-1'
  const header = Buffer.from(JSON.stringify({ alg, typ: 'JWT', kid })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const data = Buffer.from(`${header}.${payload}`)
  const sig =
    alg === 'RS256'
      ? sign('sha256', data, rsa.privateKey)
      : sign('sha256', data, { key: ec.privateKey, dsaEncoding: 'ieee-p1363' })
  if (tamper) sig[0] = (sig[0] ?? 0) ^ 0xff
  return `${header}.${payload}.${sig.toString('base64url')}`
}

let idpIssuer = ''
const idp = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (url.pathname === '/application/o/seeker/.well-known/openid-configuration') {
    const base = `http://${req.headers.host}/application/o/seeker`
    return send(200, {
      issuer: idpIssuer,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      jwks_uri: `${base}/jwks`,
      userinfo_endpoint: `${base}/userinfo`,
    })
  }
  if (url.pathname === '/application/o/seeker/jwks') {
    return send(200, { keys: [rsaJwk, ecJwk] })
  }
  if (url.pathname === '/application/o/seeker/token' && req.method === 'POST') {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
    const code = body.get('code') ?? ''
    const issued = codes.get(code)
    codes.delete(code)
    if (!issued) return send(400, { error: 'invalid_grant' })
    const expectedChallenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url')
    if (expectedChallenge !== issued.challenge) return send(400, { error: 'invalid_grant' })
    if (body.get('redirect_uri') !== issued.redirectUri) return send(400, { error: 'invalid_grant' })
    const now = Math.floor(Date.now() / 1000)
    const idToken = signJwt(
      issued.alg,
      {
        iss: idpIssuer,
        sub: 'user-1',
        aud: config.oidc.clientId,
        exp: now + 300,
        iat: now,
        nonce: issued.nonce,
        preferred_username: 'alice',
        email: 'alice@example.com',
        ...issued.claims,
      },
      issued.tamperSig,
    )
    const accessToken = `at-${code}`
    if (issued.userinfo) accessTokens.set(accessToken, issued.userinfo)
    return send(200, { access_token: accessToken, token_type: 'Bearer', id_token: idToken })
  }
  if (url.pathname === '/application/o/seeker/userinfo') {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    const info = accessTokens.get(token)
    if (!info) return send(401, { error: 'invalid_token' })
    return send(200, info)
  }
  send(404, { error: 'not_found' })
})

await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve))
const idpPort = (idp.address() as net.AddressInfo).port
idpIssuer = `http://127.0.0.1:${idpPort}/application/o/seeker/`
after(() => new Promise<void>((resolve) => idp.close(() => resolve())))

async function runOidcFlow(scenario: Partial<IssuedCode> = {}) {
  nextScenario = scenario
  const start = await app.request('http://seeker.local/api/auth/oidc/login')
  assert.equal(start.status, 302)
  const authUrl = new URL(start.headers.get('location')!)
  const oidcCookie = start.headers.get('set-cookie')?.split(';')[0] ?? ''
  assert.match(oidcCookie, /^seeker_oidc=/)
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
  const state = authUrl.searchParams.get('state')!
  const code = `code-${Math.random().toString(36).slice(2)}`
  codes.set(code, {
    challenge: authUrl.searchParams.get('code_challenge')!,
    nonce: authUrl.searchParams.get('nonce')!,
    redirectUri: authUrl.searchParams.get('redirect_uri')!,
    alg: nextScenario.alg ?? 'RS256',
    claims: nextScenario.claims ?? {},
    userinfo: nextScenario.userinfo,
    tamperSig: nextScenario.tamperSig,
  })
  return app.request(`http://seeker.local/api/auth/oidc/callback?code=${code}&state=${state}`, {
    headers: { cookie: oidcCookie },
  })
}

test('OIDC: PKCE flow verifies RS256/ES256 ID tokens, enforces groups/users, and rejects bad tokens', async () => {
  resetAuthConfig()
  config.oidc.issuer = idpIssuer
  config.oidc.clientId = 'seeker-client'
  config.oidc.clientSecret = 'client-secret'
  config.oidc.name = 'Authentik'
  try {
    assert.equal(authEnabled(), true)

    // Password login is rejected when only OIDC is configured.
    const pw = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'any' }),
    })
    assert.equal(pw.status, 400)

    // RS256 happy path.
    const cb = await runOidcFlow({ alg: 'RS256', claims: { preferred_username: 'alice', groups: ['music'] } })
    assert.equal(cb.status, 302)
    assert.equal(cb.headers.get('location'), '/')
    const sessionCookie = cb.headers.get('set-cookie')?.split(',').map((s) => s.trim()).find((s) => s.startsWith('seeker_session='))?.split(';')[0] ?? ''
    assert.match(sessionCookie, /^seeker_session=/)

    const me = await app.request('/api/auth/me', { headers: { cookie: sessionCookie } })
    assert.deepEqual(await me.json(), {
      loggedIn: true,
      authEnabled: true,
      user: 'alice',
      via: 'session',
      methods: { password: false, oidc: { name: 'Authentik' }, proxy: false },
      logoutUrl: null,
    })

    // ES256 (IEEE-P1363) ID token also succeeds.
    const esCb = await runOidcFlow({ alg: 'ES256', claims: { preferred_username: 'bob' } })
    assert.equal(esCb.headers.get('location'), '/')

    // Tampered signature is rejected.
    const badSig = await runOidcFlow({ tamperSig: true })
    assert.match(badSig.headers.get('location') ?? '', /auth_error=.*signature/i)

    // Expired ID token is rejected.
    const expired = await runOidcFlow({ claims: { exp: Math.floor(Date.now() / 1000) - 3600 } })
    assert.match(expired.headers.get('location') ?? '', /auth_error=.*expired/i)

    // Wrong nonce is rejected.
    const badNonce = await runOidcFlow({ claims: { nonce: 'wrong' } })
    assert.match(badNonce.headers.get('location') ?? '', /auth_error=.*nonce/i)

    // Missing CSRF state cookie is rejected.
    const noCookie = await app.request('http://seeker.local/api/auth/oidc/callback?code=x&state=y')
    assert.match(noCookie.headers.get('location') ?? '', /auth_error=/)

    // Group restriction (including groups returned via userinfo).
    config.oidc.allowedGroups = ['music']
    const deniedGroup = await runOidcFlow({ claims: { groups: ['guests'] } })
    assert.match(deniedGroup.headers.get('location') ?? '', /auth_error=.*group/i)
    const userinfoGroup = await runOidcFlow({ claims: {}, userinfo: { sub: 'user-1', groups: ['Music'] } })
    assert.equal(userinfoGroup.headers.get('location'), '/')
    config.oidc.allowedGroups = []

    // Allowed users restriction.
    config.oidc.allowedUsers = ['alice@example.com']
    const deniedUser = await runOidcFlow({ claims: { email: 'mallory@example.com', preferred_username: 'mallory', sub: 'u2' } })
    assert.match(deniedUser.headers.get('location') ?? '', /auth_error=.*allowed/i)
    const okUser = await runOidcFlow({ claims: { email: 'Alice@Example.com' } })
    assert.equal(okUser.headers.get('location'), '/')
  } finally {
    resetAuthConfig()
  }
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

async function withServer(password: string | undefined, fn: (base: string, logs: () => string) => Promise<void>) {
  const port = await freePort()
  const sub = await fs.mkdtemp(path.join(root, 'srv-'))
  for (const name of ['data', 'downloads', 'music', 'import']) await fs.mkdir(path.join(sub, name))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SEEKER_PORT: String(port),
    SEEKER_DATA_DIR: path.join(sub, 'data'),
    SEEKER_DOWNLOADS_DIR: path.join(sub, 'downloads'),
    SEEKER_MUSIC_DIR: path.join(sub, 'music'),
    SEEKER_IMPORT_DIR: path.join(sub, 'import'),
    SLSKD_URL: 'http://127.0.0.1:9',
    SLSKD_API_KEY: 'test-key',
    SEEKER_LOG_LEVEL: 'info',
  }
  if (password === undefined) delete env.SEEKER_PASSWORD
  else env.SEEKER_PASSWORD = password

  const child = spawn(process.execPath, ['server/index.ts'], {
    cwd: path.join(import.meta.dirname, '..'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += String(chunk)))
  child.stderr.on('data', (chunk) => (output += String(chunk)))
  const base = `http://127.0.0.1:${port}`
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`${base}/healthz`).then((r) => r.ok, () => false)) break
      if (i > 100) throw new Error(`Server did not start:\n${output}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await fn(base, () => output)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
  }
}

test('server startup: unauthenticated when SEEKER_PASSWORD is unset, protected when set', { timeout: 30_000 }, async () => {
  const mcpInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
  }
  await withServer(undefined, async (base, logs) => {
    const me = (await (await fetch(`${base}/api/auth/me`)).json()) as { loggedIn: boolean; authEnabled: boolean }
    assert.deepEqual({ loggedIn: me.loggedIn, authEnabled: me.authEnabled }, { loggedIn: true, authEnabled: false })
    assert.equal((await fetch(`${base}/api/status`)).status, 200)
    assert.equal((await fetch(`${base}/mcp`, mcpInit)).status, 200)
    assert.match(logs(), /Authentication is off/)
    assert.doesNotMatch(logs(), /generated password/i)
  })
  await withServer('my-secret', async (base, logs) => {
    const me = (await (await fetch(`${base}/api/auth/me`)).json()) as { loggedIn: boolean; authEnabled: boolean }
    assert.deepEqual({ loggedIn: me.loggedIn, authEnabled: me.authEnabled }, { loggedIn: false, authEnabled: true })
    assert.equal((await fetch(`${base}/api/status`)).status, 401)
    assert.equal((await fetch(`${base}/mcp`, mcpInit)).status, 401)
    assert.match(logs(), /Authentication enabled: password/)
  })
})
