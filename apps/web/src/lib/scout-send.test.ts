import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chat } from './chat-state.svelte';
import { loadDictionary, rememberSearch, runScoutAction, scoutAction } from './scout-send';

// What a typed line means has to be the same in the search field and in the docked
// composer; this is the one place that meaning is written down.

describe('what a line asks for', () => {
  it('a plain line is the quick answer', () => {
    expect(scoutAction('  sparse attention  ')).toEqual({
      kind: 'ask',
      label: 'Ask Scout: "sparse attention"',
      question: 'sparse attention',
      mode: 'fast',
    });
  });

  it('/ai asks the model', () => {
    expect(scoutAction('/ai compare the two')).toMatchObject({
      kind: 'ask',
      question: 'compare the two',
      mode: 'llm',
    });
    expect(scoutAction('/ai compare the two')).not.toHaveProperty('deep');
  });

  it('/deep asks the model for the multi-step research', () => {
    expect(scoutAction('/DEEP survey the field')).toMatchObject({
      kind: 'ask',
      question: 'survey the field',
      mode: 'llm',
      deep: true,
    });
  });

  it('/web searches the web', () => {
    expect(scoutAction('/web linear attention')).toEqual({
      kind: 'web',
      label: 'Search the web for "linear attention"',
      query: 'linear attention',
    });
  });

  it.each(['', '   ', '/', '/ai', '/ai   ', '/deep', '/web', '/nonsense', '/nonsense with words'])(
    'nothing is sent for %j',
    (line) => {
      expect(scoutAction(line)).toBeNull();
    },
  );
});

describe('sending', () => {
  let calls: { url: string; body: Record<string, unknown> }[];

  beforeEach(() => {
    calls = [];
    chat.busy = false;
    chat.messages.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
        if (url === '/api/keywords') {
          return new Response(JSON.stringify({ items: [{ keyword: 'sparse attention', papers: 12 }] }));
        }
        // The chat stream: an empty body ends the answer at once.
        return new Response('', { status: 200 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    chat.busy = false;
    chat.asked = false;
    chat.messages.length = 0;
  });

  it('remembers the phrase and asks with the mode the line named', async () => {
    const action = scoutAction('/deep survey the field');
    expect(action).not.toBeNull();
    expect(runScoutAction(action!)).toBe(true);
    await vi.waitFor(() => expect(calls.some((call) => call.url === '/api/chat')).toBe(true));
    expect(calls.find((call) => call.url === '/api/me/history')?.body).toEqual({
      query: 'survey the field',
    });
    expect(calls.find((call) => call.url === '/api/chat')?.body).toMatchObject({
      question: 'survey the field',
      mode: 'llm',
      agentic: true,
    });
    expect(chat.messages[0]).toMatchObject({ role: 'user', text: '/deep survey the field' });
  });

  it('sends nothing while Scout is still answering', () => {
    chat.busy = true;
    expect(runScoutAction(scoutAction('another question')!)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a question names the corpus keywords it hit once the list has been fetched', async () => {
    await loadDictionary();
    runScoutAction(scoutAction('sparse attention methods')!);
    await vi.waitFor(() => expect(calls.some((call) => call.url === '/api/chat')).toBe(true));
    const answer = chat.messages.find((message) => message.role === 'assistant');
    expect(answer?.matched?.keywords).toEqual(['sparse attention']);
  });

  it('keeps the list it has when a later fetch fails', async () => {
    await loadDictionary();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await loadDictionary()).toEqual([{ keyword: 'sparse attention', papers: 12 }]);
  });

  it('a history write that fails is swallowed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(() => rememberSearch('anything')).not.toThrow();
    await Promise.resolve();
  });
});
