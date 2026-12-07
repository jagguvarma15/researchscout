import { describe, expect, it } from 'vitest';

import { pickHref, sortLabel, windowLabel } from './list-picks';

const from = (query: string) => new URLSearchParams(query);

describe('what the menus are labelled with', () => {
  it('names the window the list is showing', () => {
    expect(windowLabel('7', '', '')).toBe('Last 7 days');
    expect(windowLabel('14', '', '')).toBe('Last 14 days');
    expect(windowLabel('1', '', '')).toBe('Last day');
    expect(windowLabel('', '2025', '')).toBe('2025');
    expect(windowLabel('', '2025', '3')).toBe('2025-03');
    expect(windowLabel('', '', '')).toBe('All time');
  });

  it('names the order, and reads anything unknown as the default', () => {
    expect(sortLabel('newest')).toBe('Newest');
    expect(sortLabel('citations')).toBe('Most cited');
    expect(sortLabel('activity')).toBe('Most active');
    expect(sortLabel('sideways')).toBe('Newest');
  });
});

describe('a choice from a menu', () => {
  it('changes one setting and keeps every other filter', () => {
    const rendered = from('topic=nlp&topic=cv&keyword=attention&sort=citations&days=7');
    expect(pickHref(rendered, 'days', '30')).toBe('/?topic=nlp&topic=cv&keyword=attention&sort=citations&days=30');
    expect(pickHref(rendered, 'sort', 'activity')).toBe('/?topic=nlp&topic=cv&keyword=attention&sort=activity&days=7');
  });

  it('goes back to the first page', () => {
    expect(pickHref(from('days=30&page=4'), 'sort', 'citations')).toBe('/?days=30&sort=citations');
    expect(pickHref(from('days=30&page=4'), 'days', '90')).toBe('/?days=90');
  });

  it('drops the order from the address when it is the default', () => {
    expect(pickHref(from('days=30&sort=citations'), 'sort', 'newest')).toBe('/?days=30');
  });

  it('lets a window replace a year', () => {
    expect(pickHref(from('year=2025&month=3&topic=rl'), 'days', '90')).toBe('/?topic=rl&days=90');
  });

  it('never answers with a bare address, which would hand the page back to saved defaults', () => {
    expect(pickHref(from('sort=citations'), 'sort', 'newest')).toBe('/?sort=newest');
    expect(pickHref(from(''), 'sort', 'newest')).toBe('/?sort=newest');
  });

  it('leaves what it was given untouched', () => {
    const rendered = from('days=7&page=2');
    pickHref(rendered, 'days', '30');
    expect(rendered.toString()).toBe('days=7&page=2');
  });
});
