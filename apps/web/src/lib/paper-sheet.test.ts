import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PREVIEW_SHOWN } from './list-events';
import { LAYOUT_EVENT } from './prefs';
import { clearFragments } from './paper-fragment';
import {
  closeSheet,
  initPaperSheet,
  openSheet,
  resetPaperSheet,
  sheetActive,
  sheetPaper,
} from './paper-sheet';

// The two widths that matter: a phone's (the sheet rises from the bottom and can be
// dragged) and one wide enough for the pane (which takes the sheet's place when it shows).
let phone = true;
let wide = false;
let fetchMock: ReturnType<typeof vi.fn>;
const pushed: string[] = [];

const IDS = ['arxiv:2611.00001', 'arxiv:2611.00002', 'doi:10.1145/3.4'];

function row(id: string, saved = false): string {
  return `
    <li class="row" data-paper-id="${id}">
      <a class="title" href="/papers/${id}">Title of ${id}</a>
      <button data-save="${id}" aria-pressed="${saved}" aria-label="${saved ? 'Remove from reading list' : 'Save to reading list'}"></button>
      <p class="tags">
        <span class="sig"><span class="val">0.42</span></span>
        <a class="kw" href="/?keyword=attention">attention</a>
      </p>
      <p class="abstract">Abstract of ${id}</p>
    </li>`;
}

function page(): string {
  return `<input id="field" /><ul data-views>${IDS.map((id, index) => row(id, index === 1)).join('')}</ul>`;
}

function fragment(id: string): string {
  return `
    <article class="pv" data-preview-of="${id}">
      <h2 class="pv-title">Paper ${id}</h2>
      <div data-preview-signal-cell hidden><dd data-preview-signal></dd></div>
      <a class="btn btn-primary" href="/papers/${id}">Open full page</a>
      <button data-save="${id}" aria-pressed="false" aria-label="Save to reading list"></button>
      <button data-ask-scout data-paper-id="${id}">Ask Scout about this</button>
    </article>`;
}

const root = () => document.querySelector('[data-sheet-root]') as HTMLElement | null;
const panel = () => document.querySelector('[data-sheet-panel]') as HTMLElement;
const body = () => document.querySelector('[data-sheet-body]') as HTMLElement;
const up = () => root()?.classList.contains('open') ?? false;
const shown = () => body()?.querySelector('[data-preview-of]')?.getAttribute('data-preview-of');
const hashFor = (id: string) => `#paper=${encodeURIComponent(id)}`;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Put a page in the document as a navigation would. */
async function arrive(hash = '', state: unknown = null): Promise<void> {
  history.replaceState(state, '', `/${hash}`);
  document.body.innerHTML = page();
  document.dispatchEvent(new Event('astro:page-load'));
  await settle();
}

function press(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(event);
  return event;
}

function pointer(type: string, target: Element, clientY: number): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY }));
}

const title = (id: string) =>
  [...document.querySelectorAll<HTMLAnchorElement>('a.title')].find(
    (link) => link.getAttribute('href') === `/papers/${id}`,
  ) as HTMLAnchorElement;

const rowOf = (id: string) => title(id).closest('li') as HTMLElement;

/** A part of the row that is nothing but the row: where a press means "preview this". */
const card = (id: string) => rowOf(id).querySelector('.abstract') as HTMLElement;

/** Put a preview pane on the page and turn it on, as a wide window with Preview on has. */
function showPane(): void {
  wide = true;
  document.documentElement.dataset.split = 'on';
  document.body.insertAdjacentHTML('beforeend', '<aside data-preview-pane></aside>');
}

function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width') ? phone : wide,
      addEventListener: vi.fn(),
    })),
  );
}

beforeAll(() => {
  stubMatchMedia();
  document.body.innerHTML = '';
  // The router's part, played by writing the address the way a pushed entry would.
  initPaperSheet({
    push(hash) {
      pushed.push(hash);
      history.replaceState(history.state, '', hash);
    },
  });
});

