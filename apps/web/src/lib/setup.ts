// The first-run card's rules, apart from the page that draws it: the cookie that records a
// browser as past first run, the fields offered as a starting point, and what makes a
// topic acceptable. Pure, so the tests can pin them; lib/setup-controller.ts is the part
// that touches the page.

// "Set up, or chose not to." Device-level and holding nothing about the reader: it only
// stops the feed from asking the API for their interests on every render.
export const SETUP_COOKIE = 'rs-setup';
export const SETUP_DONE = 'done';
export const SETUP_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

// The same limits the profile's interests editor and the API enforce.
export const MAX_INTERESTS = 20;
export const MAX_INTEREST_LENGTH = 40;

// A place to start, phrased the way a reader would type them: an interest is free text
// that recent papers are ranked against, so a field here is nothing more than a topic the
// reader did not have to type.
export const STARTER_FIELDS: readonly string[] = [
  'Machine learning',
  'Natural language processing',
  'Computer vision',
  'Reinforcement learning',
  'Robotics',
  'Information retrieval',
  'Statistics',
  'Optimization',
  'Signal processing',
  'Security and privacy',
  'Distributed systems',
  'Theory of computation',
];

export type TopicCheck = { ok: true; topic: string } | { ok: false; reason: string };

/** Whether a typed topic can join what is already chosen, and how to say why not. */
export function checkTopic(draft: string, chosen: readonly string[]): TopicCheck {
  const topic = draft.trim().replace(/\s+/g, ' ');
  if (!topic) return { ok: false, reason: '' };
  if (topic.length > MAX_INTEREST_LENGTH) {
    return { ok: false, reason: `Keep a topic under ${MAX_INTEREST_LENGTH} characters.` };
  }
  const key = topic.toLowerCase();
  if (chosen.some((item) => item.toLowerCase() === key)) {
    return { ok: false, reason: 'Already chosen.' };
  }
  if (chosen.length >= MAX_INTERESTS) {
    return { ok: false, reason: `That is the limit of ${MAX_INTERESTS}. Remove one first.` };
  }
  return { ok: true, topic };
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The tally beside the save button: "2 fields, 1 topic", or nothing chosen yet. */
export function selectionSummary(fields: number, topics: number): string {
  if (fields === 0 && topics === 0) return 'Nothing chosen yet';
  const parts: string[] = [];
  if (fields > 0) parts.push(counted(fields, 'field'));
  if (topics > 0) parts.push(counted(topics, 'topic'));
  return parts.join(', ');
}
