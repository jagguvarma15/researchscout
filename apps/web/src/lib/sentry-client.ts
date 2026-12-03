// Browser error reporting: Sentry when PUBLIC_SENTRY_DSN was set at build time, nothing
// otherwise. Errors only - no tracing, no session replay - so the free tier's monthly
// event budget goes to tracebacks. Started once from the Base layout's bundled script,
// which every page shares.
//
// The SDK is not part of the page's startup. It is fetched when the browser goes idle, and
// until it arrives the two things it would have hooked - window errors and unhandled
// rejections - are kept in a short list here and handed over once it is listening, so an
// error thrown during the first second is still reported.

const dsn = import.meta.env.PUBLIC_SENTRY_DSN ?? '';

// Enough for a page that is failing; a page throwing in a loop does not get to grow this.
const MAX_EARLY_ERRORS = 10;
const IDLE_TIMEOUT_MS = 5000;

export function initErrorReporting(): void {
  if (!dsn) return;

  const early: unknown[] = [];
  const keep = (error: unknown) => {
    if (early.length < MAX_EARLY_ERRORS) early.push(error);
  };
  const onError = (event: ErrorEvent) => keep(event.error ?? event.message);
  const onRejection = (event: PromiseRejectionEvent) => keep(event.reason);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  const start = async () => {
    try {
      const { init, captureException } = await import('@sentry/browser');
      // Off before init: from here the SDK's own handlers see every error, and leaving
      // these on would report each one twice.
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      init({
        dsn,
        environment: import.meta.env.PROD ? 'production' : 'development',
        sendDefaultPii: false,
      });
      for (const error of early) captureException(error);
    } catch {
      // The chunk did not load (offline, blocked). Reporting is best-effort; the page
      // itself must not care.
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    }
  };

  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => void start(), { timeout: IDLE_TIMEOUT_MS });
  } else {
    setTimeout(() => void start(), 1000);
  }
}
