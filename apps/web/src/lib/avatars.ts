// The avatar set: a pirate crew of owls, drawn in lib/avatar-art.ts and placed by
// AvatarArt.svelte. The server stores only a slug and checks its shape, so this list is the
// single place that decides what exists - a stored slug that is not here renders as
// initials, which is how an old account survives the set changing. The ten names have not
// changed since the set was first drawn, so a choice made against the old drawings shows
// the same crew member in the new ones.

export const AVATARS = [
  { slug: 'captain', label: 'Captain' },
  { slug: 'swordsman', label: 'Swordsman' },
  { slug: 'navigator', label: 'Navigator' },
  { slug: 'cook', label: 'Cook' },
  { slug: 'sniper', label: 'Sniper' },
  { slug: 'doctor', label: 'Doctor' },
  { slug: 'shipwright', label: 'Shipwright' },
  { slug: 'musician', label: 'Musician' },
  { slug: 'archaeologist', label: 'Archaeologist' },
  { slug: 'helmsman', label: 'Helmsman' },
] as const;

export type AvatarSlug = (typeof AVATARS)[number]['slug'];

export function isAvatarSlug(value: string | null | undefined): value is AvatarSlug {
  return AVATARS.some((choice) => choice.slug === value);
}

/** The stored value as a drawable choice: the slug when the set still has it, else null. */
export function avatarChoice(value: string | null | undefined): AvatarSlug | null {
  return isAvatarSlug(value) ? value : null;
}

/**
 * What stands in for a picture: up to two initials from a name, a handle or an address
 * ("Ada Lovelace" -> "AL", "ada.lovelace@example.org" -> "AL"), and "?" for nothing.
 */
export function initialsOf(name: string | null | undefined): string {
  return (
    (name ?? '')
      .split(/[\s._@-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase() || '?'
  );
}
