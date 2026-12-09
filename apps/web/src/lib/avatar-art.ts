// The crew's drawings: ten owls, one per role, as plain SVG markup for AvatarArt.svelte.
// Original drawings - the roles are the classic pirate-crew ones, the props deliberately
// generic (a straw hat is a hat).
//
// Every colour is an attribute on the shape that wears it. That is the point of the
// module: AvatarArt's styles sit in the stylesheet every page loads before it paints, and
// a per-role palette written as CSS would be paid for by every page for a picture most
// never show. Drawn this way the art needs one rule (the round clip) and reads the same in
// both themes - each owl brings its own backdrop.
//
// The strings are built here from constants and nothing else. No account data, no input:
// that is what lets the component place them with {@html}.

import type { AvatarSlug } from './avatars';

const INK = '#1c1917';

interface OwlParts {
  bg: string;
  body: string;
  disc: string;
  belly?: string;
  iris?: string;
  tufts?: 'normal' | 'tall' | 'none';
  eyes?: 'open' | 'wink' | 'dark' | 'none';
  /** Drawn behind the owl, replacing the face discs, on the head, and over everything. */
  back?: string;
  face?: string;
  hat?: string;
  front?: string;
  beak?: string;
}

function eye(cx: number, cy: number, iris: string, r = 6.6): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${iris}"/><circle cx="${cx}" cy="${cy}" r="${(r * 0.53).toFixed(2)}" fill="${INK}"/><circle cx="${cx + 1.5}" cy="${cy - 1.6}" r="1.15" fill="#fff"/>`;
}

function owl(o: OwlParts): string {
  const {
    bg,
    body,
    disc,
    belly = disc,
    iris = '#fde047',
    tufts = 'normal',
    eyes = 'open',
    back = '',
    face = '',
    hat = '',
    front = '',
    beak = '#f59e0b',
  } = o;
  const tuft =
    tufts === 'tall'
      ? `<path d="M10.5 30 L11 4 L28 19 Z" fill="${body}"/><path d="M53.5 30 L53 4 L36 19 Z" fill="${body}"/>`
      : tufts === 'normal'
        ? `<path d="M11.5 29 L15 9.5 L28 19 Z" fill="${body}"/><path d="M52.5 29 L49 9.5 L36 19 Z" fill="${body}"/>`
        : '';
  let eyeArt: string;
  if (eyes === 'open') eyeArt = eye(23, 35, iris) + eye(41, 35, iris);
  else if (eyes === 'wink')
    eyeArt =
      eye(23, 35, iris) +
      `<path d="M36 36.5 Q41 31.5 46 36.5" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`;
  else if (eyes === 'dark')
    eyeArt = `<circle cx="23" cy="35" r="4.6" fill="${INK}"/><circle cx="24.4" cy="33.5" r="1.2" fill="#fff"/><circle cx="41" cy="35" r="4.6" fill="${INK}"/><circle cx="42.4" cy="33.5" r="1.2" fill="#fff"/>`;
  else eyeArt = '';
  return (
    `<rect width="64" height="64" fill="${bg}"/>${back}${tuft}` +
    `<path d="M9 42 C9 25 19 16 32 16 C45 16 55 25 55 42 C55 58 46 70 32 70 C18 70 9 58 9 42 Z" fill="${body}"/>` +
    `<ellipse cx="32" cy="63" rx="13.5" ry="10" fill="${belly}"/>` +
    (face ||
      `<circle cx="23" cy="35" r="11.5" fill="${disc}"/><circle cx="41" cy="35" r="11.5" fill="${disc}"/>`) +
    eyeArt +
    `<path d="M32 48 L27.6 41 Q32 38.6 36.4 41 Z" fill="${beak}"/>` +
    hat +
    front
  );
}

