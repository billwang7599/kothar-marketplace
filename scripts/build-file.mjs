// Writes the Marketplace's prebuilt file: every entry of catalog.json with its latest release already looked up, so
// Kothar opens the Marketplace, installs and updates without asking GitHub's API. The Marketplace file workflow runs it
// and keeps the result on the marketplace-file branch; kothar.sh/marketplace.json serves it.
//
//   GITHUB_TOKEN=… node scripts/build-file.mjs <out.json> [previous.json]
//
// An entry whose release can't be read, or doesn't pass the check, keeps the release it had in previous.json, so one
// broken repo changes nothing for anyone; one that never had a release carries why (problem). If nothing at all could be
// read it writes nothing and fails, so the file keeps its real age and Kothar can tell it has gone stale.
//
// Kothar reads the format in packages/core/src/market-file.ts, which describes it; change them together. Adding a field
// is fine (Kothar ignores ones it doesn't know); anything else needs a new version.
import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { asset, checkCatalog, checkManifest, checkTheme, github, MAX_MANIFEST_BYTES, MAX_MOD_BYTES, MAX_THEME_BYTES, parsed } from './check.mjs'
import { checkServerFile, MAX_SERVER_FILE_BYTES, SERVER_FILE } from './server-file.mjs'

const MAIN = 'main.mjs'
const MAX_NOTES_CHARS = 600
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const digestOf = (file) => /^sha256:([0-9a-f]{64})$/.exec(file.digest ?? '')?.[1]
// "mod" is the older name for "extension".
const keyOf = (entry) => `${entry.kind === 'mod' ? 'extension' : entry.kind} ${entry.id}`

// The release file that says what the entry is, and the check Kothar puts it through.
function describedBy({ kind, id }) {
  if (kind === 'theme') return { name: `${id}.json`, max: MAX_THEME_BYTES, check: (value) => checkTheme(value, id) }
  if (kind !== 'tool') return { name: 'manifest.json', max: MAX_MANIFEST_BYTES, check: (value) => checkManifest(value, id) }
  const check = (value) => {
    const server = checkServerFile(value)
    if (server.id !== id) throw new Error(`${SERVER_FILE} calls the server "${server.id}"`)
  }
  return { name: SERVER_FILE, max: MAX_SERVER_FILE_BYTES, check }
}

// Its latest release as the file carries it; throws, saying why, when Kothar couldn't install it.
async function resolve(entry, latest) {
  const release = await latest(entry.repo)
  if (!release) throw new Error(`${entry.repo} has no published release`)
  const described = describedBy(entry)
  const files = []
  const add = async (name, max, read) => {
    const found = release.assets.find((a) => a.name === name)
    if (!found) throw new Error(`${entry.repo}'s latest release (${release.tag_name}) has no ${name}`)
    if (found.size > max) throw new Error(`${name} in ${entry.repo} is over ${max} bytes`)
    // Kothar makes the link itself from the repo and tag. A renamed repo answers under its new name: fix catalog.json.
    const link = `https://github.com/${entry.repo}/releases/download/${encodeURIComponent(release.tag_name)}/${name}`
    if (found.browser_download_url !== link) throw new Error(`${name} isn't where ${entry.repo}'s releases are (was the repo renamed?)`)
    // GitHub works out each upload's sha256 itself; older uploads have none, so those are downloaded.
    const bytes = read || !digestOf(found) ? await asset(release, name, max) : undefined
    const hash = digestOf(found) ?? sha256(bytes)
    if (bytes && sha256(bytes) !== hash) throw new Error(`${name} in ${entry.repo} changed while it was read`)
    files.push({ name, size: found.size, sha256: hash, id: found.id })
    return bytes
  }
  const bytes = await add(described.name, described.max, true)
  described.check(parsed(bytes, described.name))
  const text = bytes.toString('utf8')
  if (!Buffer.from(text).equals(bytes)) throw new Error(`${described.name} in ${entry.repo} isn't UTF-8 text`)
  if (described.name === 'manifest.json') await add(MAIN, MAX_MOD_BYTES, false)
  const notes = (release.body ?? '').trim().slice(0, MAX_NOTES_CHARS + 1)
  return { tag: release.tag_name, ...(notes && { notes }), text, assets: files }
}

// previous: the file as last written, if there is one. log and warn take a line per entry.
export async function buildFile(catalog, previous, { now = Date.now, log = console.log, warn = console.warn } = {}) {
  const said = []
  if (await checkCatalog(catalog, { offline: true, log: () => {}, error: (line) => said.push(line) })) throw new Error(`catalog.json: ${said.join('; ')}`)
  const kept = new Map((previous?.version === 1 ? previous.entries : []).map((row) => [keyOf(row.entry), row]))
  // Entries sharing a repo ask for its release once.
  const releases = new Map()
  const latest = (repo) => {
    if (!releases.has(repo)) releases.set(repo, github(`/repos/${repo}/releases/latest`))
    return releases.get(repo)
  }
  let read = 0
  let failed = 0
  const entries = await Promise.all(
    catalog.entries.map(async (entry) => {
      // Its server is in the catalog: there's no release to read.
      if (entry.kind === 'tool' && entry.server !== undefined) return { entry }
      try {
        const release = await resolve(entry, latest)
        read++
        log(`ok   ${entry.id} ${release.tag}`)
        return { entry, release }
      } catch (error) {
        failed++
        // One line, as Kothar shows it.
        const problem = String(error?.message ?? error).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 300) || "its latest release couldn't be read"
        const before = kept.get(keyOf(entry))
        const release = before?.entry.repo === entry.repo ? before.release : undefined
        warn(`${release ? `KEPT ${entry.id} at ${release.tag}` : `NONE ${entry.id}`}: ${problem}`)
        return { entry, ...(release && { release }), problem }
      }
    }),
  )
  if (failed && !read) throw new Error('no release could be read, so the file stays as it was')
  return { version: 1, generatedAt: new Date(now()).toISOString(), entries }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, before] = process.argv.slice(2)
  if (!out) {
    console.error('usage: node scripts/build-file.mjs <out.json> [previous.json]')
    process.exit(2)
  }
  try {
    const catalog = JSON.parse(readFileSync(fileURLToPath(new URL('../catalog.json', import.meta.url)), 'utf8'))
    const file = await buildFile(catalog, before && JSON.parse(readFileSync(before, 'utf8')))
    writeFileSync(`${out}.tmp`, `${JSON.stringify(file)}\n`)
    renameSync(`${out}.tmp`, out)
  } catch (error) {
    console.error(`FAIL ${error.message}`)
    process.exit(1)
  }
}
