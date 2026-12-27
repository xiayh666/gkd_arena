// print and printErr deliver one line without its terminating newline.
// Keep text verbatim for copying. Only the display consumes ANSI sequences.
type Style = {
  color?: string; backgroundColor?: string; fontWeight?: number;
  fontStyle?: 'italic'; textDecoration?: 'underline';
};
type Span = {text: string; style: Style};
export const logLevels = ['debug', 'info', 'warn', 'error'] as const;
export const levelNames = {debug:'调试', info:'信息', warn:'警告', error:'错误'};
export type LogLevel = (typeof logLevels)[number];
export type ConsoleLine = {
  id:number; robot:string; text:string; group:number; repeat:number; level:LogLevel;
  stream:'stdout'|'stderr'|'warning'; spans:readonly Span[];
};
export type ControllerLine = ConsoleLine & {stream: 'stdout' | 'stderr'};
export type ConsoleSnapshot = {
  level: LogLevel;
  output: readonly ControllerLine[];
  diagnostics: readonly ConsoleLine[];
  discarded: {output: number; diagnostics: number};
};

const palette = [
  '#333333','#b3261e','#28733c','#885900','#345ca8','#8b4192','#006d75','#686868',
  '#595959','#d22222','#14823d','#aa6d00','#245ece','#ac38ae','#007f8a','#767676',
];
function indexedColor(index: number) {
  if (!Number.isInteger(index) || index < 0 || index > 255) return;
  if (index < 16) return palette[index];
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return 'rgb(' + [gray, gray, gray].join(',') + ')';
  }
  const level = [0, 95, 135, 175, 215, 255];
  const cube = index - 16;
  return 'rgb(' + [level[Math.floor(cube / 36)], level[Math.floor(cube / 6) % 6], level[cube % 6]].join(',') + ')';
}

function attributes(previous:Style, codes:string) {
  let style = {...previous};
  const values = codes.split(';').map(Number);
  for (let i = 0; i < values.length; i++) {
    const code = values[i];
    if (code === 0) style = {};
    else if (code === 1 || code === 22) style.fontWeight = code === 1 ? 700 : undefined;
    else if (code === 3 || code === 23) style.fontStyle = code === 3 ? 'italic' : undefined;
    else if (code === 4 || code === 24) style.textDecoration = code === 4 ? 'underline' : undefined;
    else if (code === 39) style.color = undefined;
    else if (code === 49) style.backgroundColor = undefined;
    else if (code >= 30 && code <= 37) style.color = palette[code - 30];
    else if (code >= 90 && code <= 97) style.color = palette[code - 90 + 8];
    else if (code >= 40 && code <= 47) style.backgroundColor = palette[code - 40];
    else if (code >= 100 && code <= 107) style.backgroundColor = palette[code - 100 + 8];
    else if (code === 38 || code === 48) {
      const key = code === 38 ? 'color' : 'backgroundColor';
      const mode = values[++i];
      if (mode === 5) style[key] = indexedColor(values[++i]);
      else if (mode === 2) {
        const rgb = values.slice(i + 1, i + 4);
        if (rgb.length === 3 && rgb.every(value => value <= 255)) style[key] = 'rgb(' + rgb.join(',') + ')';
        i += 3;
      }
    }
  }
  return style;
}

// ANSI attributes survive newlines, independently for each robot and stream.
function format(text:string, initial:Style) {
  const spans: Span[] = [];
  let style = initial, offset = 0;
  for (const match of text.matchAll(/\x1b\[([\d;]*)m/g)) {
    const index = match.index!;
    if (offset < index) spans.push({text:text.slice(offset, index), style});
    style = attributes(style, match[1]);
    offset = index + match[0].length;
  }
  if (offset < text.length) spans.push({text:text.slice(offset), style});
  return {spans, style};
}

// Ignore only the logger's clock. The role, whitespace, body and any embedded
// numbers belong to the message. Plain output retains its stream's severity.
function describe(plain:string, stream:'stdout'|'stderr'|'warning') {
  if (stream === 'warning') return {message:plain, level:'warn' as const};
  const prefix = /^(\s*\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*)?\[\s*(debug|trace|info|warn|warning|error|critical|fatal)\s*\]/i.exec(plain);
  const tag = prefix?.[2].toLowerCase();
  const level:LogLevel = tag === 'trace' || tag === 'debug' ? 'debug'
    : tag === 'warn' || tag === 'warning' ? 'warn'
    : tag === 'info' || (!tag && stream === 'stdout') ? 'info' : 'error';
  return {level, message:prefix?.[1] ? plain.slice(prefix[1].length) : plain};
}

// A filter never joins two runs separated by a hidden record. Every retained
// line remains available for expansion and copying in its original order.
export function groupLines<T extends ConsoleLine>(lines:readonly T[]) {
  const groups:T[][] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    if (last && last[0].group === line.group) last.push(line);
    else groups.push([line]);
  }
  return groups;
}

