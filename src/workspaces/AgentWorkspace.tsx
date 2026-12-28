import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bot, Sparkles } from 'lucide-react';
import type { ChatItem, ChatMessage, Entity, SchemeId, ToolCall } from '../types';
import type { SessionStats } from '../data/types';
import { ToolCard } from '../components/agent/ToolCard';
import { ToolRun } from '../components/agent/ToolRun';
import { PromptBar } from '../components/agent/PromptBar';
import { AgentActivityPanel, type AgentGraphEvent } from '../components/agent/AgentActivityPanel';
import { MarkdownDoc } from '../components/markdown/MarkdownDoc';
import { agentChat, agentCompact, agentStatus, agentStop, openAgentEvents } from '../api/agent';
import { loadSkills, setActiveSkillProfile } from '../api/skills';

type Mode = 'agent' | 'consultor';

type RenderItem =
  | { kind: 'message'; message: ChatMessage }
  | { kind: 'toolGroup'; tools: ToolCall[] };

function groupTools(items: ChatItem[]): RenderItem[] {
  const out: RenderItem[] = [];
  let batch: ToolCall[] = [];
  const flush = () => {
    if (!batch.length) return;
    out.push({ kind: 'toolGroup', tools: batch });
    batch = [];
  };
  for (const item of items) {
    if (item.kind === 'tool') {
      batch.push(item.tool);
    } else {
      flush();
      out.push({ kind: 'message', message: item.message });
    }
  }
  flush();
  return out;
}

const uid = () => Math.random().toString(36).slice(2, 9);
const clock = () =>
  new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const REFRESH_ON_RESULT_TOOLS = new Set([
  'inventory',
  'manage_object_connections',
  'manage_endpoint',
  'add_person',
  'delete_person',
  'add_user',
  'delete_user',
  'add_machine',
  'delete_machine',
  'add_domain',
  'delete_domain',
  'add_subdomain',
  'add_credential',
  'delete_credential',
  'add_hash',
  'delete_hash',
  'add_password',
  'delete_password',
]);

