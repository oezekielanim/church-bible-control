# API reference

Base URL `http://127.0.0.1:4316` (the service prints the actual port at
start-up). All bodies and responses are JSON.

Errors return an HTTP status plus:

```json
{ "error": { "code": "SCRIPTURE_NOT_FOUND", "message": "…", "detail": null } }
```

| Code | Meaning |
|---|---|
| `INVALID_REFERENCE` | The text does not parse as a reference |
| `SCRIPTURE_NOT_FOUND` | Valid reference, absent from this translation |
| `VERSION_UNAVAILABLE` | Not installed, or disabled |
| `API_UNAVAILABLE` | A licensed API could not be reached |
| `API_KEY_INVALID` | The publisher rejected the key |
| `DATABASE_CORRUPT` | A translation database would not open |
| `UNSUPPORTED_FILE` / `IMPORT_INVALID` | Import rejected |
| `OBS_SOURCE_UNAVAILABLE` / `OBS_DISCONNECTED` | OBS integration |
| `DISPLAY_DISCONNECTED` | No display source is connected |
| `FORBIDDEN` | Cross-origin, bad token, or a display sending a command |

---

## Commands

`POST /api/command/:action`, body = params. Also available over the WebSocket as
`{"type":"command","id":N,"action":"…","params":{…}}`.

REST returns the result object directly; the WebSocket wraps it in
`{type:"result", ok, data}`.

| Action | Params | Returns |
|---|---|---|
| `search` | `query`, `versionId?`, `autoPreview?` | `{kind:'passage', passage}` or `{kind:'search', results}` |
| `load` | `reference` or `passage`, `versionId?` | `{passage}` |
| `goto` | `bookId`, `chapter`, `verse?`, `endVerse?` | `{passage}` |
| `suggest` | `fragment`, `limit?` | `{suggestions}` |
| `keywordSearch` | `query`, `limit?`, `bookId?` | `{results}` |
| `preview` | `reference` or `passage` | `{passage}` |
| `show` | `passage?` | state snapshot |
| `hide` | — | state snapshot |
| `clear` | — | state snapshot |
| `blank` | — | state snapshot (toggles) |
| `navigate` | `direction:'next'\|'prev'`, `unit:'verse'\|'chapter'` | `{passage, atBoundary}` |
| `switchVersion` | `versionId`, `persist?` | `{passage}` |
| `versions` | — | `{versions, current}` |
| `books` | `versionId?` | `{books}` |
| `structure` | `versionId?`, `bookId`, `chapter?` | `{chapters, verses}` |
| `toggleFavorite` | `passage?` | `{favorite: bool}` |
| `setPlaylist` | `playlistId` | `{playlist}` |
| `playlistItem` | `itemId`, `show?` | `{passage}` |
| `playlistStep` | `direction`, `show?` | `{passage}` |
| `getState` | — | full state |
| `stats` | — | diagnostics |

Example — the whole "pastor just said John 3:16" flow:

```bash
curl -X POST localhost:4316/api/command/search \
     -H 'Content-Type: application/json' -d '{"query":"John 3:16"}'
curl -X POST localhost:4316/api/command/show -d '{}'
```

---

## Scripture

| Method | Path | Notes |
|---|---|---|
| `GET` | `/api/versions` | Installed and enabled translations |
| `GET` | `/api/books?version=` | Books, localised |
| `GET` | `/api/suggest?q=&version=&limit=` | Book autocomplete |
| `GET` | `/api/structure?version=&book=&chapter=` | Chapter and verse counts |
| `GET` | `/api/passage?ref=&version=` | Read-only lookup; does not touch the preview |
| `GET` | `/api/search?q=&version=&limit=` | Keyword search |

## State

| Method | Path | |
|---|---|---|
| `GET` | `/api/health` | Liveness, version, connected displays |
| `GET` | `/api/state` | Current preview / live / next |
| `GET` | `/api/stats` | Cache hit rate, memory, uptime |
| `GET` | `/api/display-urls` | URLs to paste into OBS |

## History and favourites

| Method | Path | |
|---|---|---|
| `GET` | `/api/history?limit=&offset=&q=&version=` | |
| `DELETE` | `/api/history` · `/api/history/:id` | |
| `GET` `POST` | `/api/favorites` | |
| `PUT` | `/api/favorites/order` | `{ids:[…]}` |
| `PUT` `DELETE` | `/api/favorites/:id` | rename / remove |

## Presentation Mode

