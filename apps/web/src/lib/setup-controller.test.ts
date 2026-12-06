import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PREFS_KEY, readPrefs } from './prefs';
import { MAX_INTERESTS, SETUP_COOKIE } from './setup';
import { initSetupController, leave, resetSetupController } from './setup-controller';

const FIELDS = ['Machine learning', 'Computer vision', 'Robotics'];

function cardHtml(fields = FIELDS): string {
  return `
    <main id="main" tabindex="-1">
      <section data-setup>
        <button type="button" data-setup-skip>Not now</button>
        ${fields
          .map(
            (field) =>
              `<button type="button" aria-pressed="false" data-setup-field="${field}">${field}</button>`,
          )
          .join('')}
        <form data-setup-add>
          <ul data-setup-topics></ul>
          <input id="setup-topic" type="text" />
          <button type="submit">Add</button>
          <template data-setup-chip><li class="pill topic"><span data-setup-topic-text></span><button type="button" data-setup-remove></button></li></template>
        </form>
        <button type="button" aria-pressed="false" data-setup-preset="classic">Classic</button>
        <button type="button" aria-pressed="false" data-setup-preset="dense">Dense</button>
        <button type="button" data-setup-save disabled>Save and open For you</button>
        <span data-setup-count>Nothing chosen yet</span>
        <span role="alert" data-setup-error></span>
      </section>
    </main>`;
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector(selector) as T;
const field = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-setup-field]')].find(
    (button) => button.dataset.setupField === name,
  ) as HTMLElement;
const topics = () =>
  [...document.querySelectorAll<HTMLElement>('[data-topic]')].map((chip) => chip.dataset.topic);
const save = () => $<HTMLButtonElement>('[data-setup-save]');
const tally = () => $('[data-setup-count]').textContent;
const error = () => $('[data-setup-error]').textContent;

function add(text: string): void {
  $<HTMLInputElement>('#setup-topic').value = text;
  $<HTMLFormElement>('[data-setup-add]').dispatchEvent(
    new Event('submit', { bubbles: true, cancelable: true }),
  );
}

// The save awaits its request and then acts; a macrotask later all of that has run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function arrive(html = cardHtml()): void {
  document.body.innerHTML = html;
  document.dispatchEvent(new Event('astro:page-load'));
}

let went: string[] = [];
const realLeave = leave.to;
// The same storage dodge prefs.test.ts documents: Node defines a throwing localStorage.
let store: Map<string, string>;

function stubBrowser(): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn() }));
}

beforeAll(() => {
  initSetupController();
});

beforeEach(() => {
  went = [];
  leave.to = (url) => {
    went.push(url);
  };
  store = new Map();
  stubBrowser();
  for (const name of ['data-view', 'data-width', 'data-rail', 'data-split']) {
    document.documentElement.removeAttribute(name);
  }
  document.cookie = `${SETUP_COOKIE}=; Path=/; Max-Age=0`;
  resetSetupController();
  arrive();
});

