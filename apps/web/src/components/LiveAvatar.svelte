<script lang="ts">
  // The account's picture where the page shows it large: the chosen crew member, or the
  // initials disc when none is chosen. It follows lib/account-live, so the avatar picker
  // further down the same page changes it with the click, and a saved name changes the
  // initials.

  import { onAccountChange, type AccountChange } from '../lib/account-live';
  import { avatarChoice, initialsOf } from '../lib/avatars';
  import AvatarArt from './AvatarArt.svelte';

  let {
    avatar = null,
    name = '',
    size = 72,
  }: { avatar?: string | null; name?: string; size?: number } = $props();

  let live = $state<AccountChange>({});

  $effect(() => onAccountChange((change) => (live = change)));

  const art = $derived(avatarChoice(live.avatar !== undefined ? live.avatar : avatar));
  const initials = $derived(initialsOf(live.name || name));
</script>

<span class="live-avatar" style:width="{size}px" style:height="{size}px">
  {#if art !== null}
    <AvatarArt slug={art} {size} />
  {:else}
    <span class="initials" style:font-size="{Math.round(size * 0.36)}px" aria-hidden="true">
      {initials}
    </span>
  {/if}
</span>

<style>
  /* The hairline ring is the picture's edge against the card in both themes: several of
     the backdrops are close to the light surface, and the ring is what keeps them round. */
  .live-avatar {
    display: block;
    flex: none;
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--line, #e6e1d5);
  }
  .initials {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background: var(--accent-soft, #fef3c7);
    color: var(--accent-ink, #78350f);
    font-weight: 650;
    letter-spacing: 0.02em;
  }
</style>
