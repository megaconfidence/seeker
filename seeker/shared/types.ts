// Types shared by the server and the web UI.

export type JobKind = 'album' | 'track' | 'files' | 'import'
export type JobStatus =
  | 'queued'
  | 'searching'
  | 'downloading'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'wanted'
  | 'cancelled'
export type JobOrigin = 'ui' | 'watchlist' | 'mcp' | 'cli' | 'manual'

export const ACTIVE_STATUSES: JobStatus[] = ['queued', 'searching', 'downloading', 'processing']

export interface TargetTrack {
  index: number
  title: string
  artist: string
  disc: number
  track: number
  duration: number
  isrc?: string
  deezerId?: number
  mbRecordingId?: string
  mbTrackId?: string
  mbArtistId?: string
}

export interface TargetAlbum {
  title: string
  artist: string
  year?: number
  releaseDate?: string
  label?: string
  genres?: string[]
  upc?: string
  recordType?: string
  trackCount: number
  discCount: number
  coverUrl?: string
  deezerId?: number
  deezerArtistId?: number
  mbReleaseId?: string
  mbReleaseGroupId?: string
  mbArtistId?: string
  mbChecked?: boolean
  originalYear?: number
  compilation?: boolean
}

export interface JobTarget {
  album: TargetAlbum
  tracks: TargetTrack[]
  // For track jobs: which tracks of the album are wanted. Album jobs want all.
  wanted?: number[]
  // Upgrades only accept copies better than this quality rung.
  maxRung?: number
  // Library album whose files the new copy replaces.
  replaceLibraryAlbumId?: string
  // Imports: copy files into the library or move them.
  importMode?: 'copy' | 'move'
}

export interface JobSource {
  username: string
  folder?: string
  quality: string
}

export interface JobFile {
  id: number
  trackIndex: number | null
  username: string
  filename: string
  size: number
  state: string
  bytes: number
  speed: number
  queuePosition: number | null
  error: string | null
}

export interface JobProgress {
  files: number
  done: number
  bytes: number
  size: number
  speed: number
}

export interface Job {
  id: string
  kind: JobKind
  status: JobStatus
  title: string
  artist: string
  album: string | null
  year: number | null
  coverUrl: string | null
  deezerArtistId: number | null
  deezerAlbumId: number | null
  deezerTrackId: number | null
  mbReleaseId: string | null
  origin: JobOrigin
  attempts: number
  error: string | null
  phase: string | null
  nextRetryAt: number | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
  source: JobSource | null
  progress: JobProgress
}

export interface JobLogEntry {
  at: number
  level: 'info' | 'warn' | 'error'
  message: string
}

export interface JobDetail extends Job {
  target: JobTarget | null
  files: JobFile[]
  log: JobLogEntry[]
}

export type OwnedState = 'none' | 'partial' | 'complete'
export type RecordType = 'album' | 'ep' | 'single' | 'compile'

export interface CatalogArtist {
  id: number
  name: string
  picture: string | null
  fans?: number
  albums?: number
  watched?: boolean
}

export interface JobRef {
  id: string
  status: JobStatus
}

export interface CatalogAlbum {
  // Deezer album id, or 0 for MusicBrainz releases (see mbid).
  id: number
  mbid: string | null
  source: 'deezer' | 'musicbrainz'
  title: string
  artist: string
  artistId: number
  cover: string | null
  coverSmall: string | null
  year: number | null
  releaseDate: string | null
  type: RecordType
  tracks: number | null
  explicit: boolean
  owned: OwnedState
  job: JobRef | null
}

export interface CatalogTrack {
  id: number
  title: string
  artist: string
  artistId: number
  album: string
  albumId: number
  cover: string | null
  duration: number
  explicit: boolean
  disc: number | null
  track: number | null
  owned: boolean
  libraryTrackId: number | null
  job: JobRef | null
}

export interface CatalogSearchResult {
  artists: CatalogArtist[]
  albums: CatalogAlbum[]
  tracks: CatalogTrack[]
}

// A catalog album or song that "Artist - Title" could mean.
export interface MatchCandidate {
  kind: 'album' | 'track'
  source: 'deezer' | 'musicbrainz'
  id: number
  mbid?: string
  title: string
  artist: string
  album?: string
  albumId?: number
  cover: string | null
  year: number | null
  recordType?: RecordType
  tracks?: number | null
  duration?: number
  confidence: number
  owned: OwnedState
}

export interface MatchPreview {
  best: MatchCandidate | null
  alternatives: MatchCandidate[]
}

export interface CatalogArtistPage {
  artist: CatalogArtist
  top: CatalogTrack[]
  albums: CatalogAlbum[]
}

export interface CatalogAlbumPage {
  album: CatalogAlbum & { label: string | null; genres: string[]; duration: number }
  tracks: CatalogTrack[]
  libraryAlbumId: string | null
}

export interface SlskFile {
  filename: string
  name: string
  size: number
  ext: string
  bitrate: number | null
  bitDepth: number | null
  sampleRate: number | null
  length: number | null
  vbr: boolean
  matchedTrack: number | null
}

export interface SlskFolder {
  key: string
  username: string
  folder: string
  files: SlskFile[]
  freeSlot: boolean
  speed: number
  queue: number
  quality: string
  acceptable: boolean
  size: number
  matched: number | null
  expected: number | null
  score: number
}

