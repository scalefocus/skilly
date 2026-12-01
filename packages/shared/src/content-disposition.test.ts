// The one builder of Content-Disposition values (SKILLY_SPEC.md §78.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentDisposition, DISPOSITION_STEM_MAX } from "./content-disposition.js";

/** The strict grammar every value must match — nothing else may appear in the header. */
const GRAMMAR = /^attachment; filename="[A-Za-z0-9 ._+-]+"(; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]+)?$/;

/** The payload of the December 2026 report, as a stored proposal version. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;

const fallbackOf = (v: string): string => /^attachment; filename="([^"]*)"/.exec(v)![1]!;
const extendedOf = (v: string): string | null => {
  const m = /; filename\*=UTF-8''(.+)$/.exec(v);
  return m ? decodeURIComponent(m[1]!) : null;
};
/** The runtime's own check: a value it refuses is a 500 in a route. */
const acceptedByRuntime = (v: string): boolean => {
  try {
    new Headers({ "content-disposition": v });
    return true;
  } catch {
    return false;
  }
};

test("a plain name comes back unchanged, with no filename*", () => {
  assert.equal(attachmentDisposition("my-skill-1.2.3-rev1", "zip"), 'attachment; filename="my-skill-1.2.3-rev1.zip"');
  assert.equal(attachmentDisposition("pdf-tools-1.0.0", "tar.gz"), 'attachment; filename="pdf-tools-1.0.0.tar.gz"');
  assert.equal(attachmentDisposition("pdf-tools-1.0.0+build.5", "skill"), 'attachment; filename="pdf-tools-1.0.0+build.5.skill"');
  assert.equal(attachmentDisposition("pdf-tools-1.0.0", "intoto.json"), 'attachment; filename="pdf-tools-1.0.0.intoto.json"');
  assert.equal(attachmentDisposition("skilly-audit-log_2026-12-01", "csv"), 'attachment; filename="skilly-audit-log_2026-12-01.csv"');
  assert.equal(attachmentDisposition("notes v2.txt"), 'attachment; filename="notes v2.txt"');
});

