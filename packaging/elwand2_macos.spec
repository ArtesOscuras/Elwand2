# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the elwand2 macOS app bundle.

Build from the repository root (see packaging/build_macos.sh):

    pyinstaller --noconfirm --clean \
        --distpath dist-macos --workpath build/macos/app-work \
        packaging/elwand2_macos.spec

Expected inputs (prepared by the build script):
    dist/                               frontend production build (npm run build)
    build/macos/mitmdump/mitmdump       frozen mitmdump (proxy/mitmdump_entry.py)
    packaging/elwand2.icns              app icon (built from packaging/elwand2-logo.png)

Output: dist-macos/elwand2.app
"""

import os
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).resolve().parent
APP_NAME = "elwand2"
APP_VERSION = os.environ.get("ELWAND_VERSION", "0.1.6")

ENGINE = ROOT / "vendor" / "elwand"
ENGINE_SRC = ENGINE / "src"
if not ENGINE_SRC.is_dir():
    raise SystemExit(f"Vendored engine not found: {ENGINE_SRC}")

if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

MITMDUMP = ROOT / "build" / "macos" / "mitmdump" / "mitmdump"
if not MITMDUMP.is_file():
    raise SystemExit(f"Frozen mitmdump not found: {MITMDUMP}")

ICON = ROOT / "packaging" / "elwand2.icns"

datas = [
    # Production frontend served by session_server (ROOT/dist).
    (str(ROOT / "dist"), "dist"),
    # The engine is imported from this tree at runtime (elwand_source.SOURCE),
    # so its package data (fonts, icons, skills, lst, rules, data) stays next
    # to the .py files.
    (str(ENGINE), "vendor/elwand"),
    # Traffic proxy addon loaded by the frozen mitmdump.
    (str(ROOT / "proxy" / "recorder_addon.py"), "proxy"),
    (str(MITMDUMP), "bin"),
]

hiddenimports = collect_submodules("src")

a = Analysis(
    [str(ROOT / "server" / "elwand2_main.py")],
    pathex=[str(ROOT / "server"), str(ENGINE)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name=APP_NAME,
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ICON) if ICON.is_file() else None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name=APP_NAME,
)

app = BUNDLE(
    coll,
    name=f"{APP_NAME}.app",
    icon=str(ICON) if ICON.is_file() else None,
    bundle_identifier="com.artesoscuras.elwand2",
    version=APP_VERSION,
    info_plist={
        "CFBundleName": APP_NAME,
        "CFBundleDisplayName": "elwand2",
        "CFBundleShortVersionString": APP_VERSION,
        "CFBundleVersion": APP_VERSION,
        "LSMinimumSystemVersion": "14.0",
        "NSHighResolutionCapable": True,
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        "NSPrincipalClass": "NSApplication",
        "LSApplicationCategoryType": "public.app-category.developer-tools",
    },
)
