import { useStore } from '@nanostores/react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { VisualFallback } from './useVisualEditor';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { isSourceFile } from '~/lib/team/visual-edit';
import {
  changeLabel,
  panelSections,
  panelValues,
  selectionName,
  usesTailwind,
  type VisualSelection,
} from '~/lib/visual-editor/panel-model';
import { describeLoc, type EditRequest } from '~/lib/visual-editor/source-edit';
import {
  ALIGNS,
  colorOf,
  customColor,
  RADII,
  SIZES,
  SPACING,
  themeColors,
  tokenFor,
  usedColors,
  WEIGHTS,
  type ThemeColor,
  type TokenGroup,
} from '~/lib/visual-editor/tailwind';
import { classNames as cx } from '~/utils/classNames';

/*
 * The visual edit panel: a calm floating card over the preview. Every control
 * writes straight to the code (and shows after the preview reloads); what the
 * code does not say plainly goes to the AI from the field at the bottom.
 */

interface VisualEditPanelProps {
  selection: VisualSelection | null;
  fallback: VisualFallback | null;
  busy: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onApply: (request: EditRequest, label: string, aiRequest: string) => Promise<boolean>;
  onCommitText: (previous: string, next: string) => Promise<boolean>;
  onStartTextEdit(): void;
  onSelectParent(): void;
  onClose(): void;
  onUndo(): void;
  onRedo(): void;
  onReplaceImage(image: File): void;
  onAskAi(request: string, note?: string): void;
  onDismissFallback(): void;
}

const HEADER_BUTTON =
  'flex h-7 w-7 items-center justify-center rounded-md bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2';

/** Enter (without Shift) runs `submit` instead of adding a line break. */
function submitOnEnter(submit: (field: HTMLTextAreaElement) => void) {
  return (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) {
      return false;
    }

    e.preventDefault();
    submit(e.currentTarget);

    return true;
  };
}

const SHOWN_SHADES = ['100', '300', '500', '700', '900'];

const SHOWN_FAMILIES = [
  'slate',
  'red',
  'orange',
  'amber',
  'green',
  'emerald',
  'teal',
  'sky',
  'blue',
  'indigo',
  'violet',
  'pink',
];

const ALIGN_ICONS: Record<string, string> = {
  left: 'i-ph:text-align-left',
  center: 'i-ph:text-align-center',
  right: 'i-ph:text-align-right',
  justify: 'i-ph:text-align-justify',
};

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="border-t border-devr-elements-borderColor px-3.5 py-3 first:border-t-0">
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[11px] font-medium uppercase tracking-[0.06em] text-devr-elements-textTertiary">{title}</h4>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Chips({
  options,
  value,
  onPick,
  render,
  label,
}: {
  options: string[];
  value: string | null;
  onPick: (value: string) => void;
  render?: (value: string) => string;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((option) => {
        const active = option === value;

        return (
          <button
            key={option || 'default'}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onPick(option)}
            className={cx(
              'h-6 min-w-[1.75rem] rounded-md px-1.5 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500',
              active
                ? 'bg-accent-500 text-onaccent'
                : 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary',
            )}
          >
            {render ? render(option) : option}
          </button>
        );
      })}
    </div>
  );
}

function Swatch({ color, size = 'md', selected }: { color: string | null; size?: 'sm' | 'md'; selected?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-block shrink-0 rounded-full border border-black/10 dark:border-white/15',
        size === 'sm' ? 'h-4 w-4' : 'h-5 w-5',
        selected ? 'outline outline-2 outline-offset-1 outline-accent-500' : '',
      )}
      style={{
        background:
          color === 'transparent' || !color
            ? 'repeating-conic-gradient(#d4d4d8 0 25%, transparent 0 50%) 50% / 8px 8px'
            : color,
      }}
    />
  );
}

