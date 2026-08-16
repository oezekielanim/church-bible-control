# Church Bible Control

A scripture controller for **OBS Studio**, built for live church streaming.

The operator hears *"turn with me to John 3:16"*, types `John 3:16`, glances at the
preview, presses **SHOW**. Two to three seconds, no switching applications, no
internet required.

```
┌─────────────────────────────────────────────────────┐
│ BIBLE CONTROL                     ON AIR   1 display│
├─────────────────────────────────────────────────────┤
│ Bible Version  [Akuapem Twi              ▼]      ⇄  │
│ Search         [John 3:16____________]  [SEARCH]    │
├─────────────────────────────────────────────────────┤
│ Book          Chapter   Verse   To                  │
│ [Yohane ▼]    [3 ▼]     [16 ▼]  [— ▼]               │
│ [⏮ Chapter] [◀ PREVIOUS] [NEXT ▶] [Chapter ⏭]       │
├─────────────────────────────────────────────────────┤
│ PREVIEW                                      ☆  ＋  │
│ ┌─────────────────────────────────────────────────┐ │
│ │ Yohane 3:16                            TWI      │ │
│ │ Na sɛɛ na Onyankopɔn dɔɔ wiase, na ɔde ne Ba…   │ │
│ └─────────────────────────────────────────────────┘ │
│                                                     │
│ [      SHOW      ]        [      HIDE      ]        │
│ [ BLANK ]                 [ CLEAR ]                 │
├─────────────────────────────────────────────────────┤
│ Recent │ Favourites │ Sermon │ Library              │
│  John 3:16      just now                    KJV     │
│  Psalm 23:1     4 min ago                   KJV     │
└─────────────────────────────────────────────────────┘
```

---

## What it does

| | |
|---|---|
| **Search** | `John 3:16`, `John 3:16-18`, `John 3`, `3:16`, `Yohane 3:16`, `Joh`… with autocomplete |
| **Navigate** | Book/chapter/verse dropdowns, previous/next verse, previous/next chapter, across book boundaries |
| **Preview then show** | Nothing reaches the stream until you press SHOW |
| **Translations** | Switch translation while keeping the passage; public-domain, imported, or licensed API |
| **Akuapem Twi** | First-class: Twi book names, Unicode-safe, searchable by typing plain ASCII |
| **Offline** | Local translations need no internet at all |
| **History & favourites** | Everything shown is logged; pin the verses you use every week |
| **Presentation Mode** | Prepare a sermon's scriptures in order, drag to reorder, import/export |
| **Templates** | Lower Third, Full Screen, Minimal, Church Branded — plus your own |
| **Text size** | A− / A+ in the dock resizes the on-screen text live, on any template |
| **Multi-screen** | Separate outputs for stream, projector, and a confidence monitor |
| **Remote** | Optional phone/tablet control over the church Wi-Fi |
| **Hotkeys** | In-dock shortcuts, plus OBS hotkeys that work when OBS is in the background |

---

## Requirements

