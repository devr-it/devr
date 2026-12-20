import { useState, type MouseEvent } from 'react';
import { sizeLabel } from './preview-model';
import { WINDOW_SIZES, type WindowSize } from './preview-window';
import { IconButton } from '~/components/ui/IconButton';

const VIOLET = '#6D28D9';
const MUTED_TEXT = 'text-xs text-devr-elements-textTertiary';
const DIVIDER = 'border-[#E5E7EB] dark:border-[rgba(255,255,255,0.1)]';
const HOVER_VIOLET = 'transition-colors duration-200 group-hover:text-[#6D28D9]';

export interface PreviewWindowMenuProps {
  selectedSize: WindowSize;
  landscape: boolean;
  withFrame: boolean;
  onToggleLandscape: () => void;
  onToggleFrame: () => void;
  onOpenTab: () => void;
  onOpenWindow: () => void;
  onPickSize: (size: WindowSize) => void;
}

/** A labelled on/off pill; the click stays inside so the menu does not close. */
function OptionSwitch(props: { text: string; checked: boolean; flip: () => void }) {
  const handle = (click: MouseEvent) => {
    click.stopPropagation();
    props.flip();
  };

  const track = props.checked ? '' : 'bg-gray-300 dark:bg-gray-700';
  const knob = props.checked ? 'translate-x-5' : '';

  return (
    <div className="flex items-center justify-between gap-3">
      <span className={MUTED_TEXT}>{props.text}</span>
      <button
        type="button"
        role="switch"
        aria-label={props.text}
        aria-checked={props.checked}
        onClick={handle}
        style={props.checked ? { background: VIOLET } : undefined}
        className={`relative h-5 w-10 rounded-full transition-colors duration-200 ${track}`}
      >
        <span
          className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform duration-200 ${knob}`}
        />
      </button>
    </div>
  );
}

function OpenAction(props: { text: string; iconClass: string; run: () => void }) {
  return (
    <button
      type="button"
      onClick={props.run}
      className={`flex w-full items-center justify-between bg-transparent text-start hover:text-devr-elements-textPrimary ${MUTED_TEXT}`}
    >
      {props.text}
      <span className={`h-5 w-4 ${props.iconClass}`} />
    </button>
  );
}

function SizeChoice(props: { size: WindowSize; current: boolean; detail: string; choose: () => void }) {
  const { size } = props;

  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={props.current}
      onClick={props.choose}
      className="group flex w-full items-center gap-3 whitespace-nowrap bg-white px-4 py-3.5 text-left text-sm text-[#111827] hover:bg-[#F5EEFF] dark:bg-black dark:text-gray-300 dark:hover:bg-gray-900"
    >
      <span className={`h-5 w-5 text-[#6B7280] dark:text-gray-400 ${size.icon} ${HOVER_VIOLET}`} />
      <span className="flex flex-grow flex-col">
        <span className={`font-medium ${HOVER_VIOLET}`}>{size.name}</span>
        <span className={`text-xs text-[#6B7280] dark:text-gray-400 ${HOVER_VIOLET}`}>{props.detail}</span>
      </span>
      {props.current && <span aria-hidden="true" className="i-ph:check-bold h-4 w-4 text-[#6D28D9]" />}
    </button>
  );
}

/** The ☰ menu: open the app outside the Studio, in a tab or a device-sized window. */
export function PreviewWindowMenu(props: PreviewWindowMenuProps) {
  const [expanded, setExpanded] = useState(false);
  const collapse = () => setExpanded(false);

  return (
    <div className="relative flex items-center">
      <IconButton icon="i-ph:list" title="New Window Options" onClick={() => setExpanded(!expanded)} />
      {expanded && (
        <>
          <div aria-hidden="true" className="fixed inset-0 z-50" onClick={collapse} />
          <div
            role="menu"
            aria-label="Window options"
            className={`absolute right-0 top-full z-50 mt-2 max-h-[400px] min-w-[240px] overflow-hidden overflow-y-auto rounded-xl border bg-white shadow-2xl dark:bg-black ${DIVIDER}`}
          >
            <section className={`border-b p-3 ${DIVIDER}`}>
              <h3 className="mb-2 text-sm font-medium text-[#111827] dark:text-gray-300">Window Options</h3>
              <div className="grid gap-2">
                <OpenAction text="Open in new tab" iconClass="i-ph:arrow-square-out" run={props.onOpenTab} />
                <OpenAction text="Open in new window" iconClass="i-ph:browser" run={props.onOpenWindow} />
                <OptionSwitch text="Show Device Frame" checked={props.withFrame} flip={props.onToggleFrame} />
                <OptionSwitch text="Landscape Mode" checked={props.landscape} flip={props.onToggleLandscape} />
              </div>
            </section>
            {WINDOW_SIZES.map((size) => (
              <SizeChoice
                key={size.name}
                size={size}
                current={size.name === props.selectedSize.name}
                detail={sizeLabel(size, props.landscape, props.withFrame)}
                choose={() => {
                  collapse();
                  props.onPickSize(size);
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
