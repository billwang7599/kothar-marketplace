// node --test scripts/*.test.mjs: the prebuilt file against a fake GitHub.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { buildFile } from './build-file.mjs'

const NOW = Date.parse('2026-12-25T12:00:00Z')
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const entry = (id, kind, repo) => ({ id, kind, name: id, author: 'Sample', description: 'A sample entry.', repo })
const manifest = (id, version, uses = ['panels']) => JSON.stringify({ id, name: id, version, author: 'Sample', description: 'D', api: 1, uses })
const extension = (id, version) => ({ tag: `v${version}`, body: ' Notes. ', assets: { 'manifest.json': manifest(id, version), 'main.mjs': `// ${version}` } })
const catalog = { version: 2, entries: [entry('one', 'mod', 'me/one'), entry('two', 'extension', 'me/two')] }

const real = globalThis.fetch
let repos
let calls
beforeEach(() => {
  repos = { 'me/one': extension('one', '1.0.0'), 'me/two': extension('two', '1.0.0') }
  calls = []
  globalThis.fetch = async (url) => {
    calls.push(url)
    const latest = /^https:\/\/api\.github\.com\/repos\/(.+)\/releases\/latest$/.exec(url)
    const file = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/assets\/(.+)$/.exec(url)
    const repo = repos[(latest ?? file)[1]]
    if (repo === 'down') throw new TypeError('fetch failed')
    if (!repo) return new Response('{}', { status: 404 })
    if (file) return new Response(repo.served?.[file[2]] ?? repo.assets[file[2]])
    return Response.json({
      tag_name: repo.tag,
      body: repo.body,
      assets: Object.entries(repo.assets).map(([name, text], i) => ({
        id: i + 1,
        name,
        size: Buffer.byteLength(text),
        url: `https://api.github.com/repos/${latest[1]}/releases/assets/${name}`,
        browser_download_url: `https://github.com/${repo.at ?? latest[1]}/releases/download/${encodeURIComponent(repo.tag)}/${name}`,
        ...(!repo.old && { digest: `sha256:${sha256(text)}` }),
      })),
    })
  }
})
afterEach(() => {
  globalThis.fetch = real
})

const warned = []
const build = (previous, from = catalog) => {
  warned.length = 0
  return buildFile(from, previous, { now: () => NOW, log: () => {}, warn: (line) => warned.push(line) })
}
const row = (file, id) => file.entries.find((r) => r.entry.id === id)

test('carries each entry with its release, manifest word for word, and hashes', async () => {
  const file = await build()
  assert.equal(file.version, 1)
  assert.equal(file.generatedAt, '2026-12-25T12:00:00.000Z')
  assert.deepEqual(row(file, 'one'), {
    entry: catalog.entries[0],
    release: {
      tag: 'v1.0.0',
      notes: 'Notes.',
      text: manifest('one', '1.0.0'),
      assets: [
        { name: 'manifest.json', size: manifest('one', '1.0.0').length, sha256: sha256(manifest('one', '1.0.0')), id: 1 },
        { name: 'main.mjs', size: 8, sha256: sha256('// 1.0.0'), id: 2 },
      ],
    },
  })
  // GitHub already says main.mjs's sha256, so it isn't downloaded.
  assert.ok(!calls.some((url) => url.endsWith('/main.mjs')))
})

test('hashes the files itself when GitHub has no digest for them', async () => {
  repos['me/one'].old = true
  assert.equal(row(await build(), 'one').release.assets[1].sha256, sha256('// 1.0.0'))
})

test('keeps the last good release of a repo that is unreachable, gone or broken, and moves the rest on', async () => {
  const before = await build()
  const broken = {
    unreachable: 'down',
    gone: undefined,
    'without main.mjs': { tag: 'v2.0.0', assets: { 'manifest.json': manifest('one', '2.0.0') } },
    'with a use Kothar does not know': { tag: 'v2.0.0', assets: { 'manifest.json': manifest('one', '2.0.0', ['teleport']), 'main.mjs': '' } },
    renamed: { ...extension('one', '2.0.0'), at: 'me/uno' },
    'replaced while it was read': { ...extension('one', '2.0.0'), served: { 'manifest.json': manifest('one', '2.0.1') } },
  }
  repos['me/two'] = extension('two', '1.1.0')
  for (const [how, repo] of Object.entries(broken)) {
    repos['me/one'] = repo
    const file = await build(before)
    assert.deepEqual(row(file, 'one').release, row(before, 'one').release, how)
    assert.ok(row(file, 'one').problem, how)
    assert.equal(row(file, 'two').release.tag, 'v1.1.0', how)
    assert.match(warned[0], /^KEPT one at v1\.0\.0: /, how)
    // And it's kept again next time.
    assert.deepEqual(row(await build(file), 'one').release, row(before, 'one').release, how)
  }
})

test('takes a file replaced under the same tag at the next run', async () => {
  const before = await build()
  repos['me/one'].assets['main.mjs'] = '// swapped'
  const after = await build(before)
  assert.equal(row(after, 'one').release.tag, 'v1.0.0')
  assert.equal(row(after, 'one').release.assets[1].sha256, sha256('// swapped'))
})

test('drops an entry the catalog no longer has, and says why a new one has no release', async () => {
  const before = await build()
  const file = await build(before, { version: 2, entries: [catalog.entries[1], entry('three', 'extension', 'me/three')] })
  assert.deepEqual(file.entries.map((r) => r.entry.id), ['two', 'three'])
  assert.deepEqual(row(file, 'three'), { entry: entry('three', 'extension', 'me/three'), problem: 'me/three has no published release' })
})

test('keeps nothing of a repo the entry has moved away from', async () => {
  const before = await build()
  const file = await build(before, { version: 2, entries: [entry('one', 'mod', 'you/one'), catalog.entries[1]] })
  assert.equal(row(file, 'one').release, undefined)
})

test('fails, rather than look fresh, when no release at all could be read or the catalog is broken', async () => {
  const before = await build()
  repos = { 'me/one': 'down', 'me/two': 'down' }
  await assert.rejects(build(before), /no release could be read/)
  await assert.rejects(build(before, { version: 2, entries: [{ id: 'x' }] }), /catalog\.json/)
})

test('never puts the token in the file', async () => {
  const saved = process.env.GITHUB_TOKEN
  assert.ok(!readFileSync(new URL('build-file.mjs', import.meta.url), 'utf8').includes('process.env'))
  assert.ok(!JSON.stringify(await build()).includes(saved || 'ghs_'))
})
