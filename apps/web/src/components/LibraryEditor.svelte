<script lang="ts">
  // The reading list's editor for what a reader keeps with a paper: its tags and a note.
  // One dialog for the whole page, opened from the edit button on any row or under a
  // previewed paper ([data-edit-library]) - where there used to be an island per row.
  // It reads the paper's record from the row (lib/library-controller.ts), sends the change
  // through the proxy, and hands the result back for the row and the pane to show.
  // ShortcutsHelp's mechanics: focus trap, counted scroll lock, Escape, backdrop click.

  import { X } from 'lucide-svelte';
  import { onDestroy } from 'svelte';

  import { cleanTags, MAX_NOTE_LENGTH } from '../lib/library';
  import { applyLibraryEdit, libraryEntry, libraryIdOf } from '../lib/library-controller';
  import { lockBodyScroll, trapFocus } from '../lib/overlay';

  /* Every tag the reader already uses, offered as one press each. */
  let { vocabulary = [] }: { vocabulary?: string[] } = $props();

  let open = $state(false);
  let paperId = $state('');
  let title = $state('');
  let tagsText = $state('');
  let noteText = $state('');
  let phase = $state<'idle' | 'busy' | 'error'>('idle');
  let dialog: HTMLElement | undefined = $state();
  let previousFocus: Element | null = null;
  let unlockScroll: (() => void) | null = null;

  const chosen = $derived(cleanTags(tagsText));
  const offered = $derived(
    vocabulary.filter((tag) => !chosen.some((have) => have.toLowerCase() === tag.toLowerCase())),
  );

  onDestroy(() => unlockScroll?.());

  function show(id: string) {
    const entry = libraryEntry(id);
    if (!entry || open) return;
    paperId = id;
    title = entry.title;
    tagsText = entry.tags.join(', ');
    noteText = entry.note ?? '';
    phase = 'idle';
    previousFocus = document.activeElement;
    open = true;
    unlockScroll = lockBodyScroll();
  }

  function hide() {
    if (!open) return;
    open = false;
    unlockScroll?.();
    unlockScroll = null;
    // The button under a previewed paper is rebuilt after a save; fall back to its twin.
    const back =
      previousFocus instanceof HTMLElement && previousFocus.isConnected
        ? previousFocus
        : document.querySelector<HTMLElement>('[data-preview-pane] [data-edit-library]');
    back?.focus();
  }

  $effect(() => {
    if (open) dialog?.querySelector<HTMLElement>('input')?.focus();
  });

  function addTag(tag: string) {
    tagsText = [...chosen, tag].join(', ');
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (phase === 'busy') return;
    const tags = chosen;
    const note = noteText.trim() || null;
    phase = 'busy';
    let ok = false;
    try {
      const response = await fetch(`/api/papers/${paperId}/save`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags, note }),
      });
      ok = response.ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      phase = 'error';
      return;
    }
    phase = 'idle';
    hide();
    applyLibraryEdit(paperId, { tags, note });
  }

  function onDocumentClick(event: MouseEvent) {
    const trigger = (event.target as Element).closest('[data-edit-library]');
    if (!trigger) return;
    const id = libraryIdOf(trigger);
    if (id) show(id);
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') hide();
  }

  function onDialogKeydown(event: KeyboardEvent) {
    if (dialog) trapFocus(dialog, event);
  }
</script>

<svelte:document onclick={onDocumentClick} />
<svelte:window onkeydown={onWindowKeydown} />

{#if open}
  <div
    class="backdrop backdrop-veil"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) hide();
    }}
  >
    <div
      class="library-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="library-editor-title"
      bind:this={dialog}
      onkeydown={onDialogKeydown}
    >
      <header>
        <h2 id="library-editor-title">Tags and note</h2>
        <button class="close" type="button" onclick={hide} aria-label="Close without saving">
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <p class="about">{title}</p>
      <form onsubmit={save}>
        <label>
          <span class="label">Tags, comma separated</span>
          <input type="text" bind:value={tagsText} maxlength="400" placeholder="reading-group, rl" autocomplete="off" />
        </label>
        {#if offered.length > 0}
          <p class="offered">
            <span class="label">Your tags</span>
            {#each offered as tag}
              <button class="pill lib-tag" type="button" onclick={() => addTag(tag)}>{tag}</button>
            {/each}
          </p>
        {/if}
        <label>
          <span class="label">Note</span>
          <textarea bind:value={noteText} rows="4" maxlength={MAX_NOTE_LENGTH} placeholder="Why this paper matters to you"></textarea>
        </label>
        <div class="actions">
          <p class="state" role="status">
            {#if phase === 'busy'}Saving{/if}
            {#if phase === 'error'}Could not save - try again{/if}
          </p>
          <button class="btn btn-ghost" type="button" onclick={hide}>Cancel</button>
          <button class="btn btn-primary" type="submit" disabled={phase === 'busy'}>Save</button>
        </div>
      </form>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-notice, 60);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--gutter, 1.5rem);
    animation: library-fade var(--dur-fast, 0.15s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1));
  }
  .library-card {
    width: min(30rem, 100%);
    max-height: min(36rem, 85dvh);
    overflow-y: auto;
    padding: var(--space-5, 1.25rem);
    border-radius: var(--radius-md, 14px);
    background: var(--surface, #fff);
    box-shadow: var(--shadow-lg, 0 2px 4px rgb(23 25 28 / 0.06), 0 16px 48px rgb(23 25 28 / 0.16));
    animation: library-in var(--dur-slow, 0.25s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1));
  }
  @keyframes library-fade {
    from {
      opacity: 0;
    }
  }
  @keyframes library-in {
    from {
      opacity: 0;
      transform: translateY(10px) scale(0.98);
    }
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    color: var(--ink);
  }
  h2 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 650;
  }
  .close {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    border: none;
    border-radius: 999px;
    background: none;
    cursor: pointer;
    color: var(--muted);
  }
  .close:hover {
    background: var(--surface-2);
    color: var(--ink);
  }
  .about {
    margin: 0.2rem 0 1rem;
    color: var(--muted);
    font-size: var(--text-sm);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  form {
    display: grid;
    gap: 0.8rem;
  }
  .label {
    display: block;
    margin-bottom: 0.3rem;
    color: var(--muted);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  input,
  textarea {
    width: 100%;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm, 8px);
    padding: 0.45rem 0.65rem;
  }
  textarea {
    resize: vertical;
  }
  .offered {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    margin: -0.3rem 0 0;
  }
  .offered .label {
    margin: 0 0.35rem 0 0;
  }
  .offered button {
    background: none;
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .state {
    flex: 1;
    margin: 0;
    color: var(--muted);
    font-size: var(--text-sm);
  }
</style>
