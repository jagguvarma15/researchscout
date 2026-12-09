import { describe, expect, it } from 'vitest';

import { activeTab, tabAfterKey } from './tabs';

describe('tabAfterKey', () => {
  it('steps with the arrows and wraps at both ends', () => {
    expect(tabAfterKey('ArrowRight', 0, 4)).toBe(1);
    expect(tabAfterKey('ArrowRight', 3, 4)).toBe(0);
    expect(tabAfterKey('ArrowLeft', 2, 4)).toBe(1);
    expect(tabAfterKey('ArrowLeft', 0, 4)).toBe(3);
  });

  it('jumps to the ends with Home and End', () => {
    expect(tabAfterKey('Home', 2, 4)).toBe(0);
    expect(tabAfterKey('End', 0, 4)).toBe(3);
  });

  it('leaves every other key, and an empty list, alone', () => {
    expect(tabAfterKey('Enter', 1, 4)).toBeNull();
    expect(tabAfterKey('ArrowDown', 1, 4)).toBeNull();
    expect(tabAfterKey('ArrowRight', 0, 0)).toBeNull();
  });
});

describe('activeTab', () => {
  const tabs = ['overview', 'interests', 'appearance', 'account'] as const;

  it('is the requested tab when the page has it', () => {
    expect(activeTab('appearance', tabs)).toBe('appearance');
  });

  it('falls back to the first for nothing or for a name the page does not have', () => {
    expect(activeTab(null, tabs)).toBe('overview');
    expect(activeTab('billing', tabs)).toBe('overview');
    expect(activeTab('', tabs)).toBe('overview');
  });
});
