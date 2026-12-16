import { useStore } from '@nanostores/react';
import * as Tabs from '@radix-ui/react-tabs';
import { memo, useMemo, type ComponentProps, type ReactNode } from 'react';
import * as Split from 'react-resizable-panels';
import { FileBreadcrumb } from './FileBreadcrumb';
import { FileTree } from './FileTree';
import { LockManager } from './LockManager';
import { Search as ProjectSearch } from './Search';
import { CodeMirrorEditor } from '~/components/editor/codemirror/CodeMirrorEditor';
import type * as Editor from '~/components/editor/codemirror/CodeMirrorEditor';
import { PanelHeader } from '~/components/ui/PanelHeader';
import { PanelHeaderButton } from '~/components/ui/PanelHeaderButton';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { themeStore as colorSchemeStore } from '~/lib/stores/theme';
import type { FileHistory as ChangeTrail } from '~/types/actions';
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';
import { isMobile as isTouchLayout } from '~/utils/mobile';

/** The project's files, in the shape the tree and breadcrumb both take. */
type FileMap = ComponentProps<typeof FileTree>['files'];

type EditorPanelProps = Readonly<{
  files?: FileMap;
  fileHistory?: Record<string, ChangeTrail>;

  /** Absolute paths whose editor copy differs from the saved file. */
  unsavedFiles?: Set<string> | undefined;
  selectedFile?: string | undefined; // highlighted in the tree

  /** The open file; the editor is read-only without one. */
  editorDocument?: Editor.EditorDocument | undefined;

  /** While the model streams, the editor is read-only. */
  isStreaming?: boolean | undefined;
  onFileSelect?(filePath?: string): void;
  onFileSave?(): void;
  onFileReset?(): void;
  onEditorChange?: Editor.OnChangeCallback;
  onEditorScroll?: Editor.OnScrollCallback;
}>;

const TAB_SIZE_TWO: Editor.EditorSettings = { tabSize: 2 };

const SIDEBAR_TABS: Array<{ id: string; title: string; render(props: EditorPanelProps): ReactNode }> = [
  {
    id: 'files',
    title: 'Files',
    render: (props) => (
      <FileTree
        hideRoot
        className="h-full"
        rootFolder={PROJECT_ROOT}
        files={props.files}
        fileHistory={props.fileHistory}
        unsavedFiles={props.unsavedFiles}
        selectedFile={props.selectedFile}
        onFileSelect={props.onFileSelect}
      />
    ),
  },
  { id: 'search', title: 'Search', render: () => <ProjectSearch /> },
  { id: 'locks', title: 'Locks', render: () => <LockManager /> },
];

const TAB_BUTTON_CLASS = [
  'h-full rounded-lg bg-transparent px-2 py-0.5 text-sm font-medium text-devr-elements-textTertiary',
  'hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary',
  'data-[state=active]:text-devr-elements-textPrimary',
].join(' ');

/** Left column: the file tree, project search and the lock list, one tab each. */
function Sidebar({ canEdit, ...props }: EditorPanelProps & { canEdit: boolean }) {
  // Locks keep the AI off a file; someone who can only view has no AI to keep off.
  const tabs = canEdit ? SIDEBAR_TABS : SIDEBAR_TABS.filter(({ id }) => id !== 'locks');

  return (
    <Tabs.Root defaultValue={SIDEBAR_TABS[0].id} className="flex h-full flex-col">
      <PanelHeader className="w-full px-1 text-sm font-medium text-devr-elements-textSecondary">
        <Tabs.List className="flex h-full flex-shrink-0 items-center">
          {tabs.map(({ id, title }) => (
            <Tabs.Trigger key={id} value={id} className={TAB_BUTTON_CLASS}>
              {title}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </PanelHeader>
      {tabs.map((tab) => (
        <Tabs.Content key={tab.id} value={tab.id} className="flex-grow overflow-auto focus-visible:outline-none">
          {tab.render(props)}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}

/** Breadcrumb of the open file, with Save and Reset while it has unsaved edits. */
function DocumentBar({
  files,
  filePath,
  dirty,
  onSelect,
  onSave,
  onReset,
}: {
  files?: FileMap;
  filePath?: string;
  dirty: boolean;
  onSelect?(filePath?: string): void;
  onSave?(): void;
  onReset?(): void;
}) {
  const segments = useMemo(() => filePath?.split('/') ?? [], [filePath]);

  if (segments.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-1 items-center text-sm">
      <FileBreadcrumb pathSegments={segments} files={files} onFileSelect={onSelect} />
      {dirty && (
        <div className="-mr-1.5 ml-auto flex gap-1">
          {(
            [
              ['Save', 'i-ph:floppy-disk-duotone', onSave],
              ['Reset', 'i-ph:clock-counter-clockwise-duotone', onReset],
            ] as const
          ).map(([label, icon, run]) => (
            <PanelHeaderButton key={label} onClick={run}>
              <span aria-hidden="true" className={icon} />
              {label}
            </PanelHeaderButton>
          ))}
        </div>
      )}
    </div>
  );
}

/** The Code view: a resizable sidebar on the left and the editor for the open file on the right. */
export const EditorPanel = memo((props: EditorPanelProps) => {
  const colorScheme = useStore(colorSchemeStore);
  const canEdit = useCanEdit();
  const doc = props.editorDocument;
  const openPath = doc?.filePath;
  const dirty = openPath !== undefined && props.unsavedFiles instanceof Set && props.unsavedFiles.has(openPath);

  return (
    <Split.Group orientation="horizontal">
      <Split.Panel collapsible minSize={15} defaultSize={20} className="border-r border-devr-elements-borderColor">
        <Sidebar {...props} canEdit={canEdit} />
      </Split.Panel>
      <Split.Separator />
      <Split.Panel minSize={20} defaultSize={80} className="flex flex-col">
        <PanelHeader className="overflow-x-auto" /* long paths scroll sideways */>
          <DocumentBar
            files={props.files}
            filePath={openPath}
            dirty={dirty && canEdit}
            onSelect={props.onFileSelect}
            onSave={props.onFileSave}
            onReset={props.onFileReset}
          />
        </PanelHeader>
        <div className="modern-scrollbar h-full flex-1 overflow-hidden">
          <CodeMirrorEditor
            doc={doc}
            theme={colorScheme}
            settings={TAB_SIZE_TWO}
            editable={doc !== undefined && !props.isStreaming && canEdit}
            autoFocusOnDocumentChange={!isTouchLayout()}
            onChange={props.onEditorChange}
            onScroll={props.onEditorScroll}
            onSave={canEdit ? props.onFileSave : undefined}
          />
        </div>
      </Split.Panel>
    </Split.Group>
  );
});
