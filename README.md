# Kothar marketplace

The catalog behind Kothar's **Marketplace** (**Browse…** in **Settings → Marketplace** or **Settings → Appearance**) in
[Kothar](https://github.com/billwang7599/kothar). It holds pointers only: each entry names a GitHub repo, and everything Kothar installs comes from that repo's latest release. Authors own
their work in their own repos; nothing is ever copied here.

This works like Obsidian's community catalog: a person reviews an entry once, when it's submitted. After that, each new
release the author publishes reaches users as an **Update** on the Marketplace page, without another review.

## The catalog

`catalog.json`:

```json
{
  "version": 2,
  "entries": [
    {
      "id": "nord",
      "kind": "theme",
      "name": "Nord",
      "author": "Kothar",
      "description": "The Nord palette by Arctic Ice Studio.",
      "repo": "billwang7599/kothar-themes"
    }
  ]
}
```

| Field | Rule |
|---|---|
| `id` | Lowercase letters, digits and dashes, unique in the catalog. Must match the id in the release. |
| `kind` | `theme`, `extension`, or `tool` for an MCP server. Older entries say `mod`, from when Kothar called extensions mods; both work. |
| `name` | Up to 40 characters. |
| `author` | Up to 60 characters. |
| `description` | One line, up to 200 characters. |
| `repo` | `owner/name` of a public GitHub repo with at least one published (not draft, not pre-) release. |

## The prebuilt file

Kothar doesn't look each repo's release up itself. The **Marketplace file** workflow does it (`scripts/build-file.mjs`)
twice an hour, and whenever `catalog.json` changes, and keeps the result on the `marketplace-file` branch, which
`kothar.sh/marketplace.json` serves. It holds each entry with its latest release's tag, notes, `manifest.json` (or theme
or `server.json`), file sizes and sha256. The files themselves still come from the author's repo, and Kothar refuses one
that doesn't match its sha256.

- **A new release** shows up at the next run, plus up to about ten minutes of caching. GitHub often starts scheduled runs
  late. To list one now, run `gh workflow run marketplace-file.yml`.
- **A repo that's gone, unreachable or whose new release is broken** keeps its last good release. The run's log says
  `KEPT`, and why.
- **An asset replaced under the same tag** is refused by Kothar until the next run. Publish a new version instead.
- **If the file is over a day old**, Kothar reads `catalog.json` and asks GitHub itself, as versions before it do.
  GitHub turns schedules off after 60 days without activity in a repo; `gh workflow enable marketplace-file.yml` turns
  it back on.

## What a release must carry

