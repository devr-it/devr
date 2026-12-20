/*
 * The plug button at the left of the preview address bar. It shows the port being
 * previewed and opens a list of every port the project is serving.
 */
import { memo, useEffect, useRef, type RefObject } from 'react';
import { portChoices, selectedPort } from './port-menu';
import type { PreviewInfo } from '~/lib/stores/preview/previews';

/** Selection and open state live in the preview toolbar; this component only renders and reports. */
type PortDropdownProps = Readonly<{
  previews: PreviewInfo[];

  /** Index into `previews` (not into the sorted menu). */
  activePreviewIndex: number;
  isDropdownOpen: boolean;
  setActivePreviewIndex(index: number): void;
  setIsDropdownOpen(open: boolean): void;
  setHasSelectedPreview(picked: boolean): void;
}>;

const TRIGGER_CLASS = [
  'flex items-center gap-1.5 rounded-full px-2 py-1 bg-white',
  'dark:bg-devr-elements-preview-addressBar-backgroundHover',
  'group-focus-within:bg-devr-elements-preview-addressBar-background',
  'group-focus-within:text-devr-elements-preview-addressBar-text',
].join(' ');

const MENU_CLASS = [
  'absolute left-0 mt-2 min-w-[140px] rounded shadow-sm dropdown-animation',
  'border border-devr-elements-borderColor bg-devr-elements-background-depth-2',
].join(' ');

const ACTIVE_PORT_CLASS = 'text-devr-elements-item-contentAccent';
const IDLE_PORT_CLASS = 'text-devr-elements-item-contentDefault group-hover:text-devr-elements-item-contentActive';

/** Closes the menu on a mouse press anywhere outside `container` while it is open. */
function useDismissOnOutsidePress(open: boolean, container: RefObject<HTMLElement | null>, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const onPress = (event: MouseEvent) => {
      const root = container.current;

      if (root && !root.contains(event.target as Node)) {
        closeRef.current();
      }
    };

    window.addEventListener('mousedown', onPress);

    return () => window.removeEventListener('mousedown', onPress);
  }, [open, container]);
}

export const PortDropdown = memo((props: PortDropdownProps) => {
  const { previews, activePreviewIndex: selected, isDropdownOpen: open } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const shownPort = selectedPort(previews, selected);

  useDismissOnOutsidePress(open, rootRef, () => props.setIsDropdownOpen(false));

  const choose = (position: number) => {
    props.setActivePreviewIndex(position);
    props.setIsDropdownOpen(false);
    props.setHasSelectedPreview(true);
  };

  return (
    <div ref={rootRef} className="relative z-port-dropdown">
      <button type="button" className={TRIGGER_CLASS} onClick={() => props.setIsDropdownOpen(!open)}>
        <span className="i-ph:plug text-base" />
        {shownPort !== undefined && <span className="text-xs font-medium">{shownPort}</span>}
      </button>

      {open && (
        <div className={MENU_CLASS}>
          <div className="border-b border-devr-elements-borderColor px-4 py-2 text-sm font-semibold text-devr-elements-textPrimary">
            Ports
          </div>
          {portChoices(previews).map(({ port, position }) => (
            <div
              key={port}
              className="flex cursor-pointer items-center px-4 py-2 hover:bg-devr-elements-item-backgroundActive"
              onClick={() => choose(position)}
            >
              <span className={position === selected ? ACTIVE_PORT_CLASS : IDLE_PORT_CLASS}>{port}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
