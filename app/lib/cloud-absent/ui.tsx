import type { ComponentType } from 'react';

/* Stand-ins for app/cloud/ui.tsx in the Community tree: nothing in the top bar, no extra settings sections. */
export const HeaderBadge: ComponentType | null = null;
export const SettingsPanels: Readonly<Record<string, ComponentType>> = {};
