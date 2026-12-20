/*
 * Migration safety for full-stack apps (templates/node: Drizzle migrations in
 * drizzle/*.sql run when the server starts). Before an update goes live,
 * Devr reads the migrations the live database has not had yet and finds
 * statements that would lose data: dropped tables or columns, emptied tables,
 * narrowed column types, deletes without a WHERE, and renames written as a
 * drop plus an add (which is what drizzle-kit writes when it can't ask).
 *
 * Pure and dependency-free: the Studio, the browser and the worker (plain Node
 * with type stripping) all load it, so only erasable TypeScript is used.
 */

export type MigrationRisk =
  | 'drop-table'
  | 'drop-column'
  | 'truncate'
  | 'delete-all'
  | 'narrow-type'
  | 'rename-table'
  | 'rename-column'
  | 'drop-schema';

export interface MigrationFinding {
  /** File name without .sql, as drizzle names it (e.g. "0003_cool_name"). */
  migration: string;
  risk: MigrationRisk;
  table: string;
  column?: string;

  /** rename-*: the new, empty table or column that seems meant to replace it. */
  replacement?: string;
  fromType?: string;
  toType?: string;

  /** The statement, shortened. */
  statement: string;
}

export interface MigrationFile {
  name: string;
  sql: string;

  /** When drizzle-kit wrote it (ms, from its journal), if known. */
  when?: number;
}

export interface MigrationCheck {
  /** Migrations the live database has not had yet, oldest first. */
  pending: string[];
  findings: MigrationFinding[];

  /** Devr has no record of what already ran on the live database (apps published before this check). */
  baselineUnknown: boolean;
}

/** What Publish found, as the Studio sends it to the browser. */
export interface MigrationReview {
  /** Migrations the live database has not had yet. */
  pending: string[];
  baselineUnknown: boolean;
  findings: (MigrationFinding & { explanation: string })[];

  /** What to send to the chat to have the AI rewrite them safely; null when nothing is risky. */
  prompt: string | null;
}

/* ---------- reading files ---------- */

const MIGRATION_PATH = /^drizzle\/([^/]+)\.sql$/;

/**
 * drizzle/*.sql from a Studio snapshot ({ files: { "/home/project/drizzle/0001_x.sql": { type, content } } })
 * or from a plain { path: content } map, in the order drizzle runs them (its journal, else by name).
 */
export function migrationFilesFrom(snapshot: unknown, workDir = '/home/project'): MigrationFile[] {
  const raw = (snapshot as { files?: Record<string, unknown> } | null)?.files ?? snapshot;

  if (!raw || typeof raw !== 'object') {
    return [];
  }

  const prefix = `${workDir.replace(/\/+$/, '')}/`;
  const files = new Map<string, string>();

  let journal: string | null = null;

  for (const [rawPath, entry] of Object.entries(raw as Record<string, unknown>)) {
    const content =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object' && (entry as { type?: string }).type === 'file'
          ? (entry as { content?: unknown; isBinary?: boolean }).isBinary
            ? null
            : (entry as { content?: unknown }).content
          : null;

    if (typeof content !== 'string') {
      continue;
    }

    const path = rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath.replace(/^\/+/, '');

    if (path === 'drizzle/meta/_journal.json') {
      journal = content;
      continue;
    }

    const match = MIGRATION_PATH.exec(path);

    if (match) {
      files.set(match[1], content);
    }
  }

  const journalEntries = readJournal(journal);

  const names = [...files.keys()].sort((a, b) => {
    const left = journalEntries.get(a)?.order ?? Number.MAX_SAFE_INTEGER;
    const right = journalEntries.get(b)?.order ?? Number.MAX_SAFE_INTEGER;

    return left !== right ? left - right : a.localeCompare(b);
  });

  return names.map((name) => {
    const when = journalEntries.get(name)?.when;
    return when === undefined ? { name, sql: files.get(name)! } : { name, sql: files.get(name)!, when };
  });
}

