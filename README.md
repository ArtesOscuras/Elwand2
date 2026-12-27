# Elwand 2.0

> 🚧 **En construcción / Under construction** — Elwand 2.0 está en desarrollo activo. El código y la documentación se irán completando aquí.

Workbench de seguridad local-first con interfaz React, backend Python y el motor Elwand (agente, inventario, navegador y proxy de tráfico con grabación).

## macOS (Apple Silicon)

### Instalar desde el release

1. Descarga `Elwand2-<versión>-macOS-arm64.dmg` y ábrelo.
2. Arrastra **Elwand 2** a la carpeta **Aplicaciones**.
3. La build **no está firmada ni notarizada** por Apple, así que la primera vez macOS la bloqueará:
   - **Ajustes del Sistema → Privacidad y seguridad**, baja hasta el aviso de *Elwand 2* y pulsa **Abrir igualmente**; o
   - en Terminal:
     ```bash
     xattr -dr com.apple.quarantine "/Applications/Elwand 2.app"
     ```
4. Ábrela. Necesita un navegador basado en Chromium instalado (Google Chrome, Chromium, Brave, Microsoft Edge, Vivaldi u Opera). El lanzador lo detecta en `/Applications` y abre la interfaz en una ventana dedicada; al cerrar esa ventana se detiene el servidor y la app.
5. Los datos se guardan en `~/.local/share/elwand` (la misma ruta que Elwand 1). Para usar otra ruta: `ELWAND_HOME=/ruta`. Con `ELWAND_BROWSER="/ruta/al/binario"` se fuerza un navegador concreto.

La build es solo para **arm64** (Apple Silicon). Requiere macOS 14 o superior.

### Compilar desde el código

Requisitos: macOS con Command Line Tools (Xcode), Node.js 20+, Python 3.11+ (Homebrew `python@3.13` recomendado) y, opcionalmente, `rsvg-convert` + `iconutil` para regenerar el icono.

```bash
./packaging/build_macos.sh
```

El script crea `.venv-build`, instala las dependencias de la app y del proxy, compila el frontend, congela `mitmdump` y el servidor con PyInstaller, firma ad-hoc el `.app`, y genera:

```
dist-macos/Elwand 2.app
dist-macos/Elwand2-<versión>-macOS-arm64.dmg
dist-macos/SHA256SUMS
```

Para saltar el rebuild del frontend: `./packaging/build_macos.sh --skip-frontend`.

### Desarrollo

```bash
python3.13 -m venv .venv
.venv/bin/pip install -r requirements.txt
./proxy/setup.sh            # crea .venv-proxy con mitmproxy (Python >= 3.12)

npm ci
npm run dev                 # Vite en http://localhost:5199 (proxy /api -> :8010)
npm run api                 # API en 127.0.0.1:8010 (usa .venv automáticamente)
```

`server/run_server.sh` detecta el intérprete en este orden: `ELWAND_PYTHON`, `.venv`/`.venv-build` del repo, el venv de pipx de Elwand (Linux u macOS) y `python3.13/3.12/3.11` del `PATH`. `proxy/setup.sh` exige Python >= 3.12 (mitmproxy 12) y salta el `python3` 3.9 del sistema en macOS.

## Linux

```bash
./proxy/setup.sh
npm ci && npm run build
python3.12 -m venv .venv-build   # ver packaging/build_deb.sh para el empaquetado .deb
```

El empaquetado Debian (PyInstaller onedir + `dpkg-deb`) vive en `packaging/build_deb.sh`; `packaging/build_macos.sh` y `packaging/elwand2_macos.spec` son el equivalente para macOS.

## Estructura

- `server/` — servidor HTTP/SSE local (`session_server.py`), servicios de agente/consola/herramientas y el lanzador (`elwand2_main.py`).
- `src/` — frontend React + Vite.
- `proxy/` — addon de mitmproxy que registra el tráfico y entrada congelable de `mitmdump`.
- `vendor/elwand/` — motor Elwand 1 (snapshot; ver `vendor/elwand/VENDOR.md`).
- `packaging/` — empaquetado Linux/macOS, iconos y `.desktop`.

> Elwand está pensado exclusivamente para pruebas de seguridad autorizadas.
