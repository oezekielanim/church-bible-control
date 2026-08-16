# Building the native plugin on Windows

**You do not need this to use Bible Control.** Route A in
[INSTALL.md](INSTALL.md) gives you everything except OBS-level hotkeys, in five
minutes and with no compiler.

Build the native plugin if you want:

* a native Qt dock inside OBS,
* **OBS hotkeys** that work when OBS is in the background, or from a Stream Deck,
* the service started and stopped automatically with OBS,
* automatic scene/source detection,
* the **Add display source** button.

---

## Prerequisites

| | |
|---|---|
| Visual Studio 2022 | with **Desktop development with C++** |
| CMake 3.22+ | [cmake.org](https://cmake.org/download/) — tick *Add to PATH* |
| Git | [git-scm.com](https://git-scm.com) |
| Node.js 22.5+ | [nodejs.org](https://nodejs.org) — needed at runtime too |
| OBS Studio 29+ | Installed normally |

Check:

```powershell
cmake --version
node --version
git --version
```

---

## 1. Get the OBS dependencies

The plugin needs libobs, obs-frontend-api and Qt6. The easiest source is the
prebuilt bundle the OBS project publishes.

```powershell
cd C:\dev
mkdir obs-build; cd obs-build

# Prebuilt dependencies (libobs, deps)
curl -L -o deps.zip https://github.com/obsproject/obs-deps/releases/download/2023-11-03/windows-deps-2023-11-03-x64.zip
Expand-Archive deps.zip -DestinationPath .\deps

# Prebuilt Qt6
curl -L -o qt6.zip https://github.com/obsproject/obs-deps/releases/download/2023-11-03/windows-deps-qt6-2023-11-03-x64.zip
Expand-Archive qt6.zip -DestinationPath .\qt6

# OBS source, for the headers and CMake package files
git clone --recursive --branch 30.1.2 https://github.com/obsproject/obs-studio.git
```

> Pin the dependency release that matches your OBS version. Mixing a 30.x plugin
> with a 29.x OBS will load but can crash. Check the OBS release notes.

Build libobs so the CMake package files exist:

```powershell
cd obs-studio
cmake --preset windows-x64 `
      -DCMAKE_PREFIX_PATH="C:/dev/obs-build/deps;C:/dev/obs-build/qt6" `
      -DENABLE_BROWSER=OFF -DENABLE_PLUGINS=OFF -DENABLE_UI=ON
cmake --build --preset windows-x64 --config RelWithDebInfo --target obs-frontend-api libobs
```

---

## 2. Configure and build the plugin

```powershell
cd "C:\path\to\Bible control\native"

cmake -S . -B build -G "Visual Studio 17 2022" -A x64 `
      -DCMAKE_PREFIX_PATH="C:/dev/obs-build/deps;C:/dev/obs-build/qt6;C:/dev/obs-build/obs-studio/build_x64" `
      -Dlibobs_DIR="C:/dev/obs-build/obs-studio/build_x64/libobs" `
      -Dobs-frontend-api_DIR="C:/dev/obs-build/obs-studio/build_x64/UI/obs-frontend-api"

cmake --build build --config RelWithDebInfo
```

Output: `build\RelWithDebInfo\church-bible-control.dll`.

---

## 3. Install it

OBS loads 64-bit plugins from
`C:\Program Files\obs-studio\obs-plugins\64bit`, with data in
`C:\Program Files\obs-studio\data\obs-plugins\church-bible-control`.

Run this from an **Administrator** PowerShell, from the repository root:

```powershell
$obs    = "C:\Program Files\obs-studio"
$plugin = "$obs\obs-plugins\64bit"
$data   = "$obs\data\obs-plugins\church-bible-control"

New-Item -ItemType Directory -Force -Path $data, "$data\service" | Out-Null

Copy-Item .\native\build\RelWithDebInfo\church-bible-control.dll $plugin -Force
Copy-Item .\native\data\locale $data -Recurse -Force

# The service and web UI ship inside the plugin's data directory.
Copy-Item .\server  "$data\service\" -Recurse -Force
Copy-Item .\web     "$data\service\" -Recurse -Force
Copy-Item .\bibles  "$data\service\" -Recurse -Force
Copy-Item .\package.json "$data\service\" -Force
```

Fetch the KJV first if you have not already (`npm run build-kjv`) so
`bibles\kjv.json` is copied with it.

Restart OBS. A **Bible Control** dock appears; if not, **View → Docks → Bible
Control**.

---

## 4. Verify

1. The dock's status line reads *Bible Control service running on port 4316*.
2. **Help → Log Files → View Current Log** contains `[bible-control]` lines.
3. Click **Add display source** — a `Church Bible Display` browser source is
   added to the current scene.
4. Type `John 3:16`, press Enter, press **SHOW**.
5. **Settings → Hotkeys**, search `Bible Control` — eight actions are bindable.

---

## Troubleshooting

**The dock never appears.** OBS logs why it skipped a module. Look for
`church-bible-control` in the current log. The usual cause is a Qt version
mismatch between the plugin and OBS.

**"Node.js was not found".** Install Node.js and restart OBS. OBS inherits the
`PATH` from when it launched, so a Node installed while OBS was open is not
visible until you restart it.

**"The Bible Control service files are missing".** The `service` folder did not
land in the plugin's data directory. Re-run the copy step and confirm
`...\data\obs-plugins\church-bible-control\service\server\index.js` exists.

**The service starts but the dock stays empty.** Something else holds port 4316.
The service moves up a port automatically and the dock follows; check the status
line for the actual number.

**`LNK2019` unresolved externals for `obs_frontend_*`.** `obs-frontend-api` was
not found. Confirm `-Dobs-frontend-api_DIR` points at the directory containing
`obs-frontend-apiConfig.cmake` in your OBS build tree.

**Qt headers not found.** Add the Qt6 directory to `CMAKE_PREFIX_PATH`, and make
sure it is the OBS-provided Qt6 build rather than a system-wide Qt.

---

## Packaging for other machines

Once built, other church machines need only the files, not a compiler. Zip:

```
church-bible-control.dll               -> obs-plugins\64bit\
data\locale\                           -> data\obs-plugins\church-bible-control\
service\ (server, web, bibles, package.json)
                                       -> data\obs-plugins\church-bible-control\
```

They still need Node.js 22.5+ installed. To build a proper installer, the
obs-plugintemplate CI workflow produces a signed NSIS package.
