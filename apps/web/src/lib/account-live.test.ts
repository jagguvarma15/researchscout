// A saved change to the account has to reach the parts of the page drawn before it - and
// the header menu, which may not have woken yet when the change was made.

import { beforeEach, describe, expect, it } from 'vitest';

import {
  announceAccountChange,
  latestAccountChange,
  onAccountChange,
  resetAccountChanges,
  type AccountChange,
} from './account-live';

beforeEach(() => resetAccountChanges());

describe('account changes', () => {
  it('reaches a listener, merged with what was announced before', () => {
    const heard: AccountChange[] = [];
    const stop = onAccountChange((change) => heard.push(change));
    announceAccountChange({ avatar: 'cook' });
    announceAccountChange({ name: 'Grace' });
    stop();
    expect(heard).toEqual([{ avatar: 'cook' }, { avatar: 'cook', name: 'Grace' }]);
  });

  it('tells a late listener what it missed, straight away', () => {
    announceAccountChange({ avatar: null });
    const heard: AccountChange[] = [];
    const stop = onAccountChange((change) => heard.push(change));
    stop();
    // null is a choice (initials), not an absence, and must be replayed like any other.
    expect(heard).toEqual([{ avatar: null }]);
  });

  it('says nothing to a listener when nothing was changed', () => {
    const heard: AccountChange[] = [];
    onAccountChange((change) => heard.push(change))();
    expect(heard).toEqual([]);
  });

  it('stops when asked to', () => {
    const heard: AccountChange[] = [];
    const stop = onAccountChange((change) => heard.push(change));
    stop();
    announceAccountChange({ interests: 3 });
    expect(heard).toEqual([]);
  });

  it('forgets at the next navigation: that page is rendered from the account itself', () => {
    announceAccountChange({ avatar: 'doctor' });
    expect(latestAccountChange()).toEqual({ avatar: 'doctor' });
    document.dispatchEvent(new Event('astro:after-swap'));
    expect(latestAccountChange()).toEqual({});
  });
});
