// Unit tests for the throttle on refused-client events (SKILLY_SPEC.md §77.6). The request that
// causes one is unauthenticated, so the throttle is what stops a caller filling the System log:
// one event per client ID, reason and hour, and 60 an hour in total per web instance.
// Pure — the clock is passed in. Run via `pnpm --filter @skilly/web test:unit`.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CLIENT_EVENTS_PER_HOUR, __resetClientEventsForTests, claimClientEvent, cutClientId } from "./mcpClientEvents";

const HOUR = 3_600_000;
const T0 = 1_800_000_000_000;

beforeEach(() => __resetClientEventsForTests());

test("one event per client ID and reason within an hour", () => {
  const key = "mcp_client_not_approved|unknown_url|https://tool.example/client.json";
  assert.equal(claimClientEvent(key, T0), true);
  assert.equal(claimClientEvent(key, T0 + 1), false);
  assert.equal(claimClientEvent(key, T0 + HOUR - 1), false);
  // A new hour: the same refusal is worth saying again.
  assert.equal(claimClientEvent(key, T0 + HOUR), true);
  assert.equal(claimClientEvent(key, T0 + HOUR + 5), false);
});

test("a different reason, code or client is its own event", () => {
  assert.equal(claimClientEvent("mcp_client_not_approved|unknown_url|https://a.example/c.json", T0), true);
  assert.equal(claimClientEvent("mcp_client_not_approved|unreviewed|https://a.example/c.json", T0), true);
  assert.equal(claimClientEvent("mcp_client_redirect_mismatch|redirect|https://a.example/c.json", T0), true);
  assert.equal(claimClientEvent("mcp_client_not_approved|unknown_url|https://b.example/c.json", T0), true);
});

test("at most 60 events an hour in total, however many client IDs a caller invents", () => {
  let recorded = 0;
  for (let i = 0; i < 500; i++) {
    if (claimClientEvent(`mcp_client_not_approved|unknown_url|https://flood.example/${i}`, T0 + i)) recorded++;
  }
  assert.equal(recorded, CLIENT_EVENTS_PER_HOUR);
  assert.equal(CLIENT_EVENTS_PER_HOUR, 60);
  // The budget returns with the next window, and the flood's keys no longer count against it.
  assert.equal(claimClientEvent("mcp_client_not_approved|unknown_url|https://flood.example/499", T0 + HOUR + 1), true);
});

test("a refusal dropped by the total cap is not remembered as said", () => {
  for (let i = 0; i < CLIENT_EVENTS_PER_HOUR; i++) claimClientEvent(`k${i}`, T0);
  assert.equal(claimClientEvent("late", T0 + 10), false, "the hour's budget is spent");
  // It was never recorded, so it is recorded as soon as there is budget again.
  assert.equal(claimClientEvent("late", T0 + HOUR), true);
});

test("the client ID in a message is cut to 200 characters", () => {
  assert.equal(cutClientId("x".repeat(500)).length, 200);
  assert.equal(cutClientId("mcp_short"), "mcp_short");
});
