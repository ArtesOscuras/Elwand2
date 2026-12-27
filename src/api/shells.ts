const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export interface ShellSession {
  id: number;
  ip: string;
  source_port: number;
  listener_port: number;
  connected_at: string;
  last_active: string;
  status: string;
  type: string;
  os: string;
  active: boolean;
  connected: boolean;
  agent_allowed: boolean;
  truncated: boolean;
  buffer_chars: number;
  prompt: string;
  raw_capable: boolean;
}

export interface ShellSegment {
  text: string;
  auto: boolean;
}

export interface ShellOutput {
  ok: boolean;
  shell: ShellSession;
  segments: ShellSegment[];
  agent_cmd: string;
  buffer_chars: number;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs = 8000,
): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${BASE}${path}`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
      ...options,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        typeof payload === 'object' && payload && 'error' in payload
          ? String((payload as { error: unknown }).error)
          : `${response.status} ${response.statusText}`;
      throw new Error(message);
    }
    return payload as T;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function loadShells(): Promise<ShellSession[]> {
  const payload = await request<{ shells?: ShellSession[] }>('/api/shells');
  return payload.shells ?? [];
}

export async function drainShell(
  id: number,
  chars = 50000,
): Promise<ShellOutput> {
  return request<ShellOutput>(
    `/api/shells/output?id=${encodeURIComponent(id)}&chars=${chars}`,
    {},
    5000,
  );
}

export type ShellSendMode = 'command' | 'raw' | 'interrupt' | 'resize';

export async function sendShellInput(
  id: number,
  mode: ShellSendMode,
  data = '',
  extra: { rows?: number; cols?: number } = {},
): Promise<{ ok: boolean; error?: string; shell?: ShellSession }> {
  return request('/api/shells/send', {
    method: 'POST',
    body: JSON.stringify({ id, mode, data, ...extra }),
  });
}

export async function setShellAgent(
  id: number,
  enabled?: boolean,
): Promise<{ ok: boolean; id: number; agent_allowed: boolean }> {
  return request('/api/shells/agent', {
    method: 'POST',
    body: JSON.stringify(
      enabled === undefined ? { id } : { id, enabled },
    ),
  });
}

export async function closeShell(
  id: number,
): Promise<{ ok: boolean; shells: ShellSession[] }> {
  return request('/api/shells/close', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
}
