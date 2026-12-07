<script lang="ts">
  // Scout in a place of its own: the conversation and a composer under it, in a column
  // docked at the right edge of a wide window or a sheet over a narrow one. Which of the two
  // it is, and whether it is showing at all, is lib/scout-dock-state.svelte.ts's to say; the
  // thread is the same ScoutPanel the search field shows, over the same conversation.
  //
  // The column is not a dialog. The page beside it stays usable - that is the point of
  // docking - so it takes no focus trap and locks no scroll. The sheet covers the page and
  // behaves as every other sheet here does.
  //
  // No style block: this component is mounted by hand long after the page was rendered, so
  // its rules travel with its code (styles/scout-dock.css, adopted by lib/scout-dock.ts)
  // under an sd- prefix instead of a scope.

  import { ArrowUp, Square, X } from 'lucide-svelte';
  import { tick } from 'svelte';

  import { chat, clearConversation, clearScope, scope, stopStreaming } from '../lib/chat-state.svelte';
  import { commandHint } from '../lib/commands';
  import { lockBodyScroll, trapFocus } from '../lib/overlay';
  import { closeDock, dock, undock } from '../lib/scout-dock-state.svelte';
  import { loadDictionary, runScoutAction, scoutAction } from '../lib/scout-send';
  import ScoutMascot from './ScoutMascot.svelte';
  import ScoutPanel from './ScoutPanel.svelte';

  let { host }: { host: HTMLElement } = $props();

  let draft = $state('');
  let body: HTMLElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let panel: HTMLElement | undefined = $state();

  const hint = $derived(commandHint(draft));
  const showing = $derived(dock.sheet || (dock.docked && dock.column));

  function scrollToLatest() {
    if (body) body.scrollTop = body.scrollHeight;
  }

  // Streaming only follows a reader who is already at the end; scrolling up to reread must
  // not be fought by every arriving token. Sending a question still forces the jump.
  function followLatest() {
    if (!body) return;
    if (body.scrollHeight - body.scrollTop - body.clientHeight < 80) scrollToLatest();
  }

  function send(event: SubmitEvent) {
    event.preventDefault();
    const action = scoutAction(draft);
    if (!action || !runScoutAction(action)) return;
    draft = '';
    requestAnimationFrame(scrollToLatest);
  }

  $effect(() => {
    // The layout's element carries the sheet state, because its styles are what turn a
    // hidden element into a sheet over the page.
    host.toggleAttribute('data-sheet', dock.sheet);
    if (!dock.sheet) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unlock = lockBodyScroll();
    return () => {
      unlock();
      // Back to whatever raised the sheet, if it is still on the page.
      if (before?.isConnected) before.focus();
    };
  });

  $effect(() => {
    // Each request for Scout puts the cursor in the composer and the latest exchange in
    // view, whether the panel was already there or has just arrived. A page that merely
    // opens docked was not asked for anything: it lands on the latest exchange and leaves
    // the cursor where the reader has it.
    const asked = dock.focus > 0;
    if (!showing) return;
    void loadDictionary();
    void tick().then(() => {
      if (asked) input?.focus();
      scrollToLatest();
    });
  });

  function onKeydown(event: KeyboardEvent) {
    if (!dock.sheet) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeDock();
      return;
    }
    if (panel) trapFocus(panel, event);
  }
</script>

<!-- A press beside the sheet puts it away. Not a control of its own: Close and Escape are
     the ways a keyboard or a screen reader does this, and a second "close" would be noise. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="sd-backdrop backdrop-veil" onclick={closeDock}></div>
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="sd-panel"
  bind:this={panel}
  role={dock.sheet ? 'dialog' : undefined}
  aria-modal={dock.sheet ? 'true' : undefined}
  aria-label={dock.sheet ? 'Scout' : undefined}
  onkeydown={onKeydown}
>
  <header class="sd-head">
    <ScoutMascot size={22} />
    <h2 class="sd-title">Scout</h2>
    {#if chat.asked && chat.messages.length > 0}
      <button type="button" class="sd-text" onclick={clearConversation}>Clear</button>
    {/if}
    {#if !dock.sheet}
      <button type="button" class="sd-text" onclick={undock}>Undock</button>
    {/if}
    <button type="button" class="sd-close" onclick={closeDock} aria-label="Close Scout">
      <X size={18} aria-hidden="true" />
    </button>
  </header>

  {#if scope.paperId}
    <p class="sd-scope">
      <span class="sd-scope-title">About: {scope.title}</span>
      <button type="button" class="sd-text" onclick={clearScope}>Whole corpus</button>
    </p>
  {/if}

  <div class="sd-body" bind:this={body}>
    {#if chat.asked}
      <ScoutPanel onactivity={followLatest} />
    {:else}
      <div class="sd-welcome">
        <ScoutMascot size={48} />
        <p>Ask a question and Scout answers from the papers it has read.</p>
        <p class="sd-tips">/ai asks the model directly, /deep researches in several steps, /web searches the web.</p>
      </div>
    {/if}
  </div>

  <form class="sd-foot" onsubmit={send}>
    <div class="sd-composer">
      <input
        bind:this={input}
        bind:value={draft}
        type="text"
        placeholder={chat.asked ? 'Ask a follow-up' : 'Ask Scout'}
        aria-label={chat.asked ? 'Ask a follow-up' : 'Ask Scout'}
        autocomplete="off"
        enterkeyhint="send"
      />
      {#if chat.busy}
        <button type="button" class="sd-send" onclick={stopStreaming} aria-label="Stop">
          <Square size={13} aria-hidden="true" />
        </button>
      {:else}
        <button type="submit" class="sd-send" aria-label="Send" disabled={!scoutAction(draft)}>
          <ArrowUp size={16} aria-hidden="true" />
        </button>
      {/if}
    </div>
    <p class="sd-note">{hint ?? 'Scout can make mistakes, double check responses.'}</p>
  </form>
</div>
