import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBundle, parseFrontmatter, isSafeRelativePath, type BundleEntry } from "./validate.js";

const enc = (s: string) => new TextEncoder().encode(s);
const skillMd = (name: string, desc = "d") => enc(`---\nname: ${name}\ndescription: ${desc}\n---\n# x\n`);

test("parses frontmatter name/description", () => {
  const fm = parseFrontmatter("---\nname: pdf-tools\ndescription: \"work with pdfs\"\n---\nbody");
  assert.equal(fm.name, "pdf-tools");
  assert.equal(fm.description, "work with pdfs");
});

test("parseFrontmatter resists ReDoS on adversarial lines (js/polynomial-redos)", () => {
  const evilLine = "-:" + " ".repeat(200_000);
  const md = `---\n${evilLine}\nname: ok\n---\nbody`;
  const start = Date.now();
  const fm = parseFrontmatter(md);
  assert.ok(Date.now() - start < 1000, "parseFrontmatter must run in linear time on adversarial input");
  assert.equal(fm.name, "ok");
});

// ── Reading the frontmatter (SKILLY_SPEC.md §6) ─────────────────────────────────────────────────
// The issue-280 cases adapt the inputs and tests from the report by @amirthn6533.

const BOM = String.fromCharCode(0xfeff);
const fmOf = (...lines: string[]) => parseFrontmatter(["---", ...lines, "---", "# Body"].join("\n"));
const validates = (md: string, opts: { acceptEarlierReader?: boolean } = {}) =>
  validateBundle([{ path: "SKILL.md", bytes: enc(md) }], { skillSlug: "pdf-tools", ...opts });

test("issue 280: a >- block description reads whole, and its indented 'Note:' line is not a key", () => {
  const md = ["---", "name: pdf-tools", "description: >-", "  Extract tables and text.", "  Note: preserves column layout.", "---", ""].join("\n");
  const fm = parseFrontmatter(md);
  assert.equal(fm.description, "Extract tables and text. Note: preserves column layout.");
  assert.equal(fm.Note, undefined);
  assert.deepEqual(validates(md), { ok: true, errors: [] });
});

test("issue 280: an empty block scalar is a missing description", () => {
  const md = "---\nname: pdf-tools\ndescription: >-\n\nversion: 1.0.0\n---\n";
  const fm = parseFrontmatter(md);
  assert.equal(fm.description, "");
  assert.equal(fm.version, "1.0.0");
  assert.deepEqual(validates(md).errors, ["SKILL.md frontmatter missing required 'description'"]);
});

test("issue 280: nested metadata keys neither overwrite nor stand in for top-level fields", () => {
  const md = ["---", "name: pdf-tools", "description: Work with PDFs", "version: 2.0.0", "metadata:", "  name: Internal PDF Helper", "  version: 0.1.0", "---", ""].join("\n");
  assert.deepEqual(parseFrontmatter(md), { name: "pdf-tools", description: "Work with PDFs", version: "2.0.0", metadata: "" });
  assert.deepEqual(validates(md), { ok: true, errors: [] });
  // Order does not matter.
  assert.equal(fmOf("metadata:", "  name: Internal PDF Helper", "name: pdf-tools").name, "pdf-tools");
  // A nested name is no name, and it never rescues a top-level name that differs from the slug.
  assert.deepEqual(validates("---\ndescription: d\nmetadata:\n  name: pdf-tools\n---\n").errors, ["SKILL.md frontmatter missing required 'name'"]);
  assert.deepEqual(validates("---\nname: other\ndescription: d\nmetadata:\n  name: pdf-tools\n---\n").errors, [
    "SKILL.md name 'other' must match the skill slug 'pdf-tools'",
  ]);
});

test("issue 280: a leading byte-order mark is ignored", () => {
  assert.deepEqual(parseFrontmatter(BOM + "---\nname: pdf-tools\ndescription: Work with PDFs\n---\n"), { name: "pdf-tools", description: "Work with PDFs" });
});