function readJournal(text: string | null): Map<string, { order: number; when?: number }> {
  const result = new Map<string, { order: number; when?: number }>();

  if (!text) {
    return result;
  }

  try {
    const entries =
      (JSON.parse(text) as { entries?: { tag?: unknown; idx?: unknown; when?: unknown }[] }).entries ?? [];

    entries.forEach((entry, index) => {
      if (typeof entry?.tag === 'string') {
        result.set(entry.tag, {
          order: typeof entry.idx === 'number' ? entry.idx : index,
          ...(typeof entry.when === 'number' ? { when: entry.when } : {}),
        });
      }
    });
  } catch {
    // A broken journal: fall back to file names (drizzle's own names sort in order).
  }

  return result;
}

/**
 * Apps that went live before Devr recorded their database updates: the
 * migrations drizzle-kit wrote before the app first went live were part of its
 * first version, so they already ran. Later ones are checked.
 */
export function assumedApplied(files: MigrationFile[], liveAt: string | null): string[] {
  const live = liveAt ? new Date(liveAt).getTime() : Number.NaN;

  if (!Number.isFinite(live)) {
    return [];
  }

  return files.filter((file) => file.when !== undefined && file.when < live).map((file) => file.name);
}

/* ---------- splitting SQL ---------- */

/** Statements without comments, split on ";" and drizzle's breakpoints, ignoring both inside quotes. */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];

  let current = '';
  let index = 0;

  const push = () => {
    const text = current.replace(/\s+/g, ' ').trim();

    if (text) {
      statements.push(text);
    }

    current = '';
  };

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if (char === '-' && next === '-') {
      // "--> statement-breakpoint" ends a statement; other line comments are dropped.
      const end = sql.indexOf('\n', index);
      const comment = sql.slice(index, end === -1 ? sql.length : end);

      if (/^-->\s*statement-breakpoint/.test(comment)) {
        push();
      }

      current += ' ';
      index = end === -1 ? sql.length : end + 1;
      continue;
    }

    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', index + 2);
      current += ' ';
      index = end === -1 ? sql.length : end + 2;
      continue;
    }

    if (char === "'" || char === '"') {
      let end = index + 1;

      while (end < sql.length) {
        if (sql[end] === char) {
          if (sql[end + 1] === char) {
            end += 2;
            continue;
          }

          break;
        }

        end++;
      }

      current += sql.slice(index, end + 1);
      index = end + 1;
      continue;
    }

    if (char === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(index, index + 64));

      if (tag) {
        const end = sql.indexOf(tag[0], index + tag[0].length);
        const stop = end === -1 ? sql.length : end + tag[0].length;
        current += sql.slice(index, stop);
        index = stop;
        continue;
      }
    }

    if (char === ';') {
      push();
      index++;
      continue;
    }

    current += char;
    index++;
  }

  push();

  return statements;
}

/* ---------- names and types ---------- */

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;

/** "public"."notes" → notes; "Notes" keeps its case, an unquoted name is lower-cased like Postgres does. */
export function cleanName(raw: string): string {
  const parts = raw.match(new RegExp(IDENT, 'g')) ?? [raw];
  const last = parts[parts.length - 1];

  return last.startsWith('"') ? last.slice(1, -1).replace(/""/g, '"') : last.toLowerCase();
}

function namesIn(list: string): string[] {
  return (list.match(new RegExp(QUALIFIED, 'g')) ?? [])
    .filter((name) => !/^(cascade|restrict|only|if|exists|table)$/i.test(name))
    .map(cleanName);
}

/** Splits "a, b(1, 2), c" on top-level commas. */
function topLevel(text: string, separator = ','): string[] {
  const parts: string[] = [];

  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (quote) {
      if (char === quote) {
        quote = null;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
    } else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }

  parts.push(text.slice(start).trim());

  return parts.filter(Boolean);
}

interface ColumnType {
  base: string;
  args: number[];
}