function ColorRow({
  label,
  value,
  theme,
  used,
  open,
  onToggle,
  onPick,
}: {
  label: string;
  value: string | null;
  theme: ThemeColor[];
  used: string[];
  open: boolean;
  onToggle(): void;
  onPick: (value: string | null) => void;
}) {
  const [custom, setCustom] = useState('#0d99ff');
  const css = value ? colorOf(value, theme) : null;

  const swatch = (color: string, name: string = color) => (
    <button
      key={name}
      type="button"
      title={name}
      aria-label={name}
      onClick={() => onPick(name)}
      className="rounded-full bg-transparent p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
    >
      <Swatch color={colorOf(color, theme)} size="sm" selected={name === value} />
    </button>
  );

  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-md bg-transparent px-1 py-1 text-left text-xs text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2"
      >
        <Swatch color={css} />
        <span className="flex-1">{label}</span>
        <span className="max-w-[7rem] truncate font-mono text-[10.5px] text-devr-elements-textTertiary">
          {value ?? 'none'}
        </span>
        <span className={cx('i-ph:caret-down text-[11px] transition-transform', open ? 'rotate-180' : '')} />
      </button>

      {open && (
        <div className="mt-1.5 space-y-2 rounded-lg bg-devr-elements-background-depth-2 p-2">
          {theme.length > 0 && (
            <div>
              <p className="mb-1 text-[10.5px] text-devr-elements-textTertiary">Your theme</p>
              <div className="flex flex-wrap gap-0.5">
                {theme.slice(0, 16).map((color) =>
                  color.css ? (
                    swatch(color.name)
                  ) : (
                    <button
                      key={color.name}
                      type="button"
                      onClick={() => onPick(color.name)}
                      className={cx(
                        'h-5 rounded-full px-2 text-[10.5px]',
                        color.name === value
                          ? 'bg-accent-500 text-onaccent'
                          : 'bg-devr-elements-background-depth-1 text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
                      )}
                    >
                      {color.name}
                    </button>
                  ),
                )}
              </div>
            </div>
          )}

          {used.length > 0 && (
            <div>
              <p className="mb-1 text-[10.5px] text-devr-elements-textTertiary">Used in this app</p>
              <div className="flex flex-wrap gap-0.5">{used.map((color) => swatch(color))}</div>
            </div>
          )}

          <div>
            <p className="mb-1 text-[10.5px] text-devr-elements-textTertiary">Palette</p>
            <div className="flex gap-0.5">
              {swatch('white')}
              {swatch('black')}
            </div>
            <div className="mt-0.5 grid grid-flow-col grid-rows-5 justify-start gap-0.5">
              {SHOWN_FAMILIES.flatMap((family) => SHOWN_SHADES.map((shade) => swatch(`${family}-${shade}`)))}
            </div>
          </div>

          <div className="flex items-center gap-1.5 pt-0.5">
            <input
              type="color"
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
              aria-label={`Custom ${label.toLowerCase()}`}
              className="h-6 w-7 cursor-pointer rounded border border-devr-elements-borderColor bg-transparent p-0.5"
            />
            <button
              type="button"
              onClick={() => onPick(customColor(custom))}
              className="h-6 rounded-md bg-devr-elements-background-depth-1 px-2 text-[11px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
            >
              Use custom
            </button>
            <span className="flex-1" />
            {value && (
              <button
                type="button"
                onClick={() => onPick(null)}
                className="h-6 rounded-md bg-transparent px-2 text-[11px] text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
              >
                Remove
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type Sides = 'all' | 'x' | 'y';

function SpacingRow({
  label,
  family,
  values,
  onPick,
}: {
  label: string;
  family: 'padding' | 'margin';
  values: { all: string | null; x: string | null; y: string | null };
  onPick: (group: TokenGroup, value: string, before: string | null) => void;
}) {
  const [sides, setSides] = useState<Sides>(values.x !== values.y ? 'x' : 'all');
  const group: TokenGroup = sides === 'all' ? family : `${family}-${sides}`;
  const current = sides === 'all' ? (values.x === values.y ? (values.all ?? values.x) : null) : values[sides];

  return (
    <div className="space-y-1.5">
      <div className="flex justify-between items-center">
        <span className="text-xs text-devr-elements-textSecondary">{label}</span>
        <div
          role="radiogroup"
          aria-label={`${label} sides`}
          className="flex rounded-md bg-devr-elements-background-depth-2 p-0.5"
        >
          {(
            [
              ['all', 'i-ph:square', 'All sides'],
              ['x', 'i-ph:arrows-horizontal', 'Left and right'],
              ['y', 'i-ph:arrows-vertical', 'Top and bottom'],
            ] as const
          ).map(([value, icon, title]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={sides === value}
              title={title}
              aria-label={title}
              onClick={() => setSides(value)}
              className={cx(
                'flex h-5 w-6 items-center justify-center rounded text-[11px]',
                sides === value
                  ? 'bg-devr-elements-background-depth-1 text-devr-elements-textPrimary shadow-sm'
                  : 'bg-transparent text-devr-elements-textTertiary hover:text-devr-elements-textPrimary',
              )}
            >
              <span aria-hidden className={icon} />
            </button>
          ))}
        </div>
      </div>
      <Chips label={label} options={SPACING} value={current} onPick={(value) => onPick(group, value, current)} />
    </div>
  );
}

export function VisualEditPanel(props: VisualEditPanelProps) {
  const { selection, fallback, busy } = props;
  const projectFiles = useStore(workbenchStore.files);
  const [openColor, setOpenColor] = useState<'text' | 'bg' | null>(null);
  const [text, setText] = useState('');
  const [prompt, setPrompt] = useState('');
  const imageInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => setText(selection?.text ?? ''), [selection?.loc, selection?.text]);

  useEffect(() => {
    setOpenColor(null);
  }, [selection?.loc, selection?.use]);

  // A change the code could not take: offer it to the AI, already worded.
  useEffect(() => {
    if (fallback) {
      setPrompt(fallback.request);
    }
  }, [fallback]);

  const project = useMemo(() => {
    const textEntries = Object.entries(projectFiles).flatMap(([path, entry]) =>
      entry?.type === 'file' && !entry.isBinary ? [[path, entry.content] as const] : [],
    );

    const all = Object.fromEntries(textEntries);
    const config = textEntries.find(([path]) => /(^|\/)tailwind\.config\.[cm]?[jt]s$/.test(path))?.[1];

    const css = textEntries
      .filter(([path]) => /\.css$/.test(path) && !path.includes('/node_modules/'))
      .map(([, content]) => content)
      .join('\n');

    return {
      tailwind: usesTailwind(all),
      theme: themeColors({ config, css }),
      used: usedColors(
        textEntries.filter(([path]) => isSourceFile(path)).map(([, content]) => content),
        8,
      ),
    };
  }, [projectFiles]);

  if (!selection) {
    return null;
  }

  const sections = panelSections(selection);
  const values = panelValues(selection.classAttr);
  const where = describeLoc(selection.loc) ?? describeLoc(selection.use);
  const name = selectionName(selection);

  const setClass = (group: TokenGroup, before: string | null, value: string | null, aiRequest: string) =>
    props.onApply(
      { kind: 'class', group, token: value === null ? null : tokenFor(group, value) },
      changeLabel(group, before, value),
      aiRequest,
    );

  const headerActions = [
    {
      icon: 'i-ph:arrow-u-up-left',
      title: 'Undo (⌘Z)',
      label: 'Undo',
      run: props.onUndo,
      disabled: !props.canUndo,
      dims: true,
    },
    {
      icon: 'i-ph:arrow-u-up-right',
      title: 'Redo (⇧⌘Z)',
      label: 'Redo',
      run: props.onRedo,
      disabled: !props.canRedo,
      dims: true,
    },
    {
      icon: 'i-ph:arrow-elbow-left-up',
      title: 'Select the container',
      label: 'Select the container',
      run: props.onSelectParent,
    },
    { icon: 'i-ph:x', title: 'Done (Esc)', label: 'Close', run: props.onClose },
  ];

  const commitText = () => {
    const next = text.replace(/\s+/g, ' ').trim();

    if (next && next !== selection.text.replace(/\s+/g, ' ').trim()) {
      void props.onCommitText(selection.text, next);
    }
  };

  const sendPrompt = () => {
    if (!prompt.trim()) {
      promptInput.current?.focus();
      return;
    }

    props.onAskAi(prompt, fallback ? `${fallback.reason}${fallback.where ? ` (${fallback.where})` : ''}` : undefined);
    setPrompt('');
  };

  return (
    <aside
      aria-label="Edit element"
      className="absolute right-3 top-14 z-30 flex max-h-[calc(100%-4.5rem)] w-[18.5rem] flex-col overflow-hidden rounded-2xl border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.25)] backdrop-blur-md"
    >
      <header className="flex items-start gap-2 px-3.5 pb-2.5 pt-3">
        <div className="flex-1 min-w-0">
          <h3 className="truncate text-[13px] font-semibold text-devr-elements-textPrimary">{name}</h3>
          <p className="mt-0.5 truncate text-[11px] text-devr-elements-textTertiary" title={where}>
            {where ?? 'Not linked to code yet'}
            {selection.count > 1 ? ` · ${selection.count} on this page` : ''}
          </p>
        </div>
        <div className="flex items-center gap-0.5">
          {busy && <span className="i-svg-spinners:90-ring-with-bg mr-1 text-sm text-devr-elements-textTertiary" />}
          {headerActions.map((action) => (
            <button
              key={action.label}
              type="button"
              onClick={action.run}
              disabled={action.disabled}
              title={action.title}
              aria-label={action.label}
              className={cx(HEADER_BUTTON, action.dims && 'disabled:opacity-35')}
            >
              <span className={action.icon} />
            </button>
          ))}
        </div>
      </header>

      {selection.count > 1 && (
        <p className="mx-3.5 mb-2 rounded-lg bg-devr-elements-background-depth-2 px-2.5 py-1.5 text-[11px] leading-4 text-devr-elements-textSecondary">
          This comes from one place in the code, so style changes apply to all {selection.count}.
        </p>
      )}

      {fallback && (
        <div
          role="status"
          className="mx-3.5 mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-4 text-devr-elements-textPrimary"
        >
          <p>{fallback.reason}</p>
          {fallback.where && (
            <p className="mt-0.5 font-mono text-[10.5px] text-devr-elements-textTertiary">{fallback.where}</p>
          )}
          <div className="mt-1.5 flex gap-1.5">
            <button
              type="button"
              onClick={sendPrompt}
              className="h-6 rounded-md bg-accent-500 px-2 text-[11px] font-medium text-onaccent"
            >
              Ask AI to do it
            </button>
            <button
              type="button"
              onClick={props.onDismissFallback}
              className="h-6 rounded-md bg-transparent px-2 text-[11px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {sections.text && (
          <Section
            title="Text"
            aside={
              <button
                type="button"
                onClick={props.onStartTextEdit}
                className="bg-transparent text-[11px] text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
                title="Or double-click the text in the preview"
              >
                Edit on page
              </button>
            }
          >
            <textarea
              value={text}
              rows={Math.min(4, Math.max(1, Math.ceil(text.length / 34)))}
              onChange={(e) => setText(e.target.value)}
              onBlur={commitText}
              onKeyDown={(e) => {
                const submitted = submitOnEnter((field) => {
                  commitText();
                  field.blur();
                })(e);

                if (!submitted && e.key === 'Escape') {
                  setText(selection.text);
                }
              }}
              aria-label="Text"
              className="w-full resize-none rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2.5 py-1.5 text-[13px] leading-5 text-devr-elements-textPrimary outline-none focus:border-accent-500"
            />
          </Section>
        )}

        {project.tailwind ? (
          <>
            {sections.typography && (
              <Section title="Type">
                <div className="flex flex-col gap-2">
                  <div className="flex gap-1.5">
                    <select
                      aria-label="Font size"
                      value={values.size ?? ''}
                      onChange={({ target }) =>
                        void setClass('font-size', values.size, target.value, `Set the font size to ${target.value}.`)
                      }
                      className="h-7 flex-1 rounded-md border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-1.5 text-xs text-devr-elements-textPrimary"
                    >
                      {!values.size && <option value="">Size</option>}
                      {values.size && !SIZES.includes(values.size) && (
                        <option value={values.size}>{values.size}</option>
                      )}
                      {SIZES.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Font weight"
                      value={values.weight ?? ''}
                      onChange={({ target }) =>
                        void setClass(
                          'font-weight',
                          values.weight,
                          target.value,
                          `Set the font weight to ${target.value}.`,
                        )
                      }
                      className="h-7 flex-1 rounded-md border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-1.5 text-xs capitalize text-devr-elements-textPrimary"
                    >
                      {!values.weight && <option value="">Weight</option>}
                      {values.weight && !WEIGHTS.includes(values.weight) && (
                        <option value={values.weight}>{values.weight}</option>
                      )}
                      {WEIGHTS.map((weight) => (
                        <option key={weight} value={weight}>
                          {weight}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="Alignment"
                    className="flex rounded-md bg-devr-elements-background-depth-2 p-0.5"
                  >
                    {ALIGNS.map((align) => (
                      <button
                        key={align}
                        type="button"
                        role="radio"
                        aria-checked={values.align === align}
                        aria-label={`Align ${align}`}
                        title={`Align ${align}`}
                        onClick={() => void setClass('text-align', values.align, align, `Align the text ${align}.`)}
                        className={cx(
                          'flex h-6 flex-1 items-center justify-center rounded text-sm',
                          values.align === align
                            ? 'bg-devr-elements-background-depth-1 text-devr-elements-textPrimary shadow-sm'
                            : 'bg-transparent text-devr-elements-textTertiary hover:text-devr-elements-textPrimary',
                        )}
                      >
                        <span className={ALIGN_ICONS[align]} />
                      </button>
                    ))}
                  </div>
                </div>
              </Section>
            )}

            {sections.colors && (
              <Section title="Colour">
                <div className="space-y-0.5">
                  <ColorRow
                    label="Text"
                    value={values.textColor}
                    theme={project.theme}
                    used={project.used}
                    open={openColor === 'text'}
                    onToggle={() => setOpenColor(openColor === 'text' ? null : 'text')}
                    onPick={(value) =>
                      void setClass(
                        'text-color',
                        values.textColor,
                        value,
                        `Change the text colour to ${value ?? 'the default'}.`,
                      )
                    }
                  />
                  <ColorRow
                    label="Background"
                    value={values.bgColor}
                    theme={project.theme}
                    used={project.used}
                    open={openColor === 'bg'}
                    onToggle={() => setOpenColor(openColor === 'bg' ? null : 'bg')}
                    onPick={(value) =>
                      void setClass('bg-color', values.bgColor, value, `Change the background to ${value ?? 'none'}.`)
                    }
                  />
                </div>
              </Section>
            )}

            <Section title="Spacing">
              <div className="flex flex-col gap-3">
                <SpacingRow
                  key={`p-${selection.loc}`}
                  label="Padding"
                  family="padding"
                  values={values.padding}
                  onPick={(group, value, before) => void setClass(group, before, value, `Set the padding to ${value}.`)}
                />
                <SpacingRow
                  key={`m-${selection.loc}`}
                  label="Margin"
                  family="margin"
                  values={values.margin}
                  onPick={(group, value, before) => void setClass(group, before, value, `Set the margin to ${value}.`)}
                />
              </div>
            </Section>

            <Section title="Corners">
              <Chips
                label="Corner radius"
                options={RADII}
                value={values.radius}
                render={(value) => (value === '' ? 'default' : value)}
                onPick={(value) =>
                  void setClass('radius', values.radius, value, `Set the corner radius to ${value || 'default'}.`)
                }
              />
            </Section>

            <Section title="Visibility">
              <button
                type="button"
                onClick={() =>
                  void props.onApply(
                    { kind: 'class', group: 'hidden', token: values.hidden ? null : 'hidden' },
                    changeLabel('hidden', null, values.hidden ? null : 'hidden'),
                    values.hidden ? 'Show this element again.' : 'Hide this element.',
                  )
                }
                className="flex h-7 items-center gap-1.5 rounded-md bg-devr-elements-background-depth-2 px-2.5 text-xs text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-3"
              >
                <span className={values.hidden ? 'i-ph:eye' : 'i-ph:eye-slash'} />
                {values.hidden ? 'Show' : 'Hide'}
              </button>
            </Section>
          </>
        ) : (
          <p className="border-t border-devr-elements-borderColor px-3.5 py-3 text-[11.5px] leading-4 text-devr-elements-textTertiary">
            Style controls work in apps styled with Tailwind. Ask AI below for style changes here.
          </p>
        )}

        {sections.image && (
          <Section title="Image">
            <div className="flex gap-2 items-center">
              <button
                type="button"
                onClick={() => imageInput.current?.click()}
                className="flex h-7 items-center gap-1.5 rounded-md bg-devr-elements-background-depth-2 px-2.5 text-xs text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-3"
              >
                <span className="i-ph:image" />
                Replace image
              </button>
              {selection.src && (
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-devr-elements-textTertiary"
                  title={selection.src}
                >
                  {selection.src}
                </span>
              )}
            </div>
            <input
              ref={imageInput}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={({ target }) => {
                const [picked] = target.files ?? [];

                // Clear the input so picking the same image again still fires.
                target.value = '';

                if (picked) {
                  props.onReplaceImage(picked);
                }
              }}
            />
          </Section>
        )}
      </div>

      <footer className="border-t border-devr-elements-borderColor p-2.5">
        <div className="flex items-end gap-1.5 rounded-xl border border-devr-elements-borderColor bg-devr-elements-background-depth-2 py-1 pl-2.5 pr-1 focus-within:border-accent-500">
          <textarea
            ref={promptInput}
            value={prompt}
            rows={prompt.length > 40 ? 2 : 1}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={submitOnEnter(() => sendPrompt())}
            placeholder="Ask AI to change this…"
            aria-label="Ask AI to change this element"
            className="max-h-24 min-h-[1.5rem] flex-1 resize-none bg-transparent py-0.5 text-[12.5px] leading-5 text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary"
          />
          <button
            type="button"
            onClick={sendPrompt}
            disabled={!prompt.trim()}
            aria-label="Send to AI"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-accent-500 text-onaccent disabled:opacity-30"
          >
            <span className="i-ph:arrow-up text-xs" />
          </button>
        </div>
      </footer>
    </aside>
  );
}
