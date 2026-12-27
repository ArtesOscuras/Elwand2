# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the Elwand 2 Linux bundle.

Build from the repository root (see packaging/build_linux.sh):

    pyinstaller --noconfirm --clean \
        --distpath dist-linux --workpath build/linux/app-work \
        packaging/elwand2_linux.spec

Expected inputs:
    dist/                               frontend production build (npm run build)
    build/linux/mitmdump/mitmdump       frozen mitmdump (proxy/mitmdump_entry.py)

Output: dist-linux/elwand2/ (``elwand2`` binary + ``_internal/``), which
packaging/build_deb.sh turns into the .deb.
"""

import os
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).resolve().parent
APP_VERSION = os.environ.get("ELWAND_VERSION", "0.1.4")

ENGINE = ROOT / "vendor" / "elwand"
ENGINE_SRC = ENGINE / "src"
if not ENGINE_SRC.is_dir():
    raise SystemExit(f"Vendored engine not found: {ENGINE_SRC}")

if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

MITMDUMP = ROOT / "build" / "linux" / "mitmdump" / "mitmdump"
if not MITMDUMP.is_file():
    raise SystemExit(f"Frozen mitmdump not found: {MITMDUMP}")

datas = [
    (str(ROOT / "dist"), "dist"),
    (str(ENGINE), "vendor/elwand"),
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
    name="elwand2",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="elwand2",
)
