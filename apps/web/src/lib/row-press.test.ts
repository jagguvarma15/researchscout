import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { paneShowing, rowPress } from './row-press';

let wide = true;

const LIST = `
  <ul data-views>
    <li class="row" data-paper-id="arxiv:2611.00001">
      <div class="row-head">
        <a class="title" href="/papers/arxiv:2611.00001"><span class="katex">x</span> A title</a>
        <span class="save-wrap"><button data-save="arxiv:2611.00001"><svg><path /></svg></button></span>
      </div>
      <p class="meta"><span class="authors">A. Author</span></p>
      <p class="tags">
        <span class="badge">cs.LG</span>
        <a class="kw" href="/?keyword=attention">attention</a>
        <a class="quick" href="/papers/arxiv:2611.00001?read=1">Read</a>
        <button class="dismiss" data-dismiss>Dismiss</button>
        <span class="lib-tools"><select><option>To read</option></select></span>
      </p>
      <p class="abstract">An abstract with some words in it.</p>
    </li>
  </ul>
  <ul>
    <li class="row" data-paper-id="arxiv:2611.00009"><p class="abstract">Not a list with views.</p></li>
  </ul>
  <p id="elsewhere">Elsewhere on the page</p>
`;

function click(selector: string, init: MouseEventInit = {}): ReturnType<typeof rowPress> {
  let seen: ReturnType<typeof rowPress> = null;
  const listen = (event: MouseEvent) => {
    seen = rowPress(event);
    // jsdom follows an unprevented link press.
    event.preventDefault();
  };
  document.addEventListener('click', listen, { once: true });
  const target = document.querySelector(selector) as Element;
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  document.removeEventListener('click', listen);
  return seen;
}

beforeEach(() => {
  wide = true;
  document.body.innerHTML = LIST;
  window.getSelection()?.removeAllRanges();
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => ({ matches: wide, addEventListener: vi.fn() })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-split');
});

describe('a press that previews', () => {
  it('is a press on the row itself or on anything in it that is only text', () => {
    for (const selector of ['li.row', '.abstract', '.meta', '.authors', '.tags', '.badge', '.row-head']) {
      const press = click(selector);
      expect(press?.id, selector).toBe('arxiv:2611.00001');
      expect(press?.row).toBe(document.querySelector('li.row'));
    }
  });

  it('is not a press on the name, which is the way to the page', () => {
    expect(click('a.title')).toBeNull();
    // Math in a title is markup inside the link; a press on it is a press on the link.
    expect(click('a.title .katex')).toBeNull();
  });

  it('is not a press on a control the row has', () => {
    for (const selector of ['button[data-save]', 'button[data-save] path', 'a.kw', 'a.quick', '[data-dismiss]', 'select']) {
      expect(click(selector), selector).toBeNull();
    }
  });

  it('is not a modified or a middle press', () => {
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(click('.abstract', init)).toBeNull();
    }
  });

  it('is not the click that ends a text selection in the row', () => {
    const text = document.querySelector('.abstract')?.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 3);
    range.setEnd(text, 11);
    window.getSelection()?.addRange(range);
    expect(click('.abstract')).toBeNull();
  });

  it('is still a press when the selection is somewhere else on the page', () => {
    const text = document.getElementById('elsewhere')?.firstChild as Text;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.addRange(range);
    expect(click('.abstract')?.id).toBe('arxiv:2611.00001');
  });

  it('is only for a list that takes part', () => {
    expect(click('ul:not([data-views]) .abstract')).toBeNull();
    expect(click('#elsewhere')).toBeNull();
  });
});

describe('whether the pane is showing', () => {
  it('needs the preference, the width and a pane on the page', () => {
    expect(paneShowing()).toBe(false);
    document.documentElement.setAttribute('data-split', 'on');
    expect(paneShowing()).toBe(false);
    document.body.insertAdjacentHTML('beforeend', '<aside data-preview-pane></aside>');
    expect(paneShowing()).toBe(true);
    wide = false;
    expect(paneShowing()).toBe(false);
  });
});
