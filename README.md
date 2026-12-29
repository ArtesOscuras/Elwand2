# Elwand2

> 🚧 **Under construction** — Elwand2 is under active development. The code and documentation will be filled in here as work progresses.

Local-first security workbench with a React interface, Python backend, and the Elwand engine (agent, inventory, browser, and recording traffic proxy).

## macOS (Apple Silicon)

### Install from the release

1. Download `Elwand2-<version>-macOS-arm64.dmg` and open it.
2. Drag **elwand2** into the **Applications** folder.
3. The build is **not signed or notarized** by Apple, so macOS will block it the first time:
   - **System Settings → Privacy & Security**, scroll down to the *elwand2* notice and click **Open Anyway**; or
   - in Terminal:
     ```bash
     xattr -dr com.apple.quarantine "/Applications/elwand2.app"
     ```
4. Open it. The interface opens in its own native macOS window (WKWebView) with elwand2's icon and name; closing that window stops the server and the app. A Chromium-based browser (Google Chrome, Chromium, Brave, Microsoft Edge, Vivaldi, or Opera) is still required for the agent's browser tools.
5. Data is stored in `~/.local/share/elwand` (the same path as Elwand 1). To use another path: `ELWAND_HOME=/path`. `ELWAND_BROWSER="/path/to/binary"` forces the UI to open in a specific browser instead of the native window.

The UI is served on `127.0.0.1:8010` when that port is free (a random free port is used otherwise), so UI preferences kept by the webview (text scale, theme, terminal/inspector state) survive restarts; `ELWAND_UI_PORT` overrides the port. UI preferences and the window size are also stored in `~/.local/share/elwand/ui_preferences.json`, so they survive even when the port changes. The same applies to the Linux build.

The build is **arm64** only (Apple Silicon). It requires macOS 14 or later.

### Build from source

Requirements: macOS with Command Line Tools (Xcode), Node.js 20+ and Python 3.11+ (Homebrew `python@3.13` recommended). The app icon is generated with Pillow + `iconutil` from `packaging/elwand2-logo.png` whenever the logo changes.

```bash
./packaging/build_macos.sh
```

The script creates `.venv-build`, installs the app and proxy dependencies, builds the frontend, freezes `mitmdump` and the server with PyInstaller, ad-hoc signs the `.app`, and generates:

```
dist-macos/elwand2.app
dist-macos/Elwand2-<version>-macOS-arm64.dmg
dist-macos/SHA256SUMS
```

To skip the frontend rebuild: `./packaging/build_macos.sh --skip-frontend`.

### Development

```bash
python3.13 -m venv .venv
.venv/bin/pip install -r requirements.txt
./proxy/setup.sh            # creates .venv-proxy with mitmproxy (Python >= 3.12)

npm ci
npm run dev                 # Vite at http://localhost:5199 (proxy /api -> :8010)
npm run api                 # API at 127.0.0.1:8010 (uses .venv automatically)
```

`server/run_server.sh` detects the interpreter in this order: `ELWAND_PYTHON`, the repo's `.venv`/`.venv-build`, Elwand's pipx venv (Linux or macOS), and `python3.13/3.12/3.11` from `PATH`. `proxy/setup.sh` requires Python >= 3.12 (mitmproxy 12) and skips the system `python3` 3.9 on macOS.

## Linux

```bash
./proxy/setup.sh
npm ci && npm run build
python3.12 -m venv .venv-build   # see packaging/build_deb.sh for .deb packaging
```

Debian packaging (PyInstaller onedir + `dpkg-deb`) lives in `packaging/build_deb.sh`; `packaging/build_macos.sh` and `packaging/elwand2_macos.spec` are the macOS equivalent. The Linux icon set (`packaging/icons/hicolor/`) is generated with Pillow from `packaging/elwand2-logo.png` whenever the logo changes.

## Layout

- `server/` — local HTTP/SSE server (`session_server.py`), agent/console/tool services, and the launcher (`elwand2_main.py`).
- `src/` — React + Vite frontend.
- `proxy/` — mitmproxy addon that records traffic and the freezeable entry point for `mitmdump`.
- `vendor/elwand/` — Elwand engine (snapshot; see `vendor/elwand/VENDOR.md`).
- `packaging/` — Linux/macOS packaging, icons, and `.desktop`.

> Elwand is intended exclusively for authorized security testing.
