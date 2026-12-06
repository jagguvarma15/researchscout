// The first-run card's behaviour: choose fields, add topics, try a layout, save.
//
// Plain markup (SetupCard.astro) and one set of document listeners here, the same shape as
// the save and library controllers. What is chosen lives in the markup - a pressed field
// button, a topic chip - so there is no second copy of the state to fall out of step.
//
// Saving writes the reader's interests through the same route the profile editor uses and
// then opens For you, which is where interests show their effect. "Not now" only records
// that this browser was asked: nothing about the account changes.

import { activePreset, presetChanges, PRESETS } from './presets';
import { PREFS_EVENT, readPrefs, updatePrefs, withViewTransition } from './prefs';
import {
  checkTopic,
  MAX_INTERESTS,
  selectionSummary,
  SETUP_COOKIE,
  SETUP_COOKIE_MAX_AGE,
  SETUP_DONE,
} from './setup';

const CARD = '[data-setup]';

let started = false;
let saving = false;

/** Where a finished set-up goes. A seam for the tests, which cannot navigate. */
export const leave = {
  to(url: string): void {
    window.location.assign(url);
  },
};

function card(): HTMLElement | null {
  return document.querySelector<HTMLElement>(CARD);
}

function fields(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-setup-field][aria-pressed="true"]')]
    .map((button) => button.dataset.setupField ?? '')
    .filter(Boolean);
}

function topics(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-setup-topics] [data-topic]')]
    .map((chip) => chip.dataset.topic ?? '')
    .filter(Boolean);
}

function say(root: HTMLElement, message: string): void {
  const target = root.querySelector<HTMLElement>('[data-setup-error]');
  if (target) target.textContent = message;
}

/** Bring the tally and the save button in line with what is chosen. */
function refresh(root: HTMLElement): void {
  const fieldCount = fields(root).length;
  const topicCount = topics(root).length;
  const tally = root.querySelector<HTMLElement>('[data-setup-count]');
  if (tally) tally.textContent = selectionSummary(fieldCount, topicCount);
  const save = root.querySelector<HTMLButtonElement>('[data-setup-save]');
  if (save) save.disabled = saving || fieldCount + topicCount === 0;
}

/** Mark the layout the current preferences amount to; none when they match no preset. */
function paintPresets(): void {
  const root = card();
  if (!root) return;
  const active = activePreset(readPrefs())?.id ?? null;
  for (const button of root.querySelectorAll<HTMLElement>('[data-setup-preset]')) {
    button.setAttribute('aria-pressed', String(button.dataset.setupPreset === active));
  }
}

function remember(): void {
  document.cookie = `${SETUP_COOKIE}=${SETUP_DONE}; Path=/; Max-Age=${SETUP_COOKIE_MAX_AGE}; SameSite=Lax`;
}

function toggleField(root: HTMLElement, button: HTMLElement): void {
  const on = button.getAttribute('aria-pressed') === 'true';
  if (!on && fields(root).length + topics(root).length >= MAX_INTERESTS) {
    say(root, `That is the limit of ${MAX_INTERESTS}. Remove one first.`);
    return;
  }
  button.setAttribute('aria-pressed', String(!on));
  say(root, '');
  refresh(root);
}

function addTopic(root: HTMLElement, form: HTMLFormElement): void {
  const input = form.querySelector<HTMLInputElement>('input');
  const list = root.querySelector<HTMLElement>('[data-setup-topics]');
  const template = root.querySelector<HTMLTemplateElement>('template[data-setup-chip]');
  if (!input || !list || !template) return;
  const check = checkTopic(input.value, [...fields(root), ...topics(root)]);
  if (!check.ok) {
    say(root, check.reason);
    return;
  }
  const chip = template.content.firstElementChild?.cloneNode(true);
  if (!(chip instanceof HTMLElement)) return;
  chip.dataset.topic = check.topic;
  const text = chip.querySelector('[data-setup-topic-text]');
  if (text) text.textContent = check.topic;
  chip.querySelector('[data-setup-remove]')?.setAttribute('aria-label', `Remove ${check.topic}`);
  list.append(chip);
  input.value = '';
  say(root, '');
  refresh(root);
}

function removeTopic(root: HTMLElement, button: HTMLElement): void {
  button.closest('[data-topic]')?.remove();
  // The button that held the focus went with its chip: the field it came from is next.
  root.querySelector<HTMLInputElement>('[data-setup-add] input')?.focus();
  say(root, '');
  refresh(root);
}

function applyPreset(id: string | undefined): void {
  const preset = PRESETS.find((candidate) => candidate.id === id);
  if (!preset) return;
  // Applied at once, as in the settings drawer: the page behind the card is the preview.
  withViewTransition(() => {
    updatePrefs(presetChanges(preset));
  });
}

async function save(root: HTMLElement): Promise<void> {
  const interests = [...fields(root), ...topics(root)];
  if (saving || interests.length === 0) return;
  saving = true;
  refresh(root);
  say(root, '');
  try {
    const response = await fetch('/api/me/interests', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ interests }),
    });
    if (!response.ok) throw new Error(String(response.status));
    remember();
    // A full load on purpose: For you is ranked against what was just saved, and a
    // prefetched copy from before the save would show the old, empty answer.
    leave.to('/for-you');
  } catch {
    saving = false;
    say(root, 'Saving failed - try again.');
    refresh(root);
  }
}

function skip(root: HTMLElement): void {
  remember();
  root.remove();
  // A link that asked for the card by name should not bring it back on reload.
  const url = new URL(window.location.href);
  if (url.searchParams.has('setup')) {
    url.searchParams.delete('setup');
    history.replaceState(history.state, '', url);
  }
  document.getElementById('main')?.focus();
}

function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  const root = target?.closest<HTMLElement>(CARD);
  if (!target || !root) return;
  const field = target.closest<HTMLElement>('[data-setup-field]');
  if (field) return toggleField(root, field);
  const remove = target.closest<HTMLElement>('[data-setup-remove]');
  if (remove) return removeTopic(root, remove);
  const preset = target.closest<HTMLElement>('[data-setup-preset]');
  if (preset) return applyPreset(preset.dataset.setupPreset);
  if (target.closest('[data-setup-save]')) return void save(root);
  if (target.closest('[data-setup-skip]')) return skip(root);
}

function onSubmit(event: SubmitEvent): void {
  const form = event.target instanceof HTMLFormElement ? event.target : null;
  const root = form?.closest<HTMLElement>(CARD);
  if (!form || !root || !form.matches('[data-setup-add]')) return;
  event.preventDefault();
  addTopic(root, form);
}

function onPageLoad(): void {
  saving = false;
  const root = card();
  if (!root) return;
  refresh(root);
  paintPresets();
}

/** Start the listeners. Safe to call more than once; only the first call does anything. */
export function initSetupController(): void {
  if (started) return;
  started = true;
  document.addEventListener('click', onClick);
  // Capture, so the form is claimed before the client router's own submit listener sees
  // an unprevented GET form and navigates to it.
  document.addEventListener('submit', onSubmit, { capture: true });
  document.addEventListener(PREFS_EVENT, paintPresets);
  document.addEventListener('astro:page-load', onPageLoad);
  // The page-load that brought this module in may already have fired.
  onPageLoad();
}

/** Forget in-flight state. For tests, which share one document. */
export function resetSetupController(): void {
  saving = false;
}
