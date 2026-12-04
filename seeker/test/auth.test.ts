// Authentication is opt-in: without SEEKER_PASSWORD, the web app and MCP need no login or token.
// Setting SEEKER_PASSWORD enables password login for the web app and Bearer tokens for MCP.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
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
const { apiRoutes } = await import('../server/routes.ts')

const app = new Hono()
app.route('/api', apiRoutes())
app.all('/mcp', requireToken, (c) => c.json({ ok: true }))

test('without SEEKER_PASSWORD, API and MCP work without authentication and no password is generated', async () => {
  config.password = ''
  assert.equal(authEnabled(), false)
  assert.equal(checkPassword(''), false)
  assert.equal(checkPassword('anything'), false)
  announceAuth()
  assert.equal(getMeta('generated_password'), undefined)

  const me = await app.request('/api/auth/me')
  assert.equal(me.status, 200)
  assert.deepEqual(await me.json(), { loggedIn: true, authEnabled: false })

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
  config.password = 'secret-pass'
  try {
    assert.equal(authEnabled(), true)
    assert.equal(checkPassword('wrong'), false)
    assert.equal(checkPassword('secret-pass'), true)

    const meBefore = await app.request('/api/auth/me')
    assert.deepEqual(await meBefore.json(), { loggedIn: false, authEnabled: true })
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
    assert.deepEqual(await meAfter.json(), { loggedIn: true, authEnabled: true })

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
    config.password = ''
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
    assert.deepEqual(await (await fetch(`${base}/api/auth/me`)).json(), { loggedIn: true, authEnabled: false })
    assert.equal((await fetch(`${base}/api/status`)).status, 200)
    assert.equal((await fetch(`${base}/mcp`, mcpInit)).status, 200)
    assert.match(logs(), /Authentication is off/)
    assert.doesNotMatch(logs(), /generated password/i)
  })
  await withServer('my-secret', async (base, logs) => {
    assert.deepEqual(await (await fetch(`${base}/api/auth/me`)).json(), { loggedIn: false, authEnabled: true })
    assert.equal((await fetch(`${base}/api/status`)).status, 401)
    assert.equal((await fetch(`${base}/mcp`, mcpInit)).status, 401)
    assert.doesNotMatch(logs(), /Authentication is off/)
  })
})
