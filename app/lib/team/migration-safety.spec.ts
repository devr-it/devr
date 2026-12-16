import { describe, expect, it } from 'vitest';
import {
  analyzeMigrations,
  appliedAfter,
  checkMigrations,
  explainFinding,
  isWidening,
  migrationFilesFrom,
  parseType,
  safeMigrationPrompt,
  splitStatements,
  type MigrationFile,
} from './migration-safety';

/* Migrations as drizzle-kit 0.31 writes them (templates/node/drizzle). */

const INIT = `CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"price" numeric(10, 2),
	"code" varchar(64) NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notes_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(40) NOT NULL
);
`;

const files = (...sql: string[]): MigrationFile[] =>
  sql.map((text, index) => ({ name: `000${index}_step`, sql: text }));

const pendingLast = (list: MigrationFile[]) => new Set([list[list.length - 1].name]);

describe('splitting migrations', () => {
  it('splits on breakpoints and semicolons, not inside quotes, comments or function bodies', () => {
    const statements = splitStatements(`-- a comment; with a semicolon
ALTER TABLE "notes" ADD COLUMN "mood" text DEFAULT 'ok; fine';--> statement-breakpoint
/* block; comment */ CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN NEW.x := 1; RETURN NEW; END $$ LANGUAGE plpgsql;
DELETE FROM "notes" WHERE "title" = 'a;b'`);

    expect(statements).toEqual([
      `ALTER TABLE "notes" ADD COLUMN "mood" text DEFAULT 'ok; fine'`,
      'CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN NEW.x := 1; RETURN NEW; END $$ LANGUAGE plpgsql',
      `DELETE FROM "notes" WHERE "title" = 'a;b'`,
    ]);
  });
});

