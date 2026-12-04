<script lang="ts">
  // The saved views menu in the feed toolbar: the views an account keeps, each a link to
  // its filters, and under them the three things to do with the page in front of the
  // reader - name it, write it over the view it came from, or let that view go.
  //
  // The button is server-rendered and labelled from the URL (?view=<id>), so a reload, a
  // shared tab and the pager all agree on which view is open. Everything below the button
  // waits for the first press: the island hydrates on demand, and its props carry the list
  // the page already fetched, so opening the menu costs no request.
  //
  // A popover with a list and a form, not role=menu: a menu may hold only menu items, and
  // this one holds a text field.

  import { navigate } from 'astro:transitions/client';
  import { ArrowDown, ArrowUp, Check, ChevronDown, Layers } from 'lucide-svelte';
  import { tick } from 'svelte';

  import { clickedOutside, trapFocus } from '../lib/overlay';
  import { readPrefs, updatePrefs } from '../lib/prefs';
  import {
    cleanViewName,
    describeView,
    findView,
    layoutOf,
    splitOf,
    MAX_VIEW_NAME,
    refusal,
    viewChanged,
    viewHref,
    withView,
    type SavedView,
    type SavedViewList,
    type ViewLayout,
  } from '../lib/views';

  let {
    views,
    limit,
    activeId = null,
    query,
  }: {
    views: SavedView[];
    limit: number;
    /* The view the URL names, when the account still has it. */
    activeId?: number | null;
    /* The feed's filters as rendered, cookie defaults included. */
    query: string;
  } = $props();

  const MENU_WIDTH = 420;
  const EDGE = 16;

  let items = $state<SavedView[]>([...views]);
  let active = $state<number | null>(activeId);
  let open = $state(false);
  let mode = $state<'save' | 'rename' | 'delete'>('save');
  let name = $state('');
  let message = $state('');
  let busy = $state(false);
  // Read when the menu opens: the layout lives in this browser, and the list / cards /
  // table switch beside this button changes it without telling anyone.
  let layoutNow = $state<ViewLayout | null>(null);
  let left = $state(0);
  let width = $state(MENU_WIDTH);

  let root: HTMLElement | undefined = $state();
  let button: HTMLButtonElement | undefined = $state();
  let panel: HTMLElement | undefined = $state();
  let field: HTMLInputElement | undefined = $state();

  const current = $derived(findView(items, active));
  const changed = $derived(current !== null && viewChanged(current, query, layoutNow));
  const full = $derived(items.length >= limit);

  async function show() {
    layoutNow = layoutOf(readPrefs());
    mode = 'save';
    name = '';
    message = '';
    // Anchored to the button's left edge, pulled back in when that would run off the
    // window - on a phone the button sits mid-row and the menu is nearly as wide as the
    // screen.
    const edge = button?.getBoundingClientRect().left ?? 0;
    width = Math.min(MENU_WIDTH, window.innerWidth - EDGE * 2);
    left = Math.min(0, window.innerWidth - EDGE - edge - width);
    open = true;
    await tick();
    (panel?.querySelector<HTMLElement>('a.item') ?? field)?.focus();
  }

  function hide(returnFocus = false) {
    open = false;
    if (returnFocus) button?.focus();
  }

  function onDocumentClick(event: MouseEvent) {
    if (open && clickedOutside(event, root)) hide();
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === 'Escape') {
      // One step back first: Escape out of a rename or a delete question returns to the
      // menu rather than closing it under the reader.
      if (mode !== 'save') {
        mode = 'save';
        name = '';
        message = '';
      } else {
        hide(true);
      }
    } else if (event.key === 'Tab' && panel) {
      trapFocus(panel, event);
    }
  }

  interface Answer {
    ok: boolean;
    status: number;
    body: unknown;
  }

  async function send(method: string, path: string, body?: unknown): Promise<Answer> {
    try {
      const response = await fetch(`/api/me/views${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const parsed: unknown =
        response.status === 204 ? null : await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, body: parsed };
    } catch {
      return { ok: false, status: 0, body: null };
    }
  }

  /** Say why a change was refused, and take the newer copy the API sent with the refusal. */
  function refused(answer: Answer, view: SavedView | null) {
    const { message: text, current: latest } = refusal(answer.status, answer.body);
    message = text;
    if (latest) items = withView(items, latest);
    else if (answer.status === 404 && view) items = items.filter((item) => item.id !== view.id);
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    busy = true;
    message = '';
    try {
      await work();
    } finally {
      busy = false;
    }
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const wanted = cleanViewName(name);
    if (!wanted) {
      message = 'Give the view a name first.';
      field?.focus();
      return;
    }
    if (mode === 'rename' && current) void rename(current, wanted);
    else void save(wanted);
  }

  function save(wanted: string) {
    return run(async () => {
      const answer = await send('POST', '', {
        name: wanted,
        query_string: query,
        layout: layoutOf(readPrefs()),
      });
      if (!answer.ok) return refused(answer, null);
      const created = answer.body as SavedView;
      hide();
      // Onto the view's own address, so the button, the pager and a reload all name it.
      // Replacing: saving is not a step the back button should return to.
      void navigate(viewHref(created), { history: 'replace' });
    });
  }

  function rename(view: SavedView, wanted: string) {
    return run(async () => {
      const answer = await send('PATCH', `/${view.id}`, { revision: view.revision, name: wanted });
      if (!answer.ok) return refused(answer, view);
      items = withView(items, answer.body as SavedView);
      mode = 'save';
      name = '';
      message = 'Renamed.';
    });
  }

  function update(view: SavedView) {
    return run(async () => {
      const layout = layoutOf(readPrefs());
      const answer = await send('PATCH', `/${view.id}`, {
        revision: view.revision,
        query_string: query,
        // Sent even when null: the plain list is a layout too, and leaving the key out
        // would keep the old one.
        layout,
      });
      if (!answer.ok) return refused(answer, view);
      items = withView(items, answer.body as SavedView);
      layoutNow = layout;
      message = 'Updated.';
    });
  }

  function remove(view: SavedView) {
    return run(async () => {
      const answer = await send('DELETE', `/${view.id}?revision=${view.revision}`);
      if (!answer.ok) {
        mode = 'save';
        return refused(answer, view);
      }
      hide();
      // The same filters, no longer under a name.
      void navigate(query ? `/?${query}` : '/', { history: 'replace' });
    });
  }

  function move(view: SavedView, by: number) {
    return run(async () => {
      const answer = await send('PATCH', `/${view.id}`, {
        revision: view.revision,
        position: view.position + by,
      });
      if (!answer.ok) return refused(answer, view);
      // Moving one view renumbers its neighbours, so the list is read back whole.
      const listed = await send('GET', '');
      if (listed.ok) items = (listed.body as SavedViewList).items;
      else items = withView(items, answer.body as SavedView);
    });
  }

  async function startRename(view: SavedView) {
    mode = 'rename';
    name = view.name;
    message = '';
    await tick();
    field?.focus();
    field?.select();
  }

  /**
   * Open a view: its filters by navigation, its layout by preference.
   *
   * The layout is applied as the new page is swapped in, not at the click. Applied at the
   * click, the list in front of the reader would rearrange itself and then be replaced a
   * moment later; this way the filters and the arrangement arrive as one change. A press
   * that opens another tab is left to the browser and changes nothing here.
   */
  function apply(event: MouseEvent, view: SavedView) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    hide();
    let done = false;
    const arrange = () => {
      if (done) return;
      done = true;
      updatePrefs({ view: view.layout?.view ?? null, split: splitOf(view.layout) });
    };
    document.addEventListener('astro:before-swap', arrange, { once: true });
    // If the router gives up and loads the page outright, the swap event never comes;
    // the preference is still written before this page goes away.
    void navigate(viewHref(view)).finally(arrange);
  }
</script>

<svelte:document onclick={onDocumentClick} onkeydown={onDocumentKeydown} />

<div class="views" bind:this={root}>
  <button
    class="btn btn-ghost trigger"
    class:named={current !== null}
    class:open
    type="button"
    data-open-views
    aria-haspopup="dialog"
    aria-expanded={open}
    bind:this={button}
    onclick={() => (open ? hide() : void show())}
  >
    <Layers size={15} aria-hidden="true" />
    <span class="trigger-label">{current ? `View: ${current.name}` : 'Views'}</span>
    <ChevronDown size={14} aria-hidden="true" />
  </button>

  {#if open}
    <div
      class="menu"
      role="dialog"
      aria-label="Saved views"
      bind:this={panel}
      style:left={`${left}px`}
      style:width={`${width}px`}
    >
      {#if items.length > 0}
        <ul class="items">
          {#each items as view (view.id)}
            <li class="row" class:current={view.id === active}>
              <a
                class="item"
                href={viewHref(view)}
                aria-current={view.id === active ? 'true' : undefined}
                data-astro-prefetch="false"
                onclick={(event) => apply(event, view)}
              >
                <span class="tick">
                  {#if view.id === active}
                    <Check size={16} strokeWidth={2.5} aria-hidden="true" />
                  {/if}
                </span>
                <span class="text">
                  <span class="name">{view.name}</span>
                  <span class="about">{describeView(view)}</span>
                </span>
              </a>
              <!-- Reordering sits beside the number it changes, on the open view only: the
                   row is a link, and a link cannot hold buttons. -->
              {#if view.id === active && items.length > 1}
                <span class="order">
                  <button
                    type="button"
                    disabled={busy || view.position <= 1}
                    aria-label={`Move ${view.name} up`}
                    title="Move up"
                    onclick={() => move(view, -1)}
                  >
                    <ArrowUp size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={busy || view.position >= items.length}
                    aria-label={`Move ${view.name} down`}
                    title="Move down"
                    onclick={() => move(view, 1)}
                  >
                    <ArrowDown size={14} aria-hidden="true" />
                  </button>
                </span>
              {/if}
              <span class="position" aria-hidden="true">{view.position}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="empty">
          No saved views yet. Name the filters and layout in front of you to keep them.
        </p>
      {/if}

      <div class="rule"></div>

      {#if mode === 'delete' && current}
        <div class="confirm">
          <span>Delete “{current.name}”?</span>
          <button class="chip danger" type="button" disabled={busy} onclick={() => remove(current)}>
            Delete
          </button>
          <button class="chip" type="button" onclick={() => (mode = 'save')}>Keep</button>
        </div>
      {:else}
        <form class="save" onsubmit={submit}>
          <input
            type="text"
            bind:this={field}
            bind:value={name}
            maxlength={MAX_VIEW_NAME}
            autocomplete="off"
            placeholder={mode === 'rename' ? 'New name' : 'Name the current view'}
            aria-label={mode === 'rename' && current
              ? `New name for ${current.name}`
              : 'Name for the current view'}
            disabled={mode === 'save' && full}
          />
          <button class="primary" type="submit" disabled={busy || (mode === 'save' && full)}>
            {mode === 'rename' ? 'Rename' : 'Save'}
          </button>
        </form>

        {#if current && mode === 'save'}
          <div class="actions">
            <button
              class="chip"
              type="button"
              disabled={busy || !changed}
              title={changed ? undefined : 'Nothing has changed since this view was saved'}
              onclick={() => update(current)}
            >
              Update “{current.name}” to current
            </button>
            <button class="chip" type="button" disabled={busy} onclick={() => startRename(current)}>
              Rename
            </button>
            <button
              class="chip danger"
              type="button"
              disabled={busy}
              onclick={() => {
                mode = 'delete';
                message = '';
              }}
            >
              Delete
            </button>
          </div>
        {:else if mode === 'rename'}
          <div class="actions">
            <button
              class="chip"
              type="button"
              onclick={() => {
                mode = 'save';
                name = '';
                message = '';
              }}
            >
              Cancel
            </button>
          </div>
        {/if}
      {/if}

      <p class="status" role="status">{message}</p>
      <p class="note">
        A view stores the filters, the sort, and the layout. The number is its position; up to
        {limit} per account.
      </p>
    </div>
  {/if}
</div>

<style>
  .views {
    position: relative;
    display: inline-flex;
  }
  /* The Filters button's own padding (index.astro scopes that rule to its template). */
  .trigger {
    padding: 0.4rem 0.9rem;
    gap: 0.4rem;
    max-width: 100%;
  }
  .trigger.named {
    font-weight: var(--weight-semibold, 600);
  }
  .trigger.named,
  .trigger.open {
    border-color: var(--accent, #c2410c);
  }
  .trigger-label {
    overflow: hidden;
    max-width: 16rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu {
    position: absolute;
    top: calc(100% + 0.5rem);
    z-index: var(--z-popover, 3);
    box-sizing: border-box;
    padding: 0.5rem;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-md, 14px);
    background: var(--surface, #fff);
    box-shadow: var(--shadow-md);
    animation: menu-in var(--dur-fast, 0.15s) var(--ease-out, ease-out);
  }
  @keyframes menu-in {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .items {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: min(50vh, 22rem);
    overflow-y: auto;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding-right: 0.625rem;
    border-radius: var(--radius-sm, 10px);
  }
  .row:hover {
    background: var(--surface-2, #f4f0e8);
  }
  .row.current {
    background: var(--accent-soft, #fef3c7);
  }
  .item {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.625rem;
    min-width: 0;
    padding: 0.625rem 0.25rem 0.625rem 0.625rem;
    border-radius: var(--radius-sm, 10px);
    color: var(--ink, #17191c);
    text-decoration: none;
  }
  .item:focus-visible {
    outline: 2px solid var(--accent, #c2410c);
    outline-offset: -2px;
  }
  .tick {
    display: inline-flex;
    flex: none;
    width: 1rem;
    color: var(--accent-ink, #78350f);
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .name,
  .about {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    font-size: var(--text-sm, 0.875rem);
    font-weight: var(--weight-semibold, 600);
  }
  .about,
  .position {
    color: var(--muted, #5d6570);
    font-size: var(--text-xs, 0.75rem);
  }
  .row.current .about,
  .row.current .position {
    color: var(--accent-ink, #78350f);
  }
  /* The open view gives up width to its reorder buttons, so its line may wrap: of all the
     rows it is the one whose full description the reader is comparing the page against. */
  .row.current .about {
    white-space: normal;
  }
  .position {
    flex: none;
    min-width: 1ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .order {
    display: inline-flex;
    flex: none;
    gap: 2px;
  }
  .order button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.625rem;
    height: 1.625rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-full, 999px);
    background: transparent;
    color: var(--accent-ink, #78350f);
    cursor: pointer;
  }
  .order button:hover:not(:disabled) {
    background: var(--chip-hover, #fde68a);
  }
  .order button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .order button:focus-visible {
    outline: 2px solid var(--accent, #c2410c);
    outline-offset: 1px;
  }
  .empty {
    margin: 0;
    padding: 0.5rem 0.625rem;
    color: var(--muted, #5d6570);
    font-size: var(--text-sm, 0.875rem);
  }
  .rule {
    height: 1px;
    margin: 0.375rem 0.25rem;
    background: var(--line, #e6e1d5);
  }
  .save,
  .confirm {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.375rem;
  }
  .confirm {
    min-height: 2.25rem;
    font-size: var(--text-sm, 0.875rem);
  }
  .confirm span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .save input {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    height: 2.25rem;
    padding: 0 0.75rem;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-full, 999px);
    background: var(--bg, #faf7f1);
    color: var(--ink, #17191c);
    font: inherit;
    font-size: var(--text-sm, 0.875rem);
  }
  .save input::placeholder {
    color: var(--muted, #5d6570);
  }
  .save input:focus-visible {
    outline: 2px solid var(--accent, #c2410c);
    outline-offset: 1px;
  }
  .primary {
    flex: none;
    height: 2.25rem;
    padding: 0 0.875rem;
    border: 0;
    border-radius: var(--radius-full, 999px);
    background: var(--accent, #c2410c);
    color: var(--accent-contrast, #fff);
    font: inherit;
    font-size: var(--text-sm, 0.875rem);
    font-weight: var(--weight-semibold, 600);
    cursor: pointer;
  }
  .primary:hover:not(:disabled) {
    background: var(--accent-hover, #9a3412);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    padding: 0.25rem 0.375rem 0.375rem;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    max-width: 100%;
    height: 1.875rem;
    padding: 0 0.75rem;
    border: 1px solid var(--line, #e6e1d5);
    border-radius: var(--radius-full, 999px);
    background: var(--surface, #fff);
    color: var(--ink, #17191c);
    font: inherit;
    font-size: 0.8125rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }
  .chip:hover:not(:disabled) {
    background: var(--surface-2, #f4f0e8);
    border-color: var(--line-strong, #d1d6dc);
  }
  .chip.danger {
    color: var(--danger, #b91c1c);
  }
  .chip:disabled,
  .primary:disabled,
  .save input:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .chip:focus-visible,
  .primary:focus-visible {
    outline: 2px solid var(--accent, #c2410c);
    outline-offset: 2px;
  }
  .status {
    margin: 0;
    padding: 0 0.625rem;
    color: var(--accent-ink, #78350f);
    font-size: 0.8125rem;
  }
  /* Empty, it takes no room - but it stays in the tree, because a live region that
     appears together with its first message is not announced. */
  .status:not(:empty) {
    padding-bottom: 0.125rem;
  }
  .note {
    margin: 0;
    padding: 0.25rem 0.625rem 0.375rem;
    color: var(--muted, #5d6570);
    font-size: var(--text-xs, 0.75rem);
  }
  @media (max-width: 40rem) {
    .trigger-label {
      max-width: 9rem;
    }
    .chip,
    .primary,
    .save input {
      height: 2.5rem;
    }
    .order button {
      width: 2.25rem;
      height: 2.25rem;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .menu {
      animation: none;
    }
  }
  :global(html[data-motion='reduced']) .menu {
    animation: none;
  }
</style>
