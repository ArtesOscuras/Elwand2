// ANSI helpers ported from the original Tk ShellDetailView (_append_ansi_text
// / _strip_ansi_codes). The reverse shell view renders 16-colour SGR output.

export interface AnsiSpan {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
}

const ANSI_FG: Record<number, string> = {
  30: '#555555',
  31: '#f44747',
  32: '#00cc66',
  33: '#ce9178',
  34: '#5ba3ec',
  35: '#c586c0',
  36: '#4ec9b0',
  37: '#ffffff',
  90: '#888888',
  91: '#ff6b6b',
  92: '#4cdf8b',
  93: '#e5c07b',
  94: '#7fc6f0',
  95: '#d4a0d4',
  96: '#70d4c8',
  97: '#ffffff',
};

const ANSI_BG: Record<number, string> = {
  40: '#1a1a1a',
  41: '#5c1a1a',
  42: '#1a3c1a',
  43: '#4c3c1a',
  44: '#1a2a4c',
  45: '#3c1a4c',
  46: '#1a3c3c',
  47: '#555555',
  100: '#333333',
  101: '#7c2a2a',
  102: '#2a5c2a',
  103: '#6c5c2a',
  104: '#2a4a7c',
  105: '#5c2a7c',
  106: '#2a5c5c',
  107: '#888888',
};

export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\].*?(\x07|\x1b\\)/gs, '')
    .replace(/\x07/g, '')
    .replace(/\x1b\[[?0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b[^[\]]/g, '')
    .replace(/\x1b$/g, '');
}

export function ansiSpans(input: string): AnsiSpan[] {
  let text = input
    .replace(/\x1b\].*?(\x07|$)/gs, '')
    .replace(/\x07/g, '')
    .replace(/\x1b[^[\]]/g, '')
    .replace(/\x1b$/g, '');
  const parts = text.split(/(\x1b\[[?0-9;]*[a-zA-Z])/g);
  const spans: AnsiSpan[] = [];
  let fg: string | undefined;
  let bg: string | undefined;
  let bold = false;
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('\x1b[')) {
      const match = part.match(/\x1b\[([?0-9;]*)m/);
      if (!match) continue;
      const params = match[1];
      if (!params) {
        fg = undefined;
        bg = undefined;
        bold = false;
        continue;
      }
      for (const raw of params.split(';')) {
        if (!raw) continue;
        const code = Number(raw);
        if (code === 0) {
          fg = undefined;
          bg = undefined;
          bold = false;
        } else if (code === 1) {
          bold = true;
        } else if (code >= 30 && code <= 37) {
          fg = ANSI_FG[code];
        } else if (code >= 40 && code <= 47) {
          bg = ANSI_BG[code];
        } else if (code >= 90 && code <= 97) {
          fg = ANSI_FG[code];
        } else if (code >= 100 && code <= 107) {
          bg = ANSI_BG[code];
        }
      }
      continue;
    }
    spans.push({ text: part, fg, bg, bold });
  }
  return spans;
}