describe('finding data loss', () => {
  it('flags dropped tables, with CASCADE and schema prefixes', () => {
    const list = files(
      INIT,
      'DROP TABLE "public"."tags" CASCADE;--> statement-breakpoint\nDROP TABLE IF EXISTS notes;',
    );

    const findings = analyzeMigrations(list, pendingLast(list));

    expect(findings.map((finding) => [finding.risk, finding.table])).toEqual([
      ['drop-table', 'tags'],
      ['drop-table', 'notes'],
    ]);
  });

  it('flags dropped columns but not dropped constraints, defaults or indexes', () => {
    const list = files(
      INIT,
      `ALTER TABLE "notes" DROP CONSTRAINT "notes_code_unique";--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "body" DROP DEFAULT;--> statement-breakpoint
DROP INDEX "notes_owner_id_idx";--> statement-breakpoint
ALTER TABLE "notes" DROP COLUMN "body";`,
    );

    const findings = analyzeMigrations(list, pendingLast(list));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ risk: 'drop-column', table: 'notes', column: 'body' });
  });

  it('flags TRUNCATE and DELETE without WHERE, not DELETE with WHERE', () => {
    const list = files(
      INIT,
      `TRUNCATE TABLE "tags" RESTART IDENTITY;
DELETE FROM "notes";
DELETE FROM "notes" WHERE "views" = 0;`,
    );

    expect(analyzeMigrations(list, pendingLast(list)).map((finding) => [finding.risk, finding.table])).toEqual([
      ['truncate', 'tags'],
      ['delete-all', 'notes'],
    ]);
  });

  it('recognises a rename that drizzle-kit wrote as a drop plus an add', () => {
    const list = files(
      INIT,
      `ALTER TABLE "notes" ADD COLUMN "heading" text NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" DROP COLUMN "title";`,
    );

    const [finding] = analyzeMigrations(list, pendingLast(list));

    expect(finding).toMatchObject({ risk: 'rename-column', table: 'notes', column: 'title', replacement: 'heading' });
    expect(explainFinding(finding)).toContain('add an empty “heading” column');
  });

  it('recognises a table rename written as drop table plus create table', () => {
    const list = files(
      INIT,
      `CREATE TABLE "labels" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(40) NOT NULL
);
--> statement-breakpoint
DROP TABLE "tags" CASCADE;`,
    );

    expect(analyzeMigrations(list, pendingLast(list))[0]).toMatchObject({
      risk: 'rename-table',
      table: 'tags',
      replacement: 'labels',
    });
  });

  it('does not flag a real rename', () => {
    const list = files(
      INIT,
      `ALTER TABLE "notes" RENAME COLUMN "title" TO "heading";--> statement-breakpoint
ALTER TABLE "tags" RENAME TO "labels";`,
    );

    expect(analyzeMigrations(list, pendingLast(list))).toEqual([]);
  });

  it('flags narrowing type changes, using the types from earlier migrations', () => {
    const list = files(
      INIT,
      `ALTER TABLE "notes" ALTER COLUMN "code" SET DATA TYPE varchar(20);--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "price" SET DATA TYPE integer USING "price"::integer;--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "title" SET DATA TYPE varchar(100);--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "views" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "tags" ALTER COLUMN "name" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "code" SET DATA TYPE varchar(255);`,
    );

    const findings = analyzeMigrations(list, pendingLast(list));

    expect(findings.map((finding) => [finding.column, finding.fromType, finding.toType])).toEqual([
      ['code', 'varchar(64)', 'varchar(20)'],
      ['price', 'numeric(10, 2)', 'integer'],
      ['title', 'text', 'varchar(100)'],
    ]);
    expect(explainFinding(findings[0])).toBe(
      'This update would change “code” in “notes” from varchar(64) to varchar(20), which can cut or lose values that don’t fit.',
    );
  });

  it('treats a type change of an unknown column as risky unless it widens to text', () => {
    const list = files(
      'ALTER TABLE "x" ALTER COLUMN "a" SET DATA TYPE smallint;\nALTER TABLE "x" ALTER COLUMN "b" TYPE text;',
    );

    expect(analyzeMigrations(list, pendingLast(list)).map((finding) => finding.column)).toEqual(['a']);
  });

  it('only reports pending migrations (the template’s own clean-up already ran)', () => {
    const list = files(
      INIT,
      'DELETE FROM "notes";--> statement-breakpoint\nALTER TABLE "notes" ADD COLUMN "owner_id" uuid NOT NULL;',
    );

    expect(analyzeMigrations(list, new Set())).toEqual([]);
    expect(analyzeMigrations(list, new Set([list[1].name]))).toHaveLength(1);
  });

  it('passes ordinary additive migrations', () => {
    const list = files(
      INIT,
      `CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"note_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_note_id_idx" ON "comments" USING btree ("note_id");`,
    );

    expect(analyzeMigrations(list, pendingLast(list))).toEqual([]);
  });
});

describe('the template’s own migrations', () => {
  it('flags the template’s clean-up only when it has not run yet', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const folder = new URL('../../../templates/node/drizzle/', import.meta.url);
    const map: Record<string, string> = {};

    for (const name of readdirSync(folder).filter((file) => file.endsWith('.sql'))) {
      map[`drizzle/${name}`] = readFileSync(new URL(name, folder), 'utf-8');
    }

    map['drizzle/meta/_journal.json'] = readFileSync(new URL('meta/_journal.json', folder), 'utf-8');

    const list = migrationFilesFrom(map);

    expect(checkMigrations(list, ['0000_init', '0001_auth']).findings).toEqual([]);
    expect(checkMigrations(list, ['0000_init']).findings).toEqual([
      expect.objectContaining({ risk: 'delete-all', table: 'notes', migration: '0001_auth' }),
    ]);
  });
});

