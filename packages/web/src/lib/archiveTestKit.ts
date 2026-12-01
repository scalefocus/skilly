// Test-only builders for the §6 archive entry check: zip and tar.gz bundles carrying symlinks,
// hard links, special files and `..` names, built in memory so no test needs a filesystem that
// can hold a symlink (Windows CI) or a privileged process (device nodes).
import { gzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import { Header } from "tar";

export const skillMd = (slug: string, extra = "") =>
  Buffer.from(`---\nname: ${slug}\ndescription: archive entry check fixture${extra}\n---\n\n# ${slug}\n`);

export type ZipSpec = {
  path: string;
  body?: string | Buffer;
  /** Full Unix mode (type + permission bits), stored in the high 16 bits of the external attributes. */
  mode?: number;
  /** The "made by" host byte: 3 = Unix (default), 0 = MS-DOS/FAT. */
  host?: number;
};

/** A zip whose entries carry exactly the given modes (adm-zip's addFile masks the type bits). */
export function zipWith(entries: ZipSpec[]): Buffer {
  const zip = new AdmZip();
  for (const e of entries) {
    const entry = zip.addFile(e.path, Buffer.isBuffer(e.body) ? e.body : Buffer.from(e.body ?? ""));
    // addFile rewrites `..` and `\` out of the name (adm-zip's zipnamefix); a hostile archive's
    // names are stored raw, and adm-zip READS them back raw — so put the raw name back.
    entry.entryName = e.path;
    entry.attr = e.mode === undefined ? 0 : ((e.mode << 16) >>> 0);
    entry.header.made = ((e.host ?? 3) << 8) | 20;
  }
  return zip.toBuffer();
}

export type TarSpec = {
  path: string;
  /** node-tar type name: File, Directory, SymbolicLink, Link, FIFO, CharacterDevice, … */
  type?: string;
  linkpath?: string;
  body?: string | Buffer;
};

function tarMember(e: TarSpec): Buffer {
  const body = e.body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(e.body) ? e.body : Buffer.from(e.body);
  const header = new Header({
    path: e.path,
    type: (e.type ?? "File") as never,
    linkpath: e.linkpath,
    size: body.length,
    mode: e.type === "Directory" ? 0o755 : 0o644,
    uid: 0,
    gid: 0,
    mtime: new Date(0),
  });
  const block = Buffer.alloc(512);
  header.encode(block, 0);
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([block, body, pad]);
}

/** A gzipped ustar archive of the given members (plus the two end-of-archive blocks). */
export function tarGzWith(entries: TarSpec[], opts: { raw?: Buffer[]; noEnd?: boolean } = {}): Buffer {
  const parts = entries.map(tarMember);
  if (opts.raw) parts.push(...opts.raw);
  if (!opts.noEnd) parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

/** A 512-byte tar header block with a corrupted checksum — the parser rejects and skips it. */
export function corruptHeaderBlock(path: string): Buffer {
  const header = new Header({ path, type: "File" as never, size: 0, mode: 0o644, uid: 0, gid: 0, mtime: new Date(0) });
  const block = Buffer.alloc(512);
  header.encode(block, 0);
  block.write("0000000\0", 148, "ascii"); // checksum field
  return block;
}
