import { describe, expect, it } from 'vitest';

import {
  cleanViewName,
  describeQuery,
  describeView,
  findView,
  layoutLabel,
  layoutOf,
  parseViewId,
  refusal,
  sameLayout,
  sameQuery,
  viewChanged,
  viewHref,
  viewQuery,
  withView,
  type SavedView,
} from './views';

function view(fields: Partial<SavedView> = {}): SavedView {
  return {
    id: 7,
    name: 'RL radar',
    query_string: 'topic=rl&days=14&sort=activity',
    layout: { view: 'table', split: null },
    position: 1,
    revision: 1,
    ...fields,
  };
}

describe('what a view keeps of a query', () => {
  it('drops the page, the view pointer and anything that is not a feed filter', () => {
    expect(viewQuery('page=3&view=7&topic=rl&utm_source=x&q=attention')).toBe('topic=rl');
  });

  it('keeps repeats in order and drops blanks', () => {
    expect(viewQuery('topic=rl&topic=nlp&author=&days=14')).toBe('topic=rl&topic=nlp&days=14');
  });

  it('reads a URLSearchParams as well as a string', () => {
    expect(viewQuery(new URLSearchParams({ revised: '1', page: '2' }))).toBe('revised=1');
  });

  it('is empty for the bare feed', () => {
    expect(viewQuery('')).toBe('');
  });
});

describe('telling whether the page still matches a view', () => {
  it('ignores the order parameters arrived in', () => {
    expect(sameQuery('topic=rl&days=14', 'days=14&topic=rl')).toBe(true);
  });

  it('ignores what a view does not keep', () => {
    expect(sameQuery('topic=rl&page=4&view=7', 'topic=rl')).toBe(true);
  });

  it('counts a repeated parameter as many values, not one', () => {
    expect(sameQuery('topic=rl&topic=nlp', 'topic=rl')).toBe(false);
  });

  it('treats a missing layout and an empty one as the plain list', () => {
    expect(sameLayout(null, {})).toBe(true);
    expect(sameLayout(null, { view: null, split: null })).toBe(true);
    expect(sameLayout({ view: 'table' }, { view: 'table', split: 'off' })).toBe(false);
    // 'on' is how a view saved before the pane became the default says the same thing.
    expect(sameLayout({ view: 'table' }, { view: 'table', split: 'on' })).toBe(true);
  });

  it('notices a changed filter or a changed arrangement', () => {
    const saved = view();
    expect(viewChanged(saved, 'sort=activity&days=14&topic=rl', { view: 'table' })).toBe(false);
    expect(viewChanged(saved, 'topic=rl&days=7&sort=activity', { view: 'table' })).toBe(true);
    expect(viewChanged(saved, saved.query_string, null)).toBe(true);
  });
});

describe('the layout a view stores', () => {
  it('takes the view mode and the preview pane and nothing else', () => {
    expect(layoutOf({ view: 'table', split: 'off' })).toEqual({ view: 'table', split: 'off' });
    expect(layoutOf({ view: 'cards' })).toEqual({ view: 'cards' });
  });

  it('is null for the plain list, which is how the API stores it', () => {
    expect(layoutOf({})).toBeNull();
  });

  it('is named the way the switch names it', () => {
    expect(layoutLabel(null)).toBe('List');
    expect(layoutLabel({ view: 'cards', split: null })).toBe('Cards');
    expect(layoutLabel({ view: 'table', split: 'off' })).toBe('Table without preview');
    expect(layoutLabel({ split: 'off' })).toBe('List without preview');
    expect(layoutLabel({ split: 'on' })).toBe('List');
  });
});