| Method | Path | |
|---|---|---|
| `GET` `POST` | `/api/playlists` | |
| `GET` `PUT` `DELETE` | `/api/playlists/:id` | |
| `POST` | `/api/playlists/:id/items` | `{reference}` or `{passage}` |
| `PUT` | `/api/playlists/:id/order` | `{ids:[…]}` |
| `POST` | `/api/playlists/:id/reset` | clear the done flags |
| `PUT` `DELETE` | `/api/playlist-items/:itemId` | |
| `GET` | `/api/playlists/:id/export` | |
| `POST` | `/api/playlists/import` | our format, an array, or plain text |

## Templates

| Method | Path | |
|---|---|---|
| `GET` | `/api/templates` | List, plus the full style schema in `base` |
| `GET` | `/api/templates/:id` · `/:id/resolved` | overrides · merged with base |
| `POST` | `/api/templates` | Create or update a user template |
| `POST` | `/api/templates/:id/duplicate` | `{name}` |
| `DELETE` | `/api/templates/:id` | Built-ins are protected |
| `GET` `POST` | `/api/templates/:id/export` · `/api/templates/import` | |

## Settings and outputs

| Method | Path | |
|---|---|---|
| `GET` `PUT` | `/api/settings` | `PUT` accepts a partial, deep-merged |
| `POST` | `/api/settings/reset` | `{key?}` |
| `GET` `POST` | `/api/outputs` | |
| `PUT` `DELETE` | `/api/outputs/:id` | |

## Bible Library

| Method | Path | |
|---|---|---|
| `GET` | `/api/library` | Every translation, plus API key hints |
| `GET` | `/api/library/:id` | Detail and statistics |
| `POST` | `/api/library/upload?filename=` | Raw bytes; returns a path |
| `POST` | `/api/library/inspect` | `{path}` → validation report |
| `POST` | `/api/library/install` | `{path, identity}` |
| `POST` | `/api/library/:id/enabled` | `{enabled}` |
| `POST` | `/api/library/:id/test` | Probe a licensed API |
| `DELETE` | `/api/library/:id?keepFile=` | |
| `POST` | `/api/library/api-version` | Register a licensed API translation |
| `GET` `POST` | `/api/apikeys` | Hints only on read; never plaintext |
| `DELETE` | `/api/apikeys/:provider` | |

## OBS

| Method | Path | |
|---|---|---|
| `GET` | `/api/obs/status` · `/api/obs/scenes` · `/api/obs/validate` | |
| `POST` | `/api/obs/report` | Scene inventory, from the dock or the native plugin |
| `POST` | `/api/obs/error` | Report a connection problem |

## Media

| Method | Path | |
|---|---|---|
| `GET` `POST` | `/api/media` | List; upload with `?filename=` |
| `DELETE` | `/api/media/:name` | |
| `GET` | `/media/:name` | Serve an uploaded asset |

---

## WebSocket

`ws://127.0.0.1:4316/ws?role=control|display|remote&output=stream&token=…`

Server → client: `welcome`, `display:state`, `control:state`, `result`,
`event`, `error`, `pong`.
Client → server: `command`, `hello`, `ping`.

A new client is sent its current state immediately, so a display that starts
mid-service catches up without the operator pressing SHOW again. `revision`
increments on every change; a reconnecting client can compare it to detect a
missed update.

---

## The passage payload

The single shape returned everywhere a passage appears. The dock's preview and
the on-stream display render the same object, which is why they cannot disagree.

```json
{
  "versionId": "twi-akuapem",
  "versionName": "Akuapem Twi Bible",
  "versionAbbrev": "TWI",
  "language": "tw",
  "languageName": "Akuapem Twi",
  "direction": "ltr",
  "copyright": "© Bible Society of Ghana. Used by permission.",

  "bookId": "JHN",
  "bookName": "Yohane",
  "bookNameEnglish": "John",

  "reference": "Yohane 3:16",
  "referenceEnglish": "John 3:16",
  "refKey": "JHN|3.16-3.16",

  "passage": { "bookId": "JHN", "segments": [ … ], "chapterOnly": false },
  "chapterOnly": false,
  "singleVerse": true,

  "verses": [ { "chapter": 3, "verse": 16, "text": "Na sɛɛ na Onyankopɔn…" } ],
  "verseCount": 1,

  "isFavorite": false,
  "alternatives": [ { "id": "kjv", "abbrev": "KJV", "name": "King James Version" } ]
}
```

`refKey` is stable across translations, so history, favourites and sermon lists
survive installing or removing a Bible.
