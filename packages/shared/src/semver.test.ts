import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isValidSemver,
  channelOf,
  compareSemver,
  resolveLatest,
  resolvePredecessor,
  assertStrictlyIncreasing,
  normalizeVersion,
  isNormalVersion,
  InvalidVersionError,
  INVALID_VERSION_CODE,
  INVALID_VERSION_MESSAGE,
  VERSION_MAX_LEN,
  VERSION_TOO_LONG_MESSAGE,
} from "./semver.js";

test("validates semver", () => {
  assert.ok(isValidSemver("1.2.3"));
  assert.ok(isValidSemver("1.2.3-beta.1"));
  assert.ok(!isValidSemver("1.2"));
  assert.ok(!isValidSemver("v1.2.3"));
});

test("channel derives from prerelease", () => {
  assert.equal(channelOf("1.0.0"), "stable");
  assert.equal(channelOf("1.0.0-beta.2"), "beta");
});

test("prerelease precedes its release", () => {
  assert.equal(compareSemver("1.0.0-beta.1", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
  assert.equal(compareSemver("1.2.0", "1.1.9"), 1);
});

test("latest = highest stable active", () => {
  assert.equal(resolveLatest(["1.0.0", "1.1.0-beta.1", "0.9.0"]), "1.0.0");
  assert.equal(resolveLatest(["1.0.0-beta.1"]), null);
});

// The baseline for a published version's file-change view (§10): the version immediately below
// it — channel- and status-blind, so a beta or a yanked version still counts as the predecessor.
test("predecessor = the version immediately below, any channel", () => {
  const all = ["1.0.0", "1.0.1", "1.1.0-beta.1", "1.1.0", "0.9.0"];
  assert.equal(resolvePredecessor("1.1.0", all), "1.1.0-beta.1", "a prerelease counts as the predecessor");
  assert.equal(resolvePredecessor("1.1.0-beta.1", all), "1.0.1");
  assert.equal(resolvePredecessor("1.0.1", all), "1.0.0");
  assert.equal(resolvePredecessor("1.0.0", all), "0.9.0");
});

test("the lowest version has no predecessor (a skill's first version)", () => {
  assert.equal(resolvePredecessor("0.9.0", ["1.0.0", "0.9.0"]), null);
  assert.equal(resolvePredecessor("1.0.0", ["1.0.0"]), null, "itself never counts");
  assert.equal(resolvePredecessor("1.0.0", []), null);
});

test("predecessor ignores unparseable entries and an invalid target", () => {
  assert.equal(resolvePredecessor("2.0.0", ["1.0.0", "not-a-version", "v1.5.0"]), "1.0.0");
  assert.equal(resolvePredecessor("bogus", ["1.0.0"]), null);
});

test("strictly increasing enforced", () => {
  assert.throws(() => assertStrictlyIncreasing("1.0.0", ["1.0.0"]));
  assert.throws(() => assertStrictlyIncreasing("1.0.0", ["1.1.0"]));
  assert.doesNotThrow(() => assertStrictlyIncreasing("1.2.0", ["1.1.0", "1.0.0"]));
});

// ── Versions on write (§78.3) ─────────────────────────────────────────────────────────────────

/** The payload of the December 2026 report: ends the quoted filename and adds its own parameter. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;

test("normalizeVersion accepts stable, prerelease and build forms unchanged", () => {
  for (const v of ["1.2.3", "0.0.0", "10.20.30", "1.2.3-beta.1", "1.2.3+build.5", "1.2.3-rc.1+exp.sha.5114f85"]) {
    assert.deepEqual(normalizeVersion(v), { ok: true, version: v }, v);
    assert.ok(isNormalVersion(v), v);
  }
});

test("normalizeVersion trims surrounding whitespace; the untrimmed value is not in normal form", () => {
  assert.deepEqual(normalizeVersion("  1.2.3\n"), { ok: true, version: "1.2.3" });
  assert.deepEqual(normalizeVersion("\t1.2.3-beta.1 "), { ok: true, version: "1.2.3-beta.1" });
  for (const padded of ["  1.2.3\n", "1.2.3 ", " 1.2.3", "1.2.3\r\n"]) assert.ok(!isNormalVersion(padded), JSON.stringify(padded));
});

test("normalizeVersion refuses everything that is not semver — never throws", () => {
  const bad: unknown[] = [
    "v1.2.3", "1.2", "1", "", "   ", "latest", "1.2.3.4", "01.2.3",
    REPORT_PAYLOAD, '1.0.0"', "1.0.0;x", "1.0\n.0", "1.0.0\r\nSet-Cookie: a=b", "1.0.0-é", "1.0.0-β", "1.0.0 beta",
    123, 1.2, true, { semver: "1.0.0" }, ["1.0.0"], null, undefined,
  ];
  for (const v of bad) {
    assert.deepEqual(normalizeVersion(v), { ok: false, error: INVALID_VERSION_MESSAGE }, JSON.stringify(v));
    assert.ok(!isNormalVersion(v), JSON.stringify(v));
  }
});

test("normalizeVersion limits a version to 64 characters", () => {
  const v64 = `1.0.0-${"a".repeat(58)}`;
  assert.equal(v64.length, VERSION_MAX_LEN);
  assert.deepEqual(normalizeVersion(v64), { ok: true, version: v64 });
  assert.deepEqual(normalizeVersion(`${v64}a`), { ok: false, error: VERSION_TOO_LONG_MESSAGE });
  assert.equal(VERSION_TOO_LONG_MESSAGE, "the version must be at most 64 characters");
  // The limit applies to the trimmed value, and an over-long non-version gets the same message.
  assert.deepEqual(normalizeVersion(`  ${v64}  `), { ok: true, version: v64 });
  assert.deepEqual(normalizeVersion("x".repeat(10_000)), { ok: false, error: VERSION_TOO_LONG_MESSAGE });
});

test("InvalidVersionError carries the 422 contract of a refused version", () => {
  const e = new InvalidVersionError();
  assert.ok(e instanceof Error);
  assert.equal(e.status, 422);
  assert.equal(e.code, INVALID_VERSION_CODE);
  assert.equal(e.code, "invalid_version");
  assert.equal(e.message, INVALID_VERSION_MESSAGE);
});
