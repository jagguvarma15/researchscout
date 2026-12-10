<script lang="ts">
  // "Newest paper N hours old" in the footer - the freshness fact the deployment outage
  // taught us to want on the page rather than only in a log. Best-effort, but never mute:
  // a failure renders a muted "unavailable" line, because an absent fact and an
  // unreachable API should not look identical.
  //
  // The same request also says which API answered. Beside the web build's own stamp that
  // makes the version line, and when the API is older than this build needs - the minutes
  // after a release when the site has deployed and the backend has not - the line under
  // it says so, instead of leaving new features to fail one by one.
  import { apiTooOld, skewMessage, versionStamp } from '../lib/release-skew';

  let {
    web = '',
    webSha = null,
    needsApi = '',
    ask = true,
  }: {
    /* This build's version, and its commit where the host stamps one. */
    web?: string;
    webSha?: string | null;
    /* The oldest API this build works against. */
    needsApi?: string;
    /* False where the answer is known to be a refusal: a visitor the members' gate has not
       let in yet is told 401, and "the status endpoint is unreachable" would be untrue. */
    ask?: boolean;
  } = $props();

  let line = $state('');
  let failed = $state(false);
  let api = $state('');
  let apiStamp = $state('');

  function describe(newest: string): string {
    const hours = (Date.now() - new Date(newest).getTime()) / 3_600_000;
    if (!Number.isFinite(hours) || hours < 0) return '';
    if (hours < 1) return 'Newest paper: under an hour old';
    if (hours < 48) {
      const whole = Math.floor(hours);
      return `Newest paper: ${whole} hour${whole === 1 ? '' : 's'} old`;
    }
    const days = Math.floor(hours / 24);
    return `Newest paper: ${days} day${days === 1 ? '' : 's'} old`;
  }

  $effect(() => {
    if (!ask) return;
    let cancelled = false;
    fetch('/api/system/status')
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then((status) => {
        // Arrival time is the pipeline truth; published_at is submission time, a day or
        // more behind the announcement. Older API images only report the latter.
        const newest = status?.newest_paper_created_at ?? status?.newest_paper_at;
        if (cancelled) return;
        if (newest) line = describe(newest);
        if (typeof status?.version === 'string') {
          api = status.version;
          apiStamp = versionStamp(status.version, status.build_sha);
        }
      })
      .catch(() => {
        if (!cancelled) failed = true;
      });
    return () => {
      cancelled = true;
    };
  });
</script>

{#if line}
  <p class="freshness" role="status">{line}</p>
{:else if failed}
  <p class="freshness" role="status">Freshness unknown - the status endpoint is unreachable.</p>
{/if}
{#if web}
  <p class="versions">
    Web {versionStamp(web, webSha)}
    {#if apiStamp}&middot; API {apiStamp}{/if}
    &middot; <a href="/changelog">What's new</a>
  </p>
{/if}
{#if needsApi && apiTooOld(api, needsApi)}
  <p class="skew" role="status">{skewMessage(api, needsApi)}</p>
{/if}

<style>
  .freshness,
  .versions {
    margin: 0.4rem 0 0;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .versions {
    font-variant-numeric: tabular-nums;
  }
  .skew {
    max-width: 34rem;
    margin: 0.6rem 0 0;
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius-sm);
    background: var(--danger-soft);
    color: var(--danger-ink);
    font-size: 0.8125rem;
  }
</style>
