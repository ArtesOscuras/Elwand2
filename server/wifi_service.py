"""Live WiFi state adapter for the React UI.

Ports the polling behaviour of the Tk ``WifiView`` / ``WifiDetailView``:

* exposes the wireless interfaces and their monitor-mode state;
* returns the live ``wifi_monitor`` networks/probes while monitor capture is
  running, otherwise falls back to a background system scan (``nmcli`` on
  Linux, CoreWLAN/RT2800 on macOS) with the same 10 second cadence;
* locks/unlocks the monitor channel used by the detail view;
* keeps the manager defaults available to the operator dialog.

WiFi networks and probes live in the vendored engine's in-memory monitor
state, just like in the original Elwand; handshakes captured by the monitor are
written to the active session via the shared ``elwand_paths`` session path.
"""

from __future__ import annotations

import threading
import time


class WifiService:
    FALLBACK_INTERVAL = 10.0

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._fallback_networks: list[dict] = []
        self._fallback_last = 0.0
        self._fallback_scanning = False
        self._fallback_iface: str | None = None
        self._fallback_error = ""

    @staticmethod
    def _monitor():
        from src.tools.scanner import wifi_monitor

        return wifi_monitor

    def _normalize(self, nets) -> list[dict]:
        monitor = self._monitor()
        now = time.time()
        result: list[dict] = []
        for raw in nets or []:
            if not isinstance(raw, dict):
                continue
            item = dict(raw)
            ssid = str(raw.get("ssid") or "(hidden)")
            bssid = str(raw.get("bssid") or "")
            try:
                signal = int(raw.get("signal") or 0)
            except (TypeError, ValueError):
                signal = 0
            try:
                channel = int(raw.get("chan") or raw.get("channel") or 0)
            except (TypeError, ValueError):
                channel = 0
            devices = raw.get("devices")
            if isinstance(devices, (list, tuple, set)):
                device_list = [str(d) for d in devices if d]
            else:
                device = str(raw.get("device") or "")
                device_list = [device] if device else []
            freq = str(raw.get("freq") or "")
            if not freq and channel:
                try:
                    freq = str(monitor.channel_to_freq(channel))
                except Exception:
                    freq = ""
            last_seen = raw.get("last_seen")
            try:
                last_seen_value = float(last_seen) if last_seen else now
            except (TypeError, ValueError):
                last_seen_value = now
            item.update(
                {
                    "ssid": ssid,
                    "bssid": bssid,
                    "signal": signal,
                    "signal_dbm": raw.get("signal_dbm"),
                    "security": str(raw.get("security") or "OPEN"),
                    "chan": channel,
                    "freq": freq,
                    "devices": sorted(set(device_list)),
                    "device": ", ".join(sorted(set(device_list))),
                    "stale": bool(raw.get("stale", False)),
                    "last_seen": last_seen_value,
                }
            )
            if "pmf" not in item:
                item["pmf"] = None
            result.append(item)
        return result

    def _schedule_fallback(self, iface: str | None) -> None:
        monitor = self._monitor()
        with self._lock:
            desired = iface or None
            if desired != self._fallback_iface:
                self._fallback_iface = desired
                self._fallback_last = 0.0
            if self._fallback_scanning:
                return
            now = time.time()
            if (
                self._fallback_last
                and now - self._fallback_last < self.FALLBACK_INTERVAL
            ):
                return
            self._fallback_scanning = True
            scan_iface = desired

        def run() -> None:
            nets: list[dict] = []
            error = ""
            try:
                # Linux scans all interfaces through NetworkManager; macOS
                # CoreWLAN accepts a specific interface (RT2800 ignores it).
                arg = scan_iface if monitor.is_macos() else None
                nets = self._normalize(monitor.scan_networks_fallback(arg))
            except Exception as exc:  # noqa: BLE001 - fall back to empty list
                error = str(exc)
            with self._lock:
                self._fallback_networks = nets
                self._fallback_error = error
                self._fallback_last = time.time()
                self._fallback_scanning = False
                if self._fallback_iface != scan_iface:
                    # A different interface was requested while scanning.
                    self._fallback_last = 0.0

        threading.Thread(
            target=run,
            name="wifi-fallback-scan",
            daemon=True,
        ).start()

    @staticmethod
    def _safe(call, default=False):
        try:
            return call()
        except Exception:
            return default

    def snapshot(self, iface: str | None = None) -> dict:
        monitor = self._monitor()
        running = bool(self._safe(monitor.is_running, False))
        monitor_nets = self._normalize(self._safe(monitor.get_networks, []))
        probes = self._safe(monitor.get_probes, [])

        scanning = False
        scan_error = ""
        if running:
            networks = monitor_nets
        else:
            self._schedule_fallback(iface)
            with self._lock:
                networks = [dict(item) for item in self._fallback_networks]
                scanning = self._fallback_scanning
                scan_error = self._fallback_error

        stats = self._safe(monitor.get_stats, {})
        if not isinstance(stats, dict):
            stats = {}

        svc = monitor.get_service()
        names: list[str] = []
        try:
            names.extend(monitor.wifi_interfaces())
        except Exception:
            pass
        try:
            names.extend(svc.ifaces)
        except Exception:
            pass
        try:
            names.extend(monitor.enabled_ifaces())
        except Exception:
            pass
        names = list(dict.fromkeys(name for name in names if name))

        states: dict[str, str] = {}
        try:
            states = {name: state for name, state in monitor.wifi_interfaces_state()}
        except Exception:
            states = {}

        active = set(self._safe(svc.ifaces, []))
        interfaces = []
        for name in names:
            interfaces.append(
                {
                    "name": name,
                    "usb": bool(self._safe(lambda n=name: monitor.is_usb_iface(n), False)),
                    "enabled": bool(
                        self._safe(lambda n=name: monitor.is_iface_enabled(n), False)
                    ),
                    "active": name in active,
                    "available": bool(
                        self._safe(lambda n=name: monitor.capture_supported(n), False)
                    ),
                    "injection": bool(
                        self._safe(lambda n=name: monitor.injection_supported(n), False)
                    ),
                    "state": str(states.get(name) or ""),
                }
            )

        try:
            deauth_defaults = dict(monitor.DEAUTH_DEFAULTS)
        except Exception:
            deauth_defaults = {
                "count": 64,
                "reason": 7,
                "interval": 0.005,
                "rate": 2,
            }
        csa_defaults: dict = {}
        try:
            from src.tools.scanner import csa_attack

            csa_defaults = dict(csa_attack.DEFAULTS)
        except Exception:
            csa_defaults = {}

        locked = None
        if self._safe(monitor.is_locked, False):
            locked = self._safe(monitor.locked_channel, None)

        return {
            "platform": {
                "linux": bool(self._safe(monitor.is_linux, False)),
                "macos": bool(self._safe(monitor.is_macos, False)),
                "monitor_supported": bool(
                    self._safe(monitor.monitor_supported, False)
                ),
                "capture_supported": bool(
                    self._safe(monitor.capture_supported, False)
                ),
                "injection_supported": bool(
                    self._safe(monitor.injection_supported, False)
                ),
            },
            "monitor_running": running,
            "monitor_ifaces": list(self._safe(monitor.monitor_ifaces, [])),
            "monitor_iface_label": str(getattr(svc, "iface", "") or ""),
            "locked_channel": locked,
            "last_error": str(self._safe(monitor.last_error, "") or ""),
            "scanning": scanning,
            "scan_error": scan_error,
            "interfaces": interfaces,
            "networks": networks,
            "monitor_networks": monitor_nets,
            "probes": probes if isinstance(probes, list) else [],
            "stats": stats,
            "defaults": {
                "deauth": deauth_defaults,
                "csa": csa_defaults,
            },
            "server_time": time.time(),
        }

    def reset(self) -> None:
        """Forget fallback scan results after ``delete wifi``."""
        with self._lock:
            self._fallback_networks = []
            self._fallback_last = 0.0
            self._fallback_error = ""

    def lock_channel(self, channel) -> dict:
        monitor = self._monitor()
        if channel is None or channel == "":
            monitor.unlock_channel()
        else:
            try:
                value = int(channel)
            except (TypeError, ValueError) as exc:
                raise ValueError("Invalid WiFi channel.") from exc
            if value < 1 or value > 196:
                raise ValueError("WiFi channel must be between 1 and 196.")
            monitor.lock_channel(value)
        return self.snapshot()


service = WifiService()
