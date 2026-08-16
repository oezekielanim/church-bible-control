# Building the native plugin on macOS and Linux

Both platforms are supported. As on Windows, this is optional — Route A in
[INSTALL.md](INSTALL.md) works on every platform with no compiler.

---

## macOS

### Prerequisites

```bash
xcode-select --install
brew install cmake ninja node
```

OBS Studio 29+ from [obsproject.com](https://obsproject.com) or
`brew install --cask obs`.

### Dependencies

```bash
mkdir -p ~/dev/obs-build && cd ~/dev/obs-build

ARCH=$(uname -m)   # arm64 on Apple Silicon, x86_64 on Intel
curl -L -o deps.tar.xz \
  "https://github.com/obsproject/obs-deps/releases/download/2023-11-03/macos-deps-2023-11-03-${ARCH}.tar.xz"
mkdir -p deps && tar -xf deps.tar.xz -C deps

curl -L -o qt6.tar.xz \
  "https://github.com/obsproject/obs-deps/releases/download/2023-11-03/macos-deps-qt6-2023-11-03-${ARCH}.tar.xz"
mkdir -p qt6 && tar -xf qt6.tar.xz -C qt6

git clone --recursive --branch 30.1.2 https://github.com/obsproject/obs-studio.git
cd obs-studio
cmake --preset macos -DCMAKE_PREFIX_PATH="$HOME/dev/obs-build/deps;$HOME/dev/obs-build/qt6"
cmake --build build_macos --config RelWithDebInfo --target obs-frontend-api libobs
```

### Build

```bash
cd "/path/to/Bible control/native"

cmake -S . -B build -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_PREFIX_PATH="$HOME/dev/obs-build/deps;$HOME/dev/obs-build/qt6;$HOME/dev/obs-build/obs-studio/build_macos"

cmake --build build
```

### Install

```bash
PLUGIN=~/Library/Application\ Support/obs-studio/plugins/church-bible-control
mkdir -p "$PLUGIN/bin" "$PLUGIN/data/locale" "$PLUGIN/data/service"

cp build/church-bible-control.so "$PLUGIN/bin/"        # or .plugin bundle
cp -R ../native/data/locale/*    "$PLUGIN/data/locale/"

cd ..
cp -R server web bibles package.json "$PLUGIN/data/service/"
```

On Apple Silicon, an unsigned plugin is quarantined. Clear it:

```bash
xattr -dr com.apple.quarantine "$PLUGIN"
```

Restart OBS.

**Note on Node.** OBS launched from Finder does not inherit a shell `PATH`, so a
Node installed via nvm may be invisible. The plugin also checks
`/opt/homebrew/bin/node`, `/usr/local/bin/node` and `/usr/bin/node`. If yours is
elsewhere, symlink it:

```bash
sudo ln -s "$(which node)" /usr/local/bin/node
```

---

## Linux

### Prerequisites

Debian / Ubuntu:

```bash
sudo apt install build-essential cmake ninja-build git \
                 qt6-base-dev libobs-dev nodejs
```

Fedora:

```bash
sudo dnf install gcc-c++ cmake ninja-build git \
                 qt6-qtbase-devel obs-studio-devel nodejs
```

Arch:

```bash
sudo pacman -S base-devel cmake ninja git qt6-base obs-studio nodejs
```

Check Node is new enough — `node --version` must be 22.5 or higher. Distribution
packages are often older; if so use [nodesource](https://github.com/nodesource/distributions)
or `nvm`.

If your distribution has no `libobs-dev`, build OBS from source as in the macOS
section and point `CMAKE_PREFIX_PATH` at the build tree.

### Build and install

```bash
cd "/path/to/Bible control/native"
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build build

PLUGIN=~/.config/obs-studio/plugins/church-bible-control
mkdir -p "$PLUGIN/bin/64bit" "$PLUGIN/data/locale" "$PLUGIN/data/service"

cp build/church-bible-control.so "$PLUGIN/bin/64bit/"
cp -r ../native/data/locale/*    "$PLUGIN/data/locale/"

cd ..
cp -r server web bibles package.json "$PLUGIN/data/service/"
```

For a system-wide install use `/usr/lib/obs-plugins` and
`/usr/share/obs/obs-plugins/church-bible-control` instead.

Restart OBS.

### Wayland

The dock is an ordinary Qt widget and works under both X11 and Wayland. If OBS
runs under XWayland while your session is Wayland, nothing changes for the
plugin.

### Flatpak OBS

A Flatpak OBS cannot load a plugin built against the host, and cannot spawn a
host `node`. Use **Route A** instead: run the service on the host and add the
dock and display as browser URLs. Everything except OBS-level hotkeys works
identically.

---

## Verifying on either platform

1. OBS log (`~/.config/obs-studio/logs`, or **Help → Log Files** on macOS)
   contains `[bible-control] service ready on port 4316`.
2. The **Bible Control** dock is listed under **View → Docks**.
3. `curl localhost:4316/api/health` returns `{"ok":true,…}`.
4. **Settings → Hotkeys** lists eight `Bible Control` actions.

---

## Common problems

**Module fails to load, no error.** Qt version mismatch. Build against the same
Qt6 OBS itself uses — on Linux that means your distribution's `qt6-base`, not a
separately downloaded Qt.

**`obs-frontend-api` not found.** Install the OBS development package, or add
your OBS build tree to `CMAKE_PREFIX_PATH`.

**Dock appears, service does not start.** Check the OBS log for
`[bible-control]`. Almost always Node is missing or too old.

**Permission denied writing to the plugin directory.** Use the per-user paths
above rather than the system ones; they need no `sudo`.
