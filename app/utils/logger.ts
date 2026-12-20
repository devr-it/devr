import { redactSecrets } from './redact';

/*
 * Console logging with levels and scopes. Every message passes through
 * redactSecrets, so a key inside a provider's error text never reaches a log.
 * The level comes from VITE_LOG_LEVEL (default: debug in development, info
 * otherwise); production never goes below info.
 */

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'none';

type Write = (...parts: unknown[]) => void;

export interface Logger {
  trace: Write;
  debug: Write;
  info: Write;
  warn: Write;
  error: Write;
  setLevel(level: LogLevel): void;
}

const RANK: Record<LogLevel, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4, none: 5 };

const BADGE: Record<Exclude<LogLevel, 'none'>, { background: string; ansi: string }> = {
  trace: { background: '#6b7280', ansi: '90' },
  debug: { background: '#6b7280', ansi: '90' },
  info: { background: '#2563eb', ansi: '34' },
  warn: { background: '#d97706', ansi: '33' },
  error: { background: '#dc2626', ansi: '31' },
};

const configured = import.meta.env.VITE_LOG_LEVEL as LogLevel | undefined;

let threshold: LogLevel = configured && configured in RANK ? configured : import.meta.env.DEV ? 'debug' : 'info';

function setLevel(level: LogLevel) {
  if (import.meta.env.PROD && RANK[level] < RANK.info) {
    return;
  }

  threshold = level;
}

/** Joins the parts like console.log would, then removes anything that looks like a secret. */
export function formatParts(parts: unknown[]): string {
  const text = parts
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }

      if (part instanceof Error) {
        return part.stack || `${part.name}: ${part.message}`;
      }

      try {
        return JSON.stringify(part);
      } catch {
        return String(part);
      }
    })
    .join(' ');

  return redactSecrets(text);
}

function write(level: Exclude<LogLevel, 'none'>, scope: string | undefined, parts: unknown[]) {
  if (threshold === 'none' || RANK[level] < RANK[threshold]) {
    return;
  }

  const message = formatParts(parts);
  const label = level.toUpperCase();
  const badge = BADGE[level];

  if (typeof window !== 'undefined') {
    const css = `background:${badge.background};color:#fff;border-radius:3px;padding:0 4px`;
    console.log(`%c${label}%c${scope ? ` ${scope}` : ''}`, css, 'color:#6b7280', message);
  } else {
    console.log(`\x1b[${badge.ansi}m${label}\x1b[0m${scope ? ` [${scope}]` : ''}`, message);
  }
}

export function createScopedLogger(scope?: string): Logger {
  return {
    trace: (...parts) => write('trace', scope, parts),
    debug: (...parts) => write('debug', scope, parts),
    info: (...parts) => write('info', scope, parts),
    warn: (...parts) => write('warn', scope, parts),
    error: (...parts) => write('error', scope, parts),
    setLevel,
  };
}

export const logger = createScopedLogger();

export const renderLogger = createScopedLogger('Render');

/** Notable things the person did or the app noticed: imports, connections, chat results. */
export const eventLogger = createScopedLogger('Events');
