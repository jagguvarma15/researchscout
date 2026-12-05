import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initRelatedTabs, selectRelatedTab } from './related-tabs';

const KEYS = ['cited', 'refs', 'similar'];

function rows(count: number): string {
  return Array.from(
    { length: count },
    (_, index) =>
      `<li class="row" data-paper-id="arxiv:${index}"><a class="title" href="/papers/arxiv:${index}">Paper ${index}</a></li>`,
  ).join('');
}

function page(): string {
  return `
    <section data-related>
      <div role="tablist">
        ${KEYS.map(
          (key, index) =>
            `<button type="button" role="tab" id="rel-tab-${key}" aria-controls="rel-panel-${key}"
              aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}" data-rel-tab>${key}</button>`,
        ).join('')}
      </div>
      ${KEYS.map(
        (key, index) =>
          `<div role="tabpanel" id="rel-panel-${key}" data-rel-panel ${index === 0 ? 'data-active' : ''}>
            <ul>${rows(key === 'refs' ? 9 : 3)}</ul>
            ${key === 'refs' ? '<button type="button" data-rel-all="6">Show all 9 references</button>' : ''}
          </div>`,
      ).join('')}
    </section>`;
}

const tab = (key: string) => document.getElementById(`rel-tab-${key}`) as HTMLElement;
const panel = (key: string) => document.getElementById(`rel-panel-${key}`) as HTMLElement;
const active = () =>
  [...document.querySelectorAll<HTMLElement>('[data-rel-panel][data-active]')].map((node) => node.id);
const selected = () =>
  [...document.querySelectorAll<HTMLElement>('[data-rel-tab][aria-selected="true"]')].map(
    (node) => node.id,
  );
const press = (key: string, target: HTMLElement = document.activeElement as HTMLElement) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

beforeAll(() => {
  initRelatedTabs();
});

beforeEach(() => {
  document.body.innerHTML = page();
});

describe('pressing a tab', () => {
  it('shows its list and no other, and says so to assistive technology', () => {
    tab('refs').click();
    expect(active()).toEqual(['rel-panel-refs']);
    expect(selected()).toEqual(['rel-tab-refs']);
  });

  it('keeps one tab in the tab order: the selected one', () => {
    tab('similar').click();
    expect(KEYS.map((key) => tab(key).tabIndex)).toEqual([-1, -1, 0]);
  });

  it('answers a press on something inside the tab', () => {
    tab('refs').innerHTML = 'References <span class="n">9</span>';
    (tab('refs').querySelector('.n') as HTMLElement).click();
    expect(active()).toEqual(['rel-panel-refs']);
  });

  it('leaves the page alone for a tab that points at no list', () => {
    tab('refs').setAttribute('aria-controls', 'rel-panel-gone');
    expect(selectRelatedTab(tab('refs'))).toBe(false);
    expect(active()).toEqual(['rel-panel-cited']);
    expect(selected()).toEqual(['rel-tab-cited']);
  });
});

describe('the arrow keys', () => {
  it('move along the strip, selecting as they go, and wrap at both ends', () => {
    tab('cited').focus();
    press('ArrowRight');
    expect(document.activeElement).toBe(tab('refs'));
    expect(active()).toEqual(['rel-panel-refs']);
    press('ArrowLeft');
    press('ArrowLeft');
    expect(document.activeElement).toBe(tab('similar'));
    expect(active()).toEqual(['rel-panel-similar']);
    press('ArrowRight');
    expect(document.activeElement).toBe(tab('cited'));
  });

  it('Home and End go to the ends', () => {
    tab('refs').focus();
    press('End');
    expect(selected()).toEqual(['rel-tab-similar']);
    press('Home');
    expect(selected()).toEqual(['rel-tab-cited']);
  });

  it('are left to the page anywhere else', () => {
    const link = panel('cited').querySelector('a') as HTMLElement;
    link.focus();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(active()).toEqual(['rel-panel-cited']);
  });
});

describe('Show all', () => {
  it('opens the whole list, removes itself, and hands the focus to the first row it revealed', () => {
    tab('refs').click();
    const button = panel('refs').querySelector('[data-rel-all]') as HTMLElement;
    button.focus();
    button.click();
    expect(panel('refs').hasAttribute('data-all')).toBe(true);
    expect(panel('refs').querySelector('[data-rel-all]')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Paper 6');
  });

  it('opens only its own list', () => {
    (panel('refs').querySelector('[data-rel-all]') as HTMLElement).click();
    expect(panel('cited').hasAttribute('data-all')).toBe(false);
  });
});
