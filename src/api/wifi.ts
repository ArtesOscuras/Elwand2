const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export interface WifiPlatform {
  linux: boolean;
  macos: boolean;
  monitor_supported: boolean;
  capture_supported: boolean;
  injection_supported: boolean;
}

export interface WifiInterfaceInfo {
  name: string;
  usb: boolean;
  enabled: boolean;
  active: boolean;
  available: boolean;
  injection: boolean;
  state: string;
}

export interface WifiNetwork {
  ssid: string;
  bssid: string;
  signal: number;
  signal_dbm: number | null;
  security: string;
  pmf?: string | null;
  chan: number;
  freq: string;
  devices: string[];
  device: string;
  stale: boolean;
  last_seen?: number;
}

export interface WifiProbe {
  mac: string;
  ssids: string[];
  bssids: string[];
  signal: number | null;
  last_seen: number;
  stale: boolean;
}

export interface WifiStats {
  networks: number;
  probes: number;
  handshakes: number;
  beacons_seen: number;
  probes_seen?: number;
  data_seen: number;
  other_seen?: number;
}

export interface WifiDefaults {
  deauth: Record<string, number>;
  csa: Record<string, number>;
}

export interface WifiSnapshot {
  platform: WifiPlatform;
  monitor_running: boolean;
  monitor_ifaces: string[];
  monitor_iface_label: string;
  locked_channel: number | null;
  last_error: string;
  scanning: boolean;
  scan_error: string;
  interfaces: WifiInterfaceInfo[];
  networks: WifiNetwork[];
  monitor_networks: WifiNetwork[];
  probes: WifiProbe[];
  stats: WifiStats;
  defaults: WifiDefaults;
  server_time: number;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      typeof payload === 'object' && payload && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `${response.status} ${response.statusText}`,
    );
  }
  return payload as T;
}

export async function loadWifiSnapshot(
  iface?: string | null,
): Promise<WifiSnapshot> {
  const query = iface ? `?iface=${encodeURIComponent(iface)}` : '';
  return request<WifiSnapshot>(`/api/wifi${query}`);
}

export async function lockWifiChannel(
  channel: number | null,
): Promise<WifiSnapshot> {
  return request<WifiSnapshot>('/api/wifi/channel', {
    method: 'POST',
    body: JSON.stringify({ channel }),
  });
}