test("block: an exact --- opener, closed by the first later line beginning with ---; CRLF; the body is never read", () => {
  assert.deepEqual(parseFrontmatter("---\r\nname: a\r\ndescription: b\r\n---\r\nbody"), { name: "a", description: "b" });
  assert.deepEqual(parseFrontmatter("--- \nname: a\n---\n"), {}, "the opener is exactly ---");
  assert.deepEqual(parseFrontmatter("\n---\nname: a\n---\n"), {});
  assert.deepEqual(parseFrontmatter("# Title\n---\nname: a\n---\n"), {});
  assert.deepEqual(parseFrontmatter("---\nname: a\n--- \nname: b\n"), { name: "a" }, "a closer with a trailing space still closes");
  assert.deepEqual(parseFrontmatter("---\nname: a\n----\n"), { name: "a" });
  assert.deepEqual(parseFrontmatter("---\nname: a\n---"), { name: "a" });
  assert.deepEqual(parseFrontmatter("---\nname: a\ndescription: b\n"), {}, "never closed: no fields");
  assert.deepEqual(parseFrontmatter("---"), {});
  assert.deepEqual(parseFrontmatter(""), {});
  assert.equal(parseFrontmatter("---\nname: a\n---\ndescription: in the body\n").description, undefined);
});

test("keys: column 0 only; blank and comment lines skipped; spaces before the colon; the last repeat wins", () => {
  const fm = fmOf(
    "# name: commented out",
    "",
    "name : pdf-tools",
    "metadata:",
    "\tname: tab-indented",
    "  description: space-indented",
    "- name: a column-0 list item",
    "my key: not a key",
    "description: first",
    "description: second",
  );
  assert.deepEqual(fm, { name: "pdf-tools", metadata: "", description: "second" });
});

test("block scalars: | keeps line breaks, > folds them, blank lines become breaks, outer blank lines drop", () => {
  const fm = fmOf(
    "literal: |",
    "",
    "  line one",
    "    indented more",
    "  line two",
    "",
    "folded: >",
    "  Extract tables",
    "  and text.",
    "",
    "  Works on scans.",
    "",
    "",
    "after: x",
  );
  assert.equal(fm.literal, "line one\n  indented more\nline two");
  assert.equal(fm.folded, "Extract tables and text.\nWorks on scans.");
  assert.equal(fm.after, "x");
});

test("block scalars: chomping sign and indentation digit in either order, with a trailing comment", () => {
  for (const h of ["|", "|-", "|+"]) assert.equal(fmOf(`d: ${h} # note`, "  a", "  b").d, "a\nb", h);
  for (const h of [">", ">-", ">+"]) assert.equal(fmOf(`d: ${h} # note`, "  a", "  b").d, "a b", h);
  assert.equal(fmOf("d: |2", "    a", "    b").d, "  a\n  b", "the digit sets the indentation removed");
  assert.equal(fmOf("d: |-2", "    a", "    b").d, "  a\n  b");
  assert.equal(fmOf("d: >2-", "  a", "  b").d, "a b");
  assert.equal(fmOf("d: | x").d, "| x", "text after the indicator: not a block");
  assert.equal(fmOf("d: >foo").d, ">foo");
});

test("quoted values: escapes, a comment after the close, # inside the quotes, text after the close", () => {
  const fm = fmOf(
    "single: 'it''s # not a comment' # a comment",
    String.raw`double: "say \"hi\", a\\b, \n stays" # a comment`,
    "empty: ''",
    'tight: "x"#y',
    'open: "assets/icon.png',
    "after: 'a' b",
  );
  assert.equal(fm.single, "it's # not a comment");
  assert.equal(fm.double, String.raw`say "hi", a\b, \n stays`);
  assert.equal(fm.empty, "");
  assert.equal(fm.tight, '"x"#y', "text after the closing quote: kept as written");
  assert.equal(fm.open, '"assets/icon.png', "an unclosed quote is kept as written");
  assert.equal(fm.after, "'a' b");
});

test("quoted values may wrap onto indented lines, folded like plain values", () => {
  assert.equal(fmOf('description: "Extract tables', "  and text: from PDFs", "", '  scanned too"', "name: x").description, "Extract tables and text: from PDFs\nscanned too");
  assert.equal(fmOf("description: 'never", "  closed", "name: x").description, "'never closed");
});

test("plain values: trailing comments removed, # without whitespace kept, wrapped lines joined", () => {
  const fm = fmOf(
    "description: Triage issue #123 quickly",
    "homepage: https://example.com/docs#install",
    "tag: a#b",
    "version: 1.2.3 # inline",
    "long: Extract tables",
    "  and text # a comment from here",
    "  # a whole comment line",
    "",
    "  from scanned PDFs",
    "nested: # only a comment",
    "  child: x",
  );
  assert.equal(fm.description, "Triage issue");
  assert.equal(fm.homepage, "https://example.com/docs#install");
  assert.equal(fm.tag, "a#b");
  assert.equal(fm.version, "1.2.3");
  assert.equal(fm.long, "Extract tables and text\nfrom scanned PDFs");
  assert.equal(fm.nested, "");
  assert.equal(fm.child, undefined);
});