const TYPE_ALIASES: Record<string, string> = {
  int: 'integer',
  int4: 'integer',
  serial: 'integer',
  serial4: 'integer',
  int2: 'smallint',
  smallserial: 'smallint',
  serial2: 'smallint',
  int8: 'bigint',
  bigserial: 'bigint',
  serial8: 'bigint',
  'character varying': 'varchar',
  character: 'char',
  bpchar: 'char',
  decimal: 'numeric',
  float4: 'real',
  float8: 'double precision',
  float: 'double precision',
  bool: 'boolean',
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamptz',
  'time without time zone': 'time',
  'time with time zone': 'timetz',
};

/** "character varying(120)" → { base: 'varchar', args: [120] }; arrays keep their "[]". */
export function parseType(raw: string): ColumnType {
  let text = raw.trim().toLowerCase().replace(/\s+/g, ' ');

  const array = /\[\]$/.test(text) ? '[]' : '';
  text = text.replace(/(\[\])+$/, '').trim();

  const args = [...(/\(([^)]*)\)/.exec(text)?.[1] ?? '').matchAll(/\d+/g)].map((match) => Number(match[0]));

  let base = text.replace(/\([^)]*\)/, '').trim();

  // "timestamp(3) with time zone" → "timestamp with time zone"
  base = base.replace(/\s+/g, ' ').replace(/^"|"$/g, '');
  base = TYPE_ALIASES[base] ?? base;

  return { base: `${base}${array}`, args };
}

export function formatType(type: ColumnType): string {
  return type.args.length > 0 ? `${type.base}(${type.args.join(', ')})` : type.base;
}

const NUMERIC_RANK: Record<string, number> = { smallint: 1, integer: 2, bigint: 3 };

/** True when every value of `from` fits `to` unchanged; unknown pairs are not safe. */
export function isWidening(from: ColumnType, to: ColumnType): boolean {
  if (from.base === to.base) {
    if (from.args.length === 0 && to.args.length === 0) {
      return true;
    }

    if (to.args.length === 0) {
      // varchar(50) → varchar, numeric(10, 2) → numeric, timestamp(3) → timestamp: no tighter limit.
      return true;
    }

    if (from.args.length === 0) {
      return false;
    }

    // varchar(n) → varchar(m≥n); numeric(p, s) → numeric(p2≥p, s2≥s) keeping the integer digits.
    if (from.base === 'numeric') {
      const [p1, s1 = 0] = from.args;
      const [p2, s2 = 0] = to.args;

      return s2 >= s1 && p2 - s2 >= p1 - s1;
    }

    return from.args.every((value, index) => (to.args[index] ?? Infinity) >= value);
  }

  if (to.base === 'text') {
    return !from.base.endsWith('[]') && from.base !== 'bytea';
  }

  if (to.base === 'varchar' && to.args.length === 0) {
    return ['char', 'text'].includes(from.base) || from.base === 'uuid';
  }

  if (from.base === 'char' && to.base === 'varchar') {
    return (to.args[0] ?? Infinity) >= (from.args[0] ?? 1);
  }

  if (from.base in NUMERIC_RANK) {
    if (to.base in NUMERIC_RANK) {
      return NUMERIC_RANK[to.base] >= NUMERIC_RANK[from.base];
    }

    if (to.base === 'numeric') {
      const [precision, scale = 0] = to.args;
      const digits = { smallint: 5, integer: 10, bigint: 19 }[from.base] ?? 19;

      return precision === undefined || precision - scale >= digits;
    }

    return to.base === 'double precision' && from.base !== 'bigint';
  }

  const pairs: Record<string, string[]> = {
    real: ['double precision'],
    json: ['jsonb'],
    date: ['timestamp', 'timestamptz'],
    timestamp: ['timestamptz'],
    time: ['timetz'],
  };

  return pairs[from.base]?.includes(to.base) ?? false;
}

/* ---------- analysis ---------- */

type Schema = Map<string, Map<string, ColumnType>>;

function short(statement: string) {
  return statement.length > 240 ? `${statement.slice(0, 239)}…` : statement;
}

