# Developer guide

## Running from source

```bash
git clone <repo> && cd church-bible-control
npm run build-kjv      # one-off, fetches the public-domain KJV
npm run dev            # --watch, verbose logging
npm test
```

There are **no npm dependencies**, by design. A church media PC should not need
a build toolchain, and the plugin bundle should not carry a `node_modules` tree
per Node ABI. SQLite comes from Node's built-in `node:sqlite` (Node ≥ 22.5), and
the WebSocket server is implemented in
[`server/api/wsserver.js`](../server/api/wsserver.js).

Useful flags:

```bash
node server/index.js --port 4400 --verbose
node server/index.js --lan --token secret      # enable the phone remote
BIBLE_CONTROL_HOME=./devdata node server/index.js   # throwaway data directory
```

---

## Architecture

The layers the spec asks for map onto directories one-to-one.

```
                        ┌────────────────────────────┐
   OBS dock  ──────────▶│      Control Interface     │  web/dock
   Phone     ──────────▶│                            │  web/remote
   Hotkeys   ──────────▶└─────────────┬──────────────┘
                                      │
                        ┌─────────────▼──────────────┐
                        │      Communication         │  server/api/ws.js
                        │  WebSocket + REST + commands│ server/api/commands.js
                        └─────────────┬──────────────┘
                                      │
              ┌───────────────────────┼───────────────────────┐
              │                       │                       │
   ┌──────────▼─────────┐  ┌──────────▼─────────┐  ┌──────────▼─────────┐
   │    Bible Engine    │  │   Display State    │  │   OBS Integration  │
   │  server/bible      │  │  server/display    │  │  server/obs        │
   └──────────┬─────────┘  └──────────┬─────────┘  └────────────────────┘
              │                       │
   ┌──────────▼─────────┐  ┌──────────▼─────────┐
   │  Translation       │  │  Display Engine    │
   │  Registry          │  │  web/display       │
   │  local | api       │  │  templates→CSS vars│
   └──────────┬─────────┘  └────────────────────┘
              │
   ┌──────────▼──────────────────────────────────┐
   │              Storage Layer                  │  server/storage
   │  control.db · <version>.db · media · logs   │
   └─────────────────────────────────────────────┘
```

### Design decisions worth knowing

**Why a local service rather than pure C++.**
The display has to be a Browser Source — nothing else renders typography, web
fonts and animation as well, and it is the only way a projector, a confidence
monitor and the stream can share one renderer. Once a browser is in the picture,
a local HTTP + WebSocket service is the natural way to feed it, and the same
service then serves the dock and the phone remote. The native plugin adds OBS
integration on top rather than reimplementing any of it.

**Why the display pulls instead of being pushed.**
Changing an OBS browser source's settings forces the page to reload. On stream
that is a visible flash and hundreds of milliseconds. Instead the page holds a
WebSocket and receives a new verse as one message — no reload, no flash. This is
why the install guide insists on turning *Shutdown source when not visible* off.

**Why book identity is a canonical id, never a name.**
`JHN` is the same book whether the translation prints "John", "Yohane" or
"Yohane I". Switching translation keeps the passage and changes only the words,
and a history entry from six months ago still resolves after you install a Twi
Bible.

**Why verse addresses are one integer.**
`chapter * 1000 + verse`. A cross-chapter range is then one indexed `BETWEEN`
rather than three OR'd predicates. See
[`providers/localSqlite.js`](../server/bible/providers/localSqlite.js).

**Why the folded search column exists.**
Explained in [AKUAPEM-TWI.md](AKUAPEM-TWI.md) — SQLite cannot fold `ɛ`→`e`
because it is a letter, not a diacritic.

---

## Module map

| Path | Responsibility |
|---|---|
| `server/core/` | paths, config, logging, the typed error catalogue |
| `server/bible/books.js` | 66-book table: English, Twi, abbreviations, aliases |
| `server/bible/reference.js` | free-text reference parsing and formatting |
| `server/bible/text.js` | Unicode normalisation, search folding, sanitisation |
| `server/bible/engine.js` | lookup, search, navigation, caching |
| `server/bible/registry.js` | installed translations → provider instances |
| `server/bible/providers/` | `localSqlite` (offline), `apiProvider` (licensed) |
| `server/importer/` | format detection, five readers, validation, DB writer |
| `server/storage/` | schema + migrations, settings, history, playlists, templates, outputs, secrets |
| `server/display/state.js` | preview vs live, blank, auto-hide, per-output state |
| `server/api/commands.js` | the live command dispatcher |
| `server/api/routes.js` | REST |
| `server/api/ws.js` | roles, broadcast, command routing |
| `server/api/wsserver.js` | RFC 6455 implementation |
| `server/obs/` | scene inventory reported by the dock or the native plugin |
| `web/dock/` | operator interface |
| `web/display/` | on-stream renderer |
| `web/remote/` | phone controller |
| `native/` | OBS plugin: dock, hotkeys, service lifecycle, source creation |

---

## Adding a Bible source type

Providers are the modular seam. A provider needs:

