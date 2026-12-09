<script lang="ts">
  // How the site looks: theme, accent, text size, feed density and motion. One
  // implementation over lib/prefs, shown in two places - the settings drawer and the
  // profile page - so a choice made in either is the same choice.
  //
  // Each press applies at once; the page is the preview. Both places can be on screen
  // together (the drawer opens over the profile), so every instance re-reads the stored
  // choices when any of them changes one, and the two never disagree.
  //
  // `rows` lays each control beside its label, for a card with room; the default stacks
  // the label over the control, for the drawer's narrow column. `scope` keeps the
  // view-transition names of two instances apart - a name used twice in one document
  // cancels the transition for everyone.

  import {
    PREFS_EVENT,
    applyTheme,
    readPrefs,
    themeChoice,
    updatePrefs,
    withViewTransition,
    type Accent,
    type Density,
    type FontSize,
    type Motion,
    type Prefs,
    type ThemeChoice,
  } from '../lib/prefs';

  let { rows = false, scope = '' }: { rows?: boolean; scope?: string } = $props();

  let theme = $state<ThemeChoice>('system');
  let prefs = $state<Prefs>({});

  const ACCENT_CHOICES: { value: Accent | null; label: string; dot: string }[] = [
    { value: null, label: 'Amber', dot: 'amber' },
    { value: 'forest', label: 'Forest', dot: 'forest' },
    { value: 'ocean', label: 'Ocean', dot: 'ocean' },
    { value: 'plum', label: 'Plum', dot: 'plum' },
  ];

  // Read on mount rather than at render: the server does not know this browser's choices,
  // and the pre-paint script may have applied them before this island woke. Then follow
  // every later change, whoever made it - the header's theme toggle included.
  $effect(() => {
    const read = () => {
      theme = themeChoice();
      prefs = readPrefs();
    };
    read();
    document.addEventListener(PREFS_EVENT, read);
    document.addEventListener('rs:themechange', read);
    return () => {
      document.removeEventListener(PREFS_EVENT, read);
      document.removeEventListener('rs:themechange', read);
    };
  });

  // Every setter puts ALL of its mutations inside the view-transition callback - Svelte
  // flushes in a microtask, which the transition waits out before capturing the old
  // state, so a mutation outside the wrap would land in the "old" snapshot and the pill
  // morph would silently no-op. The page cross-fade and the pill glide are one snapshot.
  function setTheme(choice: ThemeChoice) {
    withViewTransition(() => {
      theme = choice;
      applyTheme(choice);
    });
  }

  function setAccent(value: Accent | null) {
    withViewTransition(() => {
      prefs = updatePrefs({ accent: value });
    });
  }

  function setFontSize(value: FontSize | null) {
    withViewTransition(() => {
      prefs = updatePrefs({ fontSize: value });
    });
  }

  function setDensity(value: Density | null) {
    withViewTransition(() => {
      prefs = updatePrefs({ density: value });
    });
  }

  function setMotion(value: Motion | null) {
    // Never animated: engaging stillness must not itself animate, and disengaging runs
    // while the attribute still says reduced anyway.
    prefs = updatePrefs({ motion: value });
  }

  // One name per group, carried by whichever button is on - that is what the browser
  // morphs between the old and new snapshots. At most one .on per group by construction.
  const seg = (on: boolean, name: string) =>
    on ? `view-transition-name: seg-${scope}${name}` : undefined;
</script>

