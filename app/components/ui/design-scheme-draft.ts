// @unocss-include: the class names below are only written here.
import type { CSSProperties } from 'react';
import { defaultDesignScheme, type DesignScheme } from '~/types/design-scheme';

/*
 * The editable copy of a design scheme behind ColorSchemeDialog. Kept apart
 * from the component so the merge, toggle and card-style rules are testable.
 */

export type DesignSection = 'colors' | 'typography' | 'features';

export const DESIGN_SECTIONS: ReadonlyArray<{ id: DesignSection; label: string; icon: string }> = [
  { id: 'colors', label: 'Colors', icon: 'i-ph:palette' },
  { id: 'typography', label: 'Typography', icon: 'i-ph:text-aa' },
  { id: 'features', label: 'Features', icon: 'i-ph:magic-wand' },
];

/**
 * A fresh, fully populated draft: saved colours over the defaults so a role
 * added later still has a value, and the default lists when none are saved.
 */
export function draftFromScheme(scheme?: DesignScheme): DesignScheme {
  return {
    palette: { ...defaultDesignScheme.palette, ...scheme?.palette },
    features: [...(scheme?.features ?? defaultDesignScheme.features)],
    font: [...(scheme?.font ?? defaultDesignScheme.font)],
  };
}

/** The list with `key` added, or removed when it was already there. */
export function toggled(list: readonly string[], key: string): string[] {
  return list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
}

export function draftSummary(draft: DesignScheme): string {
  return `${Object.keys(draft.palette).length} colors • ${draft.font.length} fonts • ${draft.features.length} features`;
}

const GRADIENT_ON = 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)';

/**
 * Each feature card previews its own feature: the rounded card gets rounder,
 * the border card gets a thicker border, the shadow card a deeper shadow and
 * the gradient card a gradient fill once selected.
 */
export function featureCardLook(feature: string, selected: boolean): { className: string; style?: CSSProperties } {
  const corners =
    feature === 'border' ? 'rounded-lg' : feature === 'rounded' && selected ? 'rounded-3xl' : 'rounded-xl';

  const shadow = feature === 'shadow' ? (selected ? 'shadow-xl' : 'shadow-lg') : 'shadow-md';

  let surface: string;

  if (feature === 'gradient') {
    surface = '';
  } else if (feature === 'border') {
    surface = selected
      ? 'border-3 border-devr-elements-borderColorActive bg-devr-elements-item-backgroundAccent text-devr-elements-item-contentAccent'
      : 'border-2 border-devr-elements-borderColor hover:border-devr-elements-borderColorActive text-devr-elements-textSecondary';
  } else {
    surface = selected
      ? 'bg-devr-elements-item-backgroundAccent text-devr-elements-item-contentAccent shadow-lg'
      : 'bg-devr-elements-bg-depth-3 hover:bg-devr-elements-bg-depth-2 text-devr-elements-textSecondary hover:text-devr-elements-textPrimary';
  }

  const className = [
    'group relative w-full p-6 text-sm font-medium transition-all duration-200 bg-devr-elements-background-depth-3 text-devr-elements-item-textSecondary',
    corners,
    surface,
    shadow,
  ]
    .filter(Boolean)
    .join(' ');

  if (feature !== 'gradient') {
    return { className };
  }

  return {
    className,
    style: selected
      ? { background: GRADIENT_ON, color: 'white' }
      : { background: 'var(--devr-elements-bg-depth-3)', color: 'var(--devr-elements-textSecondary)' },
  };
}
