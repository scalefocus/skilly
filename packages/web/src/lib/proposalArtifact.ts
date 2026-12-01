// The byte-serving half of `GET /api/proposals/:id/artifact` (§8 review download). The route owns
// the access gate (reviewer of the namespace or the submitter — 404 otherwise); this serves the
// immutable uploaded artifact VERBATIM, after the §6 archive entry check (*Verbatim downloads are
// guarded*): a stored bundle holding a link, special file or `..` name answers 409 instead.
import { s3ArtifactStore, type ArtifactStore } from "./objectStore";
import { proposalArtifactDisposition } from "./downloadNames";
import { assertServableBundle, UnsafeStoredBundleError, PROPOSAL_BUNDLE_REFUSED } from "./storedBundleGuard";

/** The upload endpoint stores raw bytes under an opaque ".bundle" key — sniff the real format. */
export function sniffBundleFormat(bytes: Buffer): { ext: string; mime: string } {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) return { ext: "zip", mime: "application/zip" };
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return { ext: "tar.gz", mime: "application/gzip" };
  return { ext: "bin", mime: "application/octet-stream" };
}

export interface ProposalArtifactInput {
  artifactObjectKey: string;
  /** The upload's original filename, when recorded — lets the entry check read a `.skill` whose
   *  bytes don't sniff as zip the way ingest did. */
  artifactFilename?: string | null;
  /** STORED values: the shared header helper cleans and encodes them (§78.6). */
  slug: unknown;
  version: unknown;
  revisionNo: number;
}

export async function proposalArtifactResponse(input: ProposalArtifactInput, deps: { store?: ArtifactStore } = {}): Promise<Response> {
  const bytes = await (deps.store ?? s3ArtifactStore()).get(input.artifactObjectKey);
  try {
    await assertServableBundle({ route: "/api/proposals/[id]/artifact", artifactKey: input.artifactObjectKey, bytes, filename: input.artifactFilename });
  } catch (e) {
    if (e instanceof UnsafeStoredBundleError) return Response.json({ error: PROPOSAL_BUNDLE_REFUSED }, { status: 409 });
    throw e;
  }
  const fmt = sniffBundleFormat(bytes);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": fmt.mime,
      // §78.6: the slug and version are STORED values — the shared helper cleans and encodes them,
      // and the extension is the one sniffed here, so neither can shape the header or the file type.
      "content-disposition": proposalArtifactDisposition({ slug: input.slug, version: input.version, revisionNo: input.revisionNo, ext: fmt.ext }),
      "content-length": String(bytes.length),
      "cache-control": "no-store",
    },
  });
}
