// What a line typed to Scout means, and sending it. Scout has two places to type - the
// search field in the header and the composer in the docked panel - and they must agree on
// every rule here: a plain line gets the quick answer, /ai asks the model, /deep runs the
// multi-step research, /web searches the web, and an unknown or unfinished command sends
// nothing.

import { ask, chat, runWebSearch } from './chat-state.svelte';
import type { KeywordCount } from './chat-types';
import { parseInput } from './commands';

export type ScoutAction =
  | { kind: 'ask'; label: string; question: string; mode: 'fast' | 'llm'; deep?: boolean }
  | { kind: 'web'; label: string; query: string };

/** The action a line asks for, or null when it asks for nothing yet. */
export function scoutAction(raw: string): ScoutAction | null {
  const parsed = parseInput(raw);
  if (parsed.kind === 'question') {
    return parsed.text
      ? { kind: 'ask', label: `Ask Scout: "${parsed.text}"`, question: parsed.text, mode: 'fast' }
      : null;
  }
  if (parsed.kind === 'web' && parsed.query) {
    return { kind: 'web', label: `Search the web for "${parsed.query}"`, query: parsed.query };
  }
  if (parsed.kind === 'ai' && parsed.question) {
    return {
      kind: 'ask',
      label: `Ask the AI: "${parsed.question}"`,
      question: parsed.question,
      mode: 'llm',
    };
  }
  if (parsed.kind === 'deep' && parsed.question) {
    return {
      kind: 'ask',
      label: `Deep research: "${parsed.question}"`,
      question: parsed.question,
      mode: 'llm',
      deep: true,
    };
  }
  return null;
}

/**
 * Remember a phrase that was actually searched for or asked.
 *
 * Fired on the way out, so the list reflects searches rather than keystrokes. Not awaited:
 * whatever comes next is already happening and a cache write must not be in front of it.
 */
export function rememberSearch(phrase: string): void {
  void fetch('/api/me/history', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: phrase }),
    keepalive: true,
  }).catch(() => undefined);
}

// The corpus keyword list, for the "Matching: ..." line a question shows while it waits.
// Whoever fetched it last leaves it here, so a composer that never fetched one still has it.
let dictionary: KeywordCount[] | null = null;

/** Fetch the keyword list afresh; the previous one stays if this read fails. */
export async function loadDictionary(): Promise<KeywordCount[] | null> {
  try {
    const response = await fetch('/api/keywords');
    if (response.ok) dictionary = (await response.json()).items ?? null;
  } catch {
    // Offline or the API is down: questions still send, without the matching line.
  }
  return dictionary;
}

/** Send an action to Scout. False when Scout is still answering the last one. */
export function runScoutAction(action: ScoutAction): boolean {
  if (chat.busy) return false;
  if (action.kind === 'ask') {
    rememberSearch(action.question);
    void ask(action.question, action.mode, dictionary, { deep: action.deep });
  } else {
    rememberSearch(action.query);
    void runWebSearch(action.query);
  }
  return true;
}
