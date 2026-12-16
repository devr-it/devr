import { describe, expect, it } from 'vitest';
import { MAX_MEMORY_CHARS, MEMORY_PATH, OLD_MEMORY_PATH, memoryPrompt, parseTasks, readMemory } from './project-memory';

const memory = `# Orders

## Goal
- Track orders

## Tasks
- [x] Sign in
- [ ] **Orders** list
* [X] Roles
- not a task

## Decisions
- [ ] not a task either`;

describe('project memory', () => {
  it('reads devr.md from the file map', () => {
    expect(readMemory({ [MEMORY_PATH]: { type: 'file', content: 'hi' } })).toBe('hi');
    expect(readMemory({ [MEMORY_PATH]: { type: 'folder' } })).toBeNull();
    expect(readMemory(undefined)).toBeNull();
  });

  it('reads the file under its old name only while there is no devr.md', () => {
    const old = { [OLD_MEMORY_PATH]: { type: 'file', content: 'old' } };

    expect(readMemory(old)).toBe('old');
    expect(readMemory({ ...old, [MEMORY_PATH]: { type: 'file', content: 'new' } })).toBe('new');
  });

  it('parses the Tasks checklist only', () => {
    expect(parseTasks(memory)).toEqual([
      { text: 'Sign in', done: true },
      { text: 'Orders list', done: false },
      { text: 'Roles', done: true },
    ]);
    expect(parseTasks('# x\n- [ ] loose')).toEqual([]);
  });

  it('asks to create the file when missing, and sends it when present', () => {
    expect(memoryPrompt(null, 'build')).toContain('create devr.md at the project root');
    expect(memoryPrompt(null, 'discuss')).not.toContain('create devr.md');

    const prompt = memoryPrompt(memory, 'build');
    expect(prompt).toContain('- [ ] **Orders** list');
    expect(prompt).toContain('tick each one');

    expect(memoryPrompt('x'.repeat(MAX_MEMORY_CHARS + 50), 'build')).toContain('continues; shorten it');
  });
});
