import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { FolderInput, Library as LibraryIcon, Play, RefreshCw, Search, Square, TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { LibraryAlbum, LibraryAlbumsPage, LibraryArtist, LibraryTrack, ScanProgress, ScanResult } from '../../../shared/types.ts'
import { Cover } from '../components/cover.tsx'
import { AlbumGridSkeleton, Skeleton } from '../components/skeleton.tsx'
import { Button, Empty, PageHeader, Select, Tabs } from '../components/ui.tsx'
import { api } from '../lib/api.ts'
import { useConfirm } from '../lib/confirm.tsx'
import { plural } from '../lib/format.ts'
import { useStatus } from '../lib/live.ts'
import { coverUrl, fromLibrary, usePlayer } from '../lib/player.tsx'
import { useToast } from '../lib/toast.tsx'

type Sort = 'recent' | 'artist' | 'title' | 'year'

function scanProgress(progress: ScanProgress): string | null {
  const files = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`
  if (progress.phase === 'listing') return `${files(progress.found)} found`
  if (progress.phase === 'committing') return 'finishing up'
  return progress.toRead ? `${progress.read.toLocaleString()} of ${files(progress.toRead)} read` : null
}

function AlbumTile({ album }: { album: LibraryAlbum }) {
  const player = usePlayer()
  const play = async (event: React.MouseEvent) => {
    event.preventDefault()
    const data = await api.get<{ tracks: LibraryTrack[] }>(`/library/albums/${album.id}`)
    if (data.tracks.length) player.play(data.tracks.map(fromLibrary))
  }
  return (
    <Link to={`/library/album/${album.id}`} className="group min-w-0">
      <div className="relative">
        <Cover src={album.hasCover ? coverUrl(album.id) : null} className="w-full transition group-hover:brightness-[0.85]" />
        <button
          type="button"
          onClick={play}
          aria-label={`Play ${album.title}`}
          className="absolute right-2 bottom-2 flex size-9 translate-y-1 items-center justify-center rounded-full bg-white text-black opacity-0 shadow-lg transition group-hover:translate-y-0 group-hover:opacity-100 [@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100"
        >
          <Play className="ml-0.5 size-4" fill="currentColor" />
        </button>
      </div>
      <div className="mt-2 truncate text-13 font-medium" title={album.title}>
        {album.title}
      </div>
      <div className="truncate text-12.5 text-muted">
        {album.artist}
        {album.year ? ` · ${album.year}` : ''}
      </div>
    </Link>
  )
}

const PAGE_SIZE = 60

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function LibraryPage() {
  const [params, setParams] = useSearchParams()
  const artist = params.get('artist')
  const [tab, setTab] = useState<'albums' | 'artists'>(params.get('tab') === 'artists' ? 'artists' : 'albums')
  const [filter, setFilter] = useState('')
  const debouncedFilter = useDebounced(filter.trim(), 150)
  const [sort, setSort] = useState<Sort>((params.get('sort') as Sort) || 'recent')
  const { data: status } = useStatus()

  const showingAlbums = tab === 'albums' || !!artist
  const albums = useInfiniteQuery({
    queryKey: ['library', 'albums', sort, artist ?? '', debouncedFilter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const search = new URLSearchParams({
        paged: '1',
        sort,
        limit: String(PAGE_SIZE),
        offset: String(pageParam),
      })
      if (artist) search.set('artist', artist)
      if (debouncedFilter) search.set('q', debouncedFilter)
      return api.get<LibraryAlbumsPage>(`/library/albums?${search.toString()}`)
    },
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled: showingAlbums,
  })
  const artists = useQuery({
    queryKey: ['library', 'artists'],
    queryFn: () => api.get<LibraryArtist[]>('/library/artists'),
    enabled: tab === 'artists',
  })
  const rescan = useMutation({ mutationFn: (force: boolean) => api.post('/library/scan', { force }) })
  const toast = useToast()
  const stop = useMutation({
    mutationFn: () => api.post<{ scan: ScanResult | null }>('/library/scan/cancel'),
    onSuccess: ({ scan }) => {
      if (scan?.outcome === 'cancelled') toast(scan.message)
    },
    onError: (error) => toast(error.message, 'error'),
  })
  const confirm = useConfirm()
  const problem = status?.library.problem ?? null

  const removeMissing = async (missing: number) => {
    const ok = await confirm({
      title: `Remove ${plural(missing, 'missing track')} from the library?`,
      description: 'Only do this if you removed the music yourself. Seeker forgets tracks whose files aren’t in the music folder; nothing on disk changes.',
      confirmLabel: 'Remove from library',
      tone: 'danger',
    })
    if (ok) rescan.mutate(true)
  }

  const shownAlbums = useMemo(
    () => albums.data?.pages.flatMap((page) => page.items) ?? [],
    [albums.data],
  )

  const sentinelRef = useRef<HTMLDivElement>(null)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = albums

  useEffect(() => {
    const node = sentinelRef.current
    if (!showingAlbums || !node || !hasNextPage || isFetchingNextPage) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage()
        }
      },
      // Percentage rootMargin expands the trigger window smoothly without hardcoded px.
      { rootMargin: '50%' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [showingAlbums, hasNextPage, isFetchingNextPage, fetchNextPage, shownAlbums.length])

  const shownArtists = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (artists.data ?? []).filter((item) => !q || item.name.toLowerCase().includes(q))
  }, [artists.data, filter])

  const scanning = status?.library.scanning || rescan.isPending
  const total = status?.library
  const scanned = total?.progress ? scanProgress(total.progress) : null
  const current = total?.progress?.current ?? null
  // A scan's counts arrive just before the album list refreshes.
  const listBehind = albums.isSuccess && shownAlbums.length === 0 && !artist && !debouncedFilter && !!total?.tracks

  return (
    <div>
      <PageHeader
        title={artist ?? 'Library'}
        subtitle={
          artist ? (
            <button type="button" onClick={() => setParams({})} className="inline-flex items-center gap-1 hover:text-fg">
              <X className="size-3.5" /> Show all artists
            </button>
          ) : total ? (
            <>
              {`${plural(total.albums, 'album')} · ${plural(total.tracks, 'track')}${total.progress ? ` · Scanning${scanned ? ` · ${scanned}` : ''}` : ''}`}
              {/* Takes the line's width without adding to it, so a long path never pushes the buttons around. */}
              {current && (
                <span className="block w-0 min-w-full truncate text-subtle" title={current}>
                  {current}
                </span>
              )}
            </>
          ) : undefined
        }
        actions={
          <>
            <Button size="sm" variant="ghost" icon={<RefreshCw className={scanning ? 'size-3.5 animate-spin' : 'size-3.5'} />} disabled={scanning} onClick={() => rescan.mutate(false)}>
              {scanning ? 'Scanning' : 'Rescan'}
            </Button>
            {status?.library.scanning && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Square className="size-3" fill="currentColor" />}
                loading={stop.isPending}
                disabled={total?.progress?.phase === 'committing'}
                onClick={() => stop.mutate()}
              >
                {stop.isPending ? 'Stopping' : 'Stop'}
              </Button>
            )}
            <Link to="/import">
              <Button size="sm" icon={<FolderInput className="size-3.5" />}>
                Import music
              </Button>
            </Link>
          </>
        }
      />

      {problem && (
        <div className="mb-6 flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3 sm:flex-row sm:items-center">
          <TriangleAlert className="size-4 shrink-0 text-warn" />
          <p className="min-w-0 flex-1 text-13 text-muted">{problem.message}</p>
          {problem.canForce && (
            <Button size="sm" variant="secondary" disabled={scanning} onClick={() => void removeMissing(problem.missing)}>
              Remove missing tracks
            </Button>
          )}
        </div>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-3">
        {!artist && (
          <Tabs
            value={tab}
            onChange={setTab}
            options={[
              { value: 'albums', label: 'Albums' },
              { value: 'artists', label: 'Artists' },
            ]}
          />
        )}
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={tab === 'albums' ? 'Filter albums' : 'Filter artists'}
            className="h-8.5 w-full rounded-md border border-line-strong bg-raised pr-3 pl-8 text-13 placeholder:text-subtle focus:border-fg/30 focus:outline-none"
          />
        </div>
        {tab === 'albums' && (
          <Select
            value={sort}
            onChange={setSort}
            className="ml-auto"
            options={[
              { value: 'recent', label: 'Recently added' },
              { value: 'artist', label: 'Artist' },
              { value: 'title', label: 'Title' },
              { value: 'year', label: 'Year' },
            ]}
          />
        )}
      </div>

      {showingAlbums ? (
        albums.isPending || listBehind ? (
          <AlbumGridSkeleton />
        ) : shownAlbums.length === 0 && scanning && !debouncedFilter ? (
          <Empty icon={<LibraryIcon className="size-6" />} title="Scanning your music folder">
            {scanned ? `${scanned.charAt(0).toUpperCase()}${scanned.slice(1)}. ` : ''}Albums show up here as Seeker reads them.
          </Empty>
        ) : shownAlbums.length === 0 ? (
          <Empty icon={<LibraryIcon className="size-6" />} title={debouncedFilter ? 'No matching albums' : 'Your library is empty'}>
            {debouncedFilter ? (
              'Try a different filter.'
            ) : (
              <>
                Music you download with Seeker, and anything already in your music folder, shows up here. Have music somewhere else?{' '}
                <Link to="/import" className="underline">
                  Import it
                </Link>
                .
              </>
            )}
          </Empty>
        ) : (
          <>
            <div className="grid animate-content-in grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {shownAlbums.map((album) => (
                <AlbumTile key={album.id} album={album} />
              ))}
            </div>
            {(hasNextPage || isFetchingNextPage) && (
              <div ref={sentinelRef} className="mt-8 flex flex-col items-center gap-4">
                {isFetchingNextPage && (
                  <div className="w-full">
                    <AlbumGridSkeleton count={6} />
                  </div>
                )}
                {hasNextPage && (
                  <Button size="sm" variant="ghost" loading={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                    Load more
                  </Button>
                )}
              </div>
            )}
          </>
        )
      ) : artists.isPending ? (
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 9 }, (_, index) => (
            <div key={index} className="flex items-center gap-3 p-2">
              <Skeleton className="size-11 rounded-full" />
              <div className="flex-1">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="mt-1.5 h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid animate-content-in grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {shownArtists.map((item) => (
            <button
              key={item.name}
              type="button"
              onClick={() => setParams({ artist: item.name })}
              className="flex items-center gap-3 rounded-lg p-2 text-left hover:bg-hover"
            >
              <Cover src={item.coverAlbumId ? coverUrl(item.coverAlbumId) : null} rounded="full" kind="artist" className="size-11" />
              <div className="min-w-0">
                <div className="truncate text-13 font-medium">{item.name}</div>
                <div className="text-12 text-muted">
                  {plural(item.albums, 'album')} · {plural(item.tracks, 'track')}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
