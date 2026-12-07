// The one inline script on the site: it applies every appearance and layout preference
// before first paint - theme, accent, type size, density, motion, feed view, width, rail,
// the preview pane, the opened-paper treatment, Scout's docked column -
// so there is no flash of the wrong look or a list that re-flows into a table, and it
// keeps two promises across client-router navigations: the preferences survive
// the swap, and a slow navigation shows a progress bar. It lives here as a string rather
// than in the layout because the content policy has to carry its exact hash, and the only
// way those two cannot drift is if the layout and the policy read the same value.
//
// The whitelists are deliberately duplicated from lib/prefs.ts for the same reason: this
// string must stay self-contained so its hash covers everything it does.
//
// Plain JavaScript, not TypeScript: astro.config.mjs imports it too.

export const THEME_SCRIPT = `
      // Stored choices win; an absent or malformed value means the default (and for the
      // theme, the OS preference).
      const readPrefs = () => {
        try {
          const raw = JSON.parse(localStorage.getItem('rs-prefs') || 'null');
          // Version 1 carries the appearance keys only; it is read as it is, not dropped.
          return raw && (raw.v === 1 || raw.v === 2) ? raw : {};
        } catch {
          return {};
        }
      };
      // A signed-in page carries the account's copy of the envelope on <html>. When that
      // copy is newer than this browser's - a choice made on another device - it becomes
      // this browser's before anything is applied, so the first paint is already right.
      const adoptAccountPrefs = () => {
        try {
          const raw = document.documentElement.getAttribute('data-account-prefs');
          if (!raw) return;
          const remote = JSON.parse(raw);
          if (!remote || remote.v !== 2 || typeof remote.at !== 'number') return;
          const local = JSON.parse(localStorage.getItem('rs-prefs') || 'null');
          const localAt = local && typeof local.at === 'number' ? local.at : 0;
          if (remote.at > localAt) localStorage.setItem('rs-prefs', raw);
        } catch {}
      };
      const pick = (value, allowed) => (allowed.indexOf(value) === -1 ? null : value);
      const applyPrefs = () => {
        const root = document.documentElement;
        let stored = null;
        try {
          stored = localStorage.getItem('rs-theme');
        } catch {}
        const theme =
          stored === 'dark' || stored === 'light'
            ? stored
            : window.matchMedia('(prefers-color-scheme: dark)').matches
              ? 'dark'
              : 'light';
        root.dataset.theme = theme;
        // The browser-chrome color follows the resolved theme. The static metas key on the
        // OS media query, which an explicit choice diverges from - so both get the resolved
        // value (identical contents make the media split harmless).
        const chrome = theme === 'dark' ? '#191713' : '#faf7f1';
        document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
          meta.setAttribute('content', chrome);
        });
        adoptAccountPrefs();
        const prefs = readPrefs();
        const set = (name, value) => {
          if (value) root.setAttribute('data-' + name, value);
          else root.removeAttribute('data-' + name);
        };
        set('accent', pick(prefs.accent, ['forest', 'ocean', 'plum']));
        set('fontsize', pick(prefs.fontSize, ['small', 'large']));
        set('density', pick(prefs.density, ['compact']));
        set('motion', pick(prefs.motion, ['reduced']));
        set('view', pick(prefs.view, ['cards', 'table']));
        set('width', pick(prefs.width, ['focused']));
        set('rail', pick(prefs.rail, ['collapsed']));
        // The preview pane is on unless it was turned off: the stored value names the
        // departure, and the attribute the stylesheets read names the pane being there.
        set('split', pick(prefs.split, ['off']) ? null : 'on');
        set('opened', pick(prefs.opened, ['off']));
        // Scout docked beside the page is a choice kept on this device. The room for it
        // is reserved here so the page does not re-flow when its code arrives: the rail is
        // icons, and on a window too narrow for three columns the preview pane steps aside.
        let docked = false;
        try {
          docked = localStorage.getItem('rs-scout-dock') === '1';
        } catch {}
        set('scout', docked ? 'docked' : null);
        if (docked && window.matchMedia('(min-width: 80rem)').matches) {
          set('rail', 'collapsed');
          if (!window.matchMedia('(min-width: 90rem)').matches) set('split', null);
        }
      };
      applyPrefs();
      // The client router replaces every attribute on <html> and the head's metas during
      // its swap, and an executed inline script is never re-run - so without this listener
      // the first soft navigation wipes every choice back to the defaults. The listener is
      // registered once and survives every swap.
      document.addEventListener('astro:after-swap', applyPrefs);
      // The navigation progress bar (drawn by CSS on html[data-navigating]). Armed only
      // after a short delay so instant navigations never flash it; the swap itself strips
      // the attribute with the rest, which is exactly when the bar should go.
      let navTimer;
      document.addEventListener('astro:before-preparation', () => {
        clearTimeout(navTimer);
        navTimer = setTimeout(() => {
          document.documentElement.setAttribute('data-navigating', '');
        }, 120);
      });
      document.addEventListener('astro:page-load', () => {
        clearTimeout(navTimer);
        document.documentElement.removeAttribute('data-navigating');
      });
    `;