export interface SlskSearch {
  id: string
  query: string
  state: string
  complete: boolean
  responses: number
  files: number
  folders: SlskFolder[]
}

export interface LibraryAlbum {
  id: string
  title: string
  artist: string
  year: number | null
  trackCount: number
  duration: number
  format: string | null
  hasCover: boolean
  addedAt: number
  deezerAlbumId: number | null
  mbAlbumId: string | null
}

export interface LibraryAlbumsPage {
  items: LibraryAlbum[]
  total: number
  nextOffset: number | null
}

export interface LibraryAlbumDetail {
  album: LibraryAlbum
  tracks: LibraryTrack[]
  // False when the files are already in the best quality your settings allow.
  canUpgrade: boolean
  unsorted: boolean
}

export interface LibraryTrack {
  id: number
  title: string
  artist: string
  album: string
  albumId: string
  trackNo: number | null
  discNo: number | null
  duration: number
  codec: string | null
  bitrate: number | null
  sampleRate: number | null
  bitDepth: number | null
  lossless: boolean
}

export interface LibraryArtist {
  name: string
  albums: number
  tracks: number
  coverAlbumId: string | null
}

export interface ImportFolder {
  id: string
  path: string
  name: string
  files: number
  size: number
  artist: string | null
  album: string | null
  year: number | null
  formats: string[]
}

export interface ImportCandidate {
  source: 'deezer' | 'musicbrainz'
  id: number
  mbid: string | null
  title: string
  artist: string
  year: number | null
  cover: string | null
  trackCount: number
  matched: number
  files: number
  score: number
}

export type ImportChoice = { albumId: number } | { mbid: string } | { asIs: true }

export interface WatchArtist {
  id: number
  name: string
  picture: string | null
  types: RecordType[]
  since: string
  addedAt: number
  lastCheckedAt: number | null
  lastFound: number
}

export interface SlskdStatus {
  reachable: boolean
  connected: boolean
  loggedIn: boolean
  username: string | null
  state: string | null
  error: string | null
  sharedFiles: number | null
  sharedFolders: number | null
  scanningShares: boolean
}

// Seeker's own share rescans (see server/shares.ts).
export interface ShareRescanStatus {
  // When Seeker will next ask slskd to rescan its shares.
  scheduledAt: number | null
  // The library changed since the last rescan Seeker asked for.
  pending: boolean
  waitingForDownloads: boolean
  // A rescan is running, Seeker's or slskd's own.
  running: boolean
}

// Why the last library scan left the library as it was (see server/library/scan.ts).
export interface LibraryProblem {
  message: string
  // Tracks kept in the library although their files weren't found.
  missing: number
  // The music folder is there, so a forced scan would remove them.
  canForce: boolean
}

export interface ScanResult {
  // 'cancelled': stopped part way; what it read is kept, and the next scan continues from there.
  outcome: 'done' | 'refused' | 'queued' | 'cancelled'
  message: string
  files: number
  updated: number
  removed: number
}

// How far a library scan has got: first it lists the folders, then reads new and changed files
// (saving them in batches as it goes), then saves the rest and removes tracks whose files are gone.
export interface ScanProgress {
  phase: 'listing' | 'reading' | 'committing'
  // Audio files found so far.
  found: number
  // New or changed files read so far, and how many there are to read (known once listing ends).
  read: number
  toRead: number
  // The folder being listed or the file read most recently, relative to the music folder.
  current: string | null
}

export interface LibraryStatus {
  albums: number
  tracks: number
  scanning: boolean
  problem: LibraryProblem | null
  // Only while a scan runs.
  progress: ScanProgress | null
}

export interface AppStatus {
  version: string
  commit: string | null
  slskd: SlskdStatus
  shareRescan: ShareRescanStatus
  jobs: { active: number; wanted: number; failed: number }
  library: LibraryStatus
}

export type QualityFormat = 'flac' | 'alac' | 'wav' | 'mp3' | 'aac' | 'ogg' | 'opus'

export interface Settings {
  quality: {
    formats: QualityFormat[]
    minBitrate: number
    acceptVbr: boolean
    hiRes: 'prefer' | 'accept' | 'avoid'
  }
  naming: {
    template: string
  }
  checks: {
    duration: boolean
    integrity: boolean
    fakeLossless: boolean
    acoustidKey: string
  }
  jellyfin: {
    url: string
    apiKey: string
  }
  watchlist: {
    intervalHours: number
    types: RecordType[]
  }
  wishlist: {
    enabled: boolean
  }
  shares: {
    // Ask slskd to rescan its shares after new music arrives.
    autoRescan: boolean
    // How long no new music must arrive (and nothing download) before that rescan.
    quietMinutes: number
    rescanOnFirstScan: boolean
  }
}

export interface ApiToken {
  id: string
  name: string
  prefix: string
  createdAt: number
  lastUsedAt: number | null
}

export interface AuthMethods {
  password: boolean
  oidc: { name: string } | null
  proxy: boolean
}

export interface AuthState {
  loggedIn: boolean
  authEnabled: boolean
  user: string | null
  via: 'none' | 'session' | 'proxy' | null
  methods: AuthMethods
  logoutUrl: string | null
}

export type ServerEvent =
  | { type: 'job'; job: Job }
  | { type: 'job-removed'; id: string }
  | { type: 'status'; status: AppStatus }
  | ({ type: 'library' } & LibraryStatus)
  | { type: 'watchlist' }