describe('types', () => {
  it('knows which changes keep every value', () => {
    const widen = (from: string, to: string) => isWidening(parseType(from), parseType(to));

    expect(widen('integer', 'bigint')).toBe(true);
    expect(widen('bigint', 'integer')).toBe(false);
    expect(widen('character varying(50)', 'varchar(80)')).toBe(true);
    expect(widen('varchar(50)', 'text')).toBe(true);
    expect(widen('text', 'varchar(50)')).toBe(false);
    expect(widen('numeric(10, 2)', 'numeric(12, 2)')).toBe(true);
    expect(widen('numeric(10, 2)', 'numeric(10, 0)')).toBe(false);
    expect(widen('timestamp', 'timestamp with time zone')).toBe(true);
    expect(widen('timestamp(3) with time zone', 'timestamptz')).toBe(true);
    expect(widen('json', 'jsonb')).toBe(true);
    expect(widen('text', 'integer')).toBe(false);
  });
});

describe('the check before Publish', () => {
  const snapshot = {
    files: {
      '/home/project/drizzle/0000_init.sql': { type: 'file', content: INIT, isBinary: false },
      '/home/project/drizzle/0001_auth.sql': {
        type: 'file',
        content: 'DELETE FROM "notes";--> statement-breakpoint\nALTER TABLE "notes" ADD COLUMN "owner_id" uuid;',
        isBinary: false,
      },
      '/home/project/drizzle/0002_tidy.sql': { type: 'file', content: 'DROP TABLE "tags";', isBinary: false },
      '/home/project/drizzle/meta/_journal.json': {
        type: 'file',
        content: JSON.stringify({
          entries: [
            { idx: 0, tag: '0000_init', when: 1_000 },
            { idx: 1, tag: '0001_auth', when: 2_000 },
            { idx: 2, tag: '0002_tidy', when: 9_000 },
          ],
        }),
        isBinary: false,
      },
      '/home/project/src/App.tsx': { type: 'file', content: 'export {}', isBinary: false },
      '/home/project/drizzle/meta': { type: 'folder' },
    },
  };

  it('reads drizzle/*.sql from a snapshot in journal order', () => {
    expect(migrationFilesFrom(snapshot).map((file) => file.name)).toEqual(['0000_init', '0001_auth', '0002_tidy']);
  });

  it('checks only what the live database has not had', () => {
    const list = migrationFilesFrom(snapshot);
    const check = checkMigrations(list, ['0000_init', '0001_auth']);

    expect(check.pending).toEqual(['0002_tidy']);
    expect(check.baselineUnknown).toBe(false);
    expect(check.findings.map((finding) => finding.risk)).toEqual(['drop-table']);
    expect(explainFinding(check.findings[0], 240)).toBe('This update would delete the “tags” table and its 240 rows.');
    expect(explainFinding(check.findings[0])).toBe('This update would delete the “tags” table and every row in it.');
  });

  it('says when it cannot know what already ran', () => {
    const check = checkMigrations(migrationFilesFrom(snapshot), null);

    expect(check.baselineUnknown).toBe(true);
    expect(check.pending).toHaveLength(3);
  });

  it('for apps live before the check, assumes what was written before going live already ran', () => {
    const check = checkMigrations(migrationFilesFrom(snapshot), null, new Date(5_000).toISOString());

    expect(check.baselineUnknown).toBe(true);
    expect(check.pending).toEqual(['0002_tidy']);
  });

  it('remembers what was sent to the live database', () => {
    expect(appliedAfter(['0000_init'], migrationFilesFrom(snapshot))).toEqual(['0000_init', '0001_auth', '0002_tidy']);
  });

  it('asks the AI for a precise, safe rewrite', () => {
    const check = checkMigrations(migrationFilesFrom(snapshot), ['0000_init', '0001_auth']);
    const prompt = safeMigrationPrompt(check.findings);

    expect(prompt).toContain('drizzle/0002_tidy.sql: `DROP TABLE "tags"`');
    expect(prompt).toContain('RENAME COLUMN');
    expect(prompt).toContain('rewrite drizzle/0002_tidy.sql in place');
  });
});
