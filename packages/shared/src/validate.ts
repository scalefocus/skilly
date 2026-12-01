// Bundle validation — BLOCKING checks run at ingest (hosted upload / pointer mirror).
// A failed validation rejects the bundle. SKILLY_SPEC.md §6, §9 (validation blocks;
// security scans are advisory). Pure + dependency-free so it runs anywhere.
import { archiveEntryErrors, type ArchiveEntryHeader } from "./archive.js";

export interface BundleEntry {
  path: string; // repo-relative, forward slashes
  bytes: Uint8Array;
}

export interface ValidateOptions {
  skillSlug: string;
  /** max total bundle size; default ~10 MB (§9) */
  maxBytes?: number;
  /**
   * The uploaded archive's own entry headers (§6 *Clean archives only*). The upload doors — POST
   * /api/uploads, the chunked finaliser, the MCP inline upload — pass them, so a link, special file
   * or traversal name is a blocking error alongside every other one. Read paths (publish, mirror,
   * reprovision) leave it out: they validate the extracted file list only, as before.
   */
  archiveEntries?: readonly ArchiveEntryHeader[];
  /**
   * Publish re-validation only (the worker's publish and reprovision/self-heal sweeps): the
   * frontmatter check also passes when the earlier reader accepts the file, so a reader change
   * never re-judges a version that was already accepted. Never set it at ingest.
   * SKILLY_SPEC.md §6 *A reader change never re-judges a stored version*.
   */
  acceptEarlierReader?: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

/** Minimum decompression headroom above the configured upload limit, so a within-limit bundle
 *  whose UNCOMPRESSED content is a little larger isn't pre-rejected (and small limits keep room). */
export const BUNDLE_CONTENT_FLOOR_BYTES = 20 * 1024 * 1024;

/**
 * The effective cumulative-content cap for extracting/validating a bundle, given the platform's
 * configured `max_bundle_bytes`. Used identically at upload (web), download (web), publish + mirror
 * (worker) so a bundle accepted at upload is never rejected by a stricter cap later. §6.
 */
export function bundleContentCap(configuredMaxBytes: number): number {
  return Math.max(configuredMaxBytes, BUNDLE_CONTENT_FLOOR_BYTES);
}

// Executables/binaries blocked by default (§9). Extension-based allowlist-by-exclusion.
const DISALLOWED_EXT = new Set([
  "exe", "dll", "so", "dylib", "bin", "o", "a", "class", "jar", "msi", "apk", "dmg", "deb", "rpm",
]);

/**
 * The ONE safe-relative-path rule for bundle entry names (SKILLY_SPEC.md §6 *Safe entry paths*,
 * §22): non-empty; no control bytes (0x00–0x1f, 0x7f — so no newline, tab or NUL); no backslash;
 * no leading `/`; no empty, `.` or `..` segment. Applied by `validateBundle` at every ingest, by the
 * worker's git tree writer (`writeTree`), and — plus a length cap — by the MCP resource path reader
 * (`isSafeBundlePath`). A name that fails it could otherwise terminate a `git mktree` record early
 * and inject a symlink/gitlink entry into a served repo.
 */
export function isSafeRelativePath(path: string): boolean {
  if (typeof path !== "string" || path === "") return false;
  if (path.startsWith("/") || path.includes("\\")) return false;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return !path.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
}

// ── Reading the frontmatter (SKILLY_SPEC.md §6 *Reading the frontmatter*) ──────────────────────
//
// A hand-written, dependency-free reader of the YAML forms skill authors write — not a YAML
// parser. Every step is one pass over the lines with indexOf/slice and short anchored patterns:
// no backtracking pattern ever runs over author-controlled text (§22, js/polynomial-redos).

const KEY = /^[A-Za-z0-9_-]+$/;
/** A block-scalar header: `|` or `>`, then a chomping sign and an indentation digit in either order. */
const BLOCK_HEADER = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;

const isWs = (c: string | undefined) => c === " " || c === "\t";
const isIndented = (line: string) => isWs(line[0]);
const isBlank = (line: string) => line.trim() === "";

function leadingIndent(line: string): number {
  let n = 0;
  while (n < line.length && isWs(line[n])) n++;
  return n;
}

/** Remove a trailing comment: whitespace, then `#`, to the end of the line. */
function stripComment(s: string): string {
  let at = s.indexOf("#");
  while (at > 0 && !isWs(s[at - 1])) at = s.indexOf("#", at + 1);
  return at > 0 ? s.slice(0, at) : s;
}

/**
 * The lines between the opening `---` (after an optional byte-order mark) and the first later line
 * that begins with `---`, or null when there is no such block. Only the block is split, never the body.
 */
function frontmatterBlock(md: string): string[] | null {
  let pos = md.charCodeAt(0) === 0xfeff ? 1 : 0;
  const lines: string[] = [];
  let first = true;
  while (pos <= md.length) {
    const nl = md.indexOf("\n", pos);
    const end = nl < 0 ? md.length : nl;
    const line = md.charCodeAt(end - 1) === 13 && end > pos ? md.slice(pos, end - 1) : md.slice(pos, end);
    if (first) {
      if (line !== "---" || nl < 0) return null;
      first = false;
    } else if (line.startsWith("---")) {
      return lines;
    } else {
      lines.push(line);
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return null;
}

/** Join trimmed lines with one space; each blank line becomes a line break. Trailing blanks drop. */
function foldLines(first: string, rest: readonly string[], skipComments: boolean): string {
  const parts = [first];
  let breaks = 0;
  for (const line of rest) {
    if (isBlank(line)) { breaks++; continue; }
    let t = line.trim();
    if (skipComments) {
      if (t[0] === "#") continue;
      t = stripComment(t).trim();
    }
    parts.push(breaks > 0 ? "\n".repeat(breaks) : " ", t);
    breaks = 0;
  }
  return parts.join("");
}

/** A block scalar's text: `|` keeps line breaks, `>` folds them; outer blank lines are dropped. */
function readBlockScalar(header: string, body: readonly string[]): string {
  const digit = header.length > 1 ? Number(header.replace(/[^1-9]/g, "")) || 0 : 0;
  let indent = digit > 0 ? digit : -1;
  const parts: string[] = [];
  for (const line of body) {
    if (isBlank(line)) { parts.push(""); continue; }
    const ind = leadingIndent(line);
    if (indent < 0) indent = ind;
    parts.push(line.slice(Math.min(ind, indent)));
  }
  let from = 0;
  let to = parts.length;
  while (from < to && parts[from] === "") from++;
  while (to > from && parts[to - 1] === "") to--;
  const kept = parts.slice(from, to);
  if (header[0] === "|") return kept.join("\n");
  const out: string[] = [];
  let afterText = false;
  for (const p of kept) {
    if (p === "") { out.push("\n"); afterText = false; continue; }
    if (afterText) out.push(" ");
    out.push(p);
    afterText = true;
  }
  return out.join("");
}

/** Scan a quoted value from its opening quote: the unescaped text and where the closing quote ends. */
function scanQuoted(s: string): { value: string; end: number } | null {
  const q = s[0];
  const out: string[] = [];
  let i = 1;
  while (i < s.length) {
    const c = s[i]!;
    if (q === "'" && c === "'") {
      if (s[i + 1] === "'") { out.push("'"); i += 2; continue; }
      return { value: out.join(""), end: i + 1 };
    }
    if (q === '"' && c === "\\") {
      const n = s[i + 1];
      if (n === '"' || n === "\\") { out.push(n); i += 2; continue; }
      out.push(c);
      i++;
      continue;
    }
    if (q === '"' && c === '"') return { value: out.join(""), end: i + 1 };
    out.push(c);
    i++;
  }
  return null;
}

/** Whitespace, or whitespace and a comment, may follow a closing quote — nothing else. */
const isQuoteTail = (tail: string) => tail.trim() === "" || (isWs(tail[0]) && tail.trimStart()[0] === "#");

function readQuoted(value: string, cont: readonly string[]): string {
  const one = scanQuoted(value);
  if (one) return isQuoteTail(value.slice(one.end)) ? one.value : value;
  if (cont.length === 0) return value;
  const folded = foldLines(value, cont, false);
  const many = scanQuoted(folded);
  return many && isQuoteTail(folded.slice(many.end)) ? many.value : folded;
}

/** The value of a top-level key: `rest` is its line after the colon, `cont` the lines it owns. */
function readValue(rest: string, cont: readonly string[]): string {
  const v = rest.trim();
  if (v[0] === "|" || v[0] === ">") {
    const sp = v.search(/[ \t]/);
    const header = sp < 0 ? v : v.slice(0, sp);
    const tail = sp < 0 ? "" : v.slice(sp);
    if (BLOCK_HEADER.test(header) && (tail.trim() === "" || tail.trimStart()[0] === "#")) {
      return readBlockScalar(header, cont);
    }
  }
  if (v[0] === '"' || v[0] === "'") return readQuoted(v, cont);
  const first = stripComment(rest).trim();
  // An empty plain value: a nested mapping or a list follows, and its indented lines are skipped.
  if (first === "") return "";
  return foldLines(first, cont, true);
}

/**
 * The top-level fields of a SKILL.md frontmatter block, as strings (SKILLY_SPEC.md §6 *Reading
 * the frontmatter*). A leading byte-order mark is ignored. A key is read only from a line that
 * starts in column 0; an indented line belongs to the value above it, so a nested key such as
 * `metadata.name` never stands in for, or overwrites, a top-level field. `|`/`>` block scalars,
 * quoted values, trailing comments and wrapped plain values are read as YAML reads them. No type
 * is converted. Linear in the size of the input.
 */
export function parseFrontmatter(md: string): Record<string, string> {
  const lines = frontmatterBlock(md);
  if (!lines) return {};
  const out: Record<string, string> = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    i++;
    if (isIndented(line) || isBlank(line) || line[0] === "#") continue;
    // Manual split on the first ':' (rather than a regex with adjacent \s* quantifiers around
    // it) avoids a polynomial-time backtrack blowup on attacker-controlled SKILL.md content.
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trimEnd();
    if (!KEY.test(key)) continue;
    // The lines this key owns: everything up to the next non-blank line in column 0.
    const from = i;
    while (i < lines.length && (isIndented(lines[i]!) || isBlank(lines[i]!))) i++;
    out[key] = readValue(line.slice(colon + 1), lines.slice(from, i));
  }
  return out;
}

/**
 * The reader `parseFrontmatter` replaced, kept only so publish re-validation never re-judges a
 * stored version (SKILLY_SPEC.md §6). Every line was a candidate key, indented or not, and a value
 * was the rest of its line with one leading and one trailing quote removed. Never use it at ingest.
 */
function parseFrontmatterEarlier(md: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(key)) continue;
    out[key] = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

function frontmatterErrors(fm: Record<string, string>, skillSlug: string): string[] {
  const errors: string[] = [];
  if (!fm.name) errors.push("SKILL.md frontmatter missing required 'name'");
  if (!fm.description) errors.push("SKILL.md frontmatter missing required 'description'");
  if (fm.name && fm.name !== skillSlug) {
    errors.push(`SKILL.md name '${fm.name}' must match the skill slug '${skillSlug}'`);
  }
  return errors;
}

export function validateBundle(files: BundleEntry[], opts: ValidateOptions): ValidationResult {
  // Archive-level problems first: they explain why an entry is missing from the file list below.
  const errors: string[] = opts.archiveEntries ? archiveEntryErrors(opts.archiveEntries) : [];
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;

  const skillMd = files.find((f) => f.path === "SKILL.md");
  if (!skillMd) {
    errors.push("bundle must contain a top-level SKILL.md");
  } else {
    const text = new TextDecoder().decode(skillMd.bytes);
    const fmErrors = frontmatterErrors(parseFrontmatter(text), opts.skillSlug);
    const storedOk = fmErrors.length > 0 && opts.acceptEarlierReader === true
      && frontmatterErrors(parseFrontmatterEarlier(text), opts.skillSlug).length === 0;
    if (!storedOk) errors.push(...fmErrors);
  }

  let total = 0;
  for (const f of files) {
    total += f.bytes.byteLength;
    const ext = f.path.includes(".") ? f.path.split(".").pop()!.toLowerCase() : "";
    if (DISALLOWED_EXT.has(ext)) errors.push(`disallowed file type: ${f.path}`);
    // §6 *Safe entry paths*: the shared predicate, plus the historical "no `..` anywhere" rule.
    if (f.path.includes("..") || !isSafeRelativePath(f.path)) errors.push(`unsafe path: ${JSON.stringify(f.path)}`);
  }
  if (total > maxBytes) errors.push(`bundle exceeds size limit (${total} > ${maxBytes} bytes)`);

  // A zip entry named `/abs.md` is reported by both the archive check and the path check — once.
  const unique = [...new Set(errors)];
  return { ok: unique.length === 0, errors: unique };
}
