// The skill slug shape (SKILLY_SPEC.md §78.4). Pure + dependency-free.
//
// One rule for every path that lets a caller CHOOSE a slug: lowercase letters, digits and hyphens,
// starting with a letter or digit, 1–64 characters. It is the shape the repository import requires
// (§64) and the only character set the git gateway serves. The slug is trimmed but never
// lowercased — a hosted bundle's SKILL.md `name` must equal it exactly (§6), so rewriting it here
// would break that match.
//
// An EXISTING skill's slug is never checked against this: a new version addresses a stored slug.

export const SKILL_SLUG_MAX_LEN = 64;
export const INVALID_SLUG_CODE = "invalid_slug";
export const INVALID_SLUG_MESSAGE =
  `the skill slug must be lowercase letters, digits and hyphens, start with a letter or digit, and be at most ${SKILL_SLUG_MAX_LEN} characters`;

const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** True when `v` already has the slug shape (no trimming). */
export function isSkillSlug(v: unknown): v is string {
  return typeof v === "string" && SKILL_SLUG_RE.test(v);
}

export type NormalizedSkillSlug = { ok: true; slug: string } | { ok: false; error: string };

/** Trim, then require the shape. A missing or non-string slug is invalid. Never throws. */
export function normalizeSkillSlug(raw: unknown): NormalizedSkillSlug {
  if (typeof raw !== "string") return { ok: false, error: INVALID_SLUG_MESSAGE };
  const slug = raw.trim();
  return SKILL_SLUG_RE.test(slug) ? { ok: true, slug } : { ok: false, error: INVALID_SLUG_MESSAGE };
}
