// Extract an uploaded skill bundle into BundleEntry[] for validation/scanning at upload.
// Supports .tar.gz/.tgz (gzip) and .zip/.skill (zip), detected by magic bytes; a single
// common wrapper directory is stripped. SKILLY_SPEC.md §6.
import { mkdtemp, rm, readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { create, extract, Parser, type ReadEntry } from "tar";
import AdmZip from "adm-zip";
import {
  detectArchive,
  stripCommonPrefix,
  isJunkEntry,
  isSafeRelativePath,
  tarEntryKind,
  zipEntryKind,
  MAX_ARCHIVE_ENTRIES_LISTED,
  type ArchiveEntryHeader,
  type ArchiveEntryKind,
  type BundleEntry,
} from "@skilly/shared";

// Decompression-bomb guards: a small archive can expand to many GB. Cap the cumulative
// uncompressed size and entry count, and refuse non-regular entries (symlinks/devices →
// path-traversal). The blocking validator enforces a stricter 10 MB later; these just bound
// what we materialize. SKILLY_SPEC.md §6, §14.
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 2000;

async function walk(dir: string, base: string, out: BundleEntry[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) await walk(abs, base, out);
    else if (entry.isFile()) {
      const rel = relative(base, abs).split(sep).join("/");
      if (!isJunkEntry(rel)) out.push({ path: rel, bytes: await readFile(abs) });
    }
  }
}

