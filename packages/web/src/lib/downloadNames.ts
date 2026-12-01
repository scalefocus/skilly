// The `Content-Disposition` value of every download route (SKILLY_SPEC.md §78.6). Each route
// passes a STEM and — where it chose one — an EXTENSION to the shared helper; no route writes
// `filename="…"` itself. Pure, so the name each route sends is unit-testable without a session.
//
// Stems built here may hold stored text (a proposal's version, a slug, a bundle entry's name).
// The helper cleans it, and the extension is always the route's own, so a stored value can never
// end the quoted string, add a parameter or choose the extension of a download.
import { attachmentDisposition } from "@skilly/shared";
import { overviewExportFilename } from "@skilly/shared/user-overview";

const utcDate = (at: Date): string => at.toISOString().slice(0, 10);

/** `GET /api/proposals/:id/artifact` — `<slug>-<version>-rev<n>.<sniffed ext>`. */
export function proposalArtifactDisposition(o: { slug: unknown; version: unknown; revisionNo: number; ext: string }): string {
  const slug = typeof o.slug === "string" && o.slug.trim() !== "" ? o.slug : "proposal";
  const version = typeof o.version === "string" ? o.version : "";
  return attachmentDisposition(`${slug}-${version}-rev${o.revisionNo}`, o.ext);
}

/** `GET /api/proposals/:id/files?path=…` as an attachment — the entry's own file name. */
export function bundleEntryDisposition(path: string): string {
  return attachmentDisposition(String(path ?? "").split("/").pop() || "file");
}

/** `GET /api/skills/:ns/:slug/download` — `<slug>-<semver>.<resolved ext>`. */
export function skillDownloadDisposition(stem: string, ext: string): string {
  return attachmentDisposition(stem, ext);
}

/** `GET /api/skills/:ns/:slug/versions/:semver/statement?download=1` (§73.8). */
export function statementDisposition(slug: string, semver: string, variantSha8?: string | null): string {
  return attachmentDisposition(variantSha8 ? `${slug}-${semver}.variant-${variantSha8}` : `${slug}-${semver}`, "intoto.json");
}

/** `GET /api/audit/export`. */
export function auditExportDisposition(at: Date): string {
  return attachmentDisposition(`skilly-audit-log_${utcDate(at)}`, "csv");
}

/** `GET /api/system-log/export`. */
export function systemLogExportDisposition(at: Date): string {
  return attachmentDisposition(`skilly-system-log_${utcDate(at)}`, "csv");
}

/** `GET /api/admin/users/:id/overview/export` — the name of §76.9 (the id and the UTC date). */
export function overviewExportDisposition(userId: string, at: Date): string {
  return attachmentDisposition(overviewExportFilename(userId, at).replace(/\.json$/, ""), "json");
}
