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

/** One member's raw blocks (header, body, padding), for `tarGzWith`'s `raw` list. */
export function tarMemberBlocks(path: string, body: string): Buffer {
  return tarMember({ path, body });
}

/** A gzipped ustar archive of the given members (plus the two end-of-archive blocks). `raw` goes
 *  before the end blocks, `after` after them. */
export function tarGzWith(entries: TarSpec[], opts: { raw?: Buffer[]; noEnd?: boolean; after?: Buffer[] } = {}): Buffer {
  const parts = entries.map(tarMember);
  if (opts.raw) parts.push(...opts.raw);
  if (!opts.noEnd) parts.push(Buffer.alloc(1024));
  if (opts.after) parts.push(...opts.after);
  return gzipSync(Buffer.concat(parts));
}

/** Rewrite the LOCAL file header name of the zip entry whose central-directory name is `central`
 *  (same byte length), leaving the central directory as it was — what a zip-confusion archive does. */
export function patchZipLocalName(zip: Buffer, central: string, local: string): Buffer {
  if (Buffer.byteLength(central) !== Buffer.byteLength(local)) throw new Error("names must have the same byte length");
  const out = Buffer.from(zip);
  const entry = new AdmZip(out).getEntry(central);
  if (!entry) throw new Error(`no entry ${central}`);
  out.write(local, entry.header.offset + 30, "utf8");
  return out;
}

/** Recompute a ustar header block's checksum after its bytes were edited. */
function resum(block: Buffer): Buffer {
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of block) sum += b;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return block;
}

/** A body-less tar member whose type flag is one node-tar does not recognise (e.g. `Z`). */
export function unknownTypeBlock(path: string, typeFlag: string): Buffer {
  const block = Buffer.alloc(512);
  new Header({ path, type: "File" as never, size: 0, mode: 0o644, uid: 0, gid: 0, mtime: new Date(0) }).encode(block, 0);
  block.write(typeFlag, 156, 1, "ascii");
  return resum(block);
}

/** A pax extended header (`x`) whose body is over node-tar's 1 MB metadata limit, naming the next
 *  member `paxPath`. node-tar 8 stops reading there; tar programs that apply it would rename the
 *  next member. */
export function oversizedPaxBlocks(paxPath: string): Buffer[] {
  const record = (k: string, v: string) => {
    const rest = ` ${k}=${v}\n`;
    let len = rest.length + 1;
    while (String(len).length + rest.length !== len) len = String(len).length + rest.length;
    return `${len}${rest}`;
  };
  const body = Buffer.from(record("path", paxPath) + record("comment", "x".repeat(1024 * 1024 + 16)), "utf8");
  const block = Buffer.alloc(512);
  new Header({ path: "PaxHeader/next", type: "ExtendedHeader" as never, size: body.length, mode: 0o644, uid: 0, gid: 0, mtime: new Date(0) }).encode(block, 0);
  return [block, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
}

/** A 512-byte tar header block with a corrupted checksum — the parser rejects and skips it. */
export function corruptHeaderBlock(path: string): Buffer {
  const header = new Header({ path, type: "File" as never, size: 0, mode: 0o644, uid: 0, gid: 0, mtime: new Date(0) });
  const block = Buffer.alloc(512);
  header.encode(block, 0);
  block.write("0000000\0", 148, "ascii"); // checksum field
  return block;
}