/** Column definitions of a CREATE TABLE body: name → type (constraints ignored). */
function columnsOf(body: string): Map<string, ColumnType> {
  const columns = new Map<string, ColumnType>();

  for (const part of topLevel(body)) {
    if (/^(constraint|primary\s+key|unique|foreign\s+key|check|exclude)\b/i.test(part)) {
      continue;
    }

    const match = new RegExp(String.raw`^(${IDENT})\s+(.+)$`).exec(part);

    if (match) {
      columns.set(cleanName(match[1]), parseType(typeOnly(match[2])));
    }
  }

  return columns;
}

/** "varchar(20) DEFAULT 'x' NOT NULL" → "varchar(20)"; "timestamp with time zone DEFAULT now()" keeps its words. */
function typeOnly(text: string): string {
  const stop =
    /\s+(?:not\s+null|null|default|primary\s+key|unique|references|check|constraint|generated|collate|using)\b/i.exec(
      text,
    );

  return (stop ? text.slice(0, stop.index) : text).trim();
}

interface MigrationDelta {
  droppedTables: { table: string; statement: string }[];
  createdTables: string[];
  droppedColumns: { table: string; column: string; statement: string }[];
  addedColumns: { table: string; column: string }[];
}

function analyzeStatement(
  statement: string,
  migration: string,
  schema: Schema,
  delta: MigrationDelta,
  findings: MigrationFinding[],
) {
  const add = (finding: Omit<MigrationFinding, 'migration' | 'statement'>) =>
    findings.push({ migration, statement: short(statement), ...finding });

  let match = /^drop\s+table\s+(?:if\s+exists\s+)?(.+?)(?:\s+(?:cascade|restrict))?$/i.exec(statement);

  if (match) {
    for (const table of namesIn(match[1])) {
      delta.droppedTables.push({ table, statement });
      schema.delete(table);
    }

    return;
  }

  match = /^drop\s+schema\s+(?:if\s+exists\s+)?(.+?)(?:\s+(?:cascade|restrict))?$/i.exec(statement);

  if (match) {
    for (const name of namesIn(match[1])) {
      add({ risk: 'drop-schema', table: name });
    }

    return;
  }

  match =
    /^truncate\s+(?:table\s+)?(?:only\s+)?(.+?)(?:\s+(?:restart|continue)\s+identity)?(?:\s+(?:cascade|restrict))?$/i.exec(
      statement,
    );

  if (match) {
    for (const table of namesIn(match[1])) {
      add({ risk: 'truncate', table });
    }

    return;
  }

  match = new RegExp(String.raw`^delete\s+from\s+(?:only\s+)?(${QUALIFIED})(.*)$`, 'i').exec(statement);

  if (match) {
    if (!/\bwhere\b/i.test(match[2])) {
      add({ risk: 'delete-all', table: cleanName(match[1]) });
    }

    return;
  }

  match = new RegExp(
    String.raw`^create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${QUALIFIED})\s*\((.*)\)\s*$`,
    'i',
  ).exec(statement);

  if (match) {
    const table = cleanName(match[1]);
    schema.set(table, columnsOf(match[2]));
    delta.createdTables.push(table);

    return;
  }

  match = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${QUALIFIED})\s+(.+)$`, 'i').exec(
    statement,
  );

  if (!match) {
    return;
  }

  const table = cleanName(match[1]);
  const rest = match[2];

  const renameTable = new RegExp(String.raw`^rename\s+to\s+(${IDENT})$`, 'i').exec(rest);

  if (renameTable) {
    const columns = schema.get(table);
    schema.delete(table);
    schema.set(cleanName(renameTable[1]), columns ?? new Map());

    return;
  }

  const renameColumn = new RegExp(String.raw`^rename\s+(?:column\s+)?(${IDENT})\s+to\s+(${IDENT})$`, 'i').exec(rest);

  if (renameColumn) {
    const columns = schema.get(table);
    const type = columns?.get(cleanName(renameColumn[1]));

    columns?.delete(cleanName(renameColumn[1]));

    if (columns && type) {
      columns.set(cleanName(renameColumn[2]), type);
    }

    return;
  }

  for (const action of topLevel(rest)) {
    const drop = new RegExp(
      String.raw`^drop\s+(?:column\s+)?(?:if\s+exists\s+)?(${IDENT})(?:\s+(?:cascade|restrict))?$`,
      'i',
    ).exec(action);

    if (drop && !/^drop\s+(constraint|identity|default|not\s+null|expression)\b/i.test(action)) {
      const column = cleanName(drop[1]);
      delta.droppedColumns.push({ table, column, statement });
      schema.get(table)?.delete(column);
      continue;
    }

    const added = new RegExp(String.raw`^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?(${IDENT})\s+(.+)$`, 'i').exec(
      action,
    );

    if (added && !/^add\s+(constraint|primary|unique|foreign|check|exclude)\b/i.test(action)) {
      const column = cleanName(added[1]);
      delta.addedColumns.push({ table, column });

      if (!schema.has(table)) {
        schema.set(table, new Map());
      }

      schema.get(table)!.set(column, parseType(typeOnly(added[2])));
      continue;
    }

    const retype = new RegExp(
      String.raw`^alter\s+(?:column\s+)?(${IDENT})\s+(?:set\s+data\s+)?type\s+(.+?)(?:\s+collate\s+\S+)?(?:\s+using\s+.+)?$`,
      'i',
    ).exec(action);

    if (retype) {
      const column = cleanName(retype[1]);
      const to = parseType(retype[2]);
      const from = schema.get(table)?.get(column);

      // A column Devr can't place (made outside these files) is only safe going to text.
      if (from ? !isWidening(from, to) : to.base !== 'text') {
        findings.push({
          migration,
          statement: short(statement),
          risk: 'narrow-type',
          table,
          column,
          fromType: from ? formatType(from) : undefined,
          toType: formatType(to),
        });
      }

      schema.get(table)?.set(column, to);
    }
  }
}

/**
 * Reads every migration in order (to know each column's type) and reports the
 * risky statements of the pending ones.
 */
export function analyzeMigrations(files: MigrationFile[], pending: ReadonlySet<string>): MigrationFinding[] {
  const schema: Schema = new Map();
  const findings: MigrationFinding[] = [];

  for (const file of files) {
    const delta: MigrationDelta = { droppedTables: [], createdTables: [], droppedColumns: [], addedColumns: [] };
    const own: MigrationFinding[] = [];

    for (const statement of splitStatements(file.sql)) {
      analyzeStatement(statement, file.name, schema, delta, own);
    }

    // A drop next to an add in the same migration is how drizzle-kit writes a rename it couldn't confirm.
    for (const dropped of delta.droppedTables) {
      const created = delta.createdTables.filter((table) => table !== dropped.table && schema.has(table));
      own.push({
        migration: file.name,
        statement: short(dropped.statement),
        risk: created.length === 1 ? 'rename-table' : 'drop-table',
        table: dropped.table,
        ...(created.length === 1 ? { replacement: created[0] } : {}),
      });
    }

    for (const dropped of delta.droppedColumns) {
      const addedHere = delta.addedColumns.filter(
        (item) => item.table === dropped.table && item.column !== dropped.column,
      );
      own.push({
        migration: file.name,
        statement: short(dropped.statement),
        risk: addedHere.length === 1 ? 'rename-column' : 'drop-column',
        table: dropped.table,
        column: dropped.column,
        ...(addedHere.length === 1 ? { replacement: addedHere[0].column } : {}),
      });
    }

    if (pending.has(file.name)) {
      findings.push(...own);
    }
  }

  return findings;
}

/**
 * The check before Publish: which migrations are new for the live database
 * (`applied` is what Devr already sent there; null when it never recorded
 * it) and what in them would lose data.
 */
export function checkMigrations(
  files: MigrationFile[],
  applied: readonly string[] | null,
  liveAt: string | null = null,
): MigrationCheck {
  const done = new Set(applied ?? assumedApplied(files, liveAt));
  const pending = files.map((file) => file.name).filter((name) => !done.has(name));

  return {
    pending,
    findings: analyzeMigrations(files, new Set(pending)),
    baselineUnknown: applied === null,
  };
}

/** What the live database will have had after this update: what it had, plus these files. */
export function appliedAfter(applied: readonly string[] | null, files: MigrationFile[]): string[] {
  return [...new Set([...(applied ?? []), ...files.map((file) => file.name)])];
}

/* ---------- plain language ---------- */

const quote = (name: string) => `“${name}”`;

function rowsText(rows: number | undefined, fallback: string) {
  if (rows === undefined) {
    return fallback;
  }

  return rows === 1 ? 'its 1 row' : `its ${rows.toLocaleString('en-US')} rows`;
}

/** One sentence a non-technical person can act on. `rows` is the table's row count when known. */
export function explainFinding(finding: MigrationFinding, rows?: number): string {
  const table = quote(finding.table);
  const column = finding.column ? quote(finding.column) : '';

  switch (finding.risk) {
    case 'drop-table':
      return `This update would delete the ${table} table and ${rowsText(rows, 'every row in it')}.`;
    case 'rename-table':
      return `This update would delete the ${table} table and ${rowsText(rows, 'every row in it')}, then create an empty ${quote(finding.replacement ?? '')} table. If the idea was to rename it, the data would not come along.`;
    case 'drop-column':
      return `This update would delete the ${column} column of ${table} and everything saved in it${rows === undefined ? '' : ` (${rows.toLocaleString('en-US')} rows)`}.`;
    case 'rename-column':
      return `This update would delete the ${column} column of ${table} and add an empty ${quote(finding.replacement ?? '')} column instead. If the idea was to rename it, what is saved in ${column} would be lost.`;
    case 'truncate':
      return `This update would empty the ${table} table, deleting ${rowsText(rows, 'every row in it')}.`;
    case 'delete-all':
      return `This update would delete ${rows === undefined ? 'every row' : rows === 1 ? 'the 1 row' : `all ${rows.toLocaleString('en-US')} rows`} in the ${table} table.`;
    case 'narrow-type':
      return finding.fromType
        ? `This update would change ${column} in ${table} from ${finding.fromType} to ${finding.toType}, which can cut or lose values that don’t fit.`
        : `This update would change ${column} in ${table} to ${finding.toType}, which can cut or lose values that don’t fit.`;
    case 'drop-schema':
      return `This update would delete the ${table} schema and every table in it.`;
  }

  return 'This update would delete saved data.';
}

/** The message sent to the chat when the person asks the AI to make the update safe. */
export function safeMigrationPrompt(findings: MigrationFinding[]): string {
  const files = [...new Set(findings.map((finding) => finding.migration))];

  const lines = [
    'Publishing is paused: the database update below would lose data that people already saved in the live app. Rewrite it as a safe migration.',
    '',
    ...findings.map(
      (finding) => `- drizzle/${finding.migration}.sql: \`${finding.statement}\` (${explainFinding(finding)})`,
    ),
    '',
    'How to make it safe:',
    '- To rename a table or column, use `ALTER TABLE ... RENAME TO ...` or `ALTER TABLE ... RENAME COLUMN ... TO ...` instead of dropping and adding.',
    '- To change a column’s type, add a new column, copy the values over with an `UPDATE` that converts them, and keep the old column.',
    '- Do not drop tables or columns that hold data, and do not use `TRUNCATE` or `DELETE` without `WHERE`. If something is no longer needed, stop using it in the code and leave it in the database.',
    `- ${files.length === 1 ? 'This migration has' : 'These migrations have'} not run on the live database yet: rewrite ${files.map((file) => `drizzle/${file}.sql`).join(', ')} in place, keep drizzle/meta/_journal.json and server/db/schema.ts in step with it, and make sure the app still starts.`,
  ];

  return lines.join('\n');
}
