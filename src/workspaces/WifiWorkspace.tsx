import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Unlock, Wifi } from 'lucide-react';
import {
  loadWifiSnapshot,
  lockWifiChannel,
  type WifiNetwork,
  type WifiSnapshot,
} from '../api/wifi';
import { toggleService } from '../api/services';
import { WifiDetailView } from '../components/wifi/WifiDetailView';
import { WifiOperatorDialog } from '../components/wifi/WifiOperatorDialog';

function signalClass(signal: number): string {
  if (signal >= 70) return 'is-strong';
  if (signal >= 40) return 'is-medium';
  return 'is-weak';
}

function statsLine(snapshot: WifiSnapshot): string {
  if (snapshot.monitor_running) {
    const stats = snapshot.stats;
    return `${stats.networks ?? 0} networks  |  ${stats.probes ?? 0} clients  |  ${
      stats.handshakes ?? 0
    } handshakes  (beacons ${stats.beacons_seen ?? 0}, data ${
      stats.data_seen ?? 0
    })`;
  }
  return `Scan-only mode  |  ${snapshot.networks.length} networks`;
}

function emptyMessage(snapshot: WifiSnapshot): string {
  if (!snapshot.platform.monitor_supported) {
    return 'Scanning WiFi networks (scan-only: passive probes unavailable)...';
  }
  if (!snapshot.monitor_running) {
    return 'WiFi monitor off (no client probes). Scanning via system...';
  }
  return 'Scanning for WiFi networks...';
}