class History<T extends ConsoleLine> {
  private readonly rows: T[] = [];
  private characters = 0;
  discarded = 0;
  push(row:T) {
    this.rows.push(row);
    this.characters += row.text.length;
    // Never cut through a line, an escape sequence or a Unicode character.
    while (this.rows.length > 500 || (this.rows.length > 1 && this.characters > 2_000_000)) {
      this.characters -= this.rows.shift()!.text.length;
      this.discarded++;
    }
  }
  snapshot() {return this.rows.slice();}
}

export const emptyConsole: ConsoleSnapshot = {level:'info', output:[], diagnostics:[], discarded:{output:0, diagnostics:0}};
export type ConsoleFeed = {
  subscribe: (listener:() => void) => () => void;
  snapshot: () => ConsoleSnapshot;
  setLogLevel?: (level:LogLevel) => void;
};

// This subscription belongs to the console. No physics frame or project
// rerender is needed for a log line, including before startup or during pause.
export class SimulationConsole implements ConsoleFeed {
  private readonly output = new History<ControllerLine>();
  private readonly diagnostics = new History<ConsoleLine>();
  private readonly styles = new Map<string, Style>();
  private readonly listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private current?: ConsoleSnapshot;
  private sequence = 0;
  private closed = false;
  private previous?: {robot:string; stream:string; level:LogLevel; message:string; group:number; repeat:number};

  constructor(private readonly changeLevel?:(level:LogLevel) => void, private level:LogLevel = emptyConsole.level) {}

  setLogLevel = (level:LogLevel) => {
    if (this.closed || this.level === level) return;
    this.changeLevel?.(level);
    this.level = level;
    this.current = undefined;
    this.cancel();
    this.publish();
  };

  append(robot:string, stream:'stdout'|'stderr'|'warning', text:string) {
    if (this.closed) return;
    const key = robot + '/' + stream;
    const {spans, style} = format(text, this.styles.get(key) ?? {});
    this.styles.set(key, style);
    const {level, message} = describe(spans.map(span => span.text).join(''), stream);
    const id = ++this.sequence;
    const last = this.previous;
    const same = last && last.robot === robot && last.stream === stream && last.level === level && last.message === message;
    const group = same ? last.group : id;
    const repeat = same ? last.repeat + 1 : 1;
    this.previous = {robot, stream, level, message, group, repeat};
    const row = {id, robot, text, level, group, repeat, spans};
    if (stream === 'warning') this.diagnostics.push({...row, stream});
    else this.output.push({...row, stream});
    this.current = undefined;
    if (this.listeners.size && this.timer === undefined) this.timer = setTimeout(this.publish, 50);
  }

  snapshot = (): ConsoleSnapshot => this.current ??= {
    level:this.level, output:this.output.snapshot(), diagnostics:this.diagnostics.snapshot(),
    discarded:{output:this.output.discarded, diagnostics:this.diagnostics.discarded},
  };

  subscribe = (listener:() => void) => {
    if (this.closed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.cancel();
    };
  };

  private cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private publish = () => {
    this.timer = undefined;
    for (const notify of this.listeners) notify();
  };
  close() {
    this.closed = true;
    if (this.timer !== undefined) {
      this.cancel();
      this.publish();
    }
    this.listeners.clear();
  }
}