test("accepted limits: quoted keys, key:value, flow collections, numbers and aliases are read as text", () => {
  const fm = fmOf('"name": quoted-key', "tight:value", "tags: [a, b] # c", "version: 1.10", "flag: true", "ref: *anchor");
  assert.equal(fm.name, undefined);
  assert.equal(fm.tight, "value");
  assert.equal(fm.tags, "[a, b]");
  assert.equal(fm.version, "1.10", "no type is converted");
  assert.equal(fm.flag, "true");
  assert.equal(fm.ref, "*anchor");
});

test("parseFrontmatter stays linear on large nested, block-scalar and adversarial frontmatter", () => {
  const nested = Array.from({ length: 20_000 }, (_, i) => `  key_${i}: val_${i}`).join("\n");
  const folded = Array.from({ length: 20_000 }, (_, i) => `  line ${i}: detail`).join("\n");
  const hashes = "a#".repeat(100_000);
  const openQuote = '"' + "x\\".repeat(50_000);
  const wrapped = Array.from({ length: 20_000 }, () => "  'x''").join("\n");
  const md = `---\nname: big\nmetadata:\n${nested}\ndescription: >-\n${folded}\nh: ${hashes}\nq: ${openQuote}\nw: '\n${wrapped}\n---\nbody`;
  const start = Date.now();
  const fm = parseFrontmatter(md);
  assert.ok(Date.now() - start < 1000, "large and adversarial frontmatter must parse in linear time");
  assert.equal(fm.name, "big");
  assert.equal(fm.key_0, undefined);
  assert.ok(fm.description!.startsWith("line 0: detail line 1: detail"));
  assert.equal(fm.h, hashes);
  assert.equal(fm.q, openQuote);
});

test("acceptEarlierReader: a stored version the earlier reader accepted passes publish re-validation only", () => {
  const nestedOnly = "---\nname: pdf-tools\nmetadata:\n  description: only nested\n---\n";
  const emptyBlock = "---\nname: pdf-tools\ndescription: >-\n---\n";
  for (const md of [nestedOnly, emptyBlock]) {
    assert.deepEqual(validates(md).errors, ["SKILL.md frontmatter missing required 'description'"], "ingest uses the current reader only");
    assert.deepEqual(validates(md, { acceptEarlierReader: true }), { ok: true, errors: [] });
  }
});

test("acceptEarlierReader relaxes no other check, and reports the current reader's errors when neither accepts", () => {
  const files: BundleEntry[] = [
    { path: "SKILL.md", bytes: enc("---\nname: pdf-tools\nmetadata:\n  description: x\n---\n") },
    { path: "tool.exe", bytes: enc("MZ") },
    { path: "../escape.md", bytes: enc("x") },
  ];
  assert.deepEqual(validateBundle(files, { skillSlug: "pdf-tools", acceptEarlierReader: true }).errors, [
    "disallowed file type: tool.exe",
    'unsafe path: "../escape.md"',
  ]);
  assert.deepEqual(validates("---\nname: other\n---\n", { acceptEarlierReader: true }).errors, [
    "SKILL.md frontmatter missing required 'description'",
    "SKILL.md name 'other' must match the skill slug 'pdf-tools'",
  ]);
});

test("valid bundle passes", () => {
  const files: BundleEntry[] = [
    { path: "SKILL.md", bytes: skillMd("pdf") },
    { path: "scripts/run.sh", bytes: enc("echo hi\n") },
  ];
  assert.deepEqual(validateBundle(files, { skillSlug: "pdf" }), { ok: true, errors: [] });
});

test("missing SKILL.md fails", () => {
  const r = validateBundle([{ path: "readme.txt", bytes: enc("x") }], { skillSlug: "pdf" });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /SKILL\.md/.test(e)));
});

test("name must match slug", () => {
  const r = validateBundle([{ path: "SKILL.md", bytes: skillMd("other") }], { skillSlug: "pdf" });
  assert.ok(r.errors.some((e) => /must match the skill slug/.test(e)));
});

test("missing required frontmatter fields", () => {
  const r = validateBundle([{ path: "SKILL.md", bytes: enc("---\nname: pdf\n---\n") }], { skillSlug: "pdf" });
  assert.ok(r.errors.some((e) => /description/.test(e)));
});

