// The avatar set and its drawings. The server stores a bare slug, so the web decides what
// exists; these pin that every name has a drawing, that a name outside the set degrades to
// initials rather than to nothing, and the one property that lets the drawings be placed
// as raw markup - that they are shapes with colours on them and nothing else.

import { describe, expect, it } from 'vitest';

import { avatarArt } from './avatar-art';
import { AVATARS, avatarChoice, initialsOf, isAvatarSlug, type AvatarSlug } from './avatars';

describe('the set', () => {
  it('keeps the ten names accounts already store', () => {
    expect(AVATARS.map((choice) => choice.slug)).toEqual([
      'captain',
      'swordsman',
      'navigator',
      'cook',
      'sniper',
      'doctor',
      'shipwright',
      'musician',
      'archaeologist',
      'helmsman',
    ]);
  });

  it('reads a stored value as a choice only when the set has it', () => {
    expect(isAvatarSlug('cook')).toBe(true);
    expect(avatarChoice('cook')).toBe('cook');
    for (const stale of ['pirate', '', null, undefined]) {
      expect(isAvatarSlug(stale)).toBe(false);
      expect(avatarChoice(stale)).toBeNull();
    }
  });
});

describe('the drawings', () => {
  it('has one for every name, each different from the rest', () => {
    const drawn = AVATARS.map((choice) => avatarArt(choice.slug));
    for (const art of drawn) expect(art.length).toBeGreaterThan(200);
    expect(new Set(drawn).size).toBe(AVATARS.length);
  });

  it('draws nothing for a name outside the set', () => {
    expect(avatarArt('pirate' as AvatarSlug)).toBe('');
  });

  it('is shapes with their colours on them: no classes, styles, scripts or links', () => {
    for (const { slug } of AVATARS) {
      const art = avatarArt(slug);
      // Colours as attributes are the reason the set costs the shared stylesheet nothing.
      expect(art).not.toMatch(/\sclass=|\sstyle=|currentColor/);
      expect(art).not.toMatch(/<script|<foreignObject|<a\s|href=|\son[a-z]+=/i);
      const tags = new Set([...art.matchAll(/<([a-zA-Z]+)/g)].map((match) => match[1]));
      for (const tag of tags) expect(['rect', 'path', 'circle', 'ellipse']).toContain(tag);
      // Each brings its own backdrop, which is what lets one drawing serve both themes.
      expect(art.startsWith('<rect width="64" height="64" fill="#')).toBe(true);
    }
  });
});

describe('initialsOf', () => {
  it('takes up to two initials from a name, a handle or an address', () => {
    expect(initialsOf('Ada Lovelace')).toBe('AL');
    expect(initialsOf('ada.lovelace@example.org')).toBe('AL');
    expect(initialsOf('grace')).toBe('G');
    expect(initialsOf('Jean-Luc van der Berg')).toBe('JL');
  });

  it('is a question mark when there is nothing to take them from', () => {
    expect(initialsOf('')).toBe('?');
    expect(initialsOf(null)).toBe('?');
    expect(initialsOf(' . ')).toBe('?');
  });
});