test("the report's payload cannot end the quoted string, add a parameter or choose the extension", () => {
  const v = attachmentDisposition(`my-skill-${REPORT_PAYLOAD}-rev1`, "zip");
  assert.match(v, GRAMMAR);
  assert.equal(fallbackOf(v), "my-skill-1.0.0__ filename__UTF-8__x.html_ y__-rev1.zip");
  // Exactly one quoted string and exactly one of each parameter.
  assert.equal(v.split('"').length, 3, "two quote characters, no more");
  assert.equal(v.match(/filename="/g)!.length, 1);
  assert.equal(v.match(/; filename\*=/g)!.length, 1);
  // filename* carries the same text percent-encoded; either way the saved file is a .zip.
  assert.equal(extendedOf(v), `my-skill-${REPORT_PAYLOAD}-rev1.zip`);
  assert.ok(fallbackOf(v).endsWith(".zip") && extendedOf(v)!.endsWith(".zip"));
  assert.ok(acceptedByRuntime(v));
});

test("control characters, line breaks and path separators never reach the header", () => {
  const v = attachmentDisposition("a\r\nSet-Cookie: x=1\tb\u0000c\u007fd\u0085e\u2028f\u2029g/h\\i", "zip");
  assert.match(v, GRAMMAR);
  assert.ok(acceptedByRuntime(v));
  // The percent-encoded form holds no encoded control character or separator either.
  assert.doesNotMatch(v, /%0[0-9A-F]|%1[0-9A-F]|%7F|%2F|%5C|%E2%80%A8|%E2%80%A9/i);
  assert.equal(attachmentDisposition("../../etc/passwd"), 'attachment; filename=".._.._etc_passwd"');
});

test("a name outside ASCII gets an ASCII fallback and the exact name in filename*", () => {
  // «отчет.png» — a bundle entry named in Cyrillic used to 500: the runtime refuses the byte.
  const name = "отчет.png";
  assert.equal(acceptedByRuntime(`attachment; filename="${name}"`), false, "the concatenated form is what failed");
  const v = attachmentDisposition(name);
  assert.equal(v, "attachment; filename=\"_____.png\"; filename*=UTF-8''%D0%BE%D1%82%D1%87%D0%B5%D1%82.png");
  assert.equal(extendedOf(v), name);
  assert.ok(acceptedByRuntime(v));
  // One underscore per character, astral ones included.
  const emoji = attachmentDisposition("a\u{1F600}b.txt");
  assert.equal(emoji, "attachment; filename=\"a_b.txt\"; filename*=UTF-8''a%F0%9F%98%80b.txt");
  // Punctuation the fallback can't carry survives in filename*.
  const punct = attachmentDisposition("report (final).pdf");
  assert.equal(punct, "attachment; filename=\"report _final_.pdf\"; filename*=UTF-8''report%20%28final%29.pdf");
});

test("an unpaired surrogate is replaced, never thrown on", () => {
  assert.equal(attachmentDisposition("a\ud800b", "zip"), 'attachment; filename="a_b.zip"');
  assert.equal(attachmentDisposition("\udc00"), 'attachment; filename="_"');
  assert.doesNotThrow(() => attachmentDisposition("\ud83d😀\ude00"));
});

test("an empty stem, or one of only dots and spaces, becomes `download`", () => {
  for (const stem of ["", "   ", ".", "..", " . . ", null, undefined]) {
    assert.equal(attachmentDisposition(stem, "zip"), 'attachment; filename="download.zip"', JSON.stringify(stem));
    assert.equal(attachmentDisposition(stem), 'attachment; filename="download"', JSON.stringify(stem));
  }
  // Not a string: rendered, never thrown on.
  assert.equal(attachmentDisposition(123, "csv"), 'attachment; filename="123.csv"');
  assert.match(attachmentDisposition({ toString: () => 'x"y' }), GRAMMAR);
});

test("a long stem is cut at 150 characters and the route's extension is kept", () => {
  const v = attachmentDisposition("a".repeat(10_000), "zip");
  assert.equal(v, `attachment; filename="${"a".repeat(DISPOSITION_STEM_MAX)}.zip"`);
  // A hostile stem that is long AND ends in its own extension still gets the route's.
  const hostile = attachmentDisposition(`${"b".repeat(400)}.html`, "tar.gz");
  assert.ok(fallbackOf(hostile).endsWith(".tar.gz"));
  assert.ok(!fallbackOf(hostile).includes(".html"));
});

test("a long stem with no route extension keeps its own short ending", () => {
  const v = attachmentDisposition(`${"c".repeat(300)}.tar`);
  assert.equal(v, `attachment; filename="${"c".repeat(DISPOSITION_STEM_MAX - 4)}.tar"`);
  assert.equal(fallbackOf(v).length, DISPOSITION_STEM_MAX);
  // No short ending to keep: just cut.
  assert.equal(attachmentDisposition("d".repeat(300)), `attachment; filename="${"d".repeat(DISPOSITION_STEM_MAX)}"`);
  // The cut counts characters, so it never splits an astral one.
  const astral = attachmentDisposition("\u{1F600}".repeat(200), "zip");
  assert.match(astral, GRAMMAR);
  assert.equal(extendedOf(astral), `${"\u{1F600}".repeat(DISPOSITION_STEM_MAX)}.zip`);
});

test("the extension is the route's: only letters, digits and inner dots survive", () => {
  assert.equal(attachmentDisposition("x", ".zip"), 'attachment; filename="x.zip"');
  assert.equal(attachmentDisposition("x", "tar..gz."), 'attachment; filename="x.tar.gz"');
  assert.equal(attachmentDisposition("x", ""), 'attachment; filename="x"');
  assert.equal(attachmentDisposition("x", null), 'attachment; filename="x"');
  assert.match(attachmentDisposition("x", 'zip"; filename*=UTF-8\'\'y.html'), GRAMMAR);
  assert.equal(attachmentDisposition("x", "...tar...gz..."), 'attachment; filename="x.tar.gz"');
  assert.equal(attachmentDisposition("x", "..."), 'attachment; filename="x"');
});

test("a long run of dots in the extension is cleaned in linear time", () => {
  // The shape a backtracking `\.+$` is quadratic on: a long run of dots that does not end the string.
  const started = Date.now();
  const v = attachmentDisposition("x", `tar${".".repeat(200_000)}gz`);
  assert.equal(v, 'attachment; filename="x.tar.gz"');
  assert.equal(attachmentDisposition("x", ".".repeat(200_000)), 'attachment; filename="x"');
  assert.ok(Date.now() - started < 2000, "cleaning the extension must not backtrack");
});

test("every output matches the strict grammar and is accepted by the runtime's Headers", () => {
  const hostile: unknown[] = [
    REPORT_PAYLOAD, `"`, `""`, `\\"`, `a"; filename="b.html`, `a; filename*=UTF-8''b.html`, "a\rb", "a\nb", "a\r\n\r\n<html>",
    "%22%3B%20filename%3Db.html", "%0d%0a", "a%00b", "=?UTF-8?B?eC5odG1s?=", "a'b", "a(b)*c", "a`b|c~d^e", "a#b$c&d",
    "\u202eexe.piz", "\ufeffx", "été.zip", "中文.txt", "\ud800", "\udfff\ud800", " leading and trailing ",
    ".hidden", "con", "a".repeat(5000), `${'"'.repeat(500)}.html`, 0, false, {}, [], null, undefined,
  ];
  // A deterministic sweep over a pool of awkward characters (no randomness: failures reproduce).
  const pool = ['"', "\\", ";", "=", "*", "'", "%", "\r", "\n", "\t", "\u0000", "/", ".", " ", "a", "Z", "9", "-", "_", "+", "é", "ж", "\u{1F600}", "\ud800"];
  let seed = 42;
  const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  for (let i = 0; i < 400; i++) {
    let s = "";
    for (let n = next() % 40; n > 0; n--) s += pool[next() % pool.length];
    hostile.push(s);
  }
  for (const stem of hostile) {
    for (const ext of [undefined, "zip", "tar.gz"]) {
      const v = attachmentDisposition(stem, ext);
      assert.match(v, GRAMMAR, `${JSON.stringify(stem)} / ${ext}`);
      assert.ok(acceptedByRuntime(v), `${JSON.stringify(stem)} / ${ext}`);
      if (ext) assert.ok(fallbackOf(v).endsWith(`.${ext}`), `${JSON.stringify(stem)} keeps .${ext}`);
    }
  }
});
