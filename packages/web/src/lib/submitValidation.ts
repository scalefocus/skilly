// What a submit route checks before it reads or writes anything (SKILLY_SPEC.md §78.3, §78.4):
// the version, and — when the request would CREATE a skill — the slug. Pure (no DB, no session),
// so the contract the routes answer with is unit-testable on its own.
import {
  normalizeVersion,
  normalizeSkillSlug,
  INVALID_VERSION_CODE,
  INVALID_SLUG_CODE,
} from "@skilly/shared";

/** The JSON body of the 422 a submit route answers with. */
export interface SubmitRefusal {
  error: string;
  code: typeof INVALID_VERSION_CODE | typeof INVALID_SLUG_CODE;
}

/** The submitted version in normal form (trimmed, valid semver, ≤ 64 chars), or the refusal. */
export function checkSubmittedVersion(raw: unknown): { ok: true; version: string } | { ok: false; refusal: SubmitRefusal } {
  const v = normalizeVersion(raw);
  return v.ok ? v : { ok: false, refusal: { error: v.error, code: INVALID_VERSION_CODE } };
}

/** A NEW skill's slug, trimmed and of the slug shape, or the refusal. Missing / non-string is invalid. */
export function checkNewSkillSlug(raw: unknown): { ok: true; slug: string } | { ok: false; refusal: SubmitRefusal } {
  const s = normalizeSkillSlug(raw);
  return s.ok ? s : { ok: false, refusal: { error: s.error, code: INVALID_SLUG_CODE } };
}

/** 422 with `{ error, code }` — nothing was stored. */
export function refusalResponse(refusal: SubmitRefusal): Response {
  return Response.json(refusal, { status: 422 });
}