test("disallowed binary + traversal + size", () => {
  const big = new Uint8Array(11 * 1024 * 1024);
  const r = validateBundle(
    [
      { path: "SKILL.md", bytes: skillMd("pdf") },
      { path: "evil.exe", bytes: enc("MZ") },
      { path: "../escape.txt", bytes: enc("x") },
      { path: "big.dat", bytes: big },
    ],
    { skillSlug: "pdf" },
  );
  assert.ok(r.errors.some((e) => /disallowed file type/.test(e)));
  assert.ok(r.errors.some((e) => /unsafe path/.test(e)));
  assert.ok(r.errors.some((e) => /size limit/.test(e)));
});

test("entry names that could inject git tree records are unsafe paths (§6 safe entry paths, §22)", () => {
  // The exact V2 shape: a newline ends the `git mktree` record and the rest reads as a 120000
  // symlink entry — refused at ingest, long before the worker ever writes a tree.
  const injected = "notes.md\n120000 blob e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\tscripts";
  const r = validateBundle(
    [
      { path: "SKILL.md", bytes: skillMd("pdf") },
      { path: injected, bytes: enc("x") },
      { path: "docs\\notes.md", bytes: enc("x") },
      { path: "a\tb.md", bytes: enc("x") },
      { path: "/abs.md", bytes: enc("x") },
      { path: "./rel.md", bytes: enc("x") },
      { path: "a//b.md", bytes: enc("x") },
    ],
    { skillSlug: "pdf" },
  );
  assert.equal(r.ok, false);
  const unsafe = r.errors.filter((e) => /^unsafe path/.test(e));
  assert.equal(unsafe.length, 6, unsafe.join(" | "));
  assert.ok(unsafe.some((e) => e.includes("\\n120000")), "the control character is shown escaped, not raw");
});

test("archiveEntries: a link, special file or traversal name in the archive blocks alongside other errors (§6 clean archives)", () => {
  // The file list an extractor makes of the archive looks fine — the link was skipped. The archive
  // headers are what reveal it.
  const files: BundleEntry[] = [{ path: "SKILL.md", bytes: skillMd("pdf") }, { path: "evil.exe", bytes: enc("MZ") }];
  const r = validateBundle(files, {
    skillSlug: "pdf",
    archiveEntries: [
      { names: ["SKILL.md"], kind: "file" },
      { names: ["evil.exe"], kind: "file" },
      { names: ["scripts/evil-link"], kind: "symlink" },
      { names: ["../escape.txt"], kind: "file" },
    ],
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, [
    'symbolic link not allowed: "scripts/evil-link"',
    'unsafe path: "../escape.txt"',
    "disallowed file type: evil.exe",
  ]);
});

test("archiveEntries: a clean archive adds nothing; without them validation is unchanged (read paths)", () => {
  const files: BundleEntry[] = [{ path: "SKILL.md", bytes: skillMd("pdf") }];
  assert.deepEqual(validateBundle(files, { skillSlug: "pdf", archiveEntries: [{ names: ["./SKILL.md"], kind: "file" }, { names: ["./"], kind: "directory" }] }), { ok: true, errors: [] });
  assert.deepEqual(validateBundle(files, { skillSlug: "pdf" }), { ok: true, errors: [] });
});

test("archiveEntries: an absolute zip name reported by both checks appears once", () => {
  const r = validateBundle(
    [{ path: "SKILL.md", bytes: skillMd("pdf") }, { path: "/abs.md", bytes: enc("x") }],
    { skillSlug: "pdf", archiveEntries: [{ names: ["SKILL.md"], kind: "file" }, { names: ["/abs.md"], kind: "file" }] },
  );
  assert.deepEqual(r.errors, ['unsafe path: "/abs.md"']);
});

test("isSafeRelativePath: plain nested names pass; control bytes, backslash, leading slash and dot segments fail", () => {
  for (const ok of ["SKILL.md", "scripts/run.sh", "docs/read me.md", "a.b/c-d_e.txt", "ünïcödé/файл.md"]) {
    assert.equal(isSafeRelativePath(ok), true, ok);
  }
  for (const bad of ["", "/x", "a\\b", "a\nb", "a\rb", "a\tb", "a\0b", "a\x7fb", ".", "..", "a/..", "a/./b", "a//b", "a/"]) {
    assert.equal(isSafeRelativePath(bad), false, JSON.stringify(bad));
  }
});
