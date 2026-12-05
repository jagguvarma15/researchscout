import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SAVE_CHANGED } from './list-events';
import { forgetSaveMemory, initSaveController, reconcileSaveButtons } from './save-controller';

function row(paperId: string, saved = false): string {
  return `<span class="save-wrap">
    <button class="save" type="button" data-save="${paperId}" aria-pressed="${saved}"
      aria-label="${saved ? 'Remove from reading list' : 'Save to reading list'}"></button>
    <span class="save-failed" role="status" data-save-status></span>
  </span>`;
}

function button(paperId: string, index = 0): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button[data-save]')].filter(
    (candidate) => candidate.dataset.save === paperId,
  );
  return found[index] as HTMLButtonElement;
}

function respond(ok: boolean) {
  return vi.fn().mockResolvedValue({ ok });
}

// The toggle awaits the request and then repaints; a macrotask later all of that has run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(() => {
  initSaveController();
});

beforeEach(() => {
  forgetSaveMemory();
  sessionStorage.clear();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('toggling', () => {
  it('saves with a POST through the proxy and presses the button', async () => {
    const fetchMock = respond(true);
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = row('arxiv:2401.00001');
    button('arxiv:2401.00001').click();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/api/papers/arxiv:2401.00001/save', { method: 'POST' });
    expect(button('arxiv:2401.00001').getAttribute('aria-pressed')).toBe('true');
    expect(button('arxiv:2401.00001').getAttribute('aria-label')).toBe('Remove from reading list');
    expect(button('arxiv:2401.00001').title).toBe('Remove from reading list');
  });

  it('unsaves with a DELETE and releases the button', async () => {
    const fetchMock = respond(true);
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = row('arxiv:1', true);
    button('arxiv:1').click();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/api/papers/arxiv:1/save', { method: 'DELETE' });
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('false');
    expect(button('arxiv:1').getAttribute('aria-label')).toBe('Save to reading list');
  });

  it('keeps an old-style id with a slash as path segments', async () => {
    const fetchMock = respond(true);
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = row('arxiv:cond-mat/0001001');
    button('arxiv:cond-mat/0001001').click();
    await settle();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/papers/arxiv:cond-mat/0001001/save');
  });

  it('answers a click on the icon inside the button', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    button('arxiv:1').append(icon);
    icon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('true');
  });

  it('disables the button while the request is out, so a double click sends one request', async () => {
    let release: (value: { ok: boolean }) => void = () => {};
    const fetchMock = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    expect(button('arxiv:1').disabled).toBe(true);
    button('arxiv:1').click();
    release({ ok: true });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(button('arxiv:1').disabled).toBe(false);
  });

  it('keeps two buttons for the same paper in step', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1') + row('arxiv:1') + row('arxiv:2');
    button('arxiv:1', 0).click();
    await settle();
    expect(button('arxiv:1', 1).getAttribute('aria-pressed')).toBe('true');
    expect(button('arxiv:2').getAttribute('aria-pressed')).toBe('false');
  });

  it('pops only the pressed button, only on a save, and drops the class when it ends', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1') + row('arxiv:1');
    button('arxiv:1', 0).click();
    await settle();
    expect(button('arxiv:1', 0).classList.contains('pop')).toBe(true);
    expect(button('arxiv:1', 1).classList.contains('pop')).toBe(false);
    button('arxiv:1', 0).dispatchEvent(new Event('animationend', { bubbles: true }));
    expect(button('arxiv:1', 0).classList.contains('pop')).toBe(false);
    button('arxiv:1', 0).click();
    await settle();
    expect(button('arxiv:1', 0).classList.contains('pop')).toBe(false);
  });
});

describe('failure', () => {
  it('leaves the state alone and says so in the status region', async () => {
    vi.stubGlobal('fetch', respond(false));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('false');
    expect(button('arxiv:1').disabled).toBe(false);
    expect(document.querySelector('[data-save-status]')?.textContent).toBe('Save failed - try again');
  });

  it('treats a network error the same way', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    document.body.innerHTML = row('arxiv:1', true);
    button('arxiv:1').click();
    await settle();
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-save-status]')?.textContent).toBe('Save failed - try again');
  });

  it('clears the message when the next attempt starts', async () => {
    vi.stubGlobal('fetch', respond(false));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    vi.stubGlobal('fetch', respond(true));
    button('arxiv:1').click();
    expect(document.querySelector('[data-save-status]')?.textContent).toBe('');
    await settle();
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('true');
  });

  it('does not remember a failed toggle', async () => {
    vi.stubGlobal('fetch', respond(false));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    document.body.innerHTML = row('arxiv:1');
    reconcileSaveButtons();
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('reconciling a page rendered before the toggle', () => {
  it('repaints fresh markup with the state the reader left', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    // A cached copy of the page arrives: the server rendered it unsaved.
    document.body.innerHTML = row('arxiv:1') + row('arxiv:2');
    document.dispatchEvent(new Event('astro:page-load'));
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('true');
    expect(button('arxiv:1').getAttribute('aria-label')).toBe('Remove from reading list');
    expect(button('arxiv:2').getAttribute('aria-pressed')).toBe('false');
  });

  it('does not pop a button it only repainted', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    document.body.innerHTML = row('arxiv:1');
    reconcileSaveButtons();
    expect(button('arxiv:1').classList.contains('pop')).toBe(false);
  });

  it('covers a fragment handed to it directly', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    const fragment = document.createElement('div');
    fragment.innerHTML = row('arxiv:1');
    reconcileSaveButtons(fragment);
    expect(fragment.querySelector('button')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('believes the server again once the toggle is old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    vi.setSystemTime(new Date('2026-12-02T12:00:31Z'));
    document.body.innerHTML = row('arxiv:1');
    reconcileSaveButtons();
    expect(button('arxiv:1').getAttribute('aria-pressed')).toBe('false');
  });

  it('writes toggles to session storage so a reload inside the window keeps them', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    const stored = JSON.parse(sessionStorage.getItem('rs-save-memory') ?? '{}') as Record<
      string,
      [number, number]
    >;
    expect(stored['arxiv:1']?.[0]).toBe(1);
  });
});

describe('telling the rest of the page', () => {
  function heard(): { id: string; saved: boolean }[] {
    const seen: { id: string; saved: boolean }[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail);
    document.addEventListener(SAVE_CHANGED, listener);
    cleanups.push(() => document.removeEventListener(SAVE_CHANGED, listener));
    return seen;
  }
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it('says which paper was saved, and that it was removed', async () => {
    vi.stubGlobal('fetch', respond(true));
    const seen = heard();
    document.body.innerHTML = row('doi:10.1145/3.4');
    button('doi:10.1145/3.4').click();
    await settle();
    button('doi:10.1145/3.4').click();
    await settle();
    expect(seen).toEqual([
      { id: 'doi:10.1145/3.4', saved: true },
      { id: 'doi:10.1145/3.4', saved: false },
    ]);
  });

  it('says nothing when the request failed', async () => {
    vi.stubGlobal('fetch', respond(false));
    const seen = heard();
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    expect(seen).toEqual([]);
  });

  it('says so when it repaints a button the server rendered before the toggle', async () => {
    vi.stubGlobal('fetch', respond(true));
    document.body.innerHTML = row('arxiv:1');
    button('arxiv:1').click();
    await settle();
    const seen = heard();
    document.body.innerHTML = row('arxiv:1') + row('arxiv:2');
    reconcileSaveButtons();
    expect(seen).toEqual([{ id: 'arxiv:1', saved: true }]);
  });
});
