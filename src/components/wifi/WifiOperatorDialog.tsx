import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { CircleStop, Play, Wifi, X } from 'lucide-react';
import type { TermLine } from '../../types';
import {
  loadWifiSnapshot,
  type WifiNetwork,
  type WifiSnapshot,
} from '../../api/wifi';
import {
  loadToolStatus,
  openToolEvents,
  runTool,
  stopTool,
  type ToolEvent,
} from '../../api/tools';
import { Button } from '../ui/primitives';

type TabId = 'deauther' | 'csa';
type LogLine = { text: string; tone: TermLine['tone'] };
type WifiMode = 'single' | 'all';

const DEFAULT_DEAUTH: Record<string, string> = {
  count: '64',
  reason: '7',
  interval: '0.005',
  rate: '2',
};

const DEFAULT_CSA: Record<string, string> = {
  target_chan: '0',
  attack_window: '8',
  observe_window: '4',
  count: '3',
  csa_interval: '0.02',
  tx_rate: '2',
  duration: '60',
};

function numberValue(raw: string, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function netLabel(network: WifiNetwork): string {
  const ssid = network.ssid || '(hidden)';
  const freq = network.freq || (network.chan ? `ch ${network.chan}` : '');
  let label = freq ? `${ssid} / ${freq}` : ssid;
  if (network.pmf === 'capable' || network.pmf === 'required') {
    label += '  [PMF]';
  }
  return label;
}

function probesForNetwork(
  snapshot: WifiSnapshot | null,
  network: WifiNetwork | null,
) {
  if (!snapshot || !network) return [];
  const ssid =
    network.ssid && network.ssid !== '(hidden)' ? network.ssid : null;
  const bssid = network.bssid || null;
  if (!ssid && !bssid) return [];
  return snapshot.probes.filter(
    (probe) =>
      (ssid !== null && probe.ssids.includes(ssid)) ||
      (bssid !== null && probe.bssids.includes(bssid)),
  );
}

export function WifiOperatorDialog({
  sessionId,
  live,
  onClose,
  onRefresh,
}: {
  sessionId: string;
  live: boolean;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [snapshot, setSnapshot] = useState<WifiSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('deauther');
  const [mode, setMode] = useState<WifiMode>('single');
  const [iface, setIface] = useState<string | null>(null);
  const [netKey, setNetKey] = useState<string | null>(null);
  const [clientKey, setClientKey] = useState<string | null>(null);
  const [allEssid, setAllEssid] = useState(false);
  const [deauthParams, setDeauthParams] =
    useState<Record<string, string>>(DEFAULT_DEAUTH);
  const [csaParams, setCsaParams] =
    useState<Record<string, string>>(DEFAULT_CSA);
  const [logs, setLogs] = useState<Record<TabId, LogLine[]>>({
    deauther: [],
    csa: [],
  });
  const [running, setRunning] = useState(false);
  const [runningTab, setRunningTab] = useState<TabId | null>(null);

  const runningTabRef = useRef<TabId | null>(null);
  const onRefreshRef = useRef(onRefresh);
  const logRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const closeRef = useRef<() => void>(() => undefined);
  onRefreshRef.current = onRefresh;

  const appendLog = useCallback(
    (target: TabId, text: string, tone: TermLine['tone'] = 'muted') => {
      const lines = String(text || '')
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .map((line) => ({ text: line, tone }));
      if (!lines.length) return;
      setLogs((prev) => ({
        ...prev,
        [target]: [...prev[target].slice(-2000), ...lines].slice(-2000),
      }));
    },
    [],
  );

  const appendLines = useCallback(
    (
      target: TabId,
      lines: { text: string; tone: TermLine['tone'] }[] | undefined,
    ) => {
      if (!lines?.length) return;
      for (const line of lines) {
        appendLog(target, line.text, line.tone ?? 'muted');
      }
    },
    [appendLog],
  );

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const next = await loadWifiSnapshot();
        if (cancelled) return;
        setSnapshot(next);
        setError(null);
      } catch (exc) {
        if (!cancelled) {
          setError(exc instanceof Error ? exc.message : String(exc));
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const monitorIfacesKey = (snapshot?.monitor_ifaces ?? []).join('\u0000');
  useEffect(() => {
    const ifaces = monitorIfacesKey ? monitorIfacesKey.split('\u0000') : [];
    setIface((current) =>
      current && ifaces.includes(current) ? current : ifaces[0] ?? null,
    );
  }, [monitorIfacesKey]);

  const monitorNetworks = useMemo(
    () => snapshot?.monitor_networks ?? [],
    [snapshot],
  );
  const selectedNetwork = useMemo(
    () => monitorNetworks.find((item) => item.bssid === netKey) ?? null,
    [monitorNetworks, netKey],
  );
  const clients = useMemo(
    () => probesForNetwork(snapshot, selectedNetwork),
    [snapshot, selectedNetwork],
  );
  const activeClientKey =
    clientKey && clients.some((client) => client.mac === clientKey)
      ? clientKey
      : null;

  useEffect(() => {
    if (netKey && !monitorNetworks.some((item) => item.bssid === netKey)) {
      setNetKey(null);
      setClientKey(null);
    }
  }, [monitorNetworks, netKey]);

  useEffect(() => {
    if (clientKey && !clients.some((client) => client.mac === clientKey)) {
      setClientKey(null);
    }
  }, [clients, clientKey]);

  useEffect(() => {
    let cancelled = false;
    let source: EventSource | undefined;
    const handleEvent = (event: ToolEvent) => {
      if (
        (event.type === 'tool_line' || event.type === 'console_line') &&
        event.text
      ) {
        const target = runningTabRef.current;
        if (target) appendLog(target, event.text, event.tone ?? 'muted');
        return;
      }
      if (event.type === 'tool_done' || event.type === 'console_done') {
        if (event.job && event.job !== 'wifioperator') return;
        runningTabRef.current = null;
        setRunning(false);
        setRunningTab(null);
        onRefreshRef.current();
        return;
      }
      if (event.type === 'tool_refresh' || event.type === 'console_refresh') {
        onRefreshRef.current();
      }
    };
    void loadToolStatus(sessionId).then((status) => {
      if (cancelled) return;
      if (
        status &&
        status.running &&
        status.job === 'wifioperator'
      ) {
        const lines = (status.lines ?? []).map((line) => ({
          text: line.text,
          tone: line.tone,
        }));
        const target: TabId = lines.some((line) =>
          /CSA|attack window|observe window/i.test(line.text),
        )
          ? 'csa'
          : 'deauther';
        runningTabRef.current = target;
        setRunning(true);
        setRunningTab(target);
        setTab(target);
        setLogs((prev) => ({ ...prev, [target]: lines.slice(-2000) }));
      }
      source = openToolEvents(
        sessionId,
        handleEvent,
        undefined,
        status?.last_seq,
      );
    });
    return () => {
      cancelled = true;
      source?.close();
    };
  }, [appendLog, sessionId]);

  const currentLogs = logs[tab];
  useEffect(() => {
    const el = logRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [currentLogs, tab]);

  const onLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const ifaceInfo =
    snapshot?.interfaces.find((item) => item.name === iface) ?? null;

  const startJob = async (target: TabId, options: Record<string, unknown>) => {
    if (running || !live) return;
    setError(null);
    runningTabRef.current = target;
    setRunning(true);
    setRunningTab(target);
    try {
      const result = await runTool(sessionId, 'wifioperator', options);
      if (result.lines?.length) appendLines(target, result.lines);
      if (!result.ok) {
        runningTabRef.current = null;
        setRunning(false);
        setRunningTab(null);
        setError(result.error ?? 'Tool rejected the request.');
        return;
      }
      if (!result.running) {
        runningTabRef.current = null;
        setRunning(false);
        setRunningTab(null);
      }
    } catch (exc) {
      runningTabRef.current = null;
      setRunning(false);
      setRunningTab(null);
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  };

  const runDeauth = () => {
    if (running || !live) return;
    if (!selectedNetwork) {
      appendLog('deauther', '[!] Select a network first.', 'err');
      return;
    }
    if (
      selectedNetwork.pmf === 'capable' ||
      selectedNetwork.pmf === 'required'
    ) {
      appendLog(
        'deauther',
        '[!] This network advertises PMF (802.11w); the client may ignore forged deauth frames.',
        'err',
      );
    }
    const client = mode === 'single' ? activeClientKey : null;
    if (mode === 'single' && !client) {
      appendLog(
        'deauther',
        '[!] Select a client, or switch to Broadcast.',
        'err',
      );
      return;
    }
    if (!iface || !ifaceInfo?.injection) {
      appendLog(
        'deauther',
        '[!] Frame injection is not available on this interface. Select the RT2800 USB adapter.',
        'err',
      );
      return;
    }
    const count = numberValue(deauthParams.count, 64);
    const reason = numberValue(deauthParams.reason, 7);
    const interval = numberValue(deauthParams.interval, 0.005);
    const rate = numberValue(deauthParams.rate, 2);
    const options: Record<string, unknown> = {
      mode: 'deauth',
      interface: iface,
      bssid: selectedNetwork.bssid,
      client: client ?? '',
      channel: selectedNetwork.chan || '',
      count,
      reason,
      interval,
      rate,
    };
    const target = client ?? 'all clients (broadcast)';
    appendLog(
      'deauther',
      `[*] Sending ${count} deauth frames (reason ${reason}) to ${target} ...`,
      'muted',
    );
    void startJob('deauther', options);
  };

  const runCsa = () => {
    if (running || !live) return;
    if (!selectedNetwork) {
      appendLog('csa', '[!] Select a network first.', 'err');
      return;
    }
    if (!iface) {
      appendLog('csa', '[!] No monitor interface available.', 'err');
      return;
    }
    if (!ifaceInfo?.injection) {
      appendLog(
        'csa',
        '[!] CSA injection is not available on this interface. Select the RT2800 USB adapter.',
        'err',
      );
      return;
    }
    const client = mode === 'single' ? activeClientKey : null;
    if (mode === 'single' && !client) {
      appendLog(
        'csa',
        '[!] Select a client, or switch to Broadcast.',
        'err',
      );
      return;
    }
    const channel = selectedNetwork.chan || 0;
    if (!channel) {
      appendLog(
        'csa',
        '[!] Unknown channel for the selected network.',
        'err',
      );
      return;
    }
    const selSsid =
      selectedNetwork.ssid && selectedNetwork.ssid !== '(hidden)'
        ? selectedNetwork.ssid
        : '';
    let targets: [string, number][] = [[selectedNetwork.bssid, channel]];
    if (allEssid && selSsid) {
      const same = monitorNetworks
        .filter(
          (item) =>
            item.ssid === selSsid && item.bssid && (item.chan || 0) > 0,
        )
        .map((item) => [item.bssid, item.chan] as [string, number]);
      if (!same.some(([bssid]) => bssid === selectedNetwork.bssid)) {
        same.unshift([selectedNetwork.bssid, channel]);
      }
      targets = same;
    }
    targets = targets.filter(([bssid, chan]) => bssid && chan > 0);
    if (!targets.length) {
      appendLog(
        'csa',
        '[!] No target BSSID/channel available.',
        'err',
      );
      return;
    }
    const options: Record<string, unknown> = {
      mode: 'csa',
      interface: iface,
      bssid: selectedNetwork.bssid,
      client: client ?? '',
      ssid: selSsid,
      channel,
      targets,
      target_chan: numberValue(csaParams.target_chan, 0),
      attack_window: numberValue(csaParams.attack_window, 8),
      observe_window: numberValue(csaParams.observe_window, 4),
      count: numberValue(csaParams.count, 3),
      csa_interval: numberValue(csaParams.csa_interval, 0.02),
      tx_rate: numberValue(csaParams.tx_rate, 2),
      duration: numberValue(csaParams.duration, 60),
    };
    const tlist = targets.map(([bssid, chan]) => `${bssid}@ch${chan}`).join(', ');
    appendLog(
      'csa',
      `[*] ${iface} reserved for the CSA attack on ${
        selSsid || selectedNetwork.bssid
      } (${targets.length} target(s): ${tlist}).`,
      'muted',
    );
    void startJob('csa', options);
  };

  const stopRunning = async () => {
    if (!running) return;
    const target = runningTab ?? 'csa';
    appendLog(target, '[*] Stopping the attack...', 'muted');
    try {
      const result = await stopTool(sessionId);
      if (result.lines?.length) appendLines(target, result.lines);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  };

  const close = () => {
    if (running) void stopTool(sessionId).catch(() => undefined);
    onClose();
  };
  closeRef.current = close;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const setParam = (
    setter: Dispatch<SetStateAction<Record<string, string>>>,
    key: string,
    value: string,
  ) => {
    setter((prev) => ({ ...prev, [key]: value }));
  };

  const renderNetworks = () => (
    <div className="wifi-op__panel">
      <div className="wifi-op__panel-label">Networks (ESSID / MHz)</div>
      <div className="wifi-op__list" role="listbox" aria-label="WiFi networks">
        {monitorNetworks.length ? (
          monitorNetworks.map((network) => (
            <button
              type="button"
              role="option"
              aria-selected={netKey === network.bssid}
              key={network.bssid || network.ssid}
              className={`wifi-op__item ${
                netKey === network.bssid ? 'is-selected' : ''
              } ${network.stale ? 'is-stale' : ''}`}
              onClick={() => {
                setNetKey(network.bssid);
                setClientKey(null);
              }}
            >
              {netLabel(network)}
            </button>
          ))
        ) : (
          <div className="wifi-op__empty">
            No monitor networks captured yet.
          </div>
        )}
      </div>
    </div>
  );

  const renderClients = () => (
    <div className="wifi-op__panel">
      <div className="wifi-op__toggles">
        <button
          type="button"
          className={`wifi-op__toggle ${mode === 'single' ? 'is-active' : ''}`}
          onClick={() => setMode('single')}
        >
          Single target
        </button>
        <button
          type="button"
          className={`wifi-op__toggle ${mode === 'all' ? 'is-active' : ''}`}
          onClick={() => setMode('all')}
        >
          Broadcast
        </button>
      </div>
      <div className="wifi-op__panel-label">Clients (probe MACs)</div>
      <div
        className={`wifi-op__list ${mode === 'all' ? 'is-disabled' : ''}`}
        role="listbox"
        aria-label="Client MACs"
      >
        {clients.length ? (
          clients.map((client) => (
            <button
              type="button"
              role="option"
              aria-selected={activeClientKey === client.mac}
              disabled={mode === 'all'}
              key={client.mac}
              className={`wifi-op__item ${
                activeClientKey === client.mac ? 'is-selected' : ''
              }`}
              onClick={() => setClientKey(client.mac)}
            >
              {client.mac}
            </button>
          ))
        ) : (
          <div className="wifi-op__empty">
            No clients captured for this network.
          </div>
        )}
      </div>
    </div>
  );

  const renderLog = () => (
    <div className="tool-output wifi-op__output">
      <div className="tool-output__head">
        <span>Output</span>
        <span className="tool-output__progress">
          {running && runningTab === tab ? 'running…' : 'ready'}
        </span>
        <span />
      </div>
      <div className="tool-log wifi-op__log" ref={logRef} onScroll={onLogScroll}>
        {currentLogs.length === 0 ? (
          <div className="tool-log__line tool-log__line--muted">
            {tab === 'deauther'
              ? 'Select a network and a client (or Broadcast), then press Deauth.'
              : 'Select a network and a client (or Broadcast), then start the CSA attack.'}
          </div>
        ) : null}
        {currentLogs.map((line, index) => (
          <div
            className={`tool-log__line tool-log__line--${line.tone}`}
            key={`${index}-${line.text}`}
          >
            {line.text}
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div
      className="tool-modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="tool-modal wifi-operator-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Wifi operator"
      >
        <div className="tool-modal__head">
          <span className="tool-modal__icon">
            <Wifi size={18} strokeWidth={1.7} />
          </span>
          <div className="tool-modal__title">
            <span className="tool-modal__name">Wifi operator</span>
            <span className="tool-modal__desc">
              Deauthenticate clients or run a CSA spoof attack against nearby
              WiFi networks.
            </span>
          </div>
          {running ? (
            <span className="tool-modal__state is-running">running</span>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            onClick={close}
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        <div className="wifi-op__tabs" role="tablist" aria-label="Wifi operator mode">
          {(
            [
              ['deauther', 'Deauther'],
              ['csa', 'CSA Spoof'],
            ] as [TabId, string][]
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={`scanner-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="wifi-op__iface">
          <span className="wifi-op__panel-label">Interface:</span>
          {snapshot?.monitor_ifaces?.length ? (
            snapshot.monitor_ifaces.map((name) => (
              <button
                type="button"
                key={name}
                className={`wifi-op__toggle ${iface === name ? 'is-active' : ''}`}
                onClick={() => setIface(name)}
              >
                {name}
              </button>
            ))
          ) : (
            <span className="wifi-op__iface-empty">(monitor off)</span>
          )}
        </div>

        <div className="wifi-op__body">
          {tab === 'deauther' ? (
            <>
              <div className="wifi-op__grid">
                {renderNetworks()}
                {renderClients()}
              </div>
              <div className="wifi-op__params">
                {(
                  [
                    ['count', 'Count'],
                    ['reason', 'Reason'],
                    ['interval', 'Interval s'],
                    ['rate', 'TX rate'],
                  ] as [string, string][]
                ).map(([key, label]) => (
                  <label className="wifi-op__param" key={key}>
                    <span>{label}</span>
                    <input
                      className="tool-input"
                      type="number"
                      value={deauthParams[key] ?? ''}
                      disabled={running}
                      onChange={(event) =>
                        setParam(setDeauthParams, key, event.target.value)
                      }
                    />
                  </label>
                ))}
              </div>
              {renderLog()}
            </>
          ) : (
            <>
              <div className="wifi-op__grid">
                {renderNetworks()}
                {renderClients()}
              </div>
              <div className="wifi-op__params">
                {(
                  [
                    ['target_chan', 'Target ch'],
                    ['attack_window', 'Attack s'],
                    ['observe_window', 'Observe s'],
                    ['count', 'Count'],
                    ['csa_interval', 'Interval s'],
                    ['tx_rate', 'TX rate'],
                    ['duration', 'Duration s'],
                  ] as [string, string][]
                ).map(([key, label]) => (
                  <label className="wifi-op__param" key={key}>
                    <span>{label}</span>
                    <input
                      className="tool-input"
                      type="number"
                      value={csaParams[key] ?? ''}
                      disabled={running}
                      onChange={(event) =>
                        setParam(setCsaParams, key, event.target.value)
                      }
                    />
                  </label>
                ))}
              </div>
              <button
                type="button"
                className={`wifi-op__essid ${allEssid ? 'is-active' : ''}`}
                onClick={() => setAllEssid((value) => !value)}
              >
                All networks with this ESSID
              </button>
              {renderLog()}
            </>
          )}
        </div>

        {error ? <div className="tool-modal__error">{error}</div> : null}

        <div className="tool-modal__footer">
          {tab === 'deauther' ? (
            <Button
              size="sm"
              variant="primary"
              onClick={runDeauth}
              disabled={!live || running}
            >
              <Play size={12} />{' '}
              {running && runningTab === 'deauther' ? 'Deauthing…' : 'Deauth'}
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="primary"
                onClick={runCsa}
                disabled={!live || running}
              >
                <Play size={12} />{' '}
                {running && runningTab === 'csa'
                  ? 'Attacking…'
                  : 'Start attack'}
              </Button>
              <Button
                size="sm"
                onClick={() => void stopRunning()}
                disabled={!running || runningTab !== 'csa'}
              >
                <CircleStop size={12} /> Stop
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" onClick={close}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