<div class="appearance" class:rows>
  <div class="group">
    <span class="label">Theme</span>
    <div class="segmented" role="group" aria-label="Theme">
      <button class:on={theme === 'light'} aria-pressed={theme === 'light'} style={seg(theme === 'light', 'theme')} onclick={() => setTheme('light')}>Light</button>
      <button class:on={theme === 'dark'} aria-pressed={theme === 'dark'} style={seg(theme === 'dark', 'theme')} onclick={() => setTheme('dark')}>Dark</button>
      <button class:on={theme === 'system'} aria-pressed={theme === 'system'} style={seg(theme === 'system', 'theme')} onclick={() => setTheme('system')}>System</button>
    </div>
  </div>

  <div class="group">
    <span class="label">Accent</span>
    <div class="swatches" role="group" aria-label="Accent color">
      {#each ACCENT_CHOICES as choice}
        <button
          class="swatch"
          class:on={(prefs.accent ?? null) === choice.value}
          aria-pressed={(prefs.accent ?? null) === choice.value}
          style={seg((prefs.accent ?? null) === choice.value, 'accent')}
          onclick={() => setAccent(choice.value)}
        >
          <span class="dot {choice.dot}" aria-hidden="true"></span>
          {choice.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="group">
    <span class="label">Text size</span>
    <div class="segmented" role="group" aria-label="Text size">
      <button class:on={prefs.fontSize === 'small'} aria-pressed={prefs.fontSize === 'small'} style={seg(prefs.fontSize === 'small', 'fontsize')} onclick={() => setFontSize('small')}>Small</button>
      <button class:on={!prefs.fontSize} aria-pressed={!prefs.fontSize} style={seg(!prefs.fontSize, 'fontsize')} onclick={() => setFontSize(null)}>Default</button>
      <button class:on={prefs.fontSize === 'large'} aria-pressed={prefs.fontSize === 'large'} style={seg(prefs.fontSize === 'large', 'fontsize')} onclick={() => setFontSize('large')}>Large</button>
    </div>
  </div>

  <div class="group">
    <span class="label">Feed density</span>
    <div class="control">
      <div class="segmented" role="group" aria-label="Feed density">
        <button class:on={!prefs.density} aria-pressed={!prefs.density} style={seg(!prefs.density, 'density')} onclick={() => setDensity(null)}>Comfortable</button>
        <button class:on={prefs.density === 'compact'} aria-pressed={prefs.density === 'compact'} style={seg(prefs.density === 'compact', 'density')} onclick={() => setDensity('compact')}>Compact</button>
      </div>
      <p class="hint">Compact tightens the paper lists to fit more on screen.</p>
    </div>
  </div>

  <div class="group">
    <span class="label">Motion</span>
    <div class="control">
      <div class="segmented" role="group" aria-label="Motion">
        <button class:on={!prefs.motion} aria-pressed={!prefs.motion} style={seg(!prefs.motion, 'motion')} onclick={() => setMotion(null)}>Follow system</button>
        <button class:on={prefs.motion === 'reduced'} aria-pressed={prefs.motion === 'reduced'} style={seg(prefs.motion === 'reduced', 'motion')} onclick={() => setMotion('reduced')}>Reduced</button>
      </div>
      <p class="hint">Reduced stills the site's animations without touching your OS setting.</p>
    </div>
  </div>
</div>

<style>
  .group {
    margin-bottom: 1.15rem;
  }
  .label {
    display: block;
    margin-bottom: 0.45rem;
    color: var(--muted, #5d6570);
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  /* On a card: the label is a row heading in plain case, the control sits at the far end,
     and a hairline separates the rows. A row too narrow for both lets the control drop. */
  .rows .group {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    margin: 0;
    padding: 0.8rem 0;
    border-top: 1px solid var(--line, #e6e1d5);
  }
  .rows .label {
    margin: 0;
    padding-top: 0.4rem;
    color: var(--ink, #17191c);
    font-size: 0.92rem;
    letter-spacing: 0;
    text-transform: none;
  }
  .rows .control {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    max-width: 100%;
  }
  .rows .hint {
    text-align: right;
  }
  /* On a phone most of these wrap, and a control that has dropped under its label reads
     wrong hanging off the far edge. All five stack the same way instead. */
  @media (max-width: 40rem) {
    .rows .group {
      flex-direction: column;
      gap: 0.5rem;
    }
    .rows .label {
      padding-top: 0;
    }
    .rows .control {
      align-items: flex-start;
    }
    .rows .hint {
      text-align: left;
    }
  }
  .segmented {
    display: inline-flex;
    flex-wrap: wrap;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-full, 999px);
    overflow: hidden;
  }
  .segmented button {
    padding: 0.4rem 0.8rem;
    border: none;
    background: none;
    color: var(--muted, #5d6570);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }
  .segmented button.on {
    background: var(--accent-soft, #fef3c7);
    color: var(--accent-ink, #78350f);
    font-weight: 600;
    /* Its own radius, not just the group's clipping: the morph snapshots ignore ancestor
       clipping, so without this the pill shows squared corners mid-flight at the group's
       ends. */
    border-radius: var(--radius-full, 999px);
  }
  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .swatch {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.4rem 0.8rem;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-full, 999px);
    background: var(--surface, #fff);
    color: var(--muted, #5d6570);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }
  .swatch.on {
    border-color: var(--accent, #c2410c);
    background: var(--accent-soft, #fef3c7);
    color: var(--accent-ink, #78350f);
    font-weight: 600;
  }
  /* The dots stay the light-theme accents in both themes: they are labels for a choice,
     not samples of the current rendering. */
  .dot {
    width: 0.85rem;
    height: 0.85rem;
    border-radius: 999px;
  }
  .dot.amber {
    background: #c2410c;
  }
  .dot.forest {
    background: #15753a;
  }
  .dot.ocean {
    background: #1d4ed8;
  }
  .dot.plum {
    background: #7e22ce;
  }
  .hint {
    margin: 0.45rem 0 0;
    color: var(--muted, #5d6570);
    font-size: 0.8rem;
    line-height: 1.5;
  }
</style>
