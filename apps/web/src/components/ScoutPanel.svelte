<svelte:options css="injected" />

<script lang="ts">
  // The conversation, rendered: the thread the search field's panel shows and the one
  // Scout's docked panel shows. The conversation and the transport behind it live in
  // lib/chat-state.svelte.ts, where they survive this component - it is mounted inside the
  // omnibox's `{#if open}`, so closing that must not end a stream or lose the thread, and
  // reopening must show both. The pure pieces (frame splitting, formatting, keyword
  // matching) still live in src/lib; rendering is still ChatMessage's.
  //
  // Fetched on demand, styles included. Nothing on a page shows a thread until someone has
  // asked something, so this component and the two under it are compiled with their styles
  // in their code (the css="injected" option above) rather than in a stylesheet every page
  // links. lib/injected-styles.ts is what keeps those styles through a navigation.

  import { chat, importHit, quota, searchWeb, summarize } from '../lib/chat-state.svelte';
  import { keepInjectedStyles } from '../lib/injected-styles';
  import ChatMessage from './ChatMessage.svelte';

  let { onactivity }: { onactivity: () => void } = $props();

  keepInjectedStyles();

  $effect(() => {
    // Track streamed text plus card and web-hit arrivals so the panel keeps the newest
    // content in view; the omnibox owns the scroll container, so it does the scrolling.
    // Only the last message and the thread length: this effect fires per streamed token,
    // and touching every message's full text re-concatenated the whole transcript each
    // time - O(history) garbage per token. Streams and web results only ever mutate the
    // tail message, so watching it is enough.
    const last = chat.messages[chat.messages.length - 1];
    void chat.messages.length;
    void (last ? last.text.length + (last.results?.length ?? 0) + (last.webHits?.length ?? 0) : 0);
    onactivity();
  });
</script>

<div class="thread">
  <!-- Clear conversation lives in the omnibox foot row: the transcript should start with
       the conversation, not a control. -->
  {#if quota.exhausted}
    <p class="quota" role="status">
      AI answers are paused for today (daily quota). Quick answers still work.
    </p>
  {/if}
  {#each chat.messages as message}
    <ChatMessage
      {message}
      busy={chat.busy}
      last={message === chat.messages[chat.messages.length - 1]}
      onsummarize={() => summarize(message)}
      onwebsearch={() => searchWeb(message)}
      onimport={(hit) => importHit(message, hit)}
    />
  {/each}
</div>

<style>
  .quota {
    margin: 0;
    padding: 0.45rem 0.7rem;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-sm, 10px);
    background: var(--surface-2, #f4f0e8);
    color: var(--muted, #5d6570);
    font-size: var(--text-xs, 0.75rem);
  }
  .thread {
    display: flex;
    flex-direction: column;
    /* Exchanges breathe apart; the pieces inside one exchange stay close (ChatMessage
       owns its internal 0.4rem). One gutter, shared with the foot and the welcome. */
    gap: 0.9rem;
    padding: 0.9rem 1rem 0.4rem;
  }
</style>