beforeEach(() => {
  phone = true;
  wide = false;
  stubMatchMedia();
  pushed.length = 0;
  fetchMock = vi.fn().mockImplementation((url: string) => {
    const id = decodeURI(String(url)).replace('/partials/paper/', '');
    return Promise.resolve(new Response(fragment(id), { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  resetPaperSheet();
  clearFragments();
  // Without the wait for the slide: a lowered sheet is hidden at once.
  document.documentElement.dataset.motion = 'reduced';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
  delete document.documentElement.dataset.split;
});

describe('where the sheet applies', () => {
  it('needs a list on the page and no pane showing beside it, at any width', async () => {
    await arrive();
    expect(sheetActive()).toBe(true);
    phone = false;
    expect(sheetActive()).toBe(true);
    wide = true;
    expect(sheetActive()).toBe(true);
    showPane();
    expect(sheetActive()).toBe(false);
    // Preview turned off: the pane is on the page but not showing.
    delete document.documentElement.dataset.split;
    expect(sheetActive()).toBe(true);
    document.querySelector('ul[data-views]')?.remove();
    expect(sheetActive()).toBe(false);
  });

  it('leaves a row press to the pane where the pane is showing', async () => {
    await arrive();
    showPane();
    press(card(IDS[0]));
    await settle();
    expect(up()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a press on a row', () => {
  it('raises the paper over the list instead of leaving it', async () => {
    await arrive();
    const heard: string[] = [];
    const listen = (event: Event) => heard.push((event as CustomEvent<{ id: string }>).detail.id);
    document.addEventListener(PREVIEW_SHOWN, listen);
    press(card(IDS[0]));
    await settle();
    document.removeEventListener(PREVIEW_SHOWN, listen);

    expect(up()).toBe(true);
    expect(root()?.hidden).toBe(false);
    expect(sheetPaper()).toBe(IDS[0]);
    expect(shown()).toBe(IDS[0]);
    expect(fetchMock).toHaveBeenCalledWith(`/partials/paper/${IDS[0]}`, expect.anything());
    expect(heard).toEqual([IDS[0]]);
  });

  it('does the same on a wider window with no pane', async () => {
    await arrive();
    phone = false;
    wide = true;
    press(rowOf(IDS[2]));
    await settle();
    expect(up()).toBe(true);
    expect(shown()).toBe(IDS[2]);
  });

  it('leaves the name a link at every width: it opens the page, not the sheet', async () => {
    await arrive();
    for (const narrow of [true, false]) {
      phone = narrow;
      // jsdom follows an unprevented link press; stop it after the sheet has looked.
      let claimed = true;
      title(IDS[0]).addEventListener(
        'click',
        (e) => {
          claimed = e.defaultPrevented;
          e.preventDefault();
        },
        { once: true },
      );
      press(title(IDS[0]));
      await settle();
      expect(claimed).toBe(false);
      expect(up()).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves the row\'s own controls to themselves', async () => {
    await arrive();
    const keyword = rowOf(IDS[0]).querySelector('a.kw') as HTMLElement;
    keyword.addEventListener('click', (e) => e.preventDefault(), { once: true });
    press(keyword);
    press(rowOf(IDS[0]).querySelector('button[data-save]') as HTMLElement);
    await settle();
    expect(up()).toBe(false);
  });

  it('marks the row it was raised from while it is up', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    expect(rowOf(IDS[1]).getAttribute('aria-current')).toBe('true');
    expect(document.querySelectorAll('li[aria-current]').length).toBe(1);
    closeSheet();
    expect(document.querySelector('li[aria-current]')).toBeNull();
  });

  it('is a dialog named for the paper, with the page behind it held still', async () => {
    await arrive();
    press(card(IDS[0]));
    await settle();
    expect(panel().getAttribute('role')).toBe('dialog');
    expect(panel().getAttribute('aria-modal')).toBe('true');
    expect(panel().getAttribute('aria-label')).toBe(`Paper ${IDS[0]}`);
    expect(document.querySelector('[data-sheet-status]')?.textContent).toBe(`Showing Paper ${IDS[0]}`);
    expect(document.activeElement).toBe(panel());
    expect(document.documentElement.style.overflow).toBe('hidden');
  });

  it('records the paper in the address through the router', async () => {
    await arrive();
    press(card(IDS[2]));
    await settle();
    expect(pushed).toEqual([hashFor(IDS[2])]);
    expect(window.location.hash).toBe(hashFor(IDS[2]));
  });

  it('gives the sheet the saved state and the meter of the row', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    const save = body().querySelector('button[data-save]');
    expect(save?.getAttribute('aria-pressed')).toBe('true');
    expect(save?.getAttribute('aria-label')).toBe('Remove from reading list');
    expect(body().querySelector('[data-preview-signal] .val')?.textContent).toBe('0.42');
    expect(body().querySelector('[data-preview-signal-cell]')?.hasAttribute('hidden')).toBe(false);
  });

  it('is not a modified press, which means "somewhere else"', async () => {
    await arrive();
    press(card(IDS[0]), { metaKey: true });
    await settle();
    expect(up()).toBe(false);
  });

  it('does not refetch a paper it already holds', async () => {
    await arrive();
    press(card(IDS[0]));
    await settle();
    closeSheet();
    press(card(IDS[0]));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(IDS[0]);
  });

  it('says so, with a way onward, when the paper cannot be loaded', async () => {
    await arrive();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 502 }));
    press(card(IDS[0]));
    await settle();
    expect(up()).toBe(true);
    expect(body().textContent).toContain('could not be loaded');
    expect(body().querySelector('a')?.getAttribute('href')).toBe(`/papers/${IDS[0]}`);
  });

  it('shows only the latest of two quick presses', async () => {
    await arrive();
    let release: (value: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    press(card(IDS[0]));
    press(card(IDS[1]));
    await settle();
    release(new Response(fragment(IDS[0]), { status: 200 }));
    await settle();
    expect(shown()).toBe(IDS[1]);
  });
});

describe('letting go of the sheet', () => {
  async function raised(id = IDS[0], state: unknown = null): Promise<void> {
    await arrive('', state);
    title(id).focus();
    press(card(id));
    await settle();
  }

  it('closes from its button: hidden, the page released, focus back where it was', async () => {
    await raised();
    press(document.querySelector('[data-sheet-close]') as Element);
    expect(up()).toBe(false);
    expect(root()?.hidden).toBe(true);
    expect(sheetPaper()).toBeNull();
    expect(body().childElementCount).toBe(0);
    expect(document.documentElement.style.overflow).toBe('');
    expect(document.activeElement).toBe(title(IDS[0]));
  });

  it('closes on a press outside it', async () => {
    await raised();
    press(document.querySelector('[data-sheet-backdrop]') as Element);
    expect(up()).toBe(false);
  });

  it('closes on Escape from inside, and leaves Escape elsewhere alone', async () => {
    await raised();
    const outside = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    (document.getElementById('field') as HTMLElement).dispatchEvent(outside);
    expect(up()).toBe(true);
    panel().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(up()).toBe(false);
  });

  it('steps back over the entry it added', async () => {
    await raised(IDS[0], { index: 3 });
    const back = vi.spyOn(history, 'back').mockImplementation(() => {});
    closeSheet();
    expect(back).toHaveBeenCalledTimes(1);
    expect(up()).toBe(false);
  });

  it('only tidies the address on a page that was opened straight onto a sheet', async () => {
    await raised(IDS[0], { index: 0 });
    const back = vi.spyOn(history, 'back').mockImplementation(() => {});
    closeSheet();
    expect(back).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/');
  });

  it('stays up for a press inside it, and keeps a link there a link', async () => {
    await raised();
    const event = press(body().querySelector('a.btn-primary') as Element);
    expect(event.defaultPrevented).toBe(false);
    expect(up()).toBe(true);
  });

  it('steps aside for Ask Scout without swallowing the press', async () => {
    await raised();
    const event = press(body().querySelector('[data-ask-scout]') as Element);
    expect(event.defaultPrevented).toBe(false);
    expect(up()).toBe(false);
  });

  it('gives way when the pane comes to show beside the list', async () => {
    await raised();
    showPane();
    document.dispatchEvent(new Event(LAYOUT_EVENT));
    expect(up()).toBe(false);
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('is released when a navigation replaces the page under it', async () => {
    await raised();
    document.dispatchEvent(new Event('astro:before-swap'));
    expect(sheetPaper()).toBeNull();
    expect(document.documentElement.style.overflow).toBe('');
  });
});

describe('a drag on the grip', () => {
  async function raised(): Promise<HTMLElement> {
    await arrive();
    press(card(IDS[0]));
    await settle();
    return document.querySelector('[data-sheet-grip]') as HTMLElement;
  }

  it('follows the finger and lets go past the threshold', async () => {
    const grip = await raised();
    pointer('pointerdown', grip, 100);
    pointer('pointermove', grip, 180);
    expect(panel().style.transform).toBe('translateY(80px)');
    expect(panel().classList.contains('dragging')).toBe(true);
    pointer('pointermove', grip, 260);
    pointer('pointerup', grip, 260);
    expect(up()).toBe(false);
  });

  it('settles back after a short one, and never moves upward', async () => {
    const grip = await raised();
    pointer('pointerdown', grip, 100);
    pointer('pointermove', grip, 60);
    expect(panel().style.transform).toBe('translateY(0px)');
    pointer('pointermove', grip, 110);
    pointer('pointerup', grip, 110);
    expect(up()).toBe(true);
    expect(panel().style.transform).toBe('');
    expect(panel().classList.contains('dragging')).toBe(false);
  });

  it('does not start from the Close button', async () => {
    await raised();
    const close = document.querySelector('[data-sheet-close]') as HTMLElement;
    pointer('pointerdown', close, 100);
    pointer('pointermove', close, 300);
    expect(panel().style.transform).toBe('');
  });

  it('is the bottom sheet\'s alone: the panel on a wider window does not move', async () => {
    const grip = await raised();
    phone = false;
    pointer('pointerdown', grip, 100);
    pointer('pointermove', grip, 300);
    pointer('pointerup', grip, 300);
    expect(panel().style.transform).toBe('');
    expect(up()).toBe(true);
  });
});

describe('the address', () => {
  it('raises the paper it names on arrival, without adding an entry', async () => {
    await arrive(hashFor(IDS[1]));
    expect(up()).toBe(true);
    expect(shown()).toBe(IDS[1]);
    expect(pushed).toEqual([]);
  });

  it('ignores a paper that is not on this page, and a name it cannot read', async () => {
    await arrive(hashFor('arxiv:0000.00000'));
    expect(up()).toBe(false);
    await arrive('#paper=%E0%A4%A');
    expect(up()).toBe(false);
  });

  it('lowers the sheet when Back takes the name away', async () => {
    await arrive();
    press(card(IDS[0]));
    await settle();
    history.replaceState(history.state, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(up()).toBe(false);
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('raises it again when Forward brings the name back', async () => {
    await arrive();
    history.replaceState(null, '', `/${hashFor(IDS[2])}`);
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(shown()).toBe(IDS[2]);
  });

  it('does nothing for a named paper while the pane is showing', async () => {
    history.replaceState(null, '', `/${hashFor(IDS[0])}`);
    document.body.innerHTML = page();
    showPane();
    document.dispatchEvent(new Event('astro:page-load'));
    await settle();
    expect(up()).toBe(false);
  });
});

describe('the exported calls', () => {
  it('openSheet does nothing for a paper that is not in the list', async () => {
    await arrive();
    openSheet('arxiv:0000.00000');
    await settle();
    expect(up()).toBe(false);
    expect(pushed).toEqual([]);
  });

  it('closeSheet is safe while nothing is up', async () => {
    await arrive();
    expect(() => closeSheet()).not.toThrow();
  });
});
