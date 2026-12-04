// Named layouts: one press sets the feed view, the content width, the rail and the preview
// pane together. The pane is part of the stock layout, so a preset says so only when it
// turns the pane off. A preset is not stored - which one is active is worked out from the four
// values, so changing any one of them by hand reads as "Custom" without a second source of
// truth to fall out of step.

import type { Prefs, Rail, Split, View, Width } from './prefs';

export interface Layout {
  view?: View;
  width?: Width;
  rail?: Rail;
  split?: Split;
}

export const LAYOUT_KEYS = ['view', 'width', 'rail', 'split'] as const;

export interface Preset {
  id: 'classic' | 'editorial' | 'dense' | 'focus';
  name: string;
  blurb: string;
  layout: Layout;
}

export const PRESETS: readonly Preset[] = [
  { id: 'classic', name: 'Classic', blurb: 'A list with a preview beside it', layout: {} },
  {
    id: 'editorial',
    name: 'Editorial',
    blurb: 'A narrow column for reading',
    layout: { width: 'focused', split: 'off' },
  },
  {
    id: 'dense',
    name: 'Dense',
    blurb: 'A table, an icon rail and a preview',
    layout: { view: 'table', rail: 'collapsed' },
  },
  {
    id: 'focus',
    name: 'Focus',
    blurb: 'Cards and nothing else',
    layout: { view: 'cards', width: 'focused', rail: 'collapsed', split: 'off' },
  },
];

/** The updatePrefs changes that apply a preset: every layout key, null where it is default. */
export function presetChanges(preset: Preset): { [K in keyof Layout]-?: Layout[K] | null } {
  return {
    view: preset.layout.view ?? null,
    width: preset.layout.width ?? null,
    rail: preset.layout.rail ?? null,
    split: preset.layout.split ?? null,
  };
}

/** The preset the current preferences amount to, or null when they match none. */
export function activePreset(prefs: Prefs): Preset | null {
  return (
    PRESETS.find((preset) => LAYOUT_KEYS.every((key) => preset.layout[key] === prefs[key])) ??
    null
  );
}