afterEach(() => {
  leave.to = realLeave;
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('choosing', () => {
  it('starts with nothing chosen and nothing to save', () => {
    expect(save().disabled).toBe(true);
    expect(tally()).toBe('Nothing chosen yet');
  });

  it('toggles a field and keeps the tally and the save button in step', () => {
    field('Robotics').click();
    expect(field('Robotics').getAttribute('aria-pressed')).toBe('true');
    expect(tally()).toBe('1 field');
    expect(save().disabled).toBe(false);
    field('Robotics').click();
    expect(field('Robotics').getAttribute('aria-pressed')).toBe('false');
    expect(save().disabled).toBe(true);
  });

  it('adds a typed topic as a chip that names itself, and clears the field', () => {
    add('  agent   evaluation ');
    expect(topics()).toEqual(['agent evaluation']);
    expect($('[data-setup-topic-text]').textContent).toBe('agent evaluation');
    expect($('[data-setup-remove]').getAttribute('aria-label')).toBe('Remove agent evaluation');
    expect($<HTMLInputElement>('#setup-topic').value).toBe('');
    expect(tally()).toBe('1 topic');
  });

  it('writes a topic as text, never as markup', () => {
    add('<img src=x onerror=1>');
    expect(document.querySelector('[data-setup-topics] img')).toBeNull();
    expect($('[data-setup-topic-text]').textContent).toBe('<img src=x onerror=1>');
  });

  it('refuses a topic that repeats a pressed field, and says why', () => {
    field('Robotics').click();
    add('robotics');
    expect(topics()).toEqual([]);
    expect(error()).toBe('Already chosen.');
    // The next good entry clears the message.
    add('grasping');
    expect(error()).toBe('');
  });

  it('removes a topic and hands the focus back to the field', () => {
    add('agent evaluation');
    $('[data-setup-remove]').click();
    expect(topics()).toEqual([]);
    expect(document.activeElement).toBe($('#setup-topic'));
    expect(save().disabled).toBe(true);
  });

  it('stops at the limit, for fields as well as topics', () => {
    for (let index = 0; index < MAX_INTERESTS; index += 1) add(`topic ${index}`);
    expect(topics()).toHaveLength(MAX_INTERESTS);
    add('one more');
    expect(topics()).toHaveLength(MAX_INTERESTS);
    field('Robotics').click();
    expect(field('Robotics').getAttribute('aria-pressed')).toBe('false');
    expect(error()).toContain(String(MAX_INTERESTS));
  });
});

describe('trying a layout', () => {
  const preset = (id: string) => $(`[data-setup-preset="${id}"]`);

  it('marks the layout the preferences already amount to', () => {
    expect(preset('classic').getAttribute('aria-pressed')).toBe('true');
    expect(preset('dense').getAttribute('aria-pressed')).toBe('false');
  });

  it('applies a layout at once and moves the mark', () => {
    preset('dense').click();
    expect(readPrefs()).toMatchObject({ view: 'table', rail: 'collapsed' });
    expect(document.documentElement.getAttribute('data-view')).toBe('table');
    expect(preset('dense').getAttribute('aria-pressed')).toBe('true');
    expect(preset('classic').getAttribute('aria-pressed')).toBe('false');
    preset('classic').click();
    expect(readPrefs().view).toBeUndefined();
    expect(preset('classic').getAttribute('aria-pressed')).toBe('true');
  });

  it('shows no layout as chosen when the preferences match none', () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ v: 2, at: 1, view: 'cards' }));
    arrive();
    expect(document.querySelector('[data-setup-preset][aria-pressed="true"]')).toBeNull();
  });
});

describe('saving', () => {
  it('sends fields then topics as the interests, remembers, and opens For you', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    field('Computer vision').click();
    field('Machine learning').click();
    add('agent evaluation');
    save().click();
    expect(save().disabled).toBe(true);
    await settle();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/me/interests');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({
      interests: ['Machine learning', 'Computer vision', 'agent evaluation'],
    });
    expect(document.cookie).toContain(`${SETUP_COOKIE}=done`);
    expect(went).toEqual(['/for-you']);
  });

  it('stays put and says so when the save fails, ready to try again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }));
    field('Robotics').click();
    save().click();
    await settle();
    expect(went).toEqual([]);
    expect(error()).toBe('Saving failed - try again.');
    expect(save().disabled).toBe(false);
    expect(document.cookie).not.toContain(`${SETUP_COOKIE}=done`);
    expect(field('Robotics').getAttribute('aria-pressed')).toBe('true');
  });

  it('says so when the request cannot be made at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    field('Robotics').click();
    save().click();
    await settle();
    expect(error()).toBe('Saving failed - try again.');
    expect(went).toEqual([]);
  });
});

describe('not now', () => {
  it('takes the card away, remembers, and leaves the account alone', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    $('[data-setup-skip]').click();
    expect(document.querySelector('[data-setup]')).toBeNull();
    expect(document.cookie).toContain(`${SETUP_COOKIE}=done`);
    expect(document.activeElement).toBe($('#main'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops the request for the card from the address so a reload does not bring it back', () => {
    window.history.replaceState(null, '', '/?setup=1&days=14');
    $('[data-setup-skip]').click();
    expect(window.location.search).toBe('?days=14');
  });
});
