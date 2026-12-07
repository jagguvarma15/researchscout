// A stored Scout conversation for the smokes to open on, shaped exactly as
// lib/chat-state.svelte.ts persists it: one quick answer with cards and one formatted model
// answer, so both render paths are on screen. Seed it into localStorage under
// 'rs-scout-chat' before the page loads.

import { createHash } from 'node:crypto';

// The transcript is scoped to its account (lib/owner.ts); the built site runs in local
// no-auth mode, so the seed must carry the local user's tag or the restore discards it and
// every chat screenshot quietly shows an empty thread.
export const OWNER = createHash('sha256').update('local', 'utf8').digest('base64url').slice(0, 12);

// A conversation shaped exactly like lib/chat-state.svelte.ts persists it: one fast answer
// with cards and one formatted LLM answer, so both render paths appear in the screenshots.
export const CONVERSATION = {
  v: 2,
  owner: OWNER,
  savedAt: Date.now(),
  messages: [
    { role: 'user', text: 'attention mechanisms', phase: 'done' },
    {
      role: 'assistant',
      text: '',
      phase: 'done',
      mode: 'fast',
      results: [
        {
          id: 'arxiv:2401.00001',
          title: 'Causal Discovery with Inverted Self-attention for Time Series',
          published_at: '2026-07-01T00:00:00Z',
          venue: null,
          matches: ['attention'],
          keywords: [
            'causal discovery',
            'multivariate time series',
            'self attention',
            'inverted attention',
            'causal relationships',
            'time series models',
          ],
          excerpt:
            'Attention mechanisms enable models to focus on relevant data segments and are widely used in fields like NLP and computer vision.',
          relevance: 0.7,
        },
        {
          id: 'arxiv:2401.00002',
          title: 'Efficient Long-context Attention at Scale',
          published_at: '2026-06-15T00:00:00Z',
          venue: 'NeurIPS',
          matches: ['attention', 'efficiency'],
          keywords: ['long context', 'linear attention'],
          excerpt: null,
          relevance: 0.55,
        },
      ],
      cited: ['arxiv:2401.00001', 'arxiv:2401.00002'],
      used: [
        { id: 'arxiv:2401.00001', title: 'Causal Discovery with Inverted Self-attention', score: 1 },
        { id: 'arxiv:2401.00002', title: 'Efficient Long-context Attention at Scale', score: 0.9 },
      ],
    },
    { role: 'user', text: '/deep summarize the main approaches', phase: 'done' },
    {
      role: 'assistant',
      phase: 'done',
      mode: 'llm',
      text: 'Two families dominate recent work [arxiv:2401.00001]:\n\n## Approaches\n- **Sparse attention** keeps a fixed budget per token\n- **Linear attention** replaces softmax with a kernel, like `phi(q) phi(k)`\n\n1. Pick the family by sequence length\n2. Measure against a dense baseline\n\nBoth trade recall for throughput.',
      cited: ['arxiv:2401.00001'],
      used: [
        { id: 'arxiv:2401.00001', title: 'Causal Discovery with Inverted Self-attention', score: 1 },
      ],
      // The observability additions, so the chat shot proves the plan chips, the
      // hallucination notice, and the provenance caption all render.
      at: Date.now() - 60_000,
      agentic: true,
      plan: ['sparse attention methods', 'linear attention kernels'],
      hallucinated: ['arxiv:9999.99999'],
      model: 'nvidia/nemotron-3-super-120b-a12b:free',
      promptTokens: 1450,
      completionTokens: 220,
      elapsedMs: 8200,
      retrieved: 8,
    },
  ],
};
