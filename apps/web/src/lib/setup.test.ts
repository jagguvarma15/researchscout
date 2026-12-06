import { describe, expect, it } from 'vitest';

import {
  checkTopic,
  MAX_INTEREST_LENGTH,
  MAX_INTERESTS,
  selectionSummary,
  STARTER_FIELDS,
} from './setup';

describe('checkTopic', () => {
  it('accepts a topic, trimmed and with its inner spaces tidied', () => {
    expect(checkTopic('  agent   evaluation ', [])).toEqual({ ok: true, topic: 'agent evaluation' });
  });

  it('says nothing about an empty draft', () => {
    expect(checkTopic('   ', [])).toEqual({ ok: false, reason: '' });
  });

  it('refuses one that is too long', () => {
    const result = checkTopic('x'.repeat(MAX_INTEREST_LENGTH + 1), []);
    expect(result.ok).toBe(false);
    expect(checkTopic('x'.repeat(MAX_INTEREST_LENGTH), []).ok).toBe(true);
  });

  it('refuses one already chosen, whatever its case - a pressed field counts', () => {
    expect(checkTopic('machine LEARNING', ['Machine learning'])).toEqual({
      ok: false,
      reason: 'Already chosen.',
    });
  });

  it('refuses one past the limit', () => {
    const full = Array.from({ length: MAX_INTERESTS }, (_, index) => `topic ${index}`);
    expect(checkTopic('one more', full).ok).toBe(false);
    expect(checkTopic('one more', full.slice(1)).ok).toBe(true);
  });
});

describe('selectionSummary', () => {
  it('counts fields and topics in words', () => {
    expect(selectionSummary(0, 0)).toBe('Nothing chosen yet');
    expect(selectionSummary(1, 0)).toBe('1 field');
    expect(selectionSummary(0, 2)).toBe('2 topics');
    expect(selectionSummary(2, 1)).toBe('2 fields, 1 topic');
  });
});

describe('the starter fields', () => {
  it('are all acceptable interests in their own right, with no repeats', () => {
    const chosen: string[] = [];
    for (const field of STARTER_FIELDS) {
      expect(checkTopic(field, chosen)).toEqual({ ok: true, topic: field });
      chosen.push(field);
    }
    expect(chosen.length).toBeLessThanOrEqual(MAX_INTERESTS);
  });
});
