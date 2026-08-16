# Installation

Two ways to install. Pick one.

| | Route A — Browser Dock | Route B — Native plugin |
|---|---|---|
| Compiler needed | No | Yes (one-off, by a developer) |
| Service starts | You start it, or via a start-up task | Automatically with OBS |
| OBS hotkeys (work when OBS is in the background) | No | Yes |
| Everything else | Identical | Identical |

**Start with Route A.** It takes five minutes and does everything except
background hotkeys. Add Route B later if you want them.

---

## Before you start

**Install Node.js 22.5 or newer** from [nodejs.org](https://nodejs.org) — take
the LTS build. Then confirm it:

```bash
node --version
```

If that prints `v22.5.0` or higher, you are ready. Bible Control installs **no
npm packages** — Node's built-in SQLite is all it needs.

---

## Route A — Custom Browser Dock

### 1. Put the files somewhere permanent

Not the Downloads folder. Something like:

* Windows — `C:\ChurchBibleControl`
* macOS — `/Applications/ChurchBibleControl`
* Linux — `/opt/church-bible-control`

### 2. Fetch a Bible

Once, with internet:

```bash
cd C:\ChurchBibleControl
npm run build-kjv
```

This downloads the public-domain King James Version and writes
`bibles/kjv.json` (about 4 MB, all 66 books, 31,102 verses). The service turns
it into a SQLite database the first time it starts.

> Copying the folder to another machine? Copy `bibles/kjv.json` with it and skip
> this step — no internet needed on the second machine.

### 3. Start the service

```bash
npm start
```

Leave the window open. It prints:

```
INFO  [main] 1 translation(s) available: KJV
INFO  [main] dock       http://127.0.0.1:4316/dock/
INFO  [main] display    http://127.0.0.1:4316/display/
```

If port 4316 is taken it moves up to 4317 and so on — **use the URLs it
actually prints.**

### 4. Add the display to OBS

**Sources → + → Browser → Create new**

| Field | Value |
|---|---|
| Name | `Church Bible Display` |
| URL | `http://127.0.0.1:4316/display/` |
| Width / Height | Match your canvas, normally `1920` × `1080` |
| Shutdown source when not visible | **unchecked** |
| Refresh browser when scene becomes active | **unchecked** |

Those last two matter. Either one tears the page down when you switch scenes,
which forces a reconnect and shows as a visible flash on stream.

The source will look empty. That is correct — nothing is showing yet.

### 5. Add the control dock

**View → Docks → Custom Browser Docks…**

| Field | Value |
|---|---|
| Dock Name | `Bible Control` |
| URL | `http://127.0.0.1:4316/dock/` |

**Apply**, then close. Drag the panel where you want it — down the right-hand
side works well, or floating on a second monitor.

### 6. Test it

Type `John 3:16` in the dock, press **Enter**, check the preview, press
**SHOW**. It appears in your OBS preview. Press **HIDE**.

The header shows `1 display`. If it shows `0 display`, the Browser Source URL is
wrong or the source is not in the current scene.

### 7. Start the service automatically

So nobody has to remember on Sunday morning. Do this once.

**Windows** — one command, no administrator rights:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

That registers a per-user scheduled task which:

* starts the service when you log in, with **no console window**,
* **restarts it within a few seconds** if it ever stops unexpectedly,
* gives up after five rapid failures and writes to
  `%APPDATA%\ChurchBibleControl\logs\supervisor.log`, rather than spinning on a
  broken install.

To undo it:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1
```

Your Bibles, settings, history and sermon lists are untouched by either script.

> **Why not a Startup-folder shortcut?** It starts the service but cannot bring
> it back if it stops. Windows Task Scheduler's own "restart if the task fails"
> option turns out not to fire reliably for this — the task simply records the
> failure and returns to Ready. So `scripts\start-hidden.vbs` supervises the
> service itself: it waits on the process, restarts it on a non-zero exit, and
> exits cleanly on a deliberate shutdown.

**macOS** — `~/Library/LaunchAgents/org.church.biblecontrol.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>org.church.biblecontrol</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Applications/ChurchBibleControl/server/index.js</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
```

Then `launchctl load ~/Library/LaunchAgents/org.church.biblecontrol.plist`.

**Linux (systemd user service)** —
`~/.config/systemd/user/bible-control.service`:

```ini
[Unit]
Description=Church Bible Control

[Service]
ExecStart=/usr/bin/node /opt/church-bible-control/server/index.js
Restart=always

[Install]
WantedBy=default.target
```

Then `systemctl --user enable --now bible-control`.

---

## Route B — Native OBS plugin

Adds a native dock, OBS hotkeys, automatic scene detection, an **Add display
source** button, and starts the service for you.

Build it once following [BUILD-WINDOWS.md](BUILD-WINDOWS.md) or
[BUILD-MACOS-LINUX.md](BUILD-MACOS-LINUX.md), then:

1. Restart OBS. A **Bible Control** dock appears (**View → Docks** if not).
2. The service starts by itself. The dock's status line confirms the port.
3. Click **Add display source** — it creates the Browser Source in the current
   scene with the correct settings.
4. Click **Full controls…** for the complete interface; it copies the dock URL
   so you can paste it into **Custom Browser Docks**.
5. Bind hotkeys in **Settings → Hotkeys**, searching for `Bible Control`.

The native dock and the browser dock stay in sync — use whichever is in front.

---

## Adding more Bible translations

**Bible Library** tab in the dock.

* **Import Bible file…** for a file your church owns. Supported: `.json`,
  `.db` / `.sqlite` / `.SQLite3` (MyBible), `.bbl.mybible` (MySword), `.bblx`
  (e-Sword), Zefania `.xml`, OSIS `.xml`, USX `.usx`.
  You see a validation report — verse count, detected language, warnings —
  before anything is installed.
* **Add API version** for NIV / NKJV / ESV etc. where your church holds a
  licence and an API key.

Read [LICENSING.md](LICENSING.md) first.
For Akuapem Twi specifically: [AKUAPEM-TWI.md](AKUAPEM-TWI.md).

---

## Where your data lives

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\ChurchBibleControl` |
| macOS | `~/Library/Application Support/ChurchBibleControl` |
| Linux | `~/.local/share/church-bible-control` |

Contains `control.db` (settings, history, favourites, sermon lists, templates),
`bibles/` (installed translations), `media/` (logos and backgrounds),
`secrets.key`, and `logs/`.

**Back up that one folder** and you have backed up the whole configuration.

Override it with `BIBLE_CONTROL_HOME` for a portable install on a USB stick.

---

## Multi-screen output

**Settings → Outputs.** Three routes ship, each with its own template:

| Output | Default template | Browser Source URL |
|---|---|---|
| Livestream | follows the main template | `…/display/` |
| Projector | Full Screen | `…/display/?output=projector` |
| Confidence Monitor | Minimal + shows what is next | `…/display/?output=confidence` |

Enable the ones you need and add a Browser Source for each — a projector output
typically goes on an OBS **Projector (Source)** window sent to the hall's screen.

Leave them disabled and nothing changes: one preview, one SHOW button.

---

## Phone / tablet remote

Off by default; the service listens only on this computer.

To enable it, stop the service and restart with a token:

```bash
node server/index.js --lan --token choose-a-secret
```

Then open `http://<computer-ip>:4316/remote/` on the phone and enter the same
token. **Settings → Remote** in the dock shows the address.

Anyone with the token can put scripture on your stream, so treat it accordingly
and use a token you do not use anywhere else.

---

## Troubleshooting

**The dock says "Bible Control is not responding"**
The service is not running. Start it with `npm start` and check for errors.

**The header says `0 display`**
The Browser Source is missing, misspelled, in a different scene, or pointing at
the wrong port. Compare its URL with the one the service printed.

**Scripture flashes when I switch scenes**
*Shutdown source when not visible* or *Refresh browser when scene becomes
active* is still enabled on the Browser Source. Turn both off.

**"No Bible translation is installed"**
Run `npm run build-kjv`, or import a Bible from the Library tab.

**Twi text shows as boxes or question marks**
The font in the template has no Twi glyphs. Use a font that covers Latin
Extended-B — Noto Sans, Charis SIL, Gentium, Segoe UI, and Arial all do.
Set it in **Settings → Display → Edit style → Font family**.

**Twi text imported as `Ã«` or `?`**
The source file was not UTF-8. The import report warns about this. Re-export the
original as UTF-8 and import again.

**The port keeps changing**
Something else is using 4316. Pin one with `node server/index.js --port 4400`
and update your two OBS URLs.

**Where are the logs?**
In `logs/` inside the data folder above, and in the OBS log when the native
plugin is installed. Run with `--verbose` for more detail.
