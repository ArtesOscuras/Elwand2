const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export interface UiPreferences {
  scheme?: 'light' | 'dark';
  text_scale?: number;
  inspector_open?: boolean;
  terminal_open?: boolean;
  inspector_width?: number;
  terminal_height?: number;
  graph_hidden_status_codes?: number[];
  graph_hidden_size_range?: string;
  window_width?: number;
  window_height?: number;
}

async function readResponse(response: Response): Promise<UiPreferences> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof payload === 'object' && payload && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `${response.status} ${response.statusText}`;
    throw new Error(message);
  }
  return (payload ?? {}) as UiPreferences;
}

export async function loadUiPreferences(): Promise<UiPreferences> {
  const response = await fetch(`${BASE}/api/ui-preferences`, {
    headers: { Accept: 'application/json' },
  });
  return readResponse(response);
}

export async function saveUiPreferences(
  preferences: UiPreferences,
  keepalive = false,
): Promise<UiPreferences> {
  const response = await fetch(`${BASE}/api/ui-preferences`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(preferences),
    keepalive,
  });
  return readResponse(response);
}