```js
class MyProvider {
  constructor(record, deps) { this.id = record.id; this.record = record; }

  books()                              // [{id, name, localName, chapters}]
  chapterCount(bookId)                 // number
  chapterBounds(bookId, chapter)       // {first, last} | null if unknown
  fetch(passage)                       // sync  -> [{bookId, chapter, verse, text}]
  fetchAsync(passage)                  // OR async, same shape
  search(query, opts)                  // sync  -> [{bookId, chapter, verse, text}]
  searchAsync(query, opts)             // OR async
  isAvailable()                        // Promise<boolean>
  stats()                              // {verses, books}
  close()
}
```

Register it in
[`registry.js`](../server/bible/registry.js) `provider()`, keyed on the
`provider` column. The engine calls `fetchAsync` when present and `fetch`
otherwise, so nothing else changes.

`chapterBounds` returning `null` means "I cannot say" — the engine then probes
and falls back to fetching a whole chapter to find its last verse, which is how
API translations navigate backwards correctly.

## Adding an import format

Write a reader returning `{rows, bookNames, meta}` where each row is
`{bookId, chapter, verse, text}`, add it to `detectFormat()` and `readFile()` in
[`importer/index.js`](../server/importer/index.js). Validation, book mapping,
folding and the database write are shared.

Use `resolveBook(value, numbering)` from
[`bookMap.js`](../server/importer/bookMap.js) rather than matching names
yourself — it handles 1–66 order, MyBible numbering, OSIS and USFM codes, and
Twi names.

## Adding a style property

1. Add the key with a default to `BASE` in
   [`storage/templates.js`](../server/storage/templates.js).
2. Map it to a CSS custom property in `CSS_VARS` in
   [`web/display/display.js`](../web/display/display.js), and give the variable
   a default in `display.css`.
3. Add an editor field to `STYLE_GROUPS` in
   [`web/dock/ui/settings.js`](../web/dock/ui/settings.js).

`tests/ui.test.js` fails if these drift apart.

---

## The wire protocol

One WebSocket at `/ws?role=<control|display|remote>&output=<id>`.

**Server → display**

```json
{
  "type": "display:state",
  "revision": 42,
  "output": { "id": "stream", "name": "Livestream", "mode": "live" },
  "visible": true,
  "passage": { "reference": "John 3:16", "verses": [ ... ], "...": "..." },
  "next": null,
  "template": { "id": "lower-third", "name": "Lower Third" },
  "style": { "fontSize": "42px", "...": "..." }
}
```

Styles arrive fully resolved, so the display needs no lookup and cannot render
a stale template.

**Server → controller**

```json
{ "type": "control:state", "reason": "show", "revision": 42,
  "visible": true, "live": { }, "preview": { }, "next": null,
  "versionId": "kjv", "connections": { "displays": 1, "controllers": 2 } }
```

**Controller → server**

```json
{ "type": "command", "id": 7, "action": "show", "params": {} }
```

replied to with

```json
{ "type": "result", "id": 7, "ok": true, "action": "show", "data": { } }
```

Displays are read-only: a command from a display role is refused with
`FORBIDDEN`. Commands also exist over REST at `POST /api/command/:action`, which
is what the native hotkeys and Stream Deck use.

Full listing: [API.md](API.md).

---

## Error handling

Every operator-visible failure is a typed `AppError` from
[`core/errors.js`](../server/core/errors.js) with a stable `code` and a message
written for someone standing at a sound desk. Add new ones there rather than
throwing bare `Error`s — the dock keys its styling and retry behaviour off the
code.

Nothing is allowed to take the service down mid-service:
`uncaughtException` and `unhandledRejection` are logged and swallowed in
[`server/index.js`](../server/index.js). That is a deliberate trade against
fail-fast: a crashed service means blank scripture in front of a congregation.

---

## Performance notes

Measured on a mid-range Windows laptop with the full KJV installed:

| Operation | Time |
|---|---|
| Import 31,102 verses and build the FTS index | ~1.0 s |
| Single-verse lookup (cold) | < 2 ms |
| Whole chapter, Psalm 119 (176 verses) | < 6 ms |
| Keyword search across the whole Bible | ~15 ms |
| Cached lookup | < 0.1 ms |
| SHOW → display update | one WebSocket frame |

Rules that keep it there: no synchronous network calls anywhere; prepared
statements built once per provider; a bounded LRU for resolved passages; the
native dock polls only while visible; and the display animates with `opacity`
and `transform` only, so compositing stays on the GPU during a stream.

---

## Security

* Binds `127.0.0.1` unless `--lan` **and** a token are both supplied.
* Off-machine requests need the token, in a header or the query string.
* Cross-origin writes are refused; only loopback origins may issue commands.
* Strict CSP on the display page — no external loads at all.
* API keys are AES-256-GCM encrypted with a per-installation key file, decrypted
  only in the service process, and never sent to any browser. The UI sees a
  four-character hint.
* Scripture reaches the DOM through `textContent` only; `tests/ui.test.js`
  fails the build if `innerHTML` appears in any web module.
* Imported files are validated before installation, and path traversal is
  blocked by `safeJoin()`.

Threat model, stated honestly: this protects against accidental exposure and
casual network access on a church LAN. It does not defend against someone who
already has code execution on the streaming PC.
