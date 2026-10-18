/**
 * Tiny dependency-free logger with per-request scopes and timings.
 *
 * Level comes from MOVY_LOG (or LOG_LEVEL), default "info".
 *   MOVY_LOG=debug bun start     # per-provider timings, cache hits, every hop
 *   MOVY_LOG=warn  bun start     # only failures
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const DIM = '\x1b[2m';
const RESET = '\x1b[0m';
const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that shares the parent's fields (e.g. a request id) with a nested scope. */
  child(scope: string, fields?: LogFields): Logger;
}

function envLevel(): number {
  const raw = (Bun.env.MOVY_LOG ?? Bun.env.LOG_LEVEL ?? 'info').toString().toLowerCase();
  return LEVELS[raw as LogLevel] ?? LEVELS.info;
}

let threshold = envLevel();

/** Re-reads MOVY_LOG; handy in tests. */
export function refreshLogLevel(): void {
  threshold = envLevel();
}

export function isLevelEnabled(level: LogLevel): boolean {
  return LEVELS[level] >= threshold;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function timestamp(): string {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function formatValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value === '' || /[\s"=]/.test(value) ? JSON.stringify(value) : value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value instanceof Error) return JSON.stringify(value.message);
  if (Array.isArray(value)) return JSON.stringify(value.length > 8 ? [...value.slice(0, 8), `+${value.length - 8}`] : value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatFields(fields: LogFields | undefined): string {
  if (!fields) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    parts.push(`${key}=${formatValue(value)}`);
  }
  return parts.join(' ');
}

function emit(level: LogLevel, scope: string, message: string, fields?: LogFields): void {
  if (!isLevelEnabled(level)) return;

  const color = LEVEL_COLOR[level];
  let line = `${DIM}${timestamp()}${RESET} ${color}${level.toUpperCase().padEnd(5)}${RESET} ${DIM}${scope}${RESET} ${message}`;
  const rendered = formatFields(fields);
  if (rendered) line += ` ${DIM}${rendered}${RESET}`;

  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function createLogger(scope = 'movy', base: LogFields = {}): Logger {
  return {
    debug: (message, fields) => emit('debug', scope, message, { ...base, ...fields }),
    info: (message, fields) => emit('info', scope, message, { ...base, ...fields }),
    warn: (message, fields) => emit('warn', scope, message, { ...base, ...fields }),
    error: (message, fields) => emit('error', scope, message, { ...base, ...fields }),
    child: (childScope, fields) => createLogger(`${scope}:${childScope}`, { ...base, ...fields }),
  };
}

/** Root logger for the addon. */
export const log = createLogger('movy');

/** Returns a function that reports whole milliseconds since it was created. */
export function timer(): () => number {
  const start = performance.now();
  return () => Math.round(performance.now() - start);
}

/** Groups repeated error strings into `{ message: count }` for compact summaries. */
export function groupMessages(messages: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const message of messages) out[message] = (out[message] ?? 0) + 1;
  return out;
}