describe('a view in one line', () => {
  it('names the technique in full, the window and the sort, then the layout', () => {
    expect(describeView(view())).toBe(
      'Reinforcement learning, last 14 days, most active · Table',
    );
  });

  it('joins values on one axis the way a sentence would', () => {
    const query = 'category=cs.CL&category=cs.AI&days=7&min_citations=5';
    expect(describeView(view({ query_string: query, layout: { view: 'cards' } }))).toBe(
      'cs.CL and cs.AI, last 7 days, 5+ citations · Cards',
    );
    expect(describeQuery('keyword=a&keyword=b&keyword=c')[0]).toBe('a, b and c');
  });

  it('states the default window, because no window is not no limit', () => {
    expect(describeView(view({ query_string: 'revised=1', layout: { split: 'off' } }))).toBe(
      'Revised papers only, last 7 days · List without preview',
    );
    expect(describeView(view({ query_string: '', layout: null }))).toBe('Last 7 days · List');
  });

  it('prefers a calendar window to a rolling one', () => {
    expect(describeQuery('year=2026&month=11')).toEqual(['Nov 2026']);
    expect(describeQuery('year=2026&month=13')).toEqual(['2026']);
    expect(describeQuery('year=2026&days=7')).toEqual(['2026']);
  });

  it('carries the people filters', () => {
    expect(describeQuery('author=Hinton&venue=NeurIPS&sort=citations')).toEqual([
      'last 7 days',
      'author Hinton',
      'venue NeurIPS',
      'most cited',
    ]);
  });

  it('leaves an unknown subject or technique as its key rather than dropping it', () => {
    expect(describeQuery('subject=alchemy&topic=mystery')).toEqual([
      'alchemy',
      'mystery',
      'last 7 days',
    ]);
  });
});

describe('where a view opens', () => {
  it('carries its id behind its filters', () => {
    expect(viewHref(view())).toBe('/?topic=rl&days=14&sort=activity&view=7');
  });

  it('is still a view when it holds no filters', () => {
    expect(viewHref(view({ query_string: '' }))).toBe('/?view=7');
  });

  it('never lets a stored string add parameters of its own', () => {
    expect(viewHref(view({ query_string: 'topic=rl&view=99&page=5&next=//evil.example' }))).toBe(
      '/?topic=rl&view=7',
    );
  });
});

describe('the view a URL names', () => {
  it('reads digits and nothing else', () => {
    expect(parseViewId('12')).toBe(12);
    for (const raw of [null, undefined, '', '0', '-3', '1.5', '12abc', '../me', '9'.repeat(16)]) {
      expect(parseViewId(raw)).toBeNull();
    }
  });

  it('finds the view only when the account still has it', () => {
    const views = [view(), view({ id: 9, name: 'Weekend', position: 2 })];
    expect(findView(views, 9)?.name).toBe('Weekend');
    expect(findView(views, 10)).toBeNull();
    expect(findView(views, null)).toBeNull();
  });
});

describe('keeping the list in hand current', () => {
  it('replaces a changed view in place and keeps position order', () => {
    const views = [view(), view({ id: 9, name: 'Weekend', position: 2 })];
    const next = withView(views, view({ name: 'RL watch', revision: 2 }));
    expect(next.map((item) => item.name)).toEqual(['RL watch', 'Weekend']);
    expect(views[0].name).toBe('RL radar');
  });

  it('adds a view it has not seen', () => {
    const next = withView([view()], view({ id: 9, name: 'Weekend', position: 2 }));
    expect(next.map((item) => item.id)).toEqual([7, 9]);
  });
});

describe('a name as it will be stored', () => {
  it('collapses whitespace like the API does', () => {
    expect(cleanViewName('  RL   radar \n')).toBe('RL radar');
    expect(cleanViewName('   ')).toBe('');
  });
});

describe('what to say when a change is refused', () => {
  it('reads the reason the API names', () => {
    expect(refusal(409, { detail: { code: 'name_taken' } }).message).toMatch(/that name/);
    expect(refusal(409, { detail: { code: 'limit_reached' } }).message).toMatch(/limit/);
    expect(refusal(422, { detail: { code: 'name_invalid' } }).message).toMatch(/60 characters/);
    expect(refusal(404, { detail: { code: 'not_found' } }).message).toMatch(/no longer exists/);
  });

  it('hands back the current row from a stale edit', () => {
    const latest = view({ name: 'RL watch', revision: 2 });
    const answer = refusal(409, { detail: { code: 'stale', current: latest } });
    expect(answer.current).toEqual(latest);
    expect(answer.message).toMatch(/changed somewhere else/);
  });

  it('does not trust a current row that is not shaped like a view', () => {
    const answer = refusal(409, { detail: { code: 'stale', current: { id: 'x', name: 7 } } });
    expect(answer.current).toBeNull();
  });

  it('still has a sentence for an answer with no code', () => {
    expect(refusal(401, { detail: 'sign in required' }).message).toMatch(/Sign in/);
    expect(refusal(422, { detail: [{ loc: ['body', 'name'] }] }).message).toMatch(/name/);
    expect(refusal(502, null).message).toMatch(/Try again/);
    expect(refusal(0, 'not json').message).toMatch(/Try again/);
  });
});
