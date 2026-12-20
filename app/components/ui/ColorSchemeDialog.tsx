import { useEffect, useState, type FC, type ReactNode } from 'react';
import { Button } from './Button';
import * as Modal from './Dialog';
import {
  DESIGN_SECTIONS,
  draftFromScheme,
  draftSummary,
  featureCardLook,
  toggled,
  type DesignSection,
} from './design-scheme-draft';
import { designFeatures, designFonts, paletteRoles, type DesignScheme } from '~/types/design-scheme';

export type ColorSchemeDialogProps = {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;

  /** The saved scheme; the dialog edits a copy of it. */
  designScheme?: DesignScheme;
  setDesignScheme?: (next: DesignScheme) => void;
};

/*
 * Lets the user pick the colours, fonts and visual features the AI should
 * design with. Edits stay in a draft until Save; reopening starts again from
 * the saved scheme.
 */
const TAB_ON = 'bg-devr-elements-background-depth-3 text-devr-elements-textPrimary shadow-md';

const TAB_OFF = [
  'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary',
  'hover:bg-devr-elements-bg-depth-2 hover:text-devr-elements-textPrimary',
].join(' ');

export const ColorSchemeDialog: FC<ColorSchemeDialogProps> = ({
  open,
  onOpenChange,
  designScheme,
  setDesignScheme,
}) => {
  const [draft, setDraft] = useState(() => draftFromScheme(designScheme));
  const [section, setSection] = useState<DesignSection>('colors');

  useEffect(() => {
    if (open) {
      setDraft(draftFromScheme(designScheme));
    }
  }, [open, designScheme]);

  const close = () => onOpenChange(false);

  const save = () => {
    setDesignScheme?.(draft);
    close();
  };

  return (
    <Modal.DialogRoot onOpenChange={onOpenChange} open={open}>
      <Modal.Dialog>
        <div className="flex max-h-[85vh] min-w-[480px] max-w-[90vw] flex-col gap-6 overflow-hidden p-4">
          <div>
            <Modal.DialogTitle className="text-devr-elements-textPrimary text-2xl font-bold">
              {'Design Palette & Features'}
            </Modal.DialogTitle>
            <Modal.DialogDescription className="text-devr-elements-textSecondary leading-relaxed">
              {'Choose the colours, fonts and finishing touches the AI should build with, '}
              {'so new screens come out in your style.'}
            </Modal.DialogDescription>
          </div>

          <div role="tablist" className="flex gap-1 rounded-xl bg-devr-elements-bg-depth-3 p-1">
            {DESIGN_SECTIONS.map(({ id, label, icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={section === id}
                onClick={() => setSection(id)}
                className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-3 font-medium transition-all duration-200 ${
                  section === id ? TAB_ON : TAB_OFF
                }`}
              >
                <span className={`${icon} text-lg`} />
                {label}
              </button>
            ))}
          </div>

          <div role="tabpanel" className="min-h-92 overflow-y-auto">
            {section === 'colors' && (
              <Section
                title="Color Palette"
                action={
                  <button
                    type="button"
                    onClick={() => setDraft(draftFromScheme())}
                    className="flex items-center gap-2 rounded-lg bg-transparent text-sm text-devr-elements-textSecondary transition-all duration-200 hover:bg-devr-elements-bg-depth-2 hover:text-devr-elements-textPrimary"
                  >
                    <span className="text-sm i-ph:arrow-clockwise" />
                    Reset
                  </button>
                }
                grid="grid-cols-1 gap-3 md:grid-cols-2"
              >
                {paletteRoles.map(({ key, label, description }) => (
                  <ColorRole
                    key={key}
                    id={key}
                    label={label}
                    description={description}
                    value={draft.palette[key]}
                    onChange={(colour) => setDraft((d) => ({ ...d, palette: { ...d.palette, [key]: colour } }))}
                  />
                ))}
              </Section>
            )}

            {section === 'typography' && (
              <Section title="Typography" grid="grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {designFonts.map((option) => (
                  <FontChoice
                    key={option.key}
                    family={option.key}
                    label={option.label}
                    preview={option.preview}
                    selected={draft.font.includes(option.key)}
                    onToggle={() => setDraft((d) => ({ ...d, font: toggled(d.font, option.key) }))}
                  />
                ))}
              </Section>
            )}

            {section === 'features' && (
              <Section title="Design Features" grid="grid-cols-1 gap-4 sm:grid-cols-2">
                {designFeatures.map((option) => (
                  <FeatureChoice
                    key={option.key}
                    feature={option.key}
                    label={option.label}
                    selected={draft.features.includes(option.key)}
                    onToggle={() => setDraft((d) => ({ ...d, features: toggled(d.features, option.key) }))}
                  />
                ))}
              </Section>
            )}
          </div>

          <div className="flex items-center justify-between">
            <div className="text-sm text-devr-elements-textSecondary">{draftSummary(draft)}</div>
            <div className="gap-3 flex">
              <Button onClick={close} variant="secondary">
                Cancel
              </Button>
              <Button
                variant="ghost"
                onClick={save}
                className="bg-devr-elements-button-primary-background text-devr-elements-button-primary-text hover:bg-devr-elements-button-primary-backgroundHover"
              >
                Save Changes
              </Button>
            </div>
          </div>
        </div>
      </Modal.Dialog>
    </Modal.DialogRoot>
  );
};

function Section(props: { title: string; action?: ReactNode; grid: string; children: ReactNode }) {
  const { title, action, grid } = props;

  return (
    <section className="space-y-4">
      <div className="justify-between flex items-center">
        <h3 className="flex items-center gap-2 text-lg font-semibold text-devr-elements-textPrimary">
          <span className="h-2 w-2 rounded-full bg-devr-elements-item-contentAccent" />
          {title}
        </h3>
        {action}
      </div>
      <div className={`custom-scrollbar grid max-h-80 overflow-y-auto pr-2 ${grid}`}>{props.children}</div>
    </section>
  );
}

type ColorRoleProps = {
  id: string;
  label: string;
  description: string;
  value: string;
  onChange: (hex: string) => void;
};

function ColorRole(props: ColorRoleProps) {
  const inputId = `color-input-${props.id}`;

  return (
    <div className="group flex items-center gap-4 rounded-xl border border-transparent bg-devr-elements-bg-depth-3 p-4 transition-all duration-200 hover:border-devr-elements-borderColor hover:bg-devr-elements-bg-depth-2">
      <label htmlFor={inputId} className="relative flex-shrink-0 cursor-pointer">
        <span
          aria-hidden="true"
          className="block h-12 w-12 rounded-xl shadow-md ring-2 ring-transparent transition-all duration-200 hover:scale-110 hover:ring-devr-elements-borderColorActive"
          style={{ backgroundColor: props.value }}
        />
        <input
          id={inputId}
          type="color"
          value={props.value}
          aria-label={`Change ${props.label} color`}
          onChange={(event) => props.onChange(event.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-devr-elements-bg-depth-1 shadow-sm">
          <span className="text-xs text-devr-elements-textSecondary i-ph:pencil-simple" />
        </span>
      </label>
      <div className="flex-1 min-w-0">
        <div className="font-semibold text-devr-elements-textPrimary">{props.label}</div>
        <div className="line-clamp-2 text-sm leading-relaxed text-devr-elements-textSecondary">{props.description}</div>
        <div className="mt-1 inline-block rounded-md bg-devr-elements-bg-depth-1 px-2 py-1 font-mono text-xs text-devr-elements-textTertiary">
          {props.value}
        </div>
      </div>
    </div>
  );
}

type FontChoiceProps = { family: string; label: string; preview: string; selected: boolean; onToggle: () => void };

function FontChoice(props: FontChoiceProps) {
  const accent = props.selected ? 'text-devr-elements-item-contentAccent' : '';

  return (
    <button
      type="button"
      aria-pressed={props.selected}
      onClick={props.onToggle}
      className={`group rounded-xl border-2 p-4 transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-devr-elements-borderColorActive ${
        props.selected
          ? 'border-devr-elements-borderColorActive bg-devr-elements-item-backgroundAccent shadow-lg'
          : 'border-devr-elements-borderColor bg-devr-elements-background-depth-3 hover:border-devr-elements-borderColorActive hover:bg-devr-elements-bg-depth-2'
      }`}
    >
      <div className="space-y-2 text-center">
        <div
          className={`text-2xl font-medium transition-colors ${accent || 'text-devr-elements-textPrimary'}`}
          style={{ fontFamily: props.family }}
        >
          {props.preview}
        </div>
        <div className={`text-sm font-medium transition-colors ${accent || 'text-devr-elements-textSecondary'}`}>
          {props.label}
        </div>
        {props.selected && (
          <div className="mx-auto flex h-6 w-6 items-center justify-center rounded-full bg-devr-elements-item-contentAccent">
            <span className="i-ph:check text-sm text-onaccent" />
          </div>
        )}
      </div>
    </button>
  );
}

function FeatureChoice(props: { feature: string; label: string; selected: boolean; onToggle: () => void }) {
  const look = featureCardLook(props.feature, props.selected);

  return (
    <div className="flex min-h-[140px] items-stretch p-2">
      <button
        type="button"
        aria-pressed={props.selected}
        onClick={props.onToggle}
        className={`flex-1 ${look.className}`}
        style={look.style}
      >
        <div className="flex flex-col gap-4 items-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-devr-elements-bg-depth-1 bg-opacity-20">
            <FeatureGlyph feature={props.feature} selected={props.selected} />
          </div>
          <div className="text-center w-full">
            <div className="font-semibold">{props.label}</div>
            {props.selected && <div className="mx-auto mt-2 h-1 w-8 rounded-full bg-current opacity-60" />}
          </div>
        </div>
      </button>
    </div>
  );
}

/** A small drawing of each feature, a little stronger when it is on. */
function FeatureGlyph({ feature, selected }: { feature: string; selected: boolean }) {
  const strength = selected ? 'opacity-90' : 'opacity-70';
  const tile = 'h-6 w-6 transition-all duration-200';

  switch (feature) {
    case 'rounded':
      return <div className={`${tile} bg-current opacity-80 ${selected ? 'rounded-full' : 'rounded'}`} />;
    case 'border':
      return (
        <div
          className={`${tile} rounded-lg border-current ${selected ? 'border-3 opacity-90' : 'border-2 opacity-70'}`}
        />
      );
    case 'gradient':
      return (
        <div className={`${tile} rounded-lg bg-gradient-to-br from-accent-400 via-pink-400 to-indigo-400 opacity-90`} />
      );
    case 'shadow':
      return (
        <div className="relative" data-glyph="shadow">
          <div className={`${tile} rounded-lg bg-current ${strength}`} />
          <div
            className={`${tile} absolute left-1 top-1 rounded-lg bg-current ${selected ? 'opacity-40' : 'opacity-30'}`}
          />
        </div>
      );
    case 'frosted-glass':
      return (
        <div className="relative" data-glyph="glass">
          <div className={`${tile} rounded-lg border border-white/30 bg-white/20 backdrop-blur-sm ${strength}`} />
          <div
            className={`${tile} absolute inset-0 rounded-lg bg-gradient-to-br from-white/10 to-transparent backdrop-blur-md ${
              selected ? 'opacity-60' : 'opacity-40'
            }`}
          />
        </div>
      );
    default:
      return null;
  }
}
