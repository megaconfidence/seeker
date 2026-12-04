// Generates Markdown release notes from Conventional Commits between the previous v* tag and a
// target tag (or HEAD). Used by .github/workflows/docker.yml on version tag pushes, and runnable
// locally to preview notes before tagging.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export interface Commit {
  sha: string
  subject: string
}

export interface ReleaseNotesOptions {
  tag: string
  prevTag?: string | null
  repo?: string
  sha?: string
}

const COMMIT_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/
const SKIP_TYPES = new Set(['test', 'chore'])

function sentence(text: string): string {
  if (!text) return text
  // Keep identifiers like `locateDownload()` or `SEEKER_PASSWORD` verbatim.
  if (/^[`A-Z]/.test(text) || /^[a-z]+[A-Z]/.test(text)) return text
  return text[0]!.toUpperCase() + text.slice(1)
}

function formatLine(scope: string | null, subject: string, sha: string, repo: string): string {
  const hash = repo ? `[\`${sha}\`](https://github.com/${repo}/commit/${sha})` : `\`${sha}\``
  return scope ? `- **${scope}:** ${sentence(subject)} (${hash})` : `- ${sentence(subject)} (${hash})`
}

export function formatReleaseNotes(
  commits: Commit[],
  { tag, prevTag = null, repo = 'megaconfidence/seeker', sha = '' }: ReleaseNotesOptions,
): string {
  const sections = {
    breaking: [] as string[],
    feat: [] as string[],
    fix: [] as string[],
    perf: [] as string[],
    other: [] as string[],
  }

  for (const commit of commits) {
    const line = commit.subject.trim()
    if (!line || line.startsWith('Merge ')) continue
    const match = COMMIT_RE.exec(line)
    if (!match) {
      sections.other.push(formatLine(null, line, commit.sha, repo))
      continue
    }
    const [, type, scope = null, bang, subject] = match
    if (!type || !subject) continue
    if (!bang && (SKIP_TYPES.has(type) || (type === 'docs' && scope === 'agents'))) continue
    const bullet = formatLine(scope, subject, commit.sha, repo)
    if (bang) sections.breaking.push(bullet)
    else if (type === 'feat') sections.feat.push(bullet)
    else if (type === 'fix') sections.fix.push(bullet)
    else if (type === 'perf') sections.perf.push(bullet)
    else sections.other.push(bullet)
  }

  const blocks: string[] = []
  const add = (heading: string, items: string[]) => {
    if (items.length) blocks.push(`## ${heading}\n\n${items.join('\n')}`)
  }
  add('Breaking changes', sections.breaking)
  add('New features', sections.feat)
  add('Fixes', sections.fix)
  add('Performance', sections.perf)
  add('Other changes', sections.other)
  if (!blocks.length) blocks.push('Maintenance release.')

  const version = tag.replace(/^v/, '')
  const owner = (repo.split('/')[0] ?? 'megaconfidence').toLowerCase()
  const minor = /^(\d+\.\d+)\./.exec(version)?.[1]
  const tags = [`\`${version}\``]
  if (minor && !version.includes('-')) tags.push(`\`${minor}\``)
  if (sha) tags.push(`\`sha-${sha}\``)

  blocks.push(
    [
      '## Docker image',
      '',
      '```bash',
      `docker pull ghcr.io/${owner}/seeker:${version}`,
      '```',
      '',
      `Tags: ${tags.join(', ')}`,
    ].join('\n'),
  )

  if (prevTag && repo) {
    blocks.push(`**Full changelog:** https://github.com/${repo}/compare/${prevTag}...${tag}`)
  }

  return `${blocks.join('\n\n')}\n`
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function resolveRef(tag: string): string {
  try {
    git('rev-parse', '--verify', `${tag}^{commit}`)
    return tag
  } catch {
    return 'HEAD'
  }
}

function findPrevTag(ref: string): string | null {
  try {
    return git('describe', '--tags', '--abbrev=0', '--match', 'v*', `${ref}^`)
  } catch {
    return null
  }
}

function readCommits(range: string): Commit[] {
  const raw = git('log', '--no-merges', '--format=%h%x00%s', range)
  if (!raw) return []
  return raw.split('\n').map((line) => {
    const [sha = '', subject = ''] = line.split('\0')
    return { sha, subject }
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = new Map<string, string>()
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i]
    if (key?.startsWith('--')) args.set(key.slice(2), process.argv[i + 1] ?? '')
  }
  const tag = args.get('tag') || process.env.GITHUB_REF_NAME || 'HEAD'
  const ref = resolveRef(tag)
  const repo = args.get('repo') || process.env.GITHUB_REPOSITORY || 'megaconfidence/seeker'
  const prevTag = args.has('prev') ? args.get('prev') || null : findPrevTag(ref)
  const sha = args.get('sha') || git('rev-parse', '--short=7', ref)
  const range = prevTag ? `${prevTag}..${ref}` : ref
  process.stdout.write(formatReleaseNotes(readCommits(range), { tag, prevTag, repo, sha }))
}
