import type { DataBundle } from './types';

/** Placeholder bundle shown while the live session bundle is loading. */
export const emptyBundle: DataBundle = {
  source: 'live',
  meta: {
    name: '',
    id: '',
    created: '',
    updated: '',
    target: '',
    notes: '',
    mode: 'agent',
  },
  stats: {
    messages: 0,
    assistant: 0,
    toolMessages: 0,
    userPrompts: 0,
    toolCalls: 0,
    consoleSegments: 0,
    apiTokens: 0,
    sessionBytes: 0,
    files: 0,
  },
  entities: [],
  reports: [],
  files: [],
  chat: { items: [], total: 0, nextBefore: null },
  terminal: { lines: [], total: 0 },
  tools: { items: [], total: 0 },
  events: [],
  toolNames: [],
};
