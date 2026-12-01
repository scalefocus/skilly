// The Content-Disposition value each of the seven download routes sends (SKILLY_SPEC.md §78.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  proposalArtifactDisposition,
  bundleEntryDisposition,
  skillDownloadDisposition,
  statementDisposition,
  auditExportDisposition,
  systemLogExportDisposition,
  overviewExportDisposition,
} from "./downloadNames";

const GRAMMAR = /^attachment; filename="[A-Za-z0-9 ._+-]+"(; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]+)?$/;
/** The payload of the December 2026 report. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;
const AT = new Date("2026-12-01T23:59:59Z");

const fallbackOf = (v: string): string => /^attachment; filename="([^"]*)"/.exec(v)![1]!;
const accepted = (v: string): boolean => {
  try {
    new Headers({ "content-disposition": v });
    return true;
  } catch {
    return false;
  }
};

test("proposal bundle: <slug>-<version>-rev<n>.<sniffed ext>", () => {
  assert.equal(
    proposalArtifactDisposition({ slug: "pdf-tools", version: "1.2.0", revisionNo: 3, ext: "zip" }),
    'attachment; filename="pdf-tools-1.2.0-rev3.zip"',
  );
  assert.equal(
    proposalArtifactDisposition({ slug: "pdf-tools", version: "1.2.0-beta.1", revisionNo: 1, ext: "tar.gz" }),
    'attachment; filename="pdf-tools-1.2.0-beta.1-rev1.tar.gz"',
  );
  // No slug on the revision → `proposal`.
  for (const slug of [undefined, null, "", "  ", 7]) {
    assert.equal(proposalArtifactDisposition({ slug, version: "1.0.0", revisionNo: 1, ext: "bin" }), 'attachment; filename="proposal-1.0.0-rev1.bin"');
  }
});

test("proposal bundle: a stored hostile version cannot shape the header or the extension", () => {
  const v = proposalArtifactDisposition({ slug: "my-skill", version: REPORT_PAYLOAD, revisionNo: 1, ext: "zip" });
  assert.match(v, GRAMMAR);
  assert.equal(fallbackOf(v), "my-skill-1.0.0__ filename__UTF-8__x.html_ y__-rev1.zip");
  assert.equal(v.split('"').length, 3);
  assert.ok(v.endsWith(".zip"));
  assert.ok(accepted(v));
});

test("proposal bundle: a stored hostile slug is neutralised the same way", () => {
  const v = proposalArtifactDisposition({ slug: `x"; filename*=UTF-8''evil.html; y="`, version: "1.0.0", revisionNo: 2, ext: "zip" });
  assert.match(v, GRAMMAR);
  assert.equal(v.split('"').length, 3);
  assert.ok(fallbackOf(v).endsWith("-1.0.0-rev2.zip"));
  // A value the runtime would refuse outright (a 500 before) is served now.
  const crlf = proposalArtifactDisposition({ slug: "a\r\nX-Injected: 1", version: "1.0.0\n", revisionNo: 1, ext: "zip" });
  assert.match(crlf, GRAMMAR);
  assert.ok(accepted(crlf));
});

test("bundle entry: the last path segment, exact name preserved in filename*", () => {
  assert.equal(bundleEntryDisposition("scripts/run.dat"), 'attachment; filename="run.dat"');
  assert.equal(bundleEntryDisposition("logo.png"), 'attachment; filename="logo.png"');
  const cyr = bundleEntryDisposition("assets/отчет.png");
  assert.equal(cyr, "attachment; filename=\"_____.png\"; filename*=UTF-8''%D0%BE%D1%82%D1%87%D0%B5%D1%82.png");
  assert.ok(accepted(cyr));
  const quoted = bundleEntryDisposition('a/b"; filename*=UTF-8\'\'x.html');
  assert.match(quoted, GRAMMAR);
  assert.equal(quoted.split('"').length, 3);
  assert.equal(bundleEntryDisposition(""), 'attachment; filename="file"');
  assert.equal(bundleEntryDisposition("dir/"), 'attachment; filename="file"');
});

test("skill download: <slug>-<semver>.<resolved ext>", () => {
  assert.equal(skillDownloadDisposition("pdf-tools-1.2.0", "skill"), 'attachment; filename="pdf-tools-1.2.0.skill"');
  assert.equal(skillDownloadDisposition("pdf-tools-1.2.0", "tar.gz"), 'attachment; filename="pdf-tools-1.2.0.tar.gz"');
  assert.equal(skillDownloadDisposition("pdf-tools-1.2.0+b.7", "zip"), 'attachment; filename="pdf-tools-1.2.0+b.7.zip"');
  assert.match(skillDownloadDisposition(`pdf-${REPORT_PAYLOAD}`, "zip"), GRAMMAR);
});

test("signed statement: the names of §73.8", () => {
  assert.equal(statementDisposition("pdf-tools", "1.2.0"), 'attachment; filename="pdf-tools-1.2.0.intoto.json"');
  assert.equal(statementDisposition("pdf-tools", "1.2.0", null), 'attachment; filename="pdf-tools-1.2.0.intoto.json"');
  assert.equal(statementDisposition("pdf-tools", "1.2.0", "0a1b2c3d"), 'attachment; filename="pdf-tools-1.2.0.variant-0a1b2c3d.intoto.json"');
});

test("CSV exports: the dated names, as before", () => {
  assert.equal(auditExportDisposition(AT), 'attachment; filename="skilly-audit-log_2026-12-01.csv"');
  assert.equal(systemLogExportDisposition(AT), 'attachment; filename="skilly-system-log_2026-12-01.csv"');
  // The in-app CSV download reads the quoted name with this exact expression (components/ui.tsx).
  assert.equal(/filename="([^"]+)"/.exec(auditExportDisposition(AT))?.[1], "skilly-audit-log_2026-12-01.csv");
});

test("user overview export: the id and the UTC date (§76.9)", () => {
  const id = "3f2c1a9e-0b7d-4c55-9e21-6a4f0d8b7c12";
  assert.equal(overviewExportDisposition(id, AT), `attachment; filename="skilly-user-overview-${id}-2026-12-01.json"`);
});
