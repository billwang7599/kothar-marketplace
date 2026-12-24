// node --test scripts/*.test.mjs: the catalog check against a fake GitHub, with the sample server files in fixtures/servers/.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { checkCatalog, checkEntry, checkManifest } from './check.mjs'
import { checkServerFile } from './server-file.mjs'

const fixture = (name) => readFileSync(new URL(`../fixtures/servers/${name}.json`, import.meta.url), 'utf8')

const entry = (id, kind, repo, extra = {}) => ({ id, kind, name: id, author: 'Sample', description: 'A sample entry.', repo, ...extra })

// repos: { 'owner/name': { tag, assets: { name: string body } } | { release: null } }; a repo not listed doesn't exist.
function fakeGitHub(repos) {
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    const at = new URL(String(url))
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
    const download = at.pathname.match(/^\/download\/(.+?)\/([^/]+)$/)
    if (download) {
      const body = repos[download[1]]?.assets?.[download[2]]
      return body === undefined ? new Response('', { status: 404 }) : new Response(body)
    }
    const latest = at.pathname.match(/^\/repos\/(.+)\/releases\/latest$/)
    const repo = repos[latest ? latest[1] : at.pathname.replace(/^\/repos\//, '')]
    if (!repo) return json({ message: 'Not Found' }, 404)
    if (!latest) return json({ full_name: 'x' })
    if (repo.release === null) return json({ message: 'Not Found' }, 404)
    const name = latest[1]
    return json({
      tag_name: repo.tag ?? 'v1.0.0',
      assets: Object.entries(repo.assets ?? {}).map(([file, body]) => ({
        name: file,
        size: Buffer.byteLength(body),
        url: `https://api.github.com/download/${name}/${file}`,
      })),
    })
  }
  return () => {
    globalThis.fetch = real
  }
}

async function run(entries, repos) {
  const restore = fakeGitHub(repos)
  const ok = []
  const failed = []
  try {
    await checkCatalog({ version: 2, entries }, { log: (line) => ok.push(line), error: (line) => failed.push(line) })
  } finally {
    restore()
  }
  return { ok, failed }
}

describe('server.json', () => {
  for (const name of ['no-sign-in', 'api-key', 'browser-sign-in', 'duplicates-built-in']) {
    test(`${name} is valid`, () => assert.doesNotThrow(() => checkServerFile(JSON.parse(fixture(name)))))
  }

  test('broken says why', () => {
    assert.throws(() => checkServerFile(JSON.parse(fixture('broken'))), /server command is one word/)
  })

  test('mirrors the rest of Kothar’s rules', () => {
    const good = JSON.parse(fixture('browser-sign-in'))
    const cases = [
      [{ ...good, extra: 1 }, /unknown field "extra"/],
      [{ ...good, signIn: undefined }, /signIn kind must be/],
      [{ ...good, server: { url: 'http://mcp.example.com' } }, /must be an https address/],
      [{ ...good, server: { url: 'https://u:p@mcp.example.com' } }, /user name or password/],
      [{ ...good, server: { command: 'npx' }, signIn: { kind: 'oauth' } }, /"oauth" only for a server with a url/],
      [{ ...good, signIn: { kind: 'apiKey', label: 'Key', env: 'KEY' } }, /for a url names a header/],
      [{ ...good, server: { command: 'npx' }, signIn: { kind: 'apiKey', label: 'Key', header: 'X-Key' } }, /for a command names an env/],
      [{ ...good, version: '1.0' }, /version must look like 1.2.3/],
      [{ ...good, id: 'Upper' }, /id must be lowercase/],
    ]
    for (const [file, message] of cases) assert.throws(() => checkServerFile(file), message)
    // A server running on this Mac may use http while its author tries it.
    assert.doesNotThrow(() => checkServerFile({ ...good, server: { url: 'http://127.0.0.1:3845/mcp' } }))
  })
})

describe('catalog check', () => {
  let saved
  beforeEach(() => {
    saved = process.env.GITHUB_TOKEN
    delete process.env.GITHUB_TOKEN
  })
  afterEach(() => {
    if (saved !== undefined) process.env.GITHUB_TOKEN = saved
  })

  test('a server-only entry passes with each kind of sign-in', async () => {
    const repos = {}
    const entries = []
    for (const name of ['no-sign-in', 'api-key', 'browser-sign-in']) {
      const id = JSON.parse(fixture(name)).id
      repos[`sample/${name}`] = { assets: { 'server.json': fixture(name) } }
      entries.push(entry(id, 'tool', `sample/${name}`))
    }
    const { ok, failed } = await run(entries, repos)
    assert.deepEqual(failed, [])
    assert.equal(ok.length, 3)
  })

  test('one that duplicates a server Kothar comes with still passes (Kothar marks it Included)', async () => {
    const { failed } = await run([entry('github-community', 'tool', 'sample/dup')], {
      'sample/dup': { assets: { 'server.json': fixture('duplicates-built-in') } },
    })
    assert.deepEqual(failed, [])
  })

  test('a broken server.json fails, saying why', async () => {
    const { failed } = await run([entry('sample-broken', 'tool', 'sample/broken')], {
      'sample/broken': { assets: { 'server.json': fixture('broken') } },
    })
    assert.deepEqual(failed, ['FAIL sample-broken: its server.json is broken: server.json server command is one word; its arguments go in args'])
  })

  test('server.json that isn’t JSON fails', async () => {
    const { failed } = await run([entry('sample-time', 'tool', 'sample/bad')], { 'sample/bad': { assets: { 'server.json': '{ nope' } } })
    assert.deepEqual(failed, ["FAIL sample-time: its server.json is broken: server.json isn't valid JSON"])
  })

  test('a release without server.json fails', async () => {
    const { failed } = await run([entry('sample-time', 'tool', 'sample/empty')], { 'sample/empty': { tag: 'v0.1.0', assets: {} } })
    assert.deepEqual(failed, ['FAIL sample-time: its latest release (v0.1.0) has no asset "server.json"'])
  })

  test('a repo with no release fails', async () => {
    const { failed } = await run([entry('sample-time', 'tool', 'sample/none')], { 'sample/none': { release: null } })
    assert.deepEqual(failed, ['FAIL sample-time: sample/none has no published release'])
  })

  test('server.json naming another id fails', async () => {
    const { failed } = await run([entry('other-id', 'tool', 'sample/t')], { 'sample/t': { assets: { 'server.json': fixture('no-sign-in') } } })
    assert.deepEqual(failed, ['FAIL other-id: server.json calls the server "sample-time"'])
  })

  test('a tool with its server in the catalog needs no release', async () => {
    const { failed } = await run([entry('inline', 'tool', 'sample/inline', { server: { url: 'https://mcp.example.com' } })], {
      'sample/inline': { release: null },
    })
    assert.deepEqual(failed, [])
  })

  test('themes and extensions pass as before', async () => {
    const theme = JSON.stringify({
      id: 'sample-theme', name: 'Sample', version: '1.0.0', author: 'Sample', description: 'A theme.',
      dark: Object.fromEntries(['bg', 'panel', 'raised', 'hover', 'border', 'text', 'muted', 'faint', 'accent', 'on-accent', 'green', 'amber', 'red'].map((t) => [t, '#000000'])),
      light: Object.fromEntries(['bg', 'panel', 'raised', 'hover', 'border', 'text', 'muted', 'faint', 'accent', 'on-accent', 'green', 'amber', 'red'].map((t) => [t, '#ffffff'])),
    })
    const manifest = JSON.stringify({ id: 'sample-mod', name: 'Sample', version: '1.0.0', author: 'Sample', description: 'A mod.', api: 1, uses: ['panels'] })
    const extension = JSON.stringify({ id: 'sample-extension', name: 'Sample', version: '1.0.0', author: 'Sample', description: 'An extension.', api: 1, uses: ['panels'] })
    const { ok, failed } = await run([entry('sample-theme', 'theme', 'sample/themes'), entry('sample-mod', 'mod', 'sample/mod'), entry('sample-extension', 'extension', 'sample/extension')], {
      'sample/themes': { assets: { 'sample-theme.json': theme } },
      'sample/mod': { assets: { 'manifest.json': manifest, 'main.mjs': 'export default {}' } },
      'sample/extension': { assets: { 'manifest.json': extension, 'main.mjs': 'export default {}' } },
    })
    assert.deepEqual(failed, [])
    assert.equal(ok.length, 3)
  })
})

describe('catalog entry', () => {
  test('only a tool may carry server, and it must be an object', () => {
    assert.throws(() => checkEntry(entry('m', 'mod', 'a/b', { server: {} }), 0), /unknown field "server"/)
    assert.throws(() => checkEntry(entry('t', 'tool', 'a/b', { server: 'npx' }), 0), /server must be an object/)
    assert.doesNotThrow(() => checkEntry(entry('t', 'tool', 'a/b'), 0))
  })

  test('an extension may say "extension", as the publishing guide writes it, or the older "mod"', () => {
    assert.doesNotThrow(() => checkEntry(entry('e', 'extension', 'a/b'), 0))
    assert.doesNotThrow(() => checkEntry(entry('m', 'mod', 'a/b'), 0))
    assert.throws(() => checkEntry(entry('e', 'extension', 'a/b', { server: {} }), 0), /unknown field "server"/)
  })

  test('other kinds are still refused', () => {
    assert.throws(() => checkEntry(entry('s', 'skill', 'a/b'), 0), /kind must be "theme", "extension" or "tool"/)
    assert.throws(() => checkEntry(entry('x', 'extensions', 'a/b'), 0), /kind must be/)
  })
})

describe('manifest uses', () => {
  const manifest = (uses) => ({ id: 'sample-mod', name: 'Sample', version: '1.0.0', author: 'Sample', description: 'A mod.', api: 1, uses })

  test('accepts browser and reviewSubagents, the uses Kothar 0.6 adds', () => {
    assert.doesNotThrow(() => checkManifest(manifest(['browser', 'tools']), 'sample-mod'))
    assert.doesNotThrow(() => checkManifest(manifest(['reviewSubagents']), 'sample-mod'))
  })

  test('accepts chatFiles, files kept with each chat (Kothar 0.5.1)', () => {
    assert.doesNotThrow(() => checkManifest(manifest(['chatFiles', 'tools']), 'sample-mod'))
  })

  test('still accepts memory, and refuses a use Kothar does not know', () => {
    assert.doesNotThrow(() => checkManifest(manifest(['memory']), 'sample-mod'))
    assert.throws(() => checkManifest(manifest(['chatfiles']), 'sample-mod'), /uses "chatfiles"/)
  })
})

describe('manifest background', () => {
  const manifest = (more) => ({ id: 'sample-mod', name: 'Sample', version: '1.0.0', author: 'Sample', description: 'A mod.', api: 1, uses: ['commands'], ...more })

  test('may say it keeps running in the background', () => {
    assert.doesNotThrow(() => checkManifest(manifest({ background: true }), 'sample-mod'))
    assert.doesNotThrow(() => checkManifest(manifest({ background: false }), 'sample-mod'))
    assert.doesNotThrow(() => checkManifest(manifest({}), 'sample-mod'))
  })

  test('refuses a background that is not true or false', () => {
    assert.throws(() => checkManifest(manifest({ background: 'yes' }), 'sample-mod'), /background must be true or false/)
  })
})