export function AgentWorkspace({
  onRunningChange,
  initialItems,
  stats,
  sessionId,
  live,
  modelLabel,
  running,
  contextPct,
  onContextPctChange,
  onTurnEnd,
  entities,
  scheme,
  tombstones,
  showTombstones,
  hiddenStatusCodes,
  hiddenSizeRange,
  sessionOrigin,
  graphOpen,
  endpointFocusEnabled,
  selectedId,
  onSelectEntity,
  onEditEntity,
  onRefresh,
}: {
  onRunningChange: (running: boolean) => void;
  initialItems: ChatItem[];
  stats: SessionStats;
  sessionId: string;
  live: boolean;
  modelLabel: string;
  running?: boolean;
  contextPct?: number | null;
  onContextPctChange?: (pct: number | null) => void;
  onTurnEnd?: () => void;
  entities: Entity[];
  scheme: SchemeId;
  tombstones?: Set<string>;
  showTombstones?: boolean;
  hiddenStatusCodes?: number[];
  hiddenSizeRange?: string;
  sessionOrigin?: string | null;
  graphOpen: boolean;
  endpointFocusEnabled: boolean;
  selectedId: string | null;
  onSelectEntity: (id: string, entity?: Entity) => void;
  onEditEntity: (id: string) => void;
  onRefresh?: () => void;
}) {
  const [items, setItems] = useState<ChatItem[]>(initialItems);
  const [graphEvent, setGraphEvent] = useState<AgentGraphEvent | null>(null);
  const [mode, setMode] = useState<Mode>('agent');
  const [profiles, setProfiles] = useState<
    { id: string; name: string; builtin: boolean }[]
  >([
    { id: 'agent', name: 'Agent', builtin: true },
    { id: 'investigator', name: 'Investigator', builtin: true },
  ]);
  const [activeProfile, setActiveProfile] = useState('agent');
  const [profileError, setProfileError] = useState('');
  const [profileWarning, setProfileWarning] = useState(false);
  const [busy, setBusy] = useState(Boolean(running));
  const [compacting, setCompacting] = useState(false);
  const [queueCount, setQueueCount] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const startingRef = useRef(false);
  const streamingIdRef = useRef<string | null>(null);
  const onTurnEndRef = useRef(onTurnEnd);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    onTurnEndRef.current = onTurnEnd;
  }, [onTurnEnd]);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const clearProfileWarning = () => {
    setProfileWarning(false);
  };

  useEffect(() => {
    let cancelled = false;
    void loadSkills()
      .then((payload) => {
        if (cancelled) return;
        setProfiles(
          payload.profiles.map((profile) => ({
            id: profile.id,
            name: profile.name,
            builtin: profile.builtin,
          })),
        );
        setActiveProfile(payload.active_profile);
      })
      .catch(() => {
        // Keep built-in fallback profiles if the API is unreachable.
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const changeProfile = async (nextProfile: string) => {
    if (!nextProfile || nextProfile === activeProfile) return;
    setProfileError('');
    try {
      const payload = await setActiveSkillProfile(nextProfile);
      setProfiles(
        payload.profiles.map((profile) => ({
          id: profile.id,
          name: profile.name,
          builtin: profile.builtin,
        })),
      );
      setActiveProfile(payload.active_profile);
      // The backend recalculates the XXH3 context hash in a separate thread
      // and pushes the deterministic context_warning event / status.
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : String(error));
    }
  };

  const compactContext = async () => {
    if (busy || compacting) return;
    setProfileError('');
    setCompacting(true);
    try {
      await agentCompact(sessionId);
    } catch (error) {
      setCompacting(false);
      setProfileError(error instanceof Error ? error.message : String(error));
    }
  };

  // The backend owns the turn lifecycle; remounting this workspace (after
  // visiting another window) must recover a turn that is still running even
  // though its original turn_start/turn_end SSE events were missed.
  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      try {
        const status = await agentStatus(sessionId);
        if (cancelled) return;
        if (status.context_pct !== undefined) {
          onContextPctChange?.(
            typeof status.context_pct === 'number' ? status.context_pct : null,
          );
        }
        if (typeof status.context_warning === 'boolean') {
          setProfileWarning(status.context_warning);
        }
        if (typeof status.compacting === 'boolean') {
          setCompacting(status.compacting);
        }
        if (typeof status.queue_count === 'number') {
          setQueueCount(status.queue_count);
        }
        if (startingRef.current) return;
        const isRunning = Boolean(status.running);
        setBusy(isRunning);
        onRunningChange(isRunning);
      } catch {
        // Keep the last known state; the next poll will retry.
      }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId, onRunningChange, onContextPctChange]);

  useEffect(() => {
    if (running === undefined) return;
    if (startingRef.current) return;
    setBusy(Boolean(running));
  }, [running]);

  useEffect(() => {
    const source = openAgentEvents(sessionId, (event) => {
      const finishStreaming = () => {
        const id = streamingIdRef.current;
        if (!id) return;
        setItems((prev) =>
          prev.map((item) =>
            item.kind === 'message' && item.message.id === id
              ? { ...item, message: { ...item.message, streaming: false } }
              : item,
          ),
        );
        streamingIdRef.current = null;
      };

      if (event.type === 'turn_start') {
        setBusy(true);
        setGraphEvent(null);
        stickRef.current = true;
        return;
      }
      if (event.type === 'queue') {
        setQueueCount(typeof event.count === 'number' ? event.count : 0);
        return;
      }
      if (event.type === 'user_message') {
        const content = event.content ?? event.text ?? '';
        if (!content) return;
        const messageId = event.id || uid();
        stickRef.current = true;
        setItems((prev) => {
          if (
            prev.some(
              (item) => item.kind === 'message' && item.message.id === messageId,
            )
          ) {
            return prev;
          }
          return [
            ...prev,
            {
              kind: 'message',
              message: {
                id: messageId,
                role: 'user',
                text: content,
                time: clock(),
              },
            },
          ];
        });
        return;
      }
      if (event.type === 'assistant_delta') {
        const delta = event.text ?? '';
        if (!delta) return;
        setBusy(true);
        if (!streamingIdRef.current) {
          const id = uid();
          streamingIdRef.current = id;
          setItems((prev) => [
            ...prev,
            {
              kind: 'message',
              message: {
                id,
                role: 'assistant',
                text: delta,
                time: clock(),
                streaming: true,
              },
            },
          ]);
        } else {
          const id = streamingIdRef.current;
          setItems((prev) =>
            prev.map((item) =>
              item.kind === 'message' && item.message.id === id
                ? {
                    ...item,
                    message: { ...item.message, text: item.message.text + delta },
                  }
                : item,
            ),
          );
        }
        return;
      }
      if (event.type === 'assistant_flush') {
        finishStreaming();
        return;
      }
      if (event.type === 'tool_start') {
        setBusy(true);
        const toolId = event.id || uid();
        setGraphEvent({
          id: toolId,
          name: event.name || 'tool',
          phase: 'running',
          args: event.args || '',
          engine: event.engine || undefined,
          query: event.query || undefined,
          num_results: event.num_results,
          results: event.results,
          result_count: event.result_count,
          duration_ms: event.duration_ms,
          origin: event.origin || undefined,
          path: event.path || undefined,
          method: event.method || undefined,
          browser: event.browser || undefined,
          cookies: event.cookies,
          content_type: event.content_type || undefined,
          body_preview: event.body_preview || undefined,
          url: event.url || undefined,
          command: event.command || undefined,
          shell_action: event.shell_action || undefined,
          shell_id: event.shell_id ?? undefined,
          started_at: event.started_at,
          exit_code: event.exit_code,
          proxy_requests: event.proxy_requests,
          progress_text: event.progress_text || undefined,
          browser_url: event.browser_url || undefined,
          browser_steps: [],
          inventory_action: event.inventory_action || undefined,
          inventory_param: event.inventory_param || undefined,
          inventory_object: event.inventory_object || undefined,
          inventory_details: event.inventory_details || undefined,
          inventory_footer: event.inventory_footer || undefined,
          endpoint_action: event.endpoint_action || undefined,
          endpoint_scheme: event.endpoint_scheme || undefined,
          endpoint_path: event.endpoint_path || undefined,
          endpoint_note: event.endpoint_note || undefined,
          endpoint_footer: event.endpoint_footer || undefined,
          file_path: event.file_path || undefined,
        });
        setItems((prev) =>
          prev.some((item) => item.kind === 'tool' && item.tool.id === toolId)
            ? prev
            : [
                ...prev,
                {
                  kind: 'tool',
                  tool: {
                    id: toolId,
                    name: event.name || 'tool',
                    args: event.args || '',
                    output: '',
                    status: 'running',
                    duration: '—',
                  },
                },
              ],
        );
        return;
      }
      if (event.type === 'browser_step') {
        setGraphEvent((current) => {
          if (!current || current.name !== 'browser') return current;
          if (event.id && current.id !== event.id) return current;
          const action = event.action || '';
          const detail = event.detail || '';
          const steps =
            action || detail
              ? [...(current.browser_steps ?? []), { action, detail }].slice(-3)
              : (current.browser_steps ?? []);
          return {
            ...current,
            browser_url: event.url || current.browser_url,
            browser_steps: steps,
          };
        });
        return;
      }
      if (event.type === 'tool_result') {
        setBusy(true);
        const toolId = event.id || '';
        const resolvedToolId = toolId || uid();
        setGraphEvent((current) => {
          const phase = event.status === 'error' ? 'error' : 'done';
          if (current && current.id === resolvedToolId) {
            return {
              ...current,
              phase,
              output: event.output || '',
              results: event.results ?? current.results,
              result_count: event.result_count ?? current.result_count,
              duration_ms: event.duration_ms ?? current.duration_ms,
              command: event.command ?? current.command,
              shell_action: event.shell_action ?? current.shell_action,
              shell_id: event.shell_id ?? current.shell_id,
              started_at: event.started_at ?? current.started_at,
              exit_code: event.exit_code ?? current.exit_code,
              proxy_requests: event.proxy_requests ?? current.proxy_requests,
              progress_text: event.progress_text ?? current.progress_text,
              browser: event.browser ?? current.browser,
              browser_url: event.browser_url ?? current.browser_url,
              inventory_action: event.inventory_action ?? current.inventory_action,
              inventory_param: event.inventory_param ?? current.inventory_param,
              inventory_object: event.inventory_object ?? current.inventory_object,
              inventory_details: event.inventory_details ?? current.inventory_details,
              inventory_footer: event.inventory_footer ?? current.inventory_footer,
              endpoint_action: event.endpoint_action ?? current.endpoint_action,
              endpoint_scheme: event.endpoint_scheme ?? current.endpoint_scheme,
              endpoint_path: event.endpoint_path ?? current.endpoint_path,
              endpoint_note: event.endpoint_note ?? current.endpoint_note,
              endpoint_footer: event.endpoint_footer ?? current.endpoint_footer,
              file_path: event.file_path ?? current.file_path,
            };
          }
          return {
            id: resolvedToolId,
            name: event.name || 'tool',
            phase,
            args: event.args || '',
            output: event.output || '',
            engine: event.engine || undefined,
            query: event.query || undefined,
            num_results: event.num_results,
            results: event.results,
            result_count: event.result_count,
            duration_ms: event.duration_ms,
            origin: event.origin || undefined,
            path: event.path || undefined,
            method: event.method || undefined,
            browser: event.browser || undefined,
            cookies: event.cookies,
            content_type: event.content_type || undefined,
            body_preview: event.body_preview || undefined,
            url: event.url || undefined,
            command: event.command || undefined,
            shell_action: event.shell_action || undefined,
            shell_id: event.shell_id ?? undefined,
            started_at: event.started_at,
            exit_code: event.exit_code,
            proxy_requests: event.proxy_requests,
            progress_text: event.progress_text || undefined,
            browser_url: event.browser_url || undefined,
            browser_steps: [],
            inventory_action: event.inventory_action || undefined,
            inventory_param: event.inventory_param || undefined,
            inventory_object: event.inventory_object || undefined,
            inventory_details: event.inventory_details || undefined,
            inventory_footer: event.inventory_footer || undefined,
            endpoint_action: event.endpoint_action || undefined,
            endpoint_scheme: event.endpoint_scheme || undefined,
            endpoint_path: event.endpoint_path || undefined,
            endpoint_note: event.endpoint_note || undefined,
            endpoint_footer: event.endpoint_footer || undefined,
            file_path: event.file_path || undefined,
          };
        });
        setItems((prev) => {
          const found = prev.some(
            (item) => item.kind === 'tool' && item.tool.id === toolId,
          );
          if (!found) {
            return [
              ...prev,
              {
                kind: 'tool',
                tool: {
                  id: toolId || uid(),
                  name: event.name || 'tool',
                  args: event.args || '',
                  output: event.output || '',
                  status: event.status === 'error' ? 'error' : 'done',
                  duration: '—',
                },
              },
            ];
          }
          return prev.map((item) =>
            item.kind === 'tool' && item.tool.id === toolId
              ? {
                  ...item,
                  tool: {
                    ...item.tool,
                    output: event.output || '',
                    status: event.status === 'error' ? 'error' : 'done',
                  },
                }
              : item,
          );
        });
        if (
          event.status !== 'error' &&
          event.name &&
          REFRESH_ON_RESULT_TOOLS.has(event.name)
        ) {
          onRefreshRef.current?.();
        }
        return;
      }
      if (event.type === 'turn_end') {
        finishStreaming();
        setBusy(false);
        setGraphEvent(null);
        onTurnEndRef.current?.();
        return;
      }
      if (event.type === 'turn_error') {
        finishStreaming();
        setBusy(false);
        setGraphEvent(null);
        setItems((prev) => [
          ...prev,
          {
            kind: 'message',
            message: {
              id: uid(),
              role: 'system',
              text: `agent error · ${event.error || 'unknown error'}`,
              time: clock(),
            },
          },
        ]);
        return;
      }
      if (event.type === 'turn_stopped') {
        finishStreaming();
        setBusy(false);
        setGraphEvent(null);
        setItems((prev) => [
          ...prev,
          {
            kind: 'message',
            message: { id: uid(), role: 'system', text: 'turn stopped by user', time: clock() },
          },
        ]);
        return;
      }
      if (event.type === 'context') {
        onContextPctChange?.(
          typeof event.context_pct === 'number' ? event.context_pct : null,
        );
        return;
      }
      if (event.type === 'context_warning') {
        setProfileWarning(Boolean(event.warning));
        return;
      }
      if (event.type === 'compaction_start') {
        setCompacting(true);
        setItems((prev) => [
          ...prev,
          {
            kind: 'message',
            message: {
              id: uid(),
              role: 'system',
              text: 'compacting context…',
              time: clock(),
            },
          },
        ]);
        return;
      }
      if (event.type === 'compaction_end') {
        setCompacting(false);
        setGraphEvent(null);
        if (event.ok) clearProfileWarning();
        const message =
          event.message ||
          (event.ok ? 'Context compacted' : 'Compaction skipped.');
        setItems((prev) => [
          ...prev,
          {
            kind: 'message',
            message: {
              id: uid(),
              role: 'system',
              text: message,
              time: clock(),
            },
          },
        ]);
        onTurnEndRef.current?.();
        return;
      }
      if (event.type === 'status') {
        setBusy(Boolean(event.running));
      }
    });
    return () => source.close();
  }, [sessionId, onContextPctChange]);

  useEffect(() => {
    onRunningChange(busy);
  }, [busy, onRunningChange]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const updateMessage = (id: string, patch: { text?: string; streaming?: boolean }) => {
    setItems((prev) =>
      prev.map((item) =>
        item.kind === 'message' && item.message.id === id
          ? { ...item, message: { ...item.message, ...patch } }
          : item,
      ),
    );
  };

  const runTurn = async (text: string) => {
    clearProfileWarning();
    stickRef.current = true;
    const messageId = uid();
    setItems((prev) => [
      ...prev,
      {
        kind: 'message',
        message: { id: messageId, role: 'user', text, time: clock() },
      },
    ]);
    if (!busy) {
      startingRef.current = true;
      setBusy(true);
    }
    try {
      const result = await agentChat(sessionId, text, mode, messageId);
      startingRef.current = false;
      if (typeof result.queue_count === 'number') {
        setQueueCount(result.queue_count);
      } else if (result.queued) {
        setQueueCount((count) => count + 1);
      }
      if (result.queued) setBusy(true);
    } catch (error) {
      startingRef.current = false;
      let stillRunning = false;
      try {
        const status = await agentStatus(sessionId);
        stillRunning = Boolean(status.running);
        if (typeof status.queue_count === 'number') {
          setQueueCount(status.queue_count);
        }
      } catch {
        stillRunning = false;
      }
      setBusy(stillRunning);
      setItems((prev) => [
        ...prev,
        {
          kind: 'message',
          message: {
            id: uid(),
            role: 'system',
            text: `agent error · ${error instanceof Error ? error.message : String(error)}`,
            time: clock(),
          },
        },
      ]);
    }
  };

  const stop = () => {
    void agentStop(sessionId);
  };

  const renderItems = useMemo(() => groupTools(items), [items]);

  return (
    <div className={`agent${graphOpen ? '' : ' is-viz-closed'}`}>
      <div className="agent__conversation">
      <div
        className={`agent__warning ${profileWarning ? '' : 'is-hidden'}`}
        role="status"
        aria-live="polite"
        aria-hidden={!profileWarning}
      >
        <AlertTriangle size={14} strokeWidth={1.9} />
        <span>
          Profile or skills changed: the effective context no longer matches the
          XXH3 hash captured after the last model response, so the cached context
          will miss and token cost increases significantly. Compact the context
          before continuing, or send a prompt to continue. This warning clears
          after compaction, when you send a prompt, or when the active profile
          and skills match the captured context again.
        </span>
      </div>

      <div className="chat" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat__inner">
          {renderItems.length === 0 ? (
            <div className="empty">No messages yet</div>
          ) : null}
          {renderItems.map((item) =>
            item.kind === 'toolGroup' ? (
              item.tools.length === 1 ? (
                <ToolCard key={item.tools[0].id} tool={item.tools[0]} />
              ) : (
                <ToolRun key={`run-${item.tools[0].id}`} tools={item.tools} />
              )
            ) : item.message.role === 'system' ? (
              <div className="msg msg--system" key={item.message.id}>
                {item.message.text}
              </div>
            ) : item.message.role === 'user' ? (
              <div className="msg msg--user" key={item.message.id}>
                <div className="msg__bubble">{item.message.text}</div>
              </div>
            ) : (
              <div
                className={`msg msg--assistant${
                  item.message.streaming ? ' is-streaming' : ' is-complete'
                }`}
                key={item.message.id}
              >
                <div className="assistant-text">
                  <MarkdownDoc content={item.message.text} className="chat-md" />
                  {item.message.streaming ? <span className="stream-cursor" /> : null}
                </div>
              </div>
            ),
          )}
        </div>
      </div>

      <PromptBar
        key={`live:${sessionId}`}
        mode={mode}
        busy={busy}
        compacting={compacting}
        contextPct={contextPct}
        draftKey={`live:${sessionId}`}
        profiles={profiles}
        activeProfile={activeProfile}
        profileError={profileError}
        queueCount={queueCount}
        onModeChange={setMode}
        onProfileChange={(profile) => void changeProfile(profile)}
        onCompact={() => void compactContext()}
        onSubmit={(text) => void runTurn(text)}
        onStop={stop}
      />
      </div>

      {graphOpen ? (
        <AgentActivityPanel
          sessionId={sessionId}
          live={live}
          entities={entities}
          scheme={scheme}
          tombstones={tombstones}
          showTombstones={showTombstones}
          hiddenStatusCodes={hiddenStatusCodes}
          hiddenSizeRange={hiddenSizeRange}
          sessionOrigin={sessionOrigin}
          selectedId={selectedId}
          endpointFocusEnabled={endpointFocusEnabled}
          onSelect={onSelectEntity}
          onEditEntity={onEditEntity}
          graphEvent={graphEvent}
          onRefresh={onRefresh}
        />
      ) : null}
    </div>
  );
}
