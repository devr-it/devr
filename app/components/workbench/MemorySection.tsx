import { useStore } from '@nanostores/react';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { MEMORY_FILE, MEMORY_PATH, parseTasks, readMemory } from '~/lib/team/project-memory';

/*
 * Settings → Project memory: devr.md, which the AI reads on every request
 * and keeps up to date. Opens in the code editor; anyone can edit it.
 */

const STARTER = `# My app

What the app is and who it is for.

## Goal
- 

## Decisions
- 

## Tasks
- [ ] 
`;

function openMemory() {
  workbenchStore.selectWorkbenchView('code', { userInitiated: true });
  workbenchStore.setSelectedFile(MEMORY_PATH);
}

export function MemorySection() {
  const files = useStore(workbenchStore.files);
  const memory = readMemory(files);
  const tasks = parseTasks(memory);
  const canEdit = useCanEdit();

  if (memory === null && !canEdit) {
    return <p className="text-[13px] text-devr-elements-textSecondary">No {MEMORY_FILE} yet.</p>;
  }

  if (memory === null) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-[13px] text-devr-elements-textSecondary">
          No {MEMORY_FILE} yet. Devr writes one on the next build, or start it yourself.
        </p>
        <button
          type="button"
          onClick={async () => {
            await workbenchStore.saveFileContent(MEMORY_PATH, STARTER);
            openMemory();
          }}
          className="rounded-[10px] border border-devr-elements-borderColor bg-transparent px-3 py-1.5 text-[13px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
        >
          Create {MEMORY_FILE}
        </button>
      </div>
    );
  }

  const done = tasks.filter((task) => task.done).length;

  return (
    <div className="space-y-3">
      <pre className="max-h-48 overflow-hidden whitespace-pre-wrap rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2.5 font-mono text-[12px] leading-relaxed text-devr-elements-textSecondary [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
        {memory.slice(0, 1200)}
      </pre>
      <div className="flex items-center gap-3">
        <span className="flex-1 text-[12.5px] text-devr-elements-textTertiary">
          {memory.split('\n').length} lines{tasks.length ? ` · ${done}/${tasks.length} tasks done` : ''}
        </span>
        <button
          type="button"
          onClick={openMemory}
          className="rounded-[10px] border border-devr-elements-borderColor bg-transparent px-3 py-1.5 text-[13px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
        >
          Open {MEMORY_FILE}
        </button>
      </div>
    </div>
  );
}
