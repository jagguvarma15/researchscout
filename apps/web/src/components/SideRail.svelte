<script lang="ts">
  // The navigation rail: fixed to the right edge below the header on wide screens, and an
  // off-canvas panel below 64rem opened by the header's [data-open-rail] button.
  //
  // Which of the two it is, is decided entirely in CSS. That matters: the rail is
  // server-rendered as ordinary markup, so the links are in the HTML and work before this
  // island hydrates - and `visibility: hidden` (not `display: none`) is what takes the closed
  // panel out of the tab order and the accessibility tree without any script having to know
  // the viewport width. The script below owns only the open state, which exists solely for
  // the narrow case.

  import {
    Bookmark,
    Boxes,
    Gauge,
    Info,
    LineChart,
    Megaphone,
    Newspaper,
    PanelRightClose,
    Settings2,
    Sparkles,
    TrendingUp,
    X,
  } from 'lucide-svelte';
  import { onDestroy, type Component } from 'svelte';

  import { lockBodyScroll, trapFocus } from '../lib/overlay';
  import { isUnseen, readSeen } from '../lib/releases';

  let {
    current,
    showSignIn = false,
    release = '',
  }: {
    current: string;
    showSignIn?: boolean;
    /* The newest release, for the mark on the What's new entry. */
    release?: string;
  } = $props();

  const CHANGELOG = '/changelog';

  // Whether the newest release is one this browser has not opened the changelog at. Read
  // after hydration, never on the server: the answer lives in localStorage, and a mark
  // that is absent from the first paint and then appears is the honest order of events.
  // On the changelog itself there is nothing to announce - the page is marking it seen.
  let unseen = $state(false);
  $effect(() => {
    unseen = current !== CHANGELOG && isUnseen(readSeen(), release);
  });

  // Grouped rather than listed: the rail carries three different kinds of destination now, and
  // eight undifferentiated rows read as a pile. The headings are list items with a
  // presentation role, so the whole rail stays one list to a screen reader.
  const SECTIONS: {
    title: string;
    items: { href: string; label: string; icon: Component; prefetch?: boolean }[];
  }[] = [
    {
      title: 'Discover',
      items: [
        // no-prefetch: For You is a private, no-store personalized render - a hover would
        // recompute the whole feed on the server only for the browser to discard it.
        { href: '/for-you', label: 'For you', icon: Sparkles, prefetch: false },
        { href: '/topics', label: 'Trends', icon: TrendingUp },
        { href: '/digests', label: 'Digests', icon: Newspaper },
      ],
    },
    {
      title: 'AI landscape',
      items: [
        { href: '/models', label: 'Models', icon: Boxes },
        { href: '/benchmarks', label: 'Benchmarks', icon: Gauge },
        { href: '/trends', label: 'Frontier', icon: LineChart },
      ],
    },
    {
      title: 'Library',
      items: [
        { href: '/saved', label: 'Reading list', icon: Bookmark, prefetch: false },
        { href: '/about', label: 'About', icon: Info },
        { href: CHANGELOG, label: "What's new", icon: Megaphone },
      ],
    },
  ];

  let open = $state(false);
  let panel: HTMLElement | undefined = $state();
  let previousFocus: Element | null = null;
  let unlockScroll: (() => void) | null = null;

  // A soft navigation can destroy this island while the menu is open; the scroll lock must
  // not outlive it on the next page's body.
  onDestroy(() => unlockScroll?.());

  // Prefix, not equality, so /digests/2026-08-03 still marks Digests as the current section.
  function isCurrent(href: string): boolean {
    return current === href || current.startsWith(`${href}/`);
  }

  function show() {
    previousFocus = document.activeElement;
    open = true;
    // Only ever reached from the trigger, which CSS hides above 64rem - so if we are here,
    // the rail is the modal panel and deserves a scroll lock.
    unlockScroll = lockBodyScroll();
  }

  function hide() {
    if (!open) return;
    open = false;
    unlockScroll?.();
    unlockScroll = null;
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
  }

  $effect(() => {
    if (open) panel?.querySelector<HTMLElement>('a, button')?.focus();
  });

  $effect(() => {
    // Growing past the breakpoint turns the panel back into a plain rail; the scroll lock it
    // was holding would otherwise outlive the panel that justified it.
    const wide = window.matchMedia('(min-width: 64rem)');
    const onChange = () => {
      if (wide.matches) hide();
    };
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  });

  function onDocumentClick(event: MouseEvent) {
    if ((event.target as Element).closest('[data-open-rail]')) {
      event.preventDefault();
      show();
    }
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) hide();
  }

  function onPanelKeydown(event: KeyboardEvent) {
    if (open && panel) trapFocus(panel, event);
  }
