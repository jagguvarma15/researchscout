import { describe, expect, it } from 'vitest';

import {
  cleanTags,
  groupByStatus,
  isStatus,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  moveCount,
  movedMessage,
  parseTags,
  SECTION_ORDER,
  STATUS_FLOW,
} from './library';

describe('reading statuses', () => {
  it('are the three the API knows, and nothing else', () => {
    expect([...STATUS_FLOW].sort()).toEqual(['done', 'reading', 'to-read']);
    expect([...SECTION_ORDER].sort()).toEqual([...STATUS_FLOW].sort());
    expect(isStatus('reading')).toBe(true);
    for (const value of ['', 'read', 'Done', null, undefined, 3]) expect(isStatus(value)).toBe(false);
  });

  it('put what is being read first on the page and finished papers last', () => {
    expect(SECTION_ORDER[0]).toBe('reading');
    expect(SECTION_ORDER[SECTION_ORDER.length - 1]).toBe('done');
  });
});

describe('grouping a list by status', () => {
  it('keeps each group in the order the list arrived in', () => {
    const items = [
      { id: 'a', status: 'done' },
      { id: 'b', status: 'reading' },
      { id: 'c', status: 'to-read' },
      { id: 'd', status: 'reading' },
    ];
    const groups = groupByStatus(items);
    expect(groups.reading.map((item) => item.id)).toEqual(['b', 'd']);
    expect(groups['to-read'].map((item) => item.id)).toEqual(['c']);
    expect(groups.done.map((item) => item.id)).toEqual(['a']);
  });

  it('leaves out a status it does not know rather than inventing a shelf for it', () => {
    const groups = groupByStatus([{ status: 'archived' }, { status: 'done' }]);
    expect(groups.done).toHaveLength(1);
    expect(groups.reading).toHaveLength(0);
    expect(groups['to-read']).toHaveLength(0);
  });
});

describe('what was typed in the tags field', () => {
  it('is split on commas, trimmed, and stripped of blanks', () => {
    expect(cleanTags(' rl ,  reading-group ,, ')).toEqual(['rl', 'reading-group']);
    expect(cleanTags('')).toEqual([]);
  });

  it('keeps the first spelling of a repeated tag', () => {
    expect(cleanTags('RL, rl, Rl, vision')).toEqual(['RL', 'vision']);
  });

  it('collapses inner whitespace and holds each tag to the length the API takes', () => {
    expect(cleanTags('graph   neural   nets')).toEqual(['graph neural nets']);
    const [long] = cleanTags('x'.repeat(MAX_TAG_LENGTH + 20));
    expect(long).toHaveLength(MAX_TAG_LENGTH);
  });

  it('stops at the number of tags the API takes', () => {
    const many = Array.from({ length: MAX_TAGS + 5 }, (_, index) => `t${index}`).join(',');
    expect(cleanTags(many)).toHaveLength(MAX_TAGS);
  });
});

describe('counts after a paper moves', () => {
  it('take one from where it was and give one to where it went', () => {
    expect(moveCount({ 'to-read': 3, reading: 1, done: 2 }, 'to-read', 'reading')).toEqual({
      'to-read': 2,
      reading: 2,
      done: 2,
    });
  });

  it('do not change when nothing moved, and never go below nothing', () => {
    const counts = { 'to-read': 0, reading: 1, done: 0 };
    expect(moveCount(counts, 'reading', 'reading')).toEqual(counts);
    expect(moveCount(counts, 'to-read', 'done')).toEqual({ 'to-read': 0, reading: 1, done: 1 });
  });

  it('leave a status the page never counted absent', () => {
    expect(moveCount({ reading: 1 }, 'reading', 'done')).toEqual({ reading: 0 });
  });
});

describe('the message after a change', () => {
  it('names where the paper went and the paper', () => {
    expect(movedMessage('Attention Is All You Need', 'done')).toBe(
      'Moved to Done: Attention Is All You Need',
    );
    expect(movedMessage('  ', 'to-read')).toBe('Moved to To read');
  });
});

describe('tags read back from a row', () => {
  it('are the list that was written', () => {
    expect(parseTags('["rl","reading-group"]')).toEqual(['rl', 'reading-group']);
  });

  it('are none for anything that is not a list of words', () => {
    for (const raw of [null, undefined, '', 'rl', '{"a":1}', '[1, null, ""]']) {
      expect(parseTags(raw)).toEqual([]);
    }
  });
});
