// The rules for a server-only entry's server.json: one short file with no code, naming an MCP server (what to run or
// where it is) and how you sign in to it. Its repo publishes it as a release asset.
//
// Source of truth: Kothar's packages/core/src/server-file.ts (checkServerFile), with the shared helpers in
// packages/core/src/catalog-check.ts (onlyKeys, text, checkedFields). This file mirrors them line for line, with the
// same messages, so a file passes here exactly when Kothar would list it. Change them together. The format is
// documented in Kothar's extension-documentation/servers.md.

export const SERVER_FILE = 'server.json'
export const MAX_SERVER_FILE_BYTES = 16 * 1024

// Lowercase only, so two ids can't name one file on a case-insensitive disk.
const ITEM_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
// An environment variable's name; a header's name (RFC 9110 token characters).
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/
const MAX_ARGS = 40

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

function onlyKeys(value, what, required, optional = []) {
  if (!isRecord(value)) throw new Error(`${what} must be an object`)
  const extra = Object.keys(value).find((key) => !required.includes(key) && !optional.includes(key))
  if (extra !== undefined) throw new Error(`${what} has an unknown field "${extra}"`)
  const missing = required.find((key) => !Object.hasOwn(value, key))
  if (missing !== undefined) throw new Error(`${what} is missing "${missing}"`)
  return value
}

function text(value, what, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${what} must be text of 1 to ${max} characters`)
  }
  return value
}

function checkedFields(value, what) {
  if (typeof value.id !== 'string' || !ITEM_ID.test(value.id)) throw new Error(`${what} id must be lowercase letters, digits and dashes`)
  if (typeof value.version !== 'string' || !VERSION.test(value.version)) throw new Error(`${what} version must look like 1.2.3`)
  return {
    id: value.id,
    name: text(value.name, `${what} name`, 40),
    version: value.version,
    author: text(value.author, `${what} author`, 60),
    description: text(value.description, `${what} description`, 200),
  }
}

function strings(value, what) {
  if (!Array.isArray(value) || value.length > MAX_ARGS) throw new Error(`${what} must be a list of at most ${MAX_ARGS} words`)
  return value.map((item, i) => {
    // An empty argument is allowed (some servers take one); control characters never are.
    if (typeof item !== 'string' || item.length > 500 || /[\u0000-\u001f]/.test(item)) throw new Error(`${what} ${i + 1} must be text of at most 500 characters`)
    return item
  })
}

function env(value, what) {
  if (!isRecord(value)) throw new Error(`${what} must be an object of names and values`)
  const out = {}
  for (const [name, item] of Object.entries(value)) {
    if (!ENV_NAME.test(name)) throw new Error(`${what} has "${name}", which isn't an environment variable name`)
    if (typeof item !== 'string' || item.length > 500 || /[\u0000-\u001f]/.test(item)) throw new Error(`${what} ${name} must be text of at most 500 characters`)
    out[name] = item
  }
  return out
}

function https(value, what) {
  const url = text(value, what, 500)
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${what} must be an https address`)
  }
  // http only for this Mac (a server the author runs locally while trying it); https everywhere else.
  const local = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  if (parsed.protocol !== 'https:' && !local) throw new Error(`${what} must be an https address`)
  if (parsed.username || parsed.password) throw new Error(`${what} can't hold a user name or password`)
  return url
}

// Throws, saying why, unless value is a server.json with exactly the known fields; returns it checked.
export function checkServerFile(value) {
  const file = onlyKeys(value, SERVER_FILE, ['id', 'name', 'version', 'author', 'description', 'server', 'signIn'], ['docs'])
  const about = checkedFields(file, SERVER_FILE)
  const raw = isRecord(file.server) ? file.server : undefined
  if (!raw) throw new Error(`${SERVER_FILE} server must be an object`)
  let server
  if (Object.hasOwn(raw, 'url')) {
    const at = onlyKeys(raw, `${SERVER_FILE} server`, ['url'], ['transport'])
    if (at.transport !== undefined && at.transport !== 'http' && at.transport !== 'sse') throw new Error(`${SERVER_FILE} server transport must be "http" or "sse"`)
    server = { url: https(at.url, `${SERVER_FILE} server url`), ...(at.transport === 'sse' && { transport: 'sse' }) }
  } else if (Object.hasOwn(raw, 'command')) {
    const run = onlyKeys(raw, `${SERVER_FILE} server`, ['command'], ['args', 'env', 'folders'])
    const command = text(run.command, `${SERVER_FILE} server command`, 200)
    if (/\s/.test(command)) throw new Error(`${SERVER_FILE} server command is one word; its arguments go in args`)
    if (run.folders !== undefined && run.folders !== true) throw new Error(`${SERVER_FILE} server folders must be true or left out`)
    server = {
      command,
      ...(run.args !== undefined && { args: strings(run.args, `${SERVER_FILE} server args`) }),
      ...(run.env !== undefined && { env: env(run.env, `${SERVER_FILE} server env`) }),
      ...(run.folders === true && { folders: true }),
    }
  } else {
    throw new Error(`${SERVER_FILE} server needs a command (it runs on your Mac) or a url (it's on the internet)`)
  }
  const signIn = checkSignIn(file.signIn, 'command' in server)
  const docs = file.docs === undefined ? undefined : https(file.docs, `${SERVER_FILE} docs`)
  return { ...about, server, signIn, ...(docs && { docs }) }
}

function checkSignIn(value, local) {
  const what = `${SERVER_FILE} signIn`
  const kind = isRecord(value) ? value.kind : undefined
  if (kind === 'none' || kind === 'oauth') {
    onlyKeys(value, what, ['kind'])
    if (kind === 'oauth' && local) throw new Error(`${what} can be "oauth" only for a server with a url`)
    return { kind }
  }
  if (kind !== 'apiKey') throw new Error(`${what} kind must be "none", "apiKey" or "oauth"`)
  const key = onlyKeys(value, what, ['kind', 'label'], ['env', 'header', 'prefix', 'help'])
  const label = text(key.label, `${what} label`, 40)
  const help = key.help === undefined ? undefined : text(key.help, `${what} help`, 200)
  if (local) {
    if (key.header !== undefined || key.prefix !== undefined) throw new Error(`${what} for a command names an env, not a header`)
    if (typeof key.env !== 'string' || !ENV_NAME.test(key.env)) throw new Error(`${what} env must be an environment variable name`)
    return { kind, label, env: key.env, ...(help && { help }) }
  }
  if (key.env !== undefined) throw new Error(`${what} for a url names a header, not an env`)
  if (typeof key.header !== 'string' || !HEADER_NAME.test(key.header)) throw new Error(`${what} header must be a header name`)
  const prefix = key.prefix === undefined ? undefined : text(key.prefix, `${what} prefix`, 20)
  return { kind, label, header: key.header, ...(prefix && { prefix }), ...(help && { help }) }
}
