// e2e/budget.ts: the CI per-test, per-assertion and navigation budgets scale with the worker count
// (SKILLY_SPEC.md §16 item 18).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ciBudget, navTimeout, ONE_WORKER_EXPECT_MS, ONE_WORKER_NAV_MS, ONE_WORKER_TEST_MS } from "./budget";

test("one worker keeps the one-worker budgets (GitHub Actions, a local CI=1 run)", () => {
  assert.deepEqual(ciBudget(1), { test: ONE_WORKER_TEST_MS, expect: ONE_WORKER_EXPECT_MS, nav: ONE_WORKER_NAV_MS });
  assert.deepEqual(ciBudget(1), { test: 90_000, expect: 15_000, nav: 45_000 });
});

test("the default four Jenkins workers double every budget", () => {
  assert.deepEqual(ciBudget(4), { test: 180_000, expect: 30_000, nav: 90_000 });
});

test("the scale is linear in the extra workers: a third more per worker", () => {
  assert.deepEqual(ciBudget(2), { test: 120_000, expect: 20_000, nav: 60_000 });
  assert.deepEqual(ciBudget(7), { test: 270_000, expect: 45_000, nav: 135_000 });
  assert.deepEqual(ciBudget(16), { test: 540_000, expect: 90_000, nav: 270_000 });
});

test("a navigation never outlives its test: the wait stays half the per-test budget", () => {
  for (let n = 1; n <= 16; n++) {
    const b = ciBudget(n);
    assert.ok(b.nav * 2 <= b.test, `${n} worker(s): nav ${b.nav} ms vs test ${b.test} ms`);
  }
});

test("a worker count outside 1–16 is refused, like E2E_WORKERS itself", () => {
  for (const n of [0, 17, 1.5, Number.NaN]) assert.throws(() => ciBudget(n), /whole number from 1 to 16/);
});

test("navTimeout reads the run's environment the way playwright.config.ts does", () => {
  assert.equal(navTimeout({}), ONE_WORKER_NAV_MS); // local: a warm server, one-worker wait
  assert.equal(navTimeout({ E2E_WORKERS: "4" }), ONE_WORKER_NAV_MS); // workers only count under CI
  assert.equal(navTimeout({ CI: "1" }), 45_000); // CI with no E2E_WORKERS: one worker
  assert.equal(navTimeout({ CI: "1", E2E_WORKERS: "4" }), 90_000);
  assert.throws(() => navTimeout({ CI: "1", E2E_WORKERS: "zero" }), /whole number from 1 to 16/);
});
