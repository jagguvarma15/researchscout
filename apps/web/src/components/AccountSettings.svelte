<script lang="ts">
  // The account panel on the profile page: rename yourself, take your data, or leave.
  //
  // Two cards, because the last of those is not like the others: the way out sits in its
  // own bordered card under the everyday settings. Deletion asks you to type the word rather
  // than clicking a second button, because it takes the login at the identity provider with
  // it and nothing here can undo that.
  //
  // A saved name is announced through lib/account-live, so the page's heading and the
  // header menu say it at once.

  import { announceAccountChange } from '../lib/account-live';

  let {
    displayName = '',
    termsVersion = null,
    canDelete = false,
  }: { displayName?: string; termsVersion?: string | null; canDelete?: boolean } = $props();

  let name = $state(displayName);
  let saving = $state(false);
  let saved = $state(false);
  let message = $state('');
  let confirmation = $state('');
  let deleting = $state(false);

  const CONFIRM_WORD = 'delete';

  async function saveName(): Promise<void> {
    saving = true;
    saved = false;
    message = '';
    try {
      const response = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: name.trim() }),
      });
      if (!response.ok) {
        message = 'Could not save that name.';
        return;
      }
      saved = true;
      announceAccountChange({ name: name.trim() });
    } catch {
      message = 'Could not save that name.';
    } finally {
      saving = false;
    }
  }

  function downloadData(): void {
    // A plain navigation: the proxy streams the JSON and the browser saves it.
    window.location.href = '/api/me/export';
  }

  // Web push: offered only when the deployment enables it (the key route 404s otherwise),
  // so the whole block simply never renders on installs without it.
  let pushAvailable = $state(false);
  let pushOn = $state(false);
  let pushBusy = $state(false);
  let pushNote = $state('');

  $effect(() => {
    void (async () => {
      const { pushOffered, currentSubscription } = await import('../lib/push');
      pushAvailable = await pushOffered();
      if (pushAvailable) pushOn = (await currentSubscription()) !== null;
    })();
  });

  async function togglePush(): Promise<void> {
    pushBusy = true;
    pushNote = '';
    try {
      const { enablePush, disablePush } = await import('../lib/push');
      if (pushOn) {
        await disablePush();
        pushOn = false;
      } else {
        const outcome = await enablePush();
        if (outcome === 'on') pushOn = true;
        else if (outcome === 'denied') pushNote = 'The browser blocked notifications for this site.';
        else pushNote = 'Could not turn notifications on - try again.';
      }
    } finally {
      pushBusy = false;
    }
  }

  async function deleteAccount(): Promise<void> {
    deleting = true;
    message = '';
    try {
      const response = await fetch('/api/me', { method: 'DELETE' });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({ detail: '' }));
        message =
          typeof detail?.detail === 'string' && detail.detail
            ? `Nothing was deleted: ${detail.detail}`
            : 'Nothing was deleted. Try again later.';
        return;
      }
      window.location.href = '/logout';
    } catch {
      message = 'Nothing was deleted. Check your connection and try again.';
    } finally {
      deleting = false;
    }
  }
</script>

<div class="account">
  <section class="box">
    <label class="field">
      <span>Display name</span>
      <input
        id="display-name"
        class="input"
        type="text"
        bind:value={name}
        maxlength="80"
        placeholder="How the site should address you"
      />
    </label>
    <div class="row">
      <button class="btn btn-primary" type="button" onclick={saveName} disabled={saving || !name.trim()}>
        {saving ? 'Saving...' : 'Save name'}
      </button>
      {#if saved}<span class="ok">Saved</span>{/if}
    </div>

    <div class="row spaced">
      <div>
        <h3>Your data</h3>
        <p>Everything stored about you, as JSON: account, saved papers, interests, reading events.</p>
      </div>
      <button class="btn btn-ghost" type="button" onclick={downloadData}>Download</button>
    </div>

    {#if pushAvailable}
      <div class="row spaced">
        <div>
          <h3>Notifications</h3>
          <p>A browser notice when a new digest or daily report is published.</p>
          {#if pushNote}<p class="push-note">{pushNote}</p>{/if}
        </div>
        <button class="btn btn-ghost" type="button" onclick={togglePush} disabled={pushBusy}>
          {pushBusy ? 'Working...' : pushOn ? 'Turn off' : 'Turn on'}
        </button>
      </div>
    {/if}

    {#if termsVersion}
      <p class="terms">You accepted the terms, version {termsVersion}.</p>
    {/if}

    {#if message}<p class="message" role="alert">{message}</p>{/if}
  </section>

  {#if canDelete}
    <section class="box danger">
      <h3>Delete this account</h3>
      <p>
        This removes your login and every row tied to it - saved papers, interests and reading
        history - and cannot be undone. Download your data first if you want a copy.
      </p>
      <label class="field">
        <span>Type <code>{CONFIRM_WORD}</code> to confirm</span>
        <input class="input" type="text" bind:value={confirmation} autocomplete="off" />
      </label>
      <button
        class="btn danger-btn"
        type="button"
        onclick={deleteAccount}
        disabled={deleting || confirmation.trim().toLowerCase() !== CONFIRM_WORD}
      >
        {deleting ? 'Deleting...' : 'Delete my account'}
      </button>
    </section>
  {/if}
</div>

<style>
  .account {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  /* The profile's card: a bordered surface, the shape every block on that page shares. */
  .box {
    padding: var(--space-5);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .field {
    display: block;
    margin-bottom: 0.7rem;
  }
  .field span {
    display: block;
    margin-bottom: 0.3rem;
    font-size: var(--text-sm);
  }
  .field .input {
    width: min(24rem, 100%);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.7rem;
  }
  .row.spaced {
    /* Wraps so the destructive button drops under its explanation on a phone instead of
       squeezing beside it. */
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 1.5rem;
    margin-top: var(--space-5);
    padding-top: var(--space-5);
    border-top: 1px solid var(--line);
  }
  h3 {
    margin: 0 0 0.25rem;
    font-size: var(--text-md);
  }
  p {
    max-width: 60ch;
    margin: 0;
    color: var(--muted);
    font-size: var(--text-sm);
    line-height: 1.6;
  }
  .ok {
    color: var(--muted);
    font-size: var(--text-sm);
  }
  .terms {
    margin-top: var(--space-4);
    font-size: var(--text-xs);
  }
  .push-note {
    color: var(--muted);
    font-size: var(--text-xs);
  }
  /* The one card on the page that can cost you something, and it says so at its edge. */
  .danger {
    border-color: color-mix(in srgb, var(--danger) 45%, var(--line));
  }
  .danger p {
    margin-bottom: 0.8rem;
  }
  .danger-btn {
    border: 1px solid color-mix(in srgb, var(--danger) 45%, var(--line));
    background: var(--surface);
    color: var(--danger);
  }
  .danger-btn:hover:not(:disabled) {
    background: var(--danger-soft);
  }
  .message {
    margin-top: 0.8rem;
    color: var(--danger);
  }
</style>
