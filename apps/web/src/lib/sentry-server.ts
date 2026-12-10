// Server-side error reporting: Sentry when SENTRY_DSN is set, silence otherwise - the
// same self-gating contract as the backend's observe module.
//
// The SDK is imported the first time there is an error to report, not when the server
// starts. Loading it takes a quarter of a second on a fast machine, and on Vercel that was
// paid by the first request after every cold start, to be ready for an error that almost
// never comes. Nothing is lost by waiting: every report this site sends goes through
// captureError (the render wrapper in middleware.ts and the proxy's fetch guard), and the
// one that triggers the import is itself sent. captureError flushes because a serverless
// runtime can freeze right after the response, and an unflushed queue is a dropped report.

type Sdk = typeof import('@sentry/node');

let loading: Promise<Sdk | null> | null = null;

function sdk(dsn: string): Promise<Sdk | null> {
  loading ??= import('@sentry/node').then(
    (Sentry) => {
      Sentry.init({
        dsn,
        environment: process.env.VERCEL ? 'production' : 'development',
        release: process.env.VERCEL_GIT_COMMIT_SHA || undefined,
        tracesSampleRate: 0,
        sendDefaultPii: false,
      });
      return Sentry;
    },
    // A failed import is not retried on every error; reporting stays off for this process.
    () => null,
  );
  return loading;
}

export async function captureError(error: unknown): Promise<void> {
  // Read per call, so a test can set it and so nothing at module scope depends on it.
  const dsn = process.env.SENTRY_DSN ?? '';
  if (!dsn) return;
  try {
    const Sentry = await sdk(dsn);
    if (!Sentry) return;
    Sentry.captureException(error);
    await Sentry.flush(2000);
  } catch {
    // Losing a report must never break the response path.
  }
}