</script>

<svelte:document onclick={onDocumentClick} />
<svelte:window onkeydown={onWindowKeydown} />

<!-- Backdrop belongs to the narrow case only; CSS keeps it out of the way above 64rem. -->
<div class="backdrop backdrop-veil" class:open role="presentation" onclick={hide}></div>

<nav
  class="rail"
  class:open
  aria-label="Sections"
  bind:this={panel}
  onkeydown={onPanelKeydown}
>
  <button class="close" onclick={hide} aria-label="Close the menu">
    <X size={18} aria-hidden="true" />
  </button>
  <!-- One list per section, its title outside as plain text: a title inside the ul (even
       as a presentation-role li) breaks the list's semantics, which is how a screen
       reader miscounts the items. -->
  {#each SECTIONS as section, sectionIndex}
    <p class="section-title">{section.title}</p>
    <ul>
      {#each section.items as item}
        <li>
          <a
            class="btn btn-nav"
            href={item.href}
            aria-current={isCurrent(item.href) ? 'page' : undefined}
            title={item.label}
            data-astro-prefetch={item.prefetch === false ? 'false' : undefined}
            style={isCurrent(item.href) ? 'view-transition-name: rail-active' : undefined}
          >
            <!-- The name makes the active pill its own transition group, so on navigation
                 it slides from the section you left to the one you opened (tuned in
                 global.css). The hrefs are prefix-disjoint: never two names on one page. -->
            <item.icon size={16} aria-hidden="true" />
            <span>{item.label}</span>
            {#if item.href === CHANGELOG && unseen}
              <!-- Until the page is opened: a dot and the number it is about. The words
                   are for a screen reader, which gets neither the dot nor its colour. -->
              <span class="fresh">
                <i class="dot" aria-hidden="true"></i>
                <span class="fresh-version" aria-hidden="true">{release}</span>
                <span class="fresh-words">, new release {release}</span>
              </span>
            {/if}
          </a>
        </li>
      {/each}
      {#if sectionIndex === SECTIONS.length - 1}
        <li>
          <!-- A control among destinations, so it rides at the end of Library. The settings
               drawer's document-level delegate reads the attribute off the bubbled click;
               the narrow panel closes itself first (hide is a no-op when it is the wide
               rail). -->
          <button
            class="btn btn-nav settings"
            type="button"
            title="Settings"
            data-open-settings
            onclick={hide}
          >
            <Settings2 size={16} aria-hidden="true" />
            <span>Settings</span>
          </button>
        </li>
      {/if}
    </ul>
  {/each}
  <!-- Wide screens only (CSS): shrinks the rail to an icon strip and back. Plain markup -
       lib/layout-controller.ts takes the press and the "[" key, stores the choice, and
       keeps the pressed state and the label true; the strip itself is CSS keyed on
       html[data-rail], which the pre-paint script sets before the first frame. -->
  <button
    class="btn btn-nav collapse"
    type="button"
    data-toggle-rail
    aria-pressed="false"
    aria-label="Collapse the side rail"
  >
    <PanelRightClose size={16} aria-hidden="true" />
    <span>Collapse</span>
  </button>
  {#if showSignIn}
    <!-- Narrow widths only (CSS): in the drawer the header has no room for the button, so
         the account entry lives here; the wide rail never duplicates the header's. -->
    <div class="account">
      <a class="btn btn-primary signin" href="/login">Sign in</a>
    </div>
  {/if}
</nav>

<style>
  .rail {
    position: fixed;
    top: var(--nav-height, calc(3.75rem + env(safe-area-inset-top)));
    /* The right edge, or beside Scout's column when Scout is docked there. */
    right: var(--scout-dock, 0px);
    bottom: 0;
    /* Under the header, which floats the omnibox panel out of its own stacking context. */
    z-index: var(--z-rail, 12);
    width: var(--rail-width, 13rem);
    padding: var(--space-5, 1.25rem) 0.75rem;
    border-left: 1px solid var(--line, #e6e1d5);
    background: var(--bg, #faf7f1);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .rail ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }
  /* Small, quiet and set in from the links it heads, so the eye reads the destinations first
     and the grouping only when it is looking for one. */
  .section-title {
    margin: 1.1rem 0 0;
    padding: 0 0.7rem 0.3rem;
    color: var(--muted, #5d6570);
    font-size: 0.7rem;
    font-weight: 650;
    letter-spacing: 0.07em;
    text-transform: uppercase;
  }
  .section-title:first-of-type {
    margin-top: 0;
  }
  /* Full width and left-aligned: these are destinations in a list, not buttons in a row.
     The settings button dresses exactly like them. */
  .rail a,
  .rail .settings {
    justify-content: flex-start;
    width: 100%;
    padding: 0.5rem 0.7rem;
    border-radius: var(--radius-sm, 10px);
  }
  .rail a:focus-visible,
  .rail .settings:focus-visible {
    border-radius: var(--radius-sm, 10px);
  }
  .rail a :global(svg),
  .rail .settings :global(svg) {
    color: var(--muted, #5d6570);
  }
  .rail a[aria-current] :global(svg) {
    color: var(--accent-ink, #78350f);
  }
  /* The unseen-release mark rides at the far end of its row. */
  .fresh {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    margin-left: auto;
    color: var(--accent-ink, #78350f);
    font-size: var(--text-xs, 0.75rem);
    font-weight: var(--weight-semibold, 600);
    font-variant-numeric: tabular-nums;
  }
  .dot {
    display: inline-block;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: var(--radius-full, 999px);
    background: var(--accent, #c2410c);
  }
  .fresh-words {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* The close button, backdrop, and account entry exist for the narrow panel; all are
     revealed below. */
  .close,
  .backdrop,
  .account {
    display: none;
  }
  /* The collapse control sits apart at the foot of the list, dressed like a destination
     but quieter: it changes the rail, it does not go anywhere. */
  .rail .collapse {
    justify-content: flex-start;
    width: 100%;
    margin-top: 0.9rem;
    padding: 0.5rem 0.7rem;
    border-radius: var(--radius-sm, 10px);
    color: var(--muted, #5d6570);
    font-size: 0.8125rem;
  }
  .rail .collapse :global(svg) {
    color: var(--muted, #5d6570);
    transition: transform var(--dur-fast, 0.15s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1));
  }

  /* The icon strip. Above 64rem only - the drawer below always opens in full. The labels
     are clipped, not removed, so each link keeps its name for a screen reader; sighted
     readers get the title tooltip. :global because the attribute is on <html>. */
  @media (min-width: 64.01rem) {
    :global(html[data-rail='collapsed']) .rail {
      padding-left: 0.5rem;
      padding-right: 0.5rem;
    }
    :global(html[data-rail='collapsed']) .rail a,
    :global(html[data-rail='collapsed']) .rail .settings,
    :global(html[data-rail='collapsed']) .rail .collapse {
      justify-content: center;
      padding: 0.6rem 0;
    }
    :global(html[data-rail='collapsed']) .rail .btn-nav span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    /* The strip keeps the dot and drops the number: the rule above clips every label in
       a link, and this puts the mark back as a pip on the icon's corner. */
    :global(html[data-rail='collapsed']) .rail a {
      position: relative;
    }
    :global(html[data-rail='collapsed']) .rail .btn-nav span.fresh {
      position: absolute;
      top: 0.4rem;
      left: calc(50% + 0.3rem);
      width: auto;
      height: auto;
      margin: 0;
      overflow: visible;
      clip-path: none;
    }
    /* A section title has no room; a hairline keeps the grouping. */
    :global(html[data-rail='collapsed']) .section-title {
      height: 0;
      margin: 0.6rem 0.5rem;
      padding: 0;
      border-top: 1px solid var(--line, #e6e1d5);
      overflow: hidden;
      color: transparent;
    }
    :global(html[data-rail='collapsed']) .section-title:first-of-type {
      display: none;
    }
    :global(html[data-rail='collapsed']) .rail .collapse :global(svg) {
      transform: scaleX(-1);
    }
  }
  /* Beside Scout's docked column the rail is the icon strip whatever the reader chose
     (the layout sets the same attribute), so the control that would expand it goes: it
     comes back, with their choice, when Scout leaves. */
  @media (min-width: 80rem) {
    :global(html[data-scout='docked']) .rail .collapse {
      display: none;
    }
  }

  @media (max-width: 64rem) {
    .rail {
      top: 0;
      /* An explicit height, not top+bottom: a fixed box stretched to bottom: 0 sizes
         against the large viewport on iOS, and the band under the collapsed URL bar showed
         the page through the drawer. dvh tracks the visible viewport. */
      bottom: auto;
      height: 100dvh;
      border-left: none;
      /* Above the filter sidebar (35), which can already be open on the feed when the
         menu is reached; the last surface opened should be the one on top. */
      z-index: var(--z-drawer, 38);
      width: min(17rem, 82vw);
      /* The top inset is live in installed mode, where top: 0 is under the status bar. */
      padding-top: calc(1rem + env(safe-area-inset-top));
      background: var(--surface, #fff);
      box-shadow: var(--shadow-lg, 0 2px 4px rgb(23 25 28 / 0.06), 0 16px 48px rgb(23 25 28 / 0.16));
      display: flex;
      flex-direction: column;
      /* Hidden rather than merely off-screen: this is what keeps the closed panel out of
         the tab order without a script deciding the viewport width. */
      visibility: hidden;
      transform: translateX(100%);
      transition:
        transform var(--dur-slow, 0.25s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)),
        visibility var(--dur-slow, 0.25s);
    }
    .rail.open {
      visibility: visible;
      transform: translateX(0);
    }
    .rail .collapse {
      display: none;
    }
    .close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 2rem;
      height: 2rem;
      margin: 0 0 0.5rem auto;
      border: none;
      border-radius: var(--radius-full, 999px);
      background: none;
      color: var(--muted, #5d6570);
      cursor: pointer;
    }
    .close:hover {
      background: var(--surface-2, #f4f0e8);
      color: var(--ink, #17191c);
    }
    .backdrop {
      display: block;
      position: fixed;
      inset: 0;
      z-index: var(--z-rail-backdrop, 37);
      /* The veil look itself comes from the shared .backdrop-veil class. */
      opacity: 0;
      visibility: hidden;
      transition:
        opacity var(--dur-slow, 0.25s) var(--ease-out, cubic-bezier(0.2, 0, 0, 1)),
        visibility var(--dur-slow, 0.25s);
    }
    .backdrop.open {
      opacity: 1;
      visibility: visible;
    }
    /* No flex child may compress: the rail itself scrolls when they outgrow it. */
    .rail ul,
    .section-title,
    .account {
      flex-shrink: 0;
    }
    .account {
      display: block;
      margin-top: auto;
      padding-top: 1rem;
      border-top: 1px solid var(--line, #e6e1d5);
    }
    .account .signin {
      display: flex;
      justify-content: center;
      width: 100%;
    }
  }

  /* Phone: the drawer is the primary navigation, so its targets get finger sizing, and the
     safe-area padding keeps the last link above a home indicator (live because the layout
     sets viewport-fit=cover). */
  @media (max-width: 40rem) {
    .rail {
      width: min(19rem, 88vw);
      padding-bottom: calc(1rem + env(safe-area-inset-bottom));
    }
    .rail .btn-nav {
      padding: 0.7rem 0.8rem;
    }
    .close {
      width: 2.5rem;
      height: 2.5rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .rail,
    .backdrop,
    .rail .collapse :global(svg) {
      transition: none;
    }
  }
</style>
