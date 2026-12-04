import { describe, expect, it } from 'vitest';

import { LAYOUT_KEYS, PRESETS, activePreset, presetChanges } from './presets';

describe('presets', () => {
  it('are distinct layouts, so at most one can be active', () => {
    const shapes = PRESETS.map((preset) => JSON.stringify(presetChanges(preset)));
    expect(new Set(shapes).size).toBe(PRESETS.length);
  });

  it('classic is the stock layout: every key back at its default', () => {
    const classic = PRESETS.find((preset) => preset.id === 'classic');
    expect(classic && presetChanges(classic)).toEqual({
      view: null,
      width: null,
      rail: null,
      split: null,
    });
  });

  it('changes always name every layout key, so one preset fully replaces another', () => {
    for (const preset of PRESETS) {
      expect(Object.keys(presetChanges(preset)).sort()).toEqual([...LAYOUT_KEYS].sort());
    }
  });
});

describe('activePreset', () => {
  it('finds the preset the preferences amount to', () => {
    expect(activePreset({})?.id).toBe('classic');
    expect(activePreset({ width: 'focused', split: 'off' })?.id).toBe('editorial');
    expect(activePreset({ view: 'table', rail: 'collapsed' })?.id).toBe('dense');
    expect(
      activePreset({ view: 'cards', width: 'focused', rail: 'collapsed', split: 'off' })?.id
    ).toBe('focus');
  });

  it('ignores appearance: an accent does not make a layout custom', () => {
    expect(activePreset({ accent: 'plum', fontSize: 'large', density: 'compact' })?.id).toBe(
      'classic'
    );
  });

  it('is null once any one layout value is changed by hand', () => {
    expect(activePreset({ view: 'cards' })).toBeNull();
    expect(activePreset({ view: 'table', rail: 'collapsed', split: 'off' })).toBeNull();
    expect(activePreset({ width: 'focused' })).toBeNull();
  });
});
