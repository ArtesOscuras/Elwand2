import { ArrowLeft, Lock, Unlock, Wifi } from 'lucide-react';
import type { WifiNetwork, WifiProbe, WifiSnapshot } from '../../api/wifi';
import { Button } from '../ui/primitives';

function pmfLabel(pmf: string | null | undefined): string {
  if (pmf === 'required') return 'required (802.11w)';
  if (pmf === 'capable') return 'capable (802.11w)';
  if (pmf === 'no') return 'no';
  return '-';
}

function probeTime(epochSeconds: number): string {
  const date = new Date((epochSeconds || 0) * 1000);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function networkProbes(network: WifiNetwork, probes: WifiProbe[]): WifiProbe[] {
  const ssid =
    network.ssid && network.ssid !== '(hidden)' ? network.ssid : null;
  const bssid = network.bssid || null;
  if (!ssid && !bssid) return [];
  return probes.filter(
    (probe) =>
      (ssid !== null && probe.ssids.includes(ssid)) ||
      (bssid !== null && probe.bssids.includes(bssid)),
  );
}

function captureHelp(
  network: WifiNetwork,
  snapshot: WifiSnapshot,
): string {
  const devices =
    network.devices && network.devices.length
      ? network.devices
      : network.device
        ? [network.device]
        : [];
  const usbDevices = new Set(
    snapshot.interfaces.filter((item) => item.usb).map((item) => item.name),
  );
  if (devices.some((device) => usbDevices.has(device))) {
    return 'RT2800 USB capture available (enable monitor mode).';
  }
  if (snapshot.platform.macos) {
    return 'Probe capture requires root permissions in Mac OS.';
  }
  if (!snapshot.platform.capture_supported) {
    return 'Probe capture requires Linux with a monitor-mode adapter.';
  }
  return 'Probe capture requires root (WiFi Monitor off).';
}

export function WifiDetailView({
  network,
  snapshot,
  busy,
  onBack,
  onLockChannel,
  onOpenOperator,
}: {
  network: WifiNetwork;
  snapshot: WifiSnapshot;
  busy: boolean;
  onBack: () => void;
  onLockChannel: (channel: number | null) => void;
  onOpenOperator: () => void;
}) {
  const title =
    network.ssid && network.ssid !== '(hidden)'
      ? network.ssid
      : `(hidden) ${network.bssid}`;
  const channel = network.chan || 0;
  const lockedSame =
    channel > 0 && snapshot.locked_channel !== null && snapshot.locked_channel === channel;
  const probes = networkProbes(network, snapshot.probes);
  const rows: [string, string][] = [
    ['SSID', network.ssid || '-'],
    ['BSSID', network.bssid || '-'],
    ['Signal', network.signal ? `${network.signal}%` : '-'],
    ['Security', network.security || '-'],
    ['PMF', pmfLabel(network.pmf)],
    ['Channel', channel ? String(channel) : '-'],
    ['Frequency', network.freq || '-'],
    ['Interface', network.device || '-'],
  ];
  if (
    network.signal_dbm !== null &&
    network.signal_dbm !== undefined
  ) {
    rows.push(['Live signal', `${network.signal_dbm} dBm`]);
  }

  let lockLabel = 'No channel';
  if (channel > 0) {
    lockLabel = lockedSame ? 'Unlock channel' : `Lock channel ${channel}`;
  }
  const LockIcon = lockedSame ? Unlock : Lock;

  return (
    <div className="wifi-detail">
      <header className="wifi-detail__head">
        <div className="eyebrow">ELWAND / WIFI / NETWORK</div>
        <h1 className="wifi-detail__title">
          <Wifi size={18} strokeWidth={1.6} />
          <span>{title}</span>
        </h1>
        <p className="wifi-detail__subtitle">
          Live access point details and probe requests captured by the monitor.
        </p>
      </header>

      <div className="wifi-detail__body">
        <div className={`wifi-detail__card ${network.stale ? 'is-stale' : ''}`}>
          <dl className="wifi-detail__rows">
            {rows.map(([label, value]) => (
              <div className="wifi-detail__row" key={label}>
                <dt>{label}</dt>
                <dd className={network.stale ? 'is-stale' : ''}>{value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <section className="wifi-detail__probes">
          <div className="wifi-section-label">Probes</div>
          {snapshot.monitor_running ? (
            <>
              <div className="wifi-detail__note">
                monitoring on {snapshot.monitor_ifaces.join(', ') || '...'}
              </div>
              {probes.length ? (
                <>
                  <div className="wifi-detail__note">
                    {probes.length} client(s) probing this network
                  </div>
                  <div className="wifi-probe-list">
                    {probes.map((probe) => (
                      <div
                        className={`wifi-probe-row ${probe.stale ? 'is-stale' : ''}`}
                        key={probe.mac}
                      >
                        <span className="wifi-probe-row__mac">{probe.mac}</span>
                        <span className="wifi-probe-row__signal">
                          {probe.signal !== null && probe.signal !== undefined
                            ? `${probe.signal} dBm`
                            : 'n/a'}
                        </span>
                        <span className="wifi-probe-row__time">
                          {probeTime(probe.last_seen)}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="wifi-detail__note">
                  No probes captured yet.
                </div>
              )}
            </>
          ) : (
            <div className="wifi-detail__note">
              {captureHelp(network, snapshot)}
            </div>
          )}
        </section>
      </div>

      <footer className="wifi-detail__actions">
        {snapshot.platform.monitor_supported ? (
          <Button
            size="sm"
            onClick={() => onLockChannel(lockedSame ? null : channel || null)}
            disabled={busy || channel <= 0}
          >
            <LockIcon size={12} /> {lockLabel}
          </Button>
        ) : null}
        <Button size="sm" onClick={onOpenOperator}>
          <Wifi size={12} /> Wifi operator
        </Button>
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft size={12} /> Back
        </Button>
      </footer>
    </div>
  );
}
