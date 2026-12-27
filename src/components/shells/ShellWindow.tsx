import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { TerminalSquare, Trash2, X } from 'lucide-react';
import {
  closeShell,
  drainShell,
  sendShellInput,
  setShellAgent,
  type ShellSession,
} from '../../api/shells';
import { ansiSpans, stripAnsi } from './ansi';

type BlockKind = 'out' | 'auto' | 'cmd' | 'info' | 'system';

interface Block {
  id: number;
  kind: BlockKind;
  text: string;
}

interface StripState {
  cmd: string;
  buffer: string;
  started: number | null;
}

const MAX_TERM_CHARS = 400_000;
const MAX_TERM_BLOCKS = 4_000;

function usesAnsi(shell: ShellSession): boolean {
  // ReverseShellDetailView sets _use_ansi = True; other shell types are plain.
  return shell.type.toLowerCase().includes('revers');
}

function errorMessage(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

/**
 * Interactive terminal for one shell session.
 *
 * Port of the original Tk ShellDetailView / ReverseShellDetailView line-mode
 * behaviour: remote output is drained in segments, the echo of the command
 * just sent is stripped, local input is echoed, Ctrl+C uses the same discard
 * window as Elwand, and history / clear / exit behave as in the desktop app.
 */
export function ShellWindow({
  shell: initialShell,
  onClose,
  onChanged,
}: {
  shell: ShellSession;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const [shell, setShell] = useState<ShellSession>(initialShell);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [input, setInput] = useState('');
  const [gone, setGone] = useState(false);
  const [togglingAgent, setTogglingAgent] = useState(false);
  const [killing, setKilling] = useState(false);

  const nextIdRef = useRef(1);
  const stripRef = useRef<StripState | null>(null);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef(0);
  const partialRef = useRef('');
  const stickRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resizeSentRef = useRef(false);

  const addBlocks = useCallback(
    (items: { kind: BlockKind; text: string }[]) => {
      if (!items.length) return;
      setBlocks((previous) => {
        const next = previous.slice();
        let total = next.reduce((sum, item) => sum + item.text.length, 0);
        for (const item of items) {
          if (!item.text) continue;
          const text =
            item.text.length > MAX_TERM_CHARS
              ? item.text.slice(-MAX_TERM_CHARS)
              : item.text;
          next.push({ id: nextIdRef.current++, kind: item.kind, text });
          total += text.length;
        }
        while (
          next.length > 1 &&
          (total > MAX_TERM_CHARS || next.length > MAX_TERM_BLOCKS)
        ) {
          const removed = next.shift();
          if (!removed) break;
          total -= removed.text.length;
        }
        return next;
      });
    },
    [],
  );

  const startStrip = useCallback((cmd: string) => {
    stripRef.current = { cmd, buffer: '', started: null };
  }, []);

  const clearStrip = useCallback(() => {
    stripRef.current = null;
  }, []);

  // Port of ShellDetailView._resolve_echo: strip the remote echo of the just
  // sent command even when it is split across socket reads.
  const resolveEcho = useCallback((data: string): string => {
    const state = stripRef.current;
    if (!state) return data;
    if (state.started === null) state.started = Date.now();
    state.buffer += data;
    const cmd = state.cmd;
    let buf = state.buffer;
    const elapsed = Date.now() - (state.started ?? 0);
    if (cmd === '') {
      if (buf.startsWith('\n')) {
        stripRef.current = null;
        return buf.slice(1);
      }
      if (buf) {
        stripRef.current = null;
        return buf;
      }
      return '';
    }
    if (buf.startsWith('\n')) {
      const rest = buf.slice(1);
      if (rest.startsWith(cmd) || cmd.startsWith(rest)) buf = rest;
    }
    if (buf.startsWith(cmd)) {
      let rest = buf.slice(cmd.length);
      if (rest.startsWith('\n')) rest = rest.slice(1);
      if (rest || elapsed > 1000) {
        stripRef.current = null;
        return rest;
      }
      return '';
    }
    if (cmd.startsWith(buf)) {
      if (elapsed > 1000) {
        stripRef.current = null;
        return buf;
      }
      return '';
    }
    stripRef.current = null;
    return buf;
  }, []);

  // Output polling, mirroring ShellDetailView._poll.
  useEffect(() => {
    const id = initialShell.id;
    let cancelled = false;
    let timer: number | undefined;

    const tick = async () => {
      try {
        const result = await drainShell(id, 50_000);
        if (result.shell) setShell(result.shell);
        const pieces: { kind: BlockKind; text: string }[] = [];
        if (result.agent_cmd) {
          pieces.push({ kind: 'info', text: `${result.agent_cmd}\n` });
          startStrip(result.agent_cmd);
        }
        for (const segment of result.segments) {
          if (!segment.text) continue;
          const normalized = segment.text
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n');
          const cleaned = resolveEcho(normalized);
          if (cleaned) {
            pieces.push({
              kind: segment.auto ? 'auto' : 'out',
              text: cleaned,
            });
          }
        }
        if (pieces.length) addBlocks(pieces);
        if (cancelled) return;
        timer = window.setTimeout(
          () => void tick(),
          result.buffer_chars > 0 ? 80 : 250,
        );
      } catch (exc) {
        if (cancelled) return;
        const message = errorMessage(exc);
        if (/not found/i.test(message)) {
          addBlocks([
            { kind: 'system', text: '\nShell session no longer exists.\n' },
          ]);
          setGone(true);
          setShell((previous) => ({
            ...previous,
            connected: false,
            status: 'closed',
          }));
          return;
        }
        timer = window.setTimeout(() => void tick(), 1000);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [initialShell.id, addBlocks, resolveEcho, startStrip]);

  // ReverseShellDetailView._resize_terminal: tell the remote PTY its size
  // once the terminal is on screen.
  useEffect(() => {
    if (
      resizeSentRef.current ||
      gone ||
      !shell.connected ||
      !shell.raw_capable
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      const el = scrollRef.current;
      if (!el) return;
      const cols = Math.max(
        40,
        Math.min(300, Math.floor(el.clientWidth / 8.4)),
      );
      const rows = Math.max(
        10,
        Math.min(120, Math.floor(el.clientHeight / 19)),
      );
      resizeSentRef.current = true;
      void sendShellInput(shell.id, 'resize', '', { rows, cols }).catch(
        () => {},
      );
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [shell.connected, shell.raw_capable, shell.id, gone]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [blocks, shell.connected]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const focusInput = () => {
    const selection = window.getSelection();
    if (selection && selection.toString()) return;
    inputRef.current?.focus();
  };

  const appendSystem = (text: string) => {
    addBlocks([{ kind: 'system', text: `\n${text}\n` }]);
  };

  const submit = async () => {
    if (!shell.connected || gone) return;
    const cmd = input;
    const trimmed = cmd.trim();
    setInput('');
    if (trimmed.toLowerCase() === 'exit') {
      onClose();
      return;
    }
    if (trimmed.toLowerCase() === 'clear') {
      setBlocks([]);
      clearStrip();
      startStrip('clear');
      stickRef.current = true;
      try {
        const result = await sendShellInput(shell.id, 'command', 'clear');
        if (result.shell) setShell(result.shell);
        if (!result.ok && result.error) appendSystem(result.error);
      } catch (exc) {
        appendSystem(errorMessage(exc));
      }
      return;
    }
    addBlocks([{ kind: 'cmd', text: `${cmd}\n` }]);
    startStrip(cmd);
    if (trimmed) {
      historyRef.current = [...historyRef.current, trimmed];
    }
    historyIndexRef.current = historyRef.current.length;
    partialRef.current = '';
    stickRef.current = true;
    try {
      const result = await sendShellInput(shell.id, 'command', cmd);
      if (result.shell) setShell(result.shell);
      if (!result.ok && result.error) appendSystem(result.error);
    } catch (exc) {
      appendSystem(errorMessage(exc));
    }
  };

  const interrupt = async () => {
    if (!shell.connected || gone) return;
    clearStrip();
    setInput('');
    stickRef.current = true;
    addBlocks([{ kind: 'system', text: '^C\n' }]);
    try {
      const result = await sendShellInput(shell.id, 'interrupt');
      if (result.shell) setShell(result.shell);
      if (!result.ok && result.error) appendSystem(result.error);
    } catch (exc) {
      appendSystem(errorMessage(exc));
    }
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
      return;
    }
    if (event.key.toLowerCase() === 'c' && event.ctrlKey) {
      event.preventDefault();
      void interrupt();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const history = historyRef.current;
      if (!history.length) return;
      if (historyIndexRef.current >= history.length) {
        partialRef.current = input;
      }
      if (historyIndexRef.current > 0) {
        historyIndexRef.current -= 1;
        setInput(history[historyIndexRef.current]);
      }
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const history = historyRef.current;
      if (historyIndexRef.current < history.length - 1) {
        historyIndexRef.current += 1;
        setInput(history[historyIndexRef.current]);
      } else if (historyIndexRef.current === history.length - 1) {
        historyIndexRef.current = history.length;
        setInput(partialRef.current);
      }
    }
  };

  const toggleAgent = async () => {
    if (togglingAgent) return;
    setTogglingAgent(true);
    try {
      const result = await setShellAgent(shell.id);
      setShell((previous) => ({
        ...previous,
        agent_allowed: result.agent_allowed,
      }));
    } catch (exc) {
      appendSystem(errorMessage(exc));
    } finally {
      setTogglingAgent(false);
    }
  };

  const kill = async () => {
    if (killing) return;
    setKilling(true);
    try {
      await closeShell(shell.id);
      onChanged?.();
      onClose();
    } catch (exc) {
      appendSystem(errorMessage(exc));
      setKilling(false);
    }
  };

  const ansi = usesAnsi(shell);

  return createPortal(
    <div
      className="tool-modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="tool-modal shell-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Shell #${shell.id}`}
      >
        <div className="tool-modal__head">
          <span className="tool-modal__icon">
            <TerminalSquare size={16} strokeWidth={1.7} />
          </span>
          <div className="tool-modal__title">
            <span className="tool-modal__name">
              Shell #{shell.id} — {shell.ip}
            </span>
            <span className="tool-modal__desc">
              {shell.type} · {shell.status}
              {shell.truncated ? ' · output truncated' : ''}
            </span>
          </div>
          <button
            type="button"
            className={`shell-term__toggle ${
              shell.agent_allowed ? 'is-on' : ''
            }`}
            disabled={togglingAgent || gone}
            onClick={() => void toggleAgent()}
            title="Allow the agent to run commands on this shell"
          >
            Agent: {shell.agent_allowed ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            className="shell-term__kill"
            disabled={killing || gone}
            onClick={() => void kill()}
            title="Close and remove this shell session"
          >
            <Trash2 size={12} /> {killing ? 'KILLING' : 'KILL'}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close shell window"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="shell-term" onClick={focusInput}>
          <div
            className="shell-term__screen"
            ref={scrollRef}
            onScroll={onScroll}
          >
            {blocks.map((block) => {
              if (block.kind === 'out') {
                if (!ansi) {
                  return (
                    <span key={block.id}>{stripAnsi(block.text)}</span>
                  );
                }
                return (
                  <span key={block.id}>
                    {ansiSpans(block.text).map((span, index) => (
                      <span
                        key={index}
                        style={{
                          color: span.fg,
                          backgroundColor: span.bg,
                          fontWeight: span.bold ? 600 : undefined,
                        }}
                      >
                        {span.text}
                      </span>
                    ))}
                  </span>
                );
              }
              if (block.kind === 'auto') {
                return (
                  <span key={block.id} className="shell-term__auto">
                    {stripAnsi(block.text)}
                  </span>
                );
              }
              return (
                <span
                  key={block.id}
                  className={`shell-term__${block.kind}`}
                >
                  {block.text}
                </span>
              );
            })}
            {shell.connected && !gone ? (
              <span className="shell-term__prompt-line">
                <span className="shell-term__prompt">{shell.prompt}</span>
                <input
                  ref={inputRef}
                  className="shell-term__input"
                  value={input}
                  aria-label={`Shell ${shell.id} input`}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  onChange={(event) => {
                    setInput(event.target.value);
                    stickRef.current = true;
                  }}
                  onKeyDown={onInputKeyDown}
                  style={{
                    width: `${Math.max(1, input.length)}ch`,
                  }}
                />
              </span>
            ) : (
              <span className="shell-term__system">
                {gone ? 'Shell session closed.' : 'Session disconnected.'}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
