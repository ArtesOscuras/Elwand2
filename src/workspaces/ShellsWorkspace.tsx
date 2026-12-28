import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, TerminalSquare } from 'lucide-react';
import { loadShells, type ShellSession } from '../api/shells';
import {
  loadServices,
  toggleService,
  type BackgroundService,
} from '../api/services';
import { ShellWindow } from '../components/shells/ShellWindow';

function shortTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function listenerPort(service: BackgroundService | null): string {
  const match = service?.detail.match(/port (\d+)/);
  return match ? match[1] : '8443';
}

export function ShellsWorkspace({
  openShellId,
  onOpenShellConsumed,
}: {
  openShellId?: number | null;
  onOpenShellConsumed?: () => void;
}) {
  const [shells, setShells] = useState<ShellSession[]>([]);
  const [listener, setListener] = useState<BackgroundService | null>(null);
  const [openShell, setOpenShell] = useState<ShellSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const refreshShells = useCallback(async () => {
    try {
      const next = await loadShells();
      setShells(next);
      setError(null);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshServices = useCallback(async () => {
    try {
      const next = await loadServices();
      setListener(next.find((service) => service.key === 'revershell') ?? null);
    } catch {
      // Best effort: the listener chip simply stays as it was.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const shellTimer = window.setInterval(() => {
      if (!cancelled) void refreshShells();
    }, 1000);
    const serviceTimer = window.setInterval(() => {
      if (!cancelled) void refreshServices();
    }, 3000);
    void refreshShells();
    void refreshServices();
    return () => {
      cancelled = true;
      window.clearInterval(shellTimer);
      window.clearInterval(serviceTimer);
    };
  }, [refreshShells, refreshServices]);

  useEffect(() => {
    if (openShellId === null || openShellId === undefined) return;
    const shell = shells.find((item) => item.id === openShellId);
    if (!shell) return;
    setOpenShell(shell);
    onOpenShellConsumed?.();
  }, [openShellId, shells, onOpenShellConsumed]);

  const toggleListener = async () => {
    if (!listener || busy || !listener.available) return;
    setBusy(true);
    setError(null);
    try {
      const result = await toggleService('revershell', !listener.on);
      if (result.services) {
        setListener(
          result.services.find((service) => service.key === 'revershell') ??
            null,
        );
      } else {
        await refreshServices();
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
      await refreshServices();
    } finally {
      setBusy(false);
    }
  };

  const port = listenerPort(listener);

  return (
    <div className="shells-workspace tools-workspace">
      <header className="shells-head">
        <div>
          <div className="eyebrow">ELWAND / REMOTE ACCESS</div>
          <h1 className="shells-title">Shells</h1>
          <p className="shells-subtitle">
            Reverse shells received by the listener and remote sessions created
            by the agent. Open a session to interact with it in a live
            terminal.
          </p>
        </div>
        <div className="shells-head__actions">
          {listener ? (
            <button
              type="button"
              className={`shells-listener ${listener.on ? 'is-on' : ''}`}
              disabled={busy || !listener.available}
              onClick={() => void toggleListener()}
              title={listener.detail}
            >
              <TerminalSquare size={12} />
              {busy
                ? '…'
                : listener.on
                  ? `Listener ON · :${port}`
                  : 'Start listener'}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            title="Refresh"
            aria-label="Refresh shells"
            onClick={() => {
              void refreshShells();
              void refreshServices();
            }}
          >
            <RefreshCw size={13} />
          </button>
          <span className="chip chip--ghost">
            {shells.length} session{shells.length === 1 ? '' : 's'}
          </span>
        </div>
      </header>

      {error ? <div className="services-error">{error}</div> : null}

      {shells.length === 0 ? (
        <div className="shells-empty">
          <TerminalSquare size={28} strokeWidth={1.4} />
          <strong>No shells connected yet</strong>
          <span>
            {listener?.on
              ? `Listener active on port ${port}. Waiting for incoming reverse shell connections.`
              : 'Enable the Revershell Listener and catch an incoming connection; each session will be listed here.'}
          </span>
          {listener && !listener.on ? (
            <button
              type="button"
              className="shells-listener shells-empty__action"
              disabled={busy || !listener.available}
              onClick={() => void toggleListener()}
            >
              <TerminalSquare size={12} />
              {busy ? '…' : `Start listener on :${port}`}
            </button>
          ) : null}
        </div>
      ) : (
        <section className="tools-section">
          <div className="tools-section__head">
            <span>
              <TerminalSquare size={12} /> Sessions
            </span>
            <span>{shells.length}</span>
          </div>
          <div className="tools-grid shells-grid">
            {shells.map((shell) => (
              <article
                key={shell.id}
                className="tool-card shell-card is-clickable"
                role="button"
                tabIndex={0}
                onClick={() => setOpenShell(shell)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setOpenShell(shell);
                  }
                }}
              >
                <div className="tool-card__top">
                  <span className="tool-card__icon">
                    <TerminalSquare size={16} strokeWidth={1.7} />
                  </span>
                  <div className="tool-card__heading">
                    <span className="tool-card__name">Shell #{shell.id}</span>
                    <span className="tool-card__category">{shell.type}</span>
                  </div>
                  <span
                    className={`shell-card__state ${
                      shell.connected ? 'is-on' : 'is-off'
                    }`}
                  >
                    {shell.connected ? 'ACTIVE' : 'INACTIVE'}
                  </span>
                </div>
                <p className="tool-card__description shell-card__target">
                  {shell.ip}
                  {shell.source_port ? (
                    <span className="shell-card__port">
                      :{shell.source_port}
                    </span>
                  ) : null}
                </p>
                <div className="tool-card__footer">
                  <span className="tool-card__hint">
                    {shell.listener_port
                      ? `listener :${shell.listener_port}`
                      : shell.status}
                  </span>
                  <span className="tool-card__hint">
                    {shortTime(shell.last_active)}
                  </span>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {openShell ? (
        <ShellWindow
          shell={openShell}
          onClose={() => setOpenShell(null)}
          onChanged={() => void refreshShells()}
        />
      ) : null}
    </div>
  );
}
