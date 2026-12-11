// Per-test, per-assertion and navigation budgets for a CI e2e run (SKILLY_SPEC.md §16 item 18).
//
// The Jenkins run drives E2E_WORKERS Playwright workers against ONE `next dev`, whose single Node
// process renders every page and answers every API call. A journey's wall-clock therefore grows
// with the number of workers driving the server at the same time: on the Jenkins agent the longest
// one-worker test ran ~55 s, while on four workers the group journeys (content-risk, icon,
// already-installed) ran 80–90 s and timed out at the one-worker budget of 90 s. The budgets below
// are sized for one worker and scaled by `1 + (workers − 1) / 3`: ×1 on one worker (GitHub
// Actions, a local CI=1 run), ×2 on the default four, ×3 on seven. A test that needs more than
// that is a slow test, not a budget problem.
//
// A single page load grows the same way. On four workers a skill page's discussion fetch missed a
// fixed 45 s wait (`gotoLoaded`), and the achievements spec's own 20 s cap on `page.goto` failed
// twice in one run, while a long journey kept the server busy. So the navigation wait
// (helpers/ready.ts NAV_TIMEOUT) scales too.

/** The per-test timeout on one worker. */
export const ONE_WORKER_TEST_MS = 90_000;
/** The per-assertion (`expect`) timeout on one worker. */
export const ONE_WORKER_EXPECT_MS = 15_000;
/** The navigation wait on one worker: a page load until the shell is interactive and its data in. */
export const ONE_WORKER_NAV_MS = 45_000;

/** The per-test, per-assertion and navigation timeouts for a CI run with `workers` Playwright workers (1–16). */
export function ciBudget(workers: number): { test: number; expect: number; nav: number } {
  if (!Number.isInteger(workers) || workers < 1 || workers > 16) {
    throw new Error(`workers must be a whole number from 1 to 16 (got ${workers})`);
  }
  const factor = 1 + (workers - 1) / 3;
  return {
    test: Math.round(ONE_WORKER_TEST_MS * factor),
    expect: Math.round(ONE_WORKER_EXPECT_MS * factor),
    nav: Math.round(ONE_WORKER_NAV_MS * factor),
  };
}

/**
 * The navigation wait for this process: under CI=1 the scaled budget for E2E_WORKERS (default 1),
 * the way playwright.config.ts scales the others, else the one-worker wait (a local, warm server).
 * Playwright workers inherit the runner's environment, so a spec sees the same value as the config.
 */
export function navTimeout(env: NodeJS.ProcessEnv = process.env): number {
  return env.CI ? ciBudget(Number(env.E2E_WORKERS ?? 1)).nav : ONE_WORKER_NAV_MS;
}
