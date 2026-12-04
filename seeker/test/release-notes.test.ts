// Release notes generator used by .github/workflows/docker.yml on version tags.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatReleaseNotes } from '../../.github/scripts/release-notes.mts'

test('groups conventional commits into release note sections and skips internal agent/test commits', () => {
  const notes = formatReleaseNotes(
    [
      { sha: '1111111', subject: 'feat(auth)!: require explicit SEEKER_PASSWORD' },
      { sha: '2222222', subject: 'feat(web): add bottom navigation bar on phones' },
      { sha: '3333333', subject: 'fix(downloads): wait for slskd to finish moving a download (#3)' },
      { sha: '4444444', subject: 'perf(library): read mp3 tags without reading embedded art' },
      { sha: '5555555', subject: 'docs(readme): tighten the readme' },
      { sha: '6666666', subject: 'docs(agents): push finished changes without asking' },
      { sha: '7777777', subject: 'test(library): add pagination test' },
      { sha: '8888888', subject: 'chore: clean up script' },
    ],
    { tag: 'v0.3.0', prevTag: 'v0.2.0', repo: 'megaconfidence/seeker', sha: 'abcdef1' },
  )

  assert.match(notes, /## Breaking changes\n\n- \*\*auth:\*\* Require explicit SEEKER_PASSWORD/)
  assert.match(notes, /## New features\n\n- \*\*web:\*\* Add bottom navigation bar on phones/)
  assert.match(notes, /## Fixes\n\n- \*\*downloads:\*\* Wait for slskd to finish moving a download \(#3\)/)
  assert.match(notes, /## Performance\n\n- \*\*library:\*\* Read mp3 tags without reading embedded art/)
  assert.match(notes, /## Other changes\n\n- \*\*readme:\*\* Tighten the readme/)
  assert.doesNotMatch(notes, /agents/)
  assert.doesNotMatch(notes, /pagination test/)
  assert.doesNotMatch(notes, /clean up script/)
  assert.match(notes, /docker pull ghcr\.io\/megaconfidence\/seeker:0\.3\.0/)
  assert.match(notes, /Tags: `0\.3\.0`, `0\.3`, `sha-abcdef1`/)
  assert.match(notes, /\*\*Full changelog:\*\* https:\/\/github\.com\/megaconfidence\/seeker\/compare\/v0\.2\.0\.\.\.v0\.3\.0/)
})

test('prerelease tags omit the minor floating tag and empty commits produce a fallback note', () => {
  const notes = formatReleaseNotes([], { tag: 'v0.3.0-rc.1', prevTag: null, repo: 'Example/seeker', sha: '1234567' })
  assert.match(notes, /^Maintenance release\./)
  assert.match(notes, /docker pull ghcr\.io\/example\/seeker:0\.3\.0-rc\.1/)
  assert.match(notes, /Tags: `0\.3\.0-rc\.1`, `sha-1234567`/)
  assert.doesNotMatch(notes, /Full changelog/)
})
