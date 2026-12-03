// The tar half of the §6 archive entry check (SKILLY_SPEC.md §6 *Archive entry check*): every
// member a tar archive lists, read the way node-tar 8's extraction reads it. Server-only — it
// needs node-tar and node:zlib — so it is a subpath of its own, never re-exported from the root.
//
// node-tar's high-level readers (`list()`, `entries()`) do not return a member whose type it does
// not recognise, and its parser drops everything after the first all-zero block. The check must
// see both, so it drives the parser itself and decompresses with node-tar's own codecs: the same
// formats, detected the same way, under the same ratio limit as extraction.
import { Parser, zlibCodecs, type TarError, type WarnData } from "tar";
import { tarEntryKind, type ArchiveEntryInfo } from "./archive.js";

/** node-tar's default `maxDecompressionRatio`: extraction refuses a tar that expands more. */
export const TAR_MAX_DECOMPRESSION_RATIO = 1000;

const CODECS = zlibCodecs();
const TRAILING: ArchiveEntryInfo = { path: "", kind: "trailing" };

function headerPath(data: WarnData | undefined): string {
  const header = data?.header as { path?: unknown } | undefined;
  return typeof header?.path === "string" ? header.path : "";
}

function allZero(bytes: Uint8Array, from: number): boolean {
  for (let i = Math.max(0, from); i < bytes.length; i++) if (bytes[i] !== 0) return false;
  return true;
}

/** The archive's tar stream: gzip and zstd (detected by magic bytes, as node-tar's readers do)
 *  are decompressed, anything else is read as a plain tar. */
async function* tarStream(archive: Uint8Array): AsyncGenerator<Uint8Array> {
  const codec = CODECS.find((c) => c.detect(archive.subarray(0, 512)));
  if (!codec) {
    yield archive;
    return;
  }
  const { readable, writable } = codec.decompress();
  const writer = writable.getWriter();
  // A failure here also errors the readable side, which the read below reports.
  writer.write(archive).then(() => writer.close()).catch(() => undefined);
  const reader = readable.getReader();
  let out = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      out += value.length;
      const ratio = out / archive.length;
      if (ratio > TAR_MAX_DECOMPRESSION_RATIO) {
        throw new Error(`max decompression ratio exceeded: ${ratio.toFixed(2)} > ${TAR_MAX_DECOMPRESSION_RATIO}`);
      }
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    await writer.abort().catch(() => undefined);
  }
}

/**
 * Every member a tar archive lists, in archive order, plus:
 * - an `invalid` entry for each header the parser refuses and skips (bad checksum, no name, a
 *   link with no target);
 * - an `invalid` entry for the header where the parser STOPS (`TAR_BAD_ARCHIVE`: a header tar
 *   programs read in different ways). No member after it is listed: none can be read;
 * - a final `trailing` entry when any non-zero byte follows the end-of-archive block.
 *
 * Rejects when the archive cannot be decompressed or expands more than 1000:1.
 */
export async function listTarEntries(archive: Uint8Array): Promise<ArchiveEntryInfo[]> {
  const out: ArchiveEntryInfo[] = [];
  const parser = new Parser({
    onwarn: (code, _message, data) => {
      if (code === "TAR_ENTRY_INVALID") out.push({ path: headerPath(data), kind: "invalid" });
    },
  });
  // Every event the parser has input for; true once it reports the end of the archive.
  const drain = (): boolean => {
    for (let ev = parser.next(); ev; ev = parser.next()) {
      if (ev.type === "entry") out.push({ path: ev.entry.path, kind: tarEntryKind(ev.entry.type) });
      else if (ev.type === "end") return true;
    }
    return false;
  };

  let given = 0; // tar-stream bytes given to the parser
  let ended = false;
  try {
    for await (const chunk of tarStream(archive)) {
      if (ended) {
        if (!allZero(chunk, 0)) return [...out, TRAILING];
        continue;
      }
      const start = given;
      given += chunk.length;
      parser.push(chunk);
      // Before end(), the parser only ends at an all-zero block, which is in this chunk (it is
      // drained after every push). `offset` is just past that block; the parser drops the rest.
      if (drain()) {
        ended = true;
        if (!allZero(chunk, parser.offset - start)) return [...out, TRAILING];
      }
    }
    if (!ended) {
      parser.end();
      drain();
    }
  } catch (e) {
    const er = e as TarError;
    if (er.tarCode !== "TAR_BAD_ARCHIVE") throw e;
    out.push({ path: headerPath(er), kind: "invalid" });
  }
  return out;
}
