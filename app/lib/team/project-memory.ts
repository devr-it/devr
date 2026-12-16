/*
 * Project memory: devr.md at the project root. A plain markdown file the
 * AI keeps up to date (goal, users, decisions, stack, tasks) and reads on every
 * request, so a project keeps its context across chats and people. People edit
 * it like any other file. Its "## Tasks" checklist is the agent's task list.
 */

import { OLD_NAME } from '~/lib/common/old-name';

export const MEMORY_FILE = 'devr.md';
export const MEMORY_PATH = `/home/project/${MEMORY_FILE}`;

/** Where older projects kept it; read only while there is no devr.md. */
export const OLD_MEMORY_PATH = `/home/project/${OLD_NAME}.md`;

/** Longest memory sent to the model; the rest is cut with a note. */
export const MAX_MEMORY_CHARS = 16_000;

export interface MemoryTask {
  text: string;
  done: boolean;
}

type FileEntry = { type?: string; content?: unknown; isBinary?: boolean } | undefined;

export function readMemory(files: Record<string, FileEntry> | undefined | null): string | null {
  const entry = files?.[MEMORY_PATH] ?? files?.[OLD_MEMORY_PATH];

  if (!entry || entry.type !== 'file' || entry.isBinary || typeof entry.content !== 'string') {
    return null;
  }

  return entry.content;
}

/** The checklist under "## Tasks" (any heading level, "Tasks" or "Task list"). */
export function parseTasks(markdown: string | null): MemoryTask[] {
  if (!markdown) {
    return [];
  }

  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => /^#{1,4}\s+task(s| list)\b/i.test(line.trim()));

  if (start < 0) {
    return [];
  }

  const tasks: MemoryTask[] = [];

  for (const line of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(line.trim())) {
      break;
    }

    const match = /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(line);

    if (match) {
      tasks.push({ text: match[2].replace(/\*\*|__|`/g, ''), done: match[1] !== ' ' });
    }
  }

  return tasks;
}

const TEMPLATE = `# <App name>

One or two sentences: what the app is and who it is for.

## Goal
- What success looks like for the people using it

## Users and roles
- <role>: what they can do

## Decisions
- <date>: <decision and why> (design, data, scope; newest last)

## Stack
- Framework, styling, data (built-in backend or other), connectors used

## Tasks
- [x] Done task
- [ ] Next task`;

/** System-prompt section for a request: the current memory, or how to start it. */
export function memoryPrompt(memory: string | null, chatMode: 'build' | 'discuss' | string) {
  const rules =
    chatMode === 'build'
      ? `Keep ${MEMORY_FILE} current as part of your work, in the same reply as the change:
- When you start a request with more than one step, write its steps under "## Tasks" as "- [ ]" items first, then tick each one ("- [x]") right after you finish it, in the same step as that work, never all at the end: the person watches this list to follow the build. Leave finished tasks from earlier requests ticked; remove them only when the list gets long (keep the last 15).
- Add a line under "## Decisions" when the user decides something that should hold later (a style, a rule, something to avoid).
- Keep it short and factual. Never put secrets or personal data in it.`
      : `In Plan mode, end your plan with the steps as a "- [ ]" checklist; they become the project's tasks when the user builds it.`;

  if (!memory) {
    return chatMode === 'build'
      ? `<project_memory>
This project has no ${MEMORY_FILE} yet. When you build or change the app, create ${MEMORY_FILE} at the project root (not inside src/) with this outline, filled in from the conversation:

${TEMPLATE}

${rules}
</project_memory>`
      : `<project_memory>\n${rules}\n</project_memory>`;
  }

  const text =
    memory.length > MAX_MEMORY_CHARS
      ? `${memory.slice(0, MAX_MEMORY_CHARS)}\n\n[… ${MEMORY_FILE} continues; shorten it when you next update it]`
      : memory;

  return `<project_memory>
${MEMORY_FILE}, the project's memory, written by people on the team and by you. Follow its decisions unless the user now asks otherwise.

${text}

${rules}
</project_memory>`;
}