**A theme:** an asset named `<id>.json`, the theme file itself. One release may carry many themes, as
[kothar-themes](https://github.com/billwang7599/kothar-themes) does. Its README is the theme template and lists the
format. A theme can only change colours: Kothar refuses any file with fields it doesn't know or a colour that isn't
hex.

**An MCP server (`tool`):** one asset, `server.json`: the server's name, what it runs or its address, and how you
sign in. No code. See [Sharing an MCP server](https://github.com/billwang7599/kothar/blob/main/extension-documentation/servers.md) for the format, and
[Submit an MCP server](#submit-an-mcp-server) below.

**An extension:** two assets, `manifest.json` and `main.mjs`. One extension per repo. Start from the template
[kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension), which builds and releases both for you.

`manifest.json`:

```json
{
  "id": "word-count",
  "name": "Word count",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "Counts the words in each reply.",
  "api": 1,
  "uses": ["events", "panels"]
}
```

- `api`: the version of Kothar's extension API the extension is written for. Today that's `1`.
- `uses`: everything the extension does through the extension API. Kothar shows this list before anyone installs the
  extension, and refuses to start an extension that does something it didn't list. The values:

  | Value | Shown to the user as | What it covers in the extension API |
  |---|---|---|
  | `tools` | Gives agents tools | `tools` |
  | `mcpServers` | Starts MCP servers for agents | `mcpServers` |
  | `instructions` | Adds to every agent's instructions | `instructions` |
  | `permissions` | Approves or denies agents' requests for you | `onPermissionRequested` |
  | `transforms` | Rewrites your messages or agents' replies | `transformMessage`, `transformOutput` |
  | `events` | Watches chats as they run | `onEvent`, `onTurnStarted`, `onTurnCompleted`, `onStatusChanged`, `onSessionEnded`, `onChatCreated`, `onChatRemoved`, `onChatArchived`, `onLimitReached` |
  | `panels` | Adds panels | `panels` |
  | `commands` | Adds commands | `commands` |
  | `settings` | Has settings | `settings` |
  | `chats` | Adds chats of its own | `chats` |
  | `setup` | Installs software it needs | `setup` |
  | `readChats` | Reads your chats | `host.chats`, `host.chat`, `host.read`, `host.space` |
  | `sendMessages` | Sends messages and starts chats as you | `host.send`, `host.createChat`, `host.retry`, `host.continue`, `host.interrupt` |
  | `accounts` | Sees and switches your engine accounts | `host.accounts`, `host.useAccount` |
  | `run` | Runs programs on your computer | `host.run`, `host.spawn`, `host.openTerminal` |
  | `network` | Reaches the internet | Node's own network modules (`node:http`, `node:net`…) and `fetch` |
  | `files` | Reads or writes your files | `node:fs` outside `host.storage`, and `host.home` |
  | `models` | Makes model calls on your accounts | `host.complete` |
  | `memory` | Decides what agents remember of each chat | `memory`, `host.globalInstructions` (and, for extensions written before `chatFiles`, `host.chatStorage` and `host.everyChatStorage`) |
  | `chatFiles` | Keeps files with each chat | `host.chatStorage`, `host.everyChatStorage` (Kothar 0.6.0 and later) |
  | `browser` | Reads and acts on pages in your signed-in Chrome | `host.callTool` on Browser's tools, with `tools` too (Kothar 0.6.0 and later) |
  | `reviewSubagents` | Merges or discards subagents' changes for you | `host.reviewSubagent` (Kothar 0.6.0 and later) |

  `host.note`, `host.storage` and `host.refresh` need nothing listed.

- `background` (optional): `true` for an extension that must keep running while it's on, such as a watcher or poller.
  Kothar otherwise stops an extension a minute after its last use and starts it again when it's needed. Kothar shows
  it as a **Runs in background** tag beside the `uses` before anyone installs or turns on the extension. Leave it out
  unless the extension has work to do with nothing on screen. Kothar versions before the one that reads it refuse a
  manifest that sets it, so an extension that does needs a recent Kothar.

<a id="submit-a-theme-or-mod"></a>

## Submit a theme or extension

1. Publish a release in your own repo that carries the assets above. Check it installs: in the Marketplace in Kothar,
   **⋯ → Install from folder…** installs a folder on your computer as "local", without publishing anything.
2. Open a PR here that adds one entry to `catalog.json`. Keep entries sorted by `name`.
3. The **Check** workflow validates the entry, that the repo exists, and that its latest release carries valid assets.
4. A maintainer reviews it. For an extension that means reading its source and checking that `uses` is honest.

To ship an update, publish a new release with a higher `version`. You don't need a PR here. To rename or remove an
entry, open a PR.

## Submit an MCP server

An MCP server doesn't need a whole extension. A **server-only entry** is one short file with no code. Kothar lists it
in the Marketplace's **MCP servers** category, beside the servers that come with Kothar.

1. Write `server.json`. In Kothar, **Share…** in a server's **⋯** menu makes one from a server you added yourself, and
   leaves out your keys. Or write it by hand, following [Sharing an MCP server](https://github.com/billwang7599/kothar/blob/main/extension-documentation/servers.md):

   ```json
   {
     "id": "weather-now",
     "name": "Weather Now",
     "version": "1.0.0",
     "author": "ada",
     "description": "Current weather and forecasts for any city.",
     "server": { "command": "npx", "args": ["-y", "weather-now-mcp"] },
     "signIn": { "kind": "apiKey", "label": "API key", "env": "WEATHER_API_KEY" }
   }
   ```

2. Publish a release in a public repo of yours (the server's own repo is fine) with `server.json` as an asset.
3. Open a PR here that adds one entry to `catalog.json`, with `"kind": "tool"` and the same `id` as your file. Keep
   entries sorted by `name`.
4. The **Check** workflow checks your `server.json` with the same rules as Kothar and says what's wrong if it isn't
   valid.
5. A maintainer reviews what the command runs or where the address goes, and that the sign-in is right.

To update it, publish a new release with a higher `version`. If your server is the same as one that comes with Kothar,
it still passes; Kothar shows it once, as its own, marked **Included**.

## What review does and doesn't promise

- **Themes** are data. Kothar checks every theme file itself, so a theme can never do more than change colours,
  however many updates it ships.
- **MCP servers** are a command that runs on your computer, or an address on the internet. Review covers what the
  first release's `server.json` runs or points at. Kothar checks every `server.json` itself, and never puts a key in
  one: you type your own when you add the server.
- **Extensions are code** and run with your permissions, like Obsidian's plugins. Kothar enforces `uses` for everything
  an extension does through the extension API, but it can't sandbox the extension: an extension could still read files
  or reach the network with Node's own APIs. Review covers the first release only. Kothar never updates an extension by
  itself: you press **Update**,
  and an update that lists more in `uses` than the version you have is turned off until you turn it on again.
- **Nothing runs until you agree.** **Install** shows what an extension asks for, and confirming installs it and turns it
  on, with **Community extensions** if that was off. It starts when Kothar restarts. Turn it off again in **Settings → Marketplace**.

Report a harmful theme or extension by opening an issue here. Removing its entry stops new installs; tell users to uninstall
it.

## Checking locally

```sh
node scripts/check.mjs            # everything, including each repo's latest release
node scripts/check.mjs --offline  # the catalog's shape only
node --test scripts/*.test.mjs    # the scripts' own tests, with the sample server files in fixtures/servers/
node scripts/build-file.mjs /tmp/marketplace.json   # the prebuilt file, written there and published nowhere
```

`scripts/server-file.mjs` mirrors Kothar's own `server.json` check (`packages/core/src/server-file.ts`); change them
together.

`GITHUB_TOKEN` lifts GitHub's limit of 60 requests an hour.
