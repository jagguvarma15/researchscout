<script lang="ts">
  // The crew picker on the profile page: every drawn avatar plus the initials fallback,
  // saved the moment one is chosen - a preference this small should not wait for a save
  // button. The choice is announced as it is made, so the header and the page's own
  // identity band change with the click rather than at the next navigation. A failed save
  // puts the previous choice back, there as well as here, rather than lying about it.
  //
  // One tab stop for the whole grid: arrow keys walk it (up and down by the row the layout
  // actually produced), Home and End jump to its ends, Enter or Space chooses. Moving does
  // not choose - each choice is a save, and walking past nine owls should not be nine.

  import { announceAccountChange, onAccountChange } from '../lib/account-live';
  import { AVATARS, initialsOf } from '../lib/avatars';
  import AvatarArt from './AvatarArt.svelte';

  let { current = null, name = '' }: { current?: string | null; name?: string } = $props();

  const CHOICES: { slug: string | null; label: string }[] = [
    ...AVATARS,
    { slug: null, label: 'Initials' },
  ];

  let chosen = $state(current);
  let saving = $state(false);
  let saved = $state(false);
  let message = $state('');
  let liveName = $state('');
  let grid: HTMLElement | undefined = $state();
  // Which tile holds the grid's one tab stop: the chosen one until the arrows move it.
  let cursor = $state(Math.max(0, CHOICES.findIndex((choice) => choice.slug === current)));

  // The initials tile shows what "no picture" looks like now, name edits included.
  $effect(() => onAccountChange((change) => (liveName = change.name ?? '')));
  const initials = $derived(initialsOf(liveName || name));

  async function choose(slug: string | null): Promise<void> {
    if (saving || slug === chosen) return;
    const previous = chosen;
    chosen = slug;
    saving = true;
    saved = false;
    message = '';
    announceAccountChange({ avatar: slug });
    try {
      // Empty string is the API's "clear it" spelling; absent would mean "leave it".
      const response = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ avatar: slug ?? '' }),
      });
      if (!response.ok) throw new Error(String(response.status));
      saved = true;
    } catch {
      chosen = previous;
      announceAccountChange({ avatar: previous });
      message = 'Could not save that choice. Your previous picture is back.';
    } finally {
      saving = false;
    }
  }

  // How many tiles the first row holds, read from the layout: the grid auto-fills, so the
  // answer is the window's, not this file's.
  function columns(tiles: HTMLElement[]): number {
    const top = tiles[0]?.offsetTop;
    const next = tiles.findIndex((tile) => tile.offsetTop !== top);
    return next === -1 ? tiles.length : next;
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!grid || event.altKey || event.ctrlKey || event.metaKey) return;
    const tiles = [...grid.querySelectorAll<HTMLElement>('.pick')];
    const from = tiles.indexOf(event.target as HTMLElement);
    if (from === -1) return;
    const last = tiles.length - 1;
    const step = columns(tiles);
    let to = from;
    if (event.key === 'ArrowRight') to = Math.min(last, from + 1);
    else if (event.key === 'ArrowLeft') to = Math.max(0, from - 1);
    else if (event.key === 'ArrowDown') to = from + step <= last ? from + step : from;
    else if (event.key === 'ArrowUp') to = from - step >= 0 ? from - step : from;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = last;
    else return;
    event.preventDefault();
    cursor = to;
    tiles[to]?.focus();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="avatar-grid"
  role="group"
  aria-label="Choose an avatar"
  aria-busy={saving}
  bind:this={grid}
  onkeydown={onKeydown}
>
  {#each CHOICES as choice, index}
    <button
      type="button"
      class="pick"
      aria-pressed={chosen === choice.slug}
      tabindex={cursor === index ? 0 : -1}
      onclick={() => {
        cursor = index;
        void choose(choice.slug);
      }}
    >
      {#if choice.slug !== null}
        <AvatarArt slug={choice.slug as (typeof AVATARS)[number]['slug']} size={56} />
      {:else}
        <span class="initials" aria-hidden="true">{initials}</span>
      {/if}
      <span class="name">{choice.label}</span>
    </button>
  {/each}
</div>
<p class="status" class:failed={message !== ''} role="status">
  {#if saved}Saved{:else if message}{message}{/if}
</p>

<style>
  .avatar-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(5.75rem, 1fr));
    gap: 0.5rem;
  }
  .pick {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.4rem;
    /* A grid item's automatic minimum is its content; the longest label would widen the
       track without this. */
    min-width: 0;
    padding: 0.65rem 0.2rem 0.5rem;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-sm, 10px);
    background: var(--surface, #fff);
    color: var(--ink, #17191c);
    cursor: pointer;
    transition:
      border-color var(--dur-fast, 0.15s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)),
      background-color var(--dur-fast, 0.15s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1));
  }
  .pick:hover {
    border-color: var(--line-strong, #d1d6dc);
  }
  .pick:focus-visible {
    outline: 2px solid var(--accent, #c2410c);
    outline-offset: 2px;
  }
  .pick[aria-pressed='true'] {
    border-color: var(--accent, #c2410c);
    background: var(--accent-soft, #fef3c7);
  }
  .name {
    max-width: 100%;
    overflow: hidden;
    color: var(--muted, #5d6570);
    font-size: var(--text-xs, 0.75rem);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pick[aria-pressed='true'] .name {
    color: var(--accent-ink, #78350f);
    font-weight: 600;
  }
  .initials {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 3.5rem;
    height: 3.5rem;
    border-radius: var(--radius-full, 999px);
    background: var(--surface-2, #f4f0e8);
    font-size: 1.1rem;
    font-weight: 650;
  }
  /* Always rendered so a save's outcome never reflows the grid; empty most of the time. */
  .status {
    min-height: 1.2rem;
    margin: 0.5rem 0 -0.4rem;
    color: var(--muted, #5d6570);
    font-size: var(--text-sm, 0.875rem);
  }
  .status.failed {
    color: var(--danger, #b91c1c);
  }
  @media (prefers-reduced-motion: reduce) {
    .pick {
      transition: none;
    }
  }
</style>
