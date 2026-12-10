import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The SDK is slow to load, so the module must not import it until there is an error to
// send. The mock counts how many times it was loaded.
const sdk = vi.hoisted(() => ({
  loads: 0,
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(async () => true),
}));

vi.mock('@sentry/node', () => {
  sdk.loads += 1;
  return { init: sdk.init, captureException: sdk.captureException, flush: sdk.flush };
});

async function fresh() {
  vi.resetModules();
  return import('./sentry-server');
}

describe('server error reporting', () => {
  const before = process.env.SENTRY_DSN;

  beforeEach(() => {
    sdk.loads = 0;
    sdk.init.mockClear();
    sdk.captureException.mockClear();
    sdk.flush.mockClear();
    sdk.flush.mockImplementation(async () => true);
  });

  afterEach(() => {
    if (before === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = before;
  });

  it('loads nothing when the module is imported', async () => {
    process.env.SENTRY_DSN = 'https://key@example.ingest.sentry.io/1';
    await fresh();
    expect(sdk.loads).toBe(0);
  });

  it('stays silent, and loads nothing, without an address to report to', async () => {
    delete process.env.SENTRY_DSN;
    const { captureError } = await fresh();
    await captureError(new Error('boom'));
    expect(sdk.loads).toBe(0);
    expect(sdk.captureException).not.toHaveBeenCalled();
  });

  it('sets the SDK up on the first error and sends that error', async () => {
    process.env.SENTRY_DSN = 'https://key@example.ingest.sentry.io/1';
    const { captureError } = await fresh();
    const error = new Error('boom');
    await captureError(error);
    expect(sdk.loads).toBe(1);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init.mock.calls[0][0]).toMatchObject({
      dsn: 'https://key@example.ingest.sentry.io/1',
      tracesSampleRate: 0,
      sendDefaultPii: false,
    });
    expect(sdk.captureException).toHaveBeenCalledWith(error);
    expect(sdk.flush).toHaveBeenCalledTimes(1);
  });

  it('sets the SDK up once, however many errors follow', async () => {
    process.env.SENTRY_DSN = 'https://key@example.ingest.sentry.io/1';
    const { captureError } = await fresh();
    await Promise.all([captureError(new Error('one')), captureError(new Error('two'))]);
    await captureError(new Error('three'));
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.captureException).toHaveBeenCalledTimes(3);
  });

  it('never throws into the response when sending fails', async () => {
    process.env.SENTRY_DSN = 'https://key@example.ingest.sentry.io/1';
    sdk.flush.mockImplementation(async () => {
      throw new Error('network');
    });
    const { captureError } = await fresh();
    await expect(captureError(new Error('boom'))).resolves.toBeUndefined();
  });
});