async function extractTarGz(targz: Buffer, maxTotalBytes: number): Promise<BundleEntry[]> {
  const dir = await mkdtemp(join(tmpdir(), "skilly-upload-"));
  try {
    const archive = join(dir, "bundle.tgz");
    await writeFile(archive, targz);
    const dest = join(dir, "out");
    await mkdir(dest, { recursive: true });

    let total = 0;
    let count = 0;
    let exceeded = false;
    await extract({
      file: archive,
      cwd: dest,
      strip: 0,
      // entry.size comes from the tar header (known before write), so we cap BEFORE extracting.
      filter: (_p, entry) => {
        const e = entry as unknown as { type?: string; size?: number };
        if (e.type && e.type !== "File" && e.type !== "Directory") return false; // block symlinks/links/devices
        if (e.type === "Directory") return true;
        count += 1;
        total += e.size ?? 0;
        if (count > MAX_ENTRIES || total > maxTotalBytes) { exceeded = true; return false; }
        return true;
      },
    });
    if (exceeded) throw new Error("bundle exceeds size/entry limits");

    const files: BundleEntry[] = [];
    await walk(dest, dest, files);
    return files;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function extractZip(buf: Buffer, maxTotalBytes: number): BundleEntry[] {
  const zip = new AdmZip(buf);
  const out: BundleEntry[] = [];
  let total = 0;
  let count = 0;
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    count += 1;
    if (count > MAX_ENTRIES) throw new Error("bundle exceeds size/entry limits");
    // The DECLARED size (e.header.size) is attacker-controlled and can lie, so check it as a
    // cheap pre-filter, then enforce the cap again on the ACTUAL decompressed length — a zip
    // bomb that declares a tiny size still trips here before we accumulate it. Audit P1 (M-3).
    if (total + e.header.size > maxTotalBytes) throw new Error("bundle exceeds size/entry limits");
    const data = e.getData();
    total += data.length;
    if (total > maxTotalBytes) throw new Error("bundle exceeds size/entry limits");
    const path = e.entryName.split("\\").join("/");
    if (!isJunkEntry(path)) out.push({ path, bytes: data });
  }
  return out;
}

/** Fallback archive kind from a filename when magic-byte sniffing is inconclusive. A `.skill`
 *  bundle is a zip (Claude/agent exports), as is `.zip`; tarball extensions map to gzip. */
function kindFromExtension(filename?: string): "gzip" | "zip" | null {
  const name = (filename ?? "").toLowerCase();
  if (name.endsWith(".skill") || name.endsWith(".zip")) return "zip";
  if (name.endsWith(".tgz") || name.endsWith(".tar.gz") || name.endsWith(".gz") || name.endsWith(".tar")) return "gzip";
  return null;
}

export async function extractBundle(archive: Buffer, filename?: string, maxTotalBytes: number = MAX_TOTAL_BYTES): Promise<BundleEntry[]> {
  // Prefer magic bytes (authoritative). Only when the header isn't a recognized gzip/zip
  // signature do we fall back to the filename extension — so a `.skill` export whose bytes don't
  // sniff cleanly is still treated as the zip it is, instead of "unsupported archive". §6.
  // `maxTotalBytes` caps cumulative UNCOMPRESSED size (decompression-bomb guard); callers serving
  // larger configured upload limits raise it so a within-limit bundle isn't pre-rejected.
  const kind = archiveKindOf(archive, filename);
  const files = kind === "gzip" ? await extractTarGz(archive, maxTotalBytes) : extractZip(archive, maxTotalBytes);
  return stripCommonPrefix(files);
}

function archiveKindOf(archive: Buffer, filename?: string): "gzip" | "zip" {
  const kind = detectArchive(archive) ?? kindFromExtension(filename);
  if (!kind) throw new Error("unsupported archive (expected .tar.gz, .zip, or .skill)");
  return kind;
}

// ── Entry headers (§6 *Clean archives only*) ─────────────────────────────────────────────────────
// What the archive itself declares, entry by entry — including the links, special files and
// traversal names the extractor above silently skips or rewrites. Every decision about these
// headers is made by the shared classifier (`@skilly/shared` archive.ts).

export interface ArchiveListing {
  kind: "gzip" | "zip";
  entries: ArchiveEntryHeader[];
}

const LIMIT_ERROR = "bundle exceeds size/entry limits";

/** List every entry of a bundle archive by its headers. No file content is materialised. */
export async function listArchiveEntries(archive: Buffer, filename?: string): Promise<ArchiveListing> {
  const kind = archiveKindOf(archive, filename);
  return { kind, entries: kind === "gzip" ? await listTarGz(archive) : listZip(archive) };
}

function listZip(buf: Buffer): ArchiveEntryHeader[] {
  // getEntries() reads the central directory only; nothing is decompressed.
  const all = new AdmZip(buf).getEntries();
  if (all.length > MAX_ARCHIVE_ENTRIES_LISTED) throw new Error(LIMIT_ERROR);
  return all.map((e) => {
    const names = [e.entryName];
    const local = zipLocalName(buf, e.header.offset);
    if (local !== null && local !== e.entryName) names.push(local);
    return { names, kind: zipEntryKind(e.header.attr, e.isDirectory) };
  });
}

/** The entry's name as its LOCAL file header spells it — streaming extractors read this one, not
 *  the central directory. Null when the header is not where the central directory says. */
function zipLocalName(buf: Buffer, offset: number): string | null {
  if (offset < 0 || offset + 30 > buf.length || buf.readUInt32LE(offset) !== 0x04034b50) return null;
  const end = offset + 30 + buf.readUInt16LE(offset + 26);
  return end > buf.length ? null : buf.toString("utf8", offset + 30, end);
}

function listTarGz(buf: Buffer): Promise<ArchiveEntryHeader[]> {
  return new Promise((resolve, reject) => {
    const entries: ArchiveEntryHeader[] = [];
    let overLimit = false;
    const record = (entry: ReadEntry, kind: ArchiveEntryKind) => {
      if (entries.length >= MAX_ARCHIVE_ENTRIES_LISTED) { overLimit = true; return; }
      entries.push({ names: [entry.path], kind });
    };
    const parser = new Parser();
    // A recognised entry: classify by type, then discard its body.
    parser.on("entry", (entry: ReadEntry) => { record(entry, tarEntryKind(entry.type)); entry.resume(); });
    // An entry node-tar will not unpack (a type it does not know, or an oversized pax/long-name
    // record): other extractors may still write it, so it is never a clean entry. The parser
    // discards its body itself.
    parser.on("ignoredEntry", (entry: ReadEntry) => record(entry, "special"));
    parser.on("error", reject);
    parser.on("end", () => (overLimit ? reject(new Error(LIMIT_ERROR)) : resolve(entries)));
    parser.end(buf);
  });
}

// ── Sanitised re-pack (§6) ───────────────────────────────────────────────────────────────────────

/**
 * Rebuild an archive from an extracted file list: regular files only, and only names that pass the
 * *Safe entry paths* rule. Unix permission bits are not carried over. Used by the download route
 * for a stored archive that is not clean, and for the pointer `.skill` re-pack.
 */
export async function packBundle(files: BundleEntry[], kind: "gzip" | "zip"): Promise<Buffer> {
  const safe = files.filter((f) => isSafeRelativePath(f.path));
  if (kind === "zip") {
    const zip = new AdmZip();
    for (const f of safe) zip.addFile(f.path, Buffer.from(f.bytes));
    return zip.toBuffer();
  }
  const dir = await mkdtemp(join(tmpdir(), "skilly-repack-"));
  try {
    const root = join(dir, "files");
    for (const f of safe) {
      const target = join(root, ...f.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, f.bytes);
    }
    const out = join(dir, "bundle.tgz");
    // A zip may name the same file twice; the last write won on disk, so pack it once.
    const paths = [...new Set(safe.map((f) => f.path))].sort();
    await create({ gzip: true, file: out, cwd: root, portable: true }, paths);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