const CREW: { slug: AvatarSlug; art: string }[] = [
  {
    slug: 'captain',
    art: owl({
      bg: '#38bdf8',
      body: '#92400e',
      disc: '#fde8c8',
      belly: '#fcd9a8',
      tufts: 'none',
      hat:
        `<ellipse cx="32" cy="20.5" rx="26" ry="6" fill="#f59e0b"/>` +
        `<ellipse cx="32" cy="19.5" rx="26" ry="5.4" fill="#fbbf24"/>` +
        `<path d="M19 19 C19 3.5 45 3.5 45 19 C40 21.5 24 21.5 19 19 Z" fill="#fcd34d"/>` +
        `<path d="M19 14.2 C24 16.6 40 16.6 45 14.2 V19 C40 21.5 24 21.5 19 19 Z" fill="#dc2626"/>`,
    }),
  },
  {
    slug: 'swordsman',
    art: owl({
      bg: '#86efac',
      body: '#44403c',
      disc: '#e7e5e4',
      belly: '#a8a29e',
      tufts: 'none',
      eyes: 'wink',
      front:
        `<path d="M27 63.5 L53.5 45.5" stroke="#f8fafc" stroke-width="3.8" stroke-linecap="round"/>` +
        `<path d="M24.5 58.5 L31 67.5" stroke="#f59e0b" stroke-width="3.8" stroke-linecap="round"/>` +
        `<path d="M27.5 63 L20 68" stroke="#7c2d12" stroke-width="4.4" stroke-linecap="round"/>`,
      hat:
        `<path d="M53 25 L62.5 21 L59.5 30 Z" fill="#15803d"/><path d="M53 26.5 L61 35 L53.5 33 Z" fill="#166534"/>` +
        `<path d="M10.2 31 C12 19.5 20.5 15.5 32 15.5 C43.5 15.5 52 19.5 53.8 31 C45 25.6 19 25.6 10.2 31 Z" fill="#166534"/>`,
    }),
  },
  {
    slug: 'navigator',
    art: owl({
      bg: '#fb923c',
      body: '#d9a05b',
      disc: '#fff',
      belly: '#fff7ed',
      tufts: 'none',
      eyes: 'dark',
      face: `<path d="M32 52 C19 48 11.5 41 12 32.5 C12.5 25 19.5 22 26 24 C29 25 31 27 32 29.5 C33 27 35 25 38 24 C44.5 22 51.5 25 52 32.5 C52.5 41 45 48 32 52 Z" fill="#fff"/>`,
      front:
        `<circle cx="49.5" cy="51.5" r="9.5" fill="#fff" stroke="#1e293b" stroke-width="2.6"/>` +
        `<path d="M49.5 44.5 L52 51.5 L47 51.5 Z" fill="#dc2626"/><path d="M49.5 58.5 L47 51.5 L52 51.5 Z" fill="#64748b"/>`,
    }),
  },
  {
    slug: 'cook',
    art: owl({
      bg: '#fb7185',
      body: '#f1f5f9',
      disc: '#ffffff',
      belly: '#ffffff',
      tufts: 'none',
      hat:
        `<circle cx="23" cy="11" r="7.5" fill="#fff"/><circle cx="32" cy="8" r="8.5" fill="#fff"/><circle cx="41" cy="11" r="7.5" fill="#fff"/>` +
        `<rect x="20" y="11" width="24" height="10.5" rx="1.5" fill="#fff"/>` +
        `<path d="M20 21.5 H44" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>`,
      front: `<path d="M19 55.5 L45 55.5 L32 69 Z" fill="#2563eb"/>`,
    }),
  },
  {
    slug: 'sniper',
    art: owl({
      bg: '#facc15',
      body: '#7c2d12',
      disc: '#fdba74',
      belly: '#fed7aa',
      tufts: 'tall',
      hat:
        `<path d="M10.5 28 Q32 14 53.5 28" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/>` +
        `<circle cx="24.5" cy="20.5" r="5.6" fill="#7dd3fc" stroke="${INK}" stroke-width="2.4"/>` +
        `<circle cx="39.5" cy="20.5" r="5.6" fill="#7dd3fc" stroke="${INK}" stroke-width="2.4"/>`,
    }),
  },
  {
    slug: 'doctor',
    art: owl({
      bg: '#5eead4',
      body: '#64748b',
      disc: '#f1f5f9',
      belly: '#e2e8f0',
      hat:
        `<path d="M11 29 Q32 17 53 29" fill="none" stroke="#1e293b" stroke-width="2.8" stroke-linecap="round"/>` +
        `<circle cx="32" cy="19.5" r="6.6" fill="#f8fafc" stroke="#1e293b" stroke-width="2.4"/><circle cx="32" cy="19.5" r="1.8" fill="#1e293b"/>`,
      front:
        `<circle cx="48.5" cy="52" r="9" fill="#fff"/>` +
        `<path d="M48.5 46.5 V57.5 M43 52 H54" stroke="#dc2626" stroke-width="3.6" stroke-linecap="round"/>`,
    }),
  },
  {
    slug: 'shipwright',
    art: owl({
      bg: '#fdba74',
      body: '#1d4ed8',
      disc: '#bfdbfe',
      belly: '#93c5fd',
      eyes: 'none',
      face:
        `<circle cx="23" cy="35" r="11.5" fill="#bfdbfe"/><circle cx="41" cy="35" r="11.5" fill="#bfdbfe"/>` +
        `<path d="M10 35 H54" stroke="${INK}" stroke-width="3"/>` +
        `<circle cx="23" cy="35" r="7.6" fill="${INK}" stroke="#f59e0b" stroke-width="2.6"/><circle cx="41" cy="35" r="7.6" fill="${INK}" stroke="#f59e0b" stroke-width="2.6"/>` +
        `<path d="M19.5 32.5 Q22 30 25 31" fill="none" stroke="#e2e8f0" stroke-width="1.6" stroke-linecap="round"/><path d="M37.5 32.5 Q40 30 43 31" fill="none" stroke="#e2e8f0" stroke-width="1.6" stroke-linecap="round"/>`,
      front:
        `<path d="M41.5 66 L50.5 50" stroke="#fcd34d" stroke-width="4.4" stroke-linecap="round"/>` +
        `<rect x="42.5" y="42" width="17" height="9" rx="2" fill="#f1f5f9" transform="rotate(29 51 46.5)"/>`,
    }),
  },
  {
    slug: 'musician',
    art: owl({
      bg: '#c4b5fd',
      body: '#1e293b',
      disc: '#e2e8f0',
      belly: '#475569',
      tufts: 'none',
      hat:
        `<path d="M10 25 C10 7 40 2 51.5 13 C56 17.5 52 23.5 45 22.5 C33 20.5 21 21.5 10 25 Z" fill="#7c3aed"/>` +
        `<circle cx="33" cy="6.8" r="2.2" fill="#5b21b6"/>`,
      front:
        `<ellipse cx="45.5" cy="56.5" rx="4.8" ry="3.6" fill="#fff"/>` +
        `<path d="M49.6 56.5 V40 Q57 42 55.2 49.5" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`,
    }),
  },
  {
    slug: 'archaeologist',
    art: owl({
      bg: '#d9c39a',
      body: '#57534e',
      disc: '#f5f5f4',
      belly: '#a8a29e',
      face:
        `<circle cx="23" cy="35" r="11.5" fill="#f5f5f4"/><circle cx="41" cy="35" r="11.5" fill="#f5f5f4"/>` +
        `<circle cx="23" cy="35" r="9" fill="none" stroke="${INK}" stroke-width="2.2"/><circle cx="41" cy="35" r="9" fill="none" stroke="${INK}" stroke-width="2.2"/>`,
      front:
        `<path d="M10 50.5 L32 55.5 L54 50.5 V68 H10 Z" fill="#fff"/>` +
        `<path d="M32 55.5 V68 M15 56 L27 58.6 M15 60.5 L27 63 M37 58.6 L49 56 M37 63 L49 60.5" stroke="#94a3b8" stroke-width="1.5" stroke-linecap="round"/>`,
    }),
  },
  {
    slug: 'helmsman',
    art: owl({
      bg: '#67e8f9',
      body: '#1e3a5f',
      disc: '#bae6fd',
      belly: '#1e3a5f',
      front: (() => {
        let spokes = '';
        for (let k = 0; k < 8; k += 1) {
          const a = (k * Math.PI) / 4;
          spokes += `<path d="M32 58 L${(32 + 14.5 * Math.cos(a)).toFixed(1)} ${(58 + 14.5 * Math.sin(a)).toFixed(1)}" stroke="#b45309" stroke-width="2.8" stroke-linecap="round"/>`;
        }
        return (
          spokes +
          `<circle cx="32" cy="58" r="9.5" fill="none" stroke="#b45309" stroke-width="3.6"/><circle cx="32" cy="58" r="2.8" fill="#fcd34d"/>`
        );
      })(),
    }),
  },
];

const ART = new Map<string, string>(CREW.map(({ slug, art }) => [slug, art]));

/** The inside of a 64 by 64 viewBox for one crew member; empty for a name not in the set. */
export function avatarArt(slug: AvatarSlug): string {
  return ART.get(slug) ?? '';
}
