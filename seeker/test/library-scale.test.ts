// Libraries past 2,000 albums paginate cleanly across every sort order without dropping,
// duplicating or skipping albums in serve.ts, the HTTP API and MCP.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import type { LibraryAlbum, LibraryAlbumsPage } from '../shared/types.ts'

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'seeker-library-scale-')))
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

const { db, transaction } = await import('../server/db.ts')
const { listAlbums, listAlbumsPage } = await import('../server/library/serve.ts')
const { apiRoutes } = await import('../server/routes.ts')
const { handleMcp } = await import('../server/mcp.ts')

const TOTAL = 2500
const expectedIds = new Set<string>()

// Insert 2,500 albums (with intentional ties on added_at, year, artist and title) plus one track each.
transaction(() => {
  const insertAlbum = db.prepare(
    `INSERT INTO lib_albums
     (id, title, artist, year, dir, cover, track_count, duration, format, norm_key, mb_album_id, deezer_album_id, added_at)
     VALUES (?, ?, ?, ?, ?, NULL, 1, 180, 'FLAC', ?, NULL, NULL, ?)`,
  )
  const insertTrack = db.prepare(
    `INSERT INTO lib_tracks
     (path, album_id, mtime, size, title, artist, album, album_artist, track_no, disc_no, year, duration, codec, bitrate, sample_rate, bit_depth, lossless, norm_artist, norm_title, has_cover, added_at)
     VALUES (?, ?, 1700000000000, 1024, ?, ?, ?, ?, 1, 1, ?, 180, 'FLAC', NULL, 44100, 16, 1, ?, ?, 0, ?)`,
  )
  const baseTime = 1_700_000_000_000
  for (let i = 1; i <= TOTAL; i++) {
    const id = `alb-${String(i).padStart(4, '0')}`
    // Deliberately create ties across batches (e.g. groups of 5 share added_at, year, artist, or title)
    // to prove the deterministic id tie-breaker prevents skipped or duplicated rows across pages.
    const artist = i === 2450 ? 'Zeta Needle Artist' : `Artist ${String(Math.floor((i - 1) / 5)).padStart(3, '0')}`
    const title = i === 2450 ? 'Needle Beyond Two Thousand' : `Album ${String(Math.floor((i - 1) / 3)).padStart(4, '0')}`
    const year = 1970 + (i % 55)
    const addedAt = baseTime + Math.floor((i - 1) / 5) * 1000
    const dir = path.join(dirs.music, artist, `${title} (${id})`)
    const trackPath = path.join(dir, '01 - Track.flac')
    insertAlbum.run(id, title, artist, year, dir, `${artist.toLowerCase()}::${title.toLowerCase()}::${id}`, addedAt)
    insertTrack.run(trackPath, id, `Track ${i}`, artist, title, artist, year, artist.toLowerCase(), `track ${i}`, addedAt)
    expectedIds.add(id)
  }
})

const app = new Hono()
app.route('/api', apiRoutes())

const transport = new StreamableHTTPClientTransport(new URL('http://seeker.test/mcp'), {
  fetch: (url, init) => handleMcp(new Request(url, init)),
})
const mcpClient = new Client({ name: 'seeker-scale-test', version: '1.0.0' })
await mcpClient.connect(transport)
after(() => mcpClient.close())

test('listAlbums() returns all 2,500 albums without a 2,000 cap', () => {
  const allAlbums = listAlbums()
  assert.equal(allAlbums.length, TOTAL)
  assert.equal(new Set(allAlbums.map((album) => album.id)).size, TOTAL)
})

for (const sort of ['recent', 'artist', 'title', 'year'] as const) {
  test(`listAlbumsPage walks every page for sort="${sort}" with no duplicates or missing ids`, () => {
    const seen = new Set<string>()
    let offset: number | null = 0
    let pages = 0
    while (offset !== null) {
      const page = listAlbumsPage({ sort, limit: 100, offset })
      assert.equal(page.total, TOTAL)
      assert.ok(page.items.length > 0 && page.items.length <= 100)
      for (const album of page.items) {
        assert.equal(seen.has(album.id), false, `duplicate album ${album.id} at offset ${offset} (${sort})`)
        seen.add(album.id)
      }
      pages++
      offset = page.nextOffset
    }
    assert.equal(pages, TOTAL / 100)
    assert.equal(seen.size, TOTAL)
    assert.deepEqual(seen, expectedIds)
  })
}

test('searching by q finds an album past #2,000', () => {
  const found = listAlbums({ q: 'Needle Beyond Two Thousand' })
  assert.equal(found.length, 1)
  assert.equal(found[0]?.id, 'alb-2450')

  const paged = listAlbumsPage({ q: 'Zeta Needle' })
  assert.equal(paged.total, 1)
  assert.equal(paged.items.length, 1)
  assert.equal(paged.items[0]?.id, 'alb-2450')
  assert.equal(paged.nextOffset, null)
})

test('GET /api/library/albums supports paged=1 and unpaged limit queries', async () => {
  const pagedRes = await app.request('/api/library/albums?paged=1&limit=50&offset=2450')
  assert.equal(pagedRes.status, 200)
  const paged = (await pagedRes.json()) as LibraryAlbumsPage
  assert.equal(paged.items.length, 50)
  assert.equal(paged.total, TOTAL)
  assert.equal(paged.nextOffset, null)

  const recentRes = await app.request('/api/library/albums?sort=recent&limit=6')
  assert.equal(recentRes.status, 200)
  const recent = (await recentRes.json()) as LibraryAlbum[]
  assert.ok(Array.isArray(recent))
  assert.equal(recent.length, 6)
})

test('MCP list_library and search_library scale past 2,000 albums', async () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await mcpClient.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean }
    assert.equal(!!result.isError, false)
    const text = result.content.map((item) => item.text ?? '').join('\n')
    return JSON.parse(text.split('\n').at(-1)!) as Record<string, any>
  }

  const page = await call('list_library', { view: 'albums', sort: 'recent', limit: 50, offset: 2450 })
  assert.equal(page.total, TOTAL)
  assert.equal(page.albums.length, 50)

  const searched = await call('search_library', { query: 'Needle Beyond Two Thousand' })
  assert.equal(searched.albums.length, 1)
  assert.equal(searched.albums[0].id, 'alb-2450')
})