export function WifiWorkspace({
  sessionId,
  live,
  onRefresh,
}: {
  sessionId: string;
  live: boolean;
  onRefresh: () => void;
}) {
  const [snapshot, setSnapshot] = useState<WifiSnapshot | null>(null);
  const [selectedIface, setSelectedIface] = useState<string | null>(null);
  const [selectedNetwork, setSelectedNetwork] = useState<WifiNetwork | null>(
    null,
  );
  const [operatorOpen, setOperatorOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [monitorBusy, setMonitorBusy] = useState<string | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const previousHandshakes = useRef<number | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const refresh = useCallback(async () => {
    try {
      const next = await loadWifiSnapshot(selectedIface);
      setSnapshot(next);
      setSelectedNetwork((current) => {
        if (!current) return current;
        return (
          next.networks.find((item) => item.bssid === current.bssid) ??
          next.monitor_networks.find((item) => item.bssid === current.bssid) ??
          current
        );
      });
      setError(null);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setLoading(false);
    }
  }, [selectedIface]);

  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (!cancelled) void refresh();
    };
    tick();
    const timer = window.setInterval(tick, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!snapshot) return;
    const count = Number(snapshot.stats?.handshakes ?? 0);
    if (
      previousHandshakes.current !== null &&
      count > previousHandshakes.current
    ) {
      onRefreshRef.current();
    }
    previousHandshakes.current = count;
  }, [snapshot]);

  const toggleMonitor = async (iface: string, enabled: boolean) => {
    if (monitorBusy) return;
    setMonitorBusy(iface);
    setError(null);
    try {
      await toggleService(`wifi:${iface}`, !enabled);
      await refresh();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
      await refresh();
    } finally {
      setMonitorBusy(null);
    }
  };

  const changeChannel = async (channel: number | null) => {
    if (lockBusy) return;
    setLockBusy(true);
    setError(null);
    try {
      const next = await lockWifiChannel(channel);
      setSnapshot(next);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setLockBusy(false);
    }
  };

  const networks = snapshot
    ? selectedIface
      ? snapshot.networks.filter(
          (item) =>
            item.devices?.includes(selectedIface) ||
            item.device === selectedIface,
        )
      : snapshot.networks
    : [];
  const selectedIfaceInfo = selectedIface
    ? snapshot?.interfaces.find((item) => item.name === selectedIface) ?? null
    : null;
  const lockedChannel =
    snapshot && snapshot.platform.monitor_supported
      ? snapshot.locked_channel
      : null;
  const monitorError = snapshot?.last_error ?? '';

  return (
    <div className="wifi-workspace tools-workspace">
      {selectedNetwork && snapshot ? (
        <WifiDetailView
          network={selectedNetwork}
          snapshot={snapshot}
          busy={lockBusy}
          onBack={() => setSelectedNetwork(null)}
          onLockChannel={(channel) => void changeChannel(channel)}
          onOpenOperator={() => setOperatorOpen(true)}
        />
      ) : (
        <>
          <header className="wifi-head">
            <div>
              <div className="eyebrow">ELWAND / WIRELESS</div>
              <h1 className="wifi-title">Wifi</h1>
              <p className="wifi-subtitle">
                Nearby access points, client probes and monitor-mode capture.
                Enable monitor mode on an interface to collect probes and
                handshakes.
              </p>
            </div>
            <div className="wifi-head__actions">
              <button
                type="button"
                className="icon-btn"
                title="Refresh"
                aria-label="Refresh WiFi networks"
                onClick={() => void refresh()}
              >
                <RefreshCw size={13} />
              </button>
              <span className="chip chip--ghost">
                {networks.length} network{networks.length === 1 ? '' : 's'}
              </span>
            </div>
          </header>

          {error ? <div className="services-error">{error}</div> : null}

          <section className="wifi-controls">
            <div className="wifi-ifaces" role="group" aria-label="WiFi interfaces">
              <span className="wifi-controls__label">Interfaces:</span>
              <button
                type="button"
                className={`wifi-iface ${selectedIface === null ? 'is-active' : ''}`}
                onClick={() => setSelectedIface(null)}
              >
                All
              </button>
              {(snapshot?.interfaces ?? []).map((item) => (
                <button
                  type="button"
                  key={item.name}
                  className={`wifi-iface ${
                    selectedIface === item.name ? 'is-active' : ''
                  }`}
                  onClick={() =>
                    setSelectedIface((current) =>
                      current === item.name ? null : item.name,
                    )
                  }
                >
                  {item.name}
                </button>
              ))}
            </div>

            {selectedIface && selectedIfaceInfo ? (
              <div className="wifi-monitor">
                <span className="wifi-controls__label">
                  {selectedIface} Monitor mode:
                </span>
                <button
                  type="button"
                  className={`wifi-monitor__toggle ${
                    selectedIfaceInfo.enabled ? 'is-on' : ''
                  }`}
                  disabled={
                    monitorBusy === selectedIface ||
                    (!selectedIfaceInfo.enabled && !selectedIfaceInfo.available)
                  }
                  onClick={() =>
                    void toggleMonitor(
                      selectedIface,
                      selectedIfaceInfo.enabled,
                    )
                  }
                >
                  {monitorBusy === selectedIface
                    ? '…'
                    : selectedIfaceInfo.enabled
                      ? 'ON'
                      : 'OFF'}
                </button>
              </div>
            ) : null}

            <div className="wifi-stats">
              {snapshot ? statsLine(snapshot) : 'Loading WiFi state...'}
              {snapshot?.scanning && !snapshot.monitor_running ? (
                <span className="wifi-stats__scanning"> · scanning…</span>
              ) : null}
            </div>

            {lockedChannel !== null && lockedChannel !== undefined ? (
              <button
                type="button"
                className="wifi-unlock"
                disabled={lockBusy}
                onClick={() => void changeChannel(null)}
              >
                <Unlock size={12} /> Unlock channel {lockedChannel}
              </button>
            ) : null}
          </section>

          {monitorError ? (
            <div className="services-error">{monitorError}</div>
          ) : null}
          {snapshot?.scan_error && !snapshot.monitor_running ? (
            <div className="services-error">{snapshot.scan_error}</div>
          ) : null}

          {!snapshot || loading ? (
            <div className="wifi-empty">
              <Wifi size={26} strokeWidth={1.4} />
              <span>Loading WiFi state...</span>
            </div>
          ) : networks.length === 0 ? (
            <div className="wifi-empty">
              <Wifi size={26} strokeWidth={1.4} />
              <span>{emptyMessage(snapshot)}</span>
            </div>
          ) : (
            <section className="wifi-list" aria-label="WiFi networks">
              <div className="wifi-list__head">
                <span>SSID</span>
                <span>BSSID</span>
                <span>Signal</span>
                <span>Security</span>
                <span>Chan</span>
                <span>Frequency</span>
              </div>
              <div className="wifi-list__rows">
                {networks.map((network) => (
                  <button
                    type="button"
                    key={network.bssid || `${network.ssid}-${network.chan}`}
                    className={`wifi-row ${network.stale ? 'is-stale' : ''}`}
                    onClick={() => setSelectedNetwork(network)}
                  >
                    <span className="wifi-row__ssid">
                      <Wifi size={14} strokeWidth={1.6} />
                      <span>{network.ssid || '(hidden)'}</span>
                    </span>
                    <span className="wifi-row__bssid">
                      {network.bssid || '—'}
                    </span>
                    <span
                      className={`wifi-row__signal ${signalClass(
                        network.signal,
                      )}`}
                    >
                      {network.signal}%
                    </span>
                    <span className="wifi-row__security">
                      {network.security || 'OPEN'}
                    </span>
                    <span className="wifi-row__chan">
                      {network.chan || '—'}
                    </span>
                    <span className="wifi-row__freq">
                      {network.freq || '—'}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {operatorOpen ? (
        <WifiOperatorDialog
          sessionId={sessionId}
          live={live}
          onClose={() => setOperatorOpen(false)}
          onRefresh={() => {
            onRefreshRef.current();
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}
