import { Arrow, Content, Portal, Root, Trigger } from '@radix-ui/react-dropdown-menu';
import { motion as m } from 'framer-motion';
import { memo, useState } from 'react';
import SiblingTree from './FileTree';
import { breadcrumbCrumbs, type Crumb } from './breadcrumb-crumbs';
import type { FileMap as ProjectFiles } from '~/lib/stores/files';
import { classNames as cx } from '~/utils/classNames';
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';
import { cubicEasingFn as easeOut } from '~/utils/easings';

type PickFile = (path: string) => void;

interface FileBreadcrumbProps {
  files?: ProjectFiles;
  pathSegments?: string[];
  onFileSelect?: PickFile;
}

const POPUP_MOTION = {
  initial: { y: 6, opacity: 0 },
  animate: { y: 0, opacity: 1 },
  transition: { duration: 0.15, ease: easeOut },
};

const PANEL_CLASS =
  'max-h-[50vh] min-w-[300px] overflow-scroll rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-sm';

/**
 * The open file's path above the editor. Each part opens a menu with the
 * files next to it, so a sibling file or folder is one click away.
 */
export const FileBreadcrumb = memo(({ files, pathSegments = [], onFileSelect }: FileBreadcrumbProps) => {
  // Only one crumb's menu may be open; null means none.
  const [expanded, setExpanded] = useState<number | null>(null);

  if (!files || !pathSegments.length) {
    return null;
  }

  const crumbs = breadcrumbCrumbs(pathSegments, PROJECT_ROOT);
  const lastPosition = crumbs.length - 1;

  const choose: PickFile = (path) => {
    setExpanded(null);
    onFileSelect?.(path);
  };

  return (
    <div className="flex">
      {crumbs.map((crumb, position) => {
        const isOpen = expanded === crumb.index;

        return (
          <div key={crumb.index} className="relative flex items-center">
            <CrumbMenu
              crumb={crumb}
              files={files}
              open={isOpen}
              onOpenChange={(next) => setExpanded(next ? crumb.index : null)}
              onFileSelect={choose}
            />
            {position !== lastPosition ? <span className="i-ph:caret-right mx-1 inline-block" /> : null}
          </div>
        );
      })}
    </div>
  );
});

interface CrumbMenuProps {
  crumb: Crumb;
  files: ProjectFiles;
  open: boolean;
  onOpenChange(next: boolean): void;
  onFileSelect: PickFile;
}

/** One path part and the drop-down tree of what sits beside it. */
function CrumbMenu({ crumb, files, open, onOpenChange, onFileSelect }: CrumbMenuProps) {
  const { name, parent, isFile } = crumb;

  const labelTone = open
    ? 'text-devr-elements-textPrimary underline'
    : 'text-devr-elements-textTertiary hover:text-devr-elements-textPrimary';

  return (
    <Root modal={false} open={open} onOpenChange={onOpenChange}>
      <Trigger asChild>
        <span
          role="button"
          tabIndex={0}
          className={cx('flex shrink-0 cursor-pointer items-center gap-1.5', labelTone, isFile && 'pr-4')}
        >
          {isFile ? <span className="i-ph:file-duotone" /> : null}
          {name}
        </span>
      </Trigger>
      <Portal>
        <Content side="bottom" align="start" avoidCollisions={false} className="z-file-tree-breadcrumb">
          <m.div {...POPUP_MOTION}>
            <div className={PANEL_CLASS}>
              <SiblingTree
                files={files}
                rootFolder={parent}
                selectedFile={`${parent}/${name}`}
                hideRoot
                collapsed
                allowFolderSelection
                onFileSelect={onFileSelect}
              />
            </div>
            <Arrow className="fill-devr-elements-borderColor" />
          </m.div>
        </Content>
      </Portal>
    </Root>
  );
}
