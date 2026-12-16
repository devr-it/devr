import { describe, expect, it } from 'vitest';
import { briefMarkdown, briefSections, parseBrief, starterForStack } from './brief';

const json = JSON.stringify({
  title: 'Roadmap',
  summary: 'A shared board to plan work by quarter.',
  audience: 'Product managers and their team',
  screens: ['Board by quarter', 'Item details'],
  data: ['Roadmap items: title, status, quarter, owner'],
  roles: ['Admins manage everyone; members edit their items'],
  flows: ['Add an item and move it to another quarter'],
  criteria: ['A new item appears on the board and is still there after reload'],
  stack: { app: 'React + Node', database: 'Postgres', reason: 'Relational data with owners.' },
});

describe('brief', () => {
  it('parses the model JSON even inside a fence and fills defaults', () => {
    expect(parseBrief('```json\n' + json + '\n```')?.screens).toHaveLength(2);
    expect(parseBrief('{"title":"X","summary":"Y"}')?.stack.database).toBe('Postgres');
    expect(parseBrief('not json')).toBeNull();
    expect(parseBrief('{"title":""}')).toBeNull();
  });

  it('round-trips into markdown sections for the card', () => {
    const markdown = briefMarkdown(parseBrief(json)!);
    const view = briefSections(markdown);

    expect(view.title).toBe('Roadmap');
    expect(view.summary).toBe('A shared board to plan work by quarter.');
    expect(view.sections.map((section) => section.heading)).toEqual([
      'Screens',
      'What it saves',
      'Who can do what',
      'Key flows',
      'Done when',
      'Under the hood',
    ]);
    expect(view.sections[0].items).toEqual(['Board by quarter', 'Item details']);
  });

  it('keeps the stack to the fixed choices and falls back to Node + Postgres', () => {
    const withStack = (stack: unknown) => parseBrief(JSON.stringify({ title: 'X', summary: 'Y', stack }))!.stack;

    expect(withStack({ app: 'React + FastAPI', database: 'Postgres', reason: 'ML model' }).app).toBe('React + FastAPI');
    expect(withStack({ app: 'Rails', database: 'Oracle' })).toMatchObject({
      app: 'React + Node',
      database: 'Postgres',
    });
    expect(withStack('Node')).toMatchObject({ app: 'React + Node', database: 'Postgres', reason: '' });
    expect(withStack({ app: 'React + Node', reason: 'x'.repeat(500) }).reason).toHaveLength(240);
  });

  it('picks the starter template from the stack', () => {
    const pick = (app: string, database: string) =>
      starterForStack(parseBrief(JSON.stringify({ title: 'X', summary: 'Y', stack: { app, database } }))!.stack);

    expect(pick('React + Node', 'Postgres')).toBe('Full stack');
    expect(pick('React + Node', 'MongoDB')).toBe('Full stack');
    expect(pick('React + FastAPI', 'Postgres')).toBe('FastAPI');
    expect(pick('React (no server)', 'None')).toBe('Vite React');
    expect(pick('React (no server)', 'Postgres')).toBe('Full stack');
  });

  it('carries the chosen look as its own section and drops a malformed one', () => {
    const withLook = (look: unknown) => parseBrief(JSON.stringify({ title: 'X', summary: 'Y', look }))!;

    const markdown = briefMarkdown(withLook({ brand: '#0f766e', feel: 'calm and clinical' }));
    const look = briefSections(markdown).sections.find((section) => section.heading === 'Look');

    expect(look?.items).toEqual(['Brand colour #0F766E; calm and clinical']);
    expect(withLook({ brand: 'teal' }).look).toBeUndefined();
    expect(withLook(undefined).title).toBe('X');
    expect(briefMarkdown(withLook(undefined))).not.toContain('## Look');
  });

  it('says plainly when the app has no database', () => {
    const markdown = briefMarkdown(
      parseBrief(JSON.stringify({ title: 'X', summary: 'Y', stack: { app: 'React (no server)', database: 'None' } }))!,
    );

    expect(markdown).toContain('React (no server), no database.');
  });
});
