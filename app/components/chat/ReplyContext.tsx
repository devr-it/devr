import { Markdown } from './Markdown';
import { relativeToProject } from './assistant-reply';
import Popover from '~/components/ui/Popover';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { WORK_DIR } from '~/utils/constants';

const fileChip =
  'cursor-pointer rounded-md bg-devr-elements-artifacts-inlineCode-background px-1.5 py-1 font-mono text-devr-elements-item-contentAccent hover:underline';

/** A file the reply read; clicking it opens the file in the code view. */
function ReadFile({ path }: { path: string }) {
  return (
    <button
      type="button"
      className={fileChip}
      onClick={(click) => {
        // Stop the popover from reading this as an outside click and closing first.
        click.stopPropagation();

        // Setting the same view again is a no-op in the store, so this is safe to repeat.
        workbenchStore.currentView.set('code');
        workbenchStore.setSelectedFile(`${WORK_DIR}/${path}`);
      }}
    >
      {path}
    </button>
  );
}

interface ReplyContextProps {
  summary?: string;
  files?: string[];
}

/** The ⓘ next to a reply: the conversation summary and the files the server based it on. */
export function ReplyContext({ summary, files = [] }: ReplyContextProps) {
  const shown = files.map((file) => relativeToProject(file, WORK_DIR));
  const trigger = <button type="button" aria-label="What this reply used" className="i-ph:info bg-transparent" />;

  return (
    <Popover side="right" align="start" trigger={trigger}>
      <section className="max-w-chat">
        {summary ? (
          <article className="summary flex max-h-96 flex-col">
            <h2 className="rounded-md border border-devr-elements-borderColor p4">Summary</h2>
            <div className="m4 overflow-y-auto" style={{ zoom: 0.7 }}>
              <Markdown>{summary}</Markdown>
            </div>
          </article>
        ) : null}
        {shown.length > 0 ? (
          <article className="code-context flex flex-col rounded-md border border-devr-elements-borderColor p4">
            <h2>Context</h2>
            <div className="mt-4 flex gap-4" style={{ zoom: 0.6 }}>
              {shown.map((path) => (
                <ReadFile key={path} path={path} />
              ))}
            </div>
          </article>
        ) : null}
      </section>
    </Popover>
  );
}
