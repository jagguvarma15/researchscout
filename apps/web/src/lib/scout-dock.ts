// Scout's own place on the page, brought in the first time it is shown: the component, its
// styles, and the mount into the element the layout keeps for it. Nothing here is on a
// page until a reader docks Scout or opens its sheet (lib/scout-dock-state.svelte.ts asks
// for it), and a reader who never does downloads none of it.

import { mount } from 'svelte';

import ScoutDock from '../components/ScoutDock.svelte';
import dockStyles from '../styles/scout-dock.css?inline';

import { adoptStyles } from './lazy-styles';

let mounted = false;

/** Mount the panel into the layout's element. Safe to call more than once. */
export function mountDock(): void {
  if (mounted) return;
  const host = document.querySelector<HTMLElement>('[data-scout-dock]');
  if (!host) return;
  mounted = true;
  adoptStyles('scout-dock', dockStyles);
  // The element is kept across navigations (transition:persist), so one mount lasts
  // until the next full load.
  mount(ScoutDock, { target: host, props: { host } });
}