* **OBS Studio 29** or newer
* **Node.js 22.5** or newer — [nodejs.org](https://nodejs.org). This is the only
  dependency, and the plugin uses **zero npm packages**.

The native plugin additionally needs a C++ toolchain to build; see
[docs/BUILD-WINDOWS.md](docs/BUILD-WINDOWS.md). You do **not** need it to use
Bible Control — see the quick start below.

---

## Quick start (no compiler needed)

```bash
# 1. Get a public-domain Bible (one-off, needs internet)
npm run build-kjv

# 2. Start the service
npm start
```

You will see:

```
dock       http://127.0.0.1:4316/dock/
display    http://127.0.0.1:4316/display/
```

Then in OBS:

1. **Sources → + → Browser**, name it `Church Bible Display`, URL
   `http://127.0.0.1:4316/display/`, size 1920×1080.
   Leave *Shutdown source when not visible* and *Refresh browser when scene
   becomes active* **switched off**.
2. **View → Docks → Custom Browser Docks…**, name `Bible Control`, URL
   `http://127.0.0.1:4316/dock/`.

Dock the panel where you like it. Type `John 3:16` and press **SHOW**.

### Make it automatic

So nobody has to start anything on a Sunday. Windows, once, no admin rights:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

Starts at login with no console window, and restarts itself within seconds if it
ever stops. Undo with `scripts\uninstall-autostart.ps1`.

Full walkthrough, including macOS and Linux: [docs/INSTALL.md](docs/INSTALL.md).

---

## Keyboard shortcuts

| Action | Default |
|---|---|
| Show scripture | `Ctrl` + `Enter` |
| Hide scripture | `Escape` |
| Previous / next verse | `Alt` + `←` / `→` |
| Previous / next chapter | `Alt` + `Shift` + `←` / `→` |
| Blank / unblank | `Ctrl` + `B` |
| Jump to search | `Ctrl` + `L` |
| Step the sermon list | `Ctrl` + `↑` / `↓` |
| Bigger / smaller text on screen | `Ctrl` + `=` / `-` |
| Reset text size | `Ctrl` + `0` |

All customisable in **Settings → Keys**. For shortcuts that work while OBS is in
the background — or from a Stream Deck — install the native plugin and use
**Settings → Hotkeys → Bible Control**.

---

## Bible translations and licensing

**Bundled:** King James Version (public domain).

**Everything else is added by your church.** Copyrighted translations are never
distributed with this plugin. Two supported routes:

* **Import a file you legally own** — JSON, SQLite (MySword / MyBible / e-Sword),
  Zefania XML, OSIS, or USX. Bible Library → *Import Bible file…*
* **Connect a licensed API** — API.Bible or the Crossway ESV API, using your
  church's own key. Bible Library → *Add API version*.

Read [docs/LICENSING.md](docs/LICENSING.md) before adding a translation, and
[docs/AKUAPEM-TWI.md](docs/AKUAPEM-TWI.md) for the Akuapem Twi Bible
specifically.

---

## Architecture

```
   OBS Studio
   ├── Bible Control dock ──────┐         (Qt dock, or Custom Browser Dock)
   ├── Church Bible Display ────┤         (Browser Source)
   └── Hotkeys ─────────────────┤
                                │  HTTP + WebSocket, 127.0.0.1 only
                        ┌───────▼────────┐
                        │ Bible Control  │
                        │    service     │
                        ├────────────────┤
                        │ Bible Engine   │  parse · retrieve · navigate · cache
                        │ Display Engine │  templates · styles · outputs
                        │ Storage        │  settings · history · playlists
                        │ Registry       │  local SQLite  |  licensed API
                        └───────┬────────┘
                                │
                     phone / tablet remote (optional, off by default)
```

Scripture changes travel over a persistent WebSocket, so the Browser Source is
**never reloaded** when a verse changes — no flash on stream.

Full detail: [docs/DEVELOPER.md](docs/DEVELOPER.md) ·
API reference: [docs/API.md](docs/API.md)

---

## Project layout

```
server/       the Bible Control service (Node.js, no dependencies)
  bible/        engine, reference parser, book table, providers
  importer/     JSON · SQLite · Zefania · OSIS · USX readers + validation
  storage/      SQLite schema, settings, history, playlists, templates
  display/      live display state machine
  api/          REST routes, WebSocket server and protocol, commands
web/
  dock/         the operator interface
  display/      the on-stream scripture overlay
  remote/       phone / tablet controller
native/       the OBS plugin (C++ / Qt6 / CMake)
bibles/       bundled public-domain Bible data
docs/         installation, developer, licensing, build guides
tests/        node:test suites
```

---

## Testing

```bash
npm test
```

52 tests covering reference parsing, Twi orthography and book-name mapping, all
five import formats, engine navigation and boundaries, storage, template
resolution, display state, credential encryption, and static checks on the web
UI.

---

## Licence

Plugin source: MIT. See [LICENSE](LICENSE).

Bible text is **not** covered by that licence. The bundled KJV is public domain;
every other translation is governed by its own rights holder's terms.
