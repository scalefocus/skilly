// The one builder of `Content-Disposition` values (SKILLY_SPEC.md §78.6). Pure + dependency-free.
//
// No route concatenates a filename into a header: a stored value (a proposal's version, a slug, a
// bundle entry's name) could otherwise end the quoted string early and append its own parameter —
// which is how a submitter once chose the name and extension a reviewer's browser saved a bundle
// under. Here the name is cleaned, the quoted fallback is reduced to a small safe alphabet, and
// the exact name travels percent-encoded in `filename*` (RFC 6266 / RFC 5987).
//
// A name has two parts: a STEM, and an optional EXTENSION that the calling route chose. Only the
// stem is cleaned and shortened; the extension is appended after it, so a stored value never
// decides the extension.

/** A stem longer than this many characters is cut. */
export const DISPOSITION_STEM_MAX = 150;

/** Control characters (C0, DEL, C1) and the two Unicode line separators. */
function isControl(cp: number): boolean {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029;
}

/** An unpaired surrogate arrives from `Array.from` as a single code unit in the surrogate range. */
function isLoneSurrogate(ch: string): boolean {
  if (ch.length !== 1) return false;
  const c = ch.charCodeAt(0);
  return c >= 0xd800 && c <= 0xdfff;
}

function cleanStem(raw: unknown, hasExt: boolean): string {
  const chars = Array.from(typeof raw === "string" ? raw : raw == null ? "" : String(raw)).map((ch) => {
    if (isLoneSurrogate(ch)) return "_";
    const cp = ch.codePointAt(0)!;
    return isControl(cp) || ch === "/" || ch === "\\" ? "_" : ch;
  });
  let pts = Array.from(chars.join("").trim());
  if (pts.length > DISPOSITION_STEM_MAX) {
    // A stem that is a whole file name (no route extension) keeps its own short ending.
    const ending = hasExt ? null : /\.[A-Za-z0-9]{1,16}$/.exec(pts.join(""))?.[0] ?? null;
    pts = ending
      ? [...pts.slice(0, DISPOSITION_STEM_MAX - ending.length), ...ending]
      : pts.slice(0, DISPOSITION_STEM_MAX);
  }
  const stem = pts.join("").trim();
  return /^[. ]*$/.test(stem) ? "download" : stem;
}

/** The route's extension, reduced to letters, digits and inner dots (`tar.gz`, `intoto.json`). */
function cleanExt(ext: string | null | undefined): string {
  if (typeof ext !== "string") return "";
  // Split on dots and drop the empty parts: that removes leading and trailing dots and collapses
  // runs in one linear pass. (A `\.+$` replace is quadratic on a long run of dots.)
  return ext.replace(/[^A-Za-z0-9.]/g, "").split(".").filter(Boolean).join(".");
}

/** RFC 5987 `ext-value` payload: UTF-8 percent-encoding that leaves only attr-chars bare. */
function encodeExtValue(name: string): string | null {
  try {
    return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch {
    return null; // unreachable after cleaning; never let a header throw
  }
}

/**
 * `attachment; filename="<fallback>"`, plus `; filename*=UTF-8''<encoded>` when the fallback had
 * to replace something. Never throws, whatever it is given.
 *
 * @param stem the name without the route's extension — may hold stored / user-supplied text
 * @param ext  an extension the ROUTE chose (`zip`, `tar.gz`, `csv`, …); omit when the stem is a
 *             complete file name of its own (a bundle entry)
 */
export function attachmentDisposition(stem: unknown, ext?: string | null): string {
  const e = cleanExt(ext);
  const s = cleanStem(stem, e !== "");
  const name = e ? `${s}.${e}` : s;
  const fallback = name.replace(/[^A-Za-z0-9 ._+-]/gu, "_");
  const head = `attachment; filename="${fallback}"`;
  if (fallback === name) return head;
  const encoded = encodeExtValue(name);
  return encoded ? `${head}; filename*=UTF-8''${encoded}` : head;
}
