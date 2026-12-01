// Test-only archive builders (SKILLY_SPEC.md §6 *Clean archives only*). Hand-written tar headers
// and patched zip attributes reproduce what a hostile bundle carries — symbolic and hard links,
// devices, FIFOs, unknown types, pax name overrides, absolute and `..` names — without creating any
// of them on disk (which would need privileges on Windows and could escape a temp dir).
import { gzipSync } from "node:zlib";
import AdmZip from "adm-zip";

export interface TarFixtureEntry {
  name: string;
  /** Tar type flag: "0" file (default), "1" hard link, "2" symlink, "3" char dev, "5" dir, "6" FIFO… */
  type?: string;
  body?: Buffer | string;
  linkname?: string;
  /** Pax extended-header records written just before this entry (e.g. `{ path: "…" }`). */
  pax?: Record<string, string>;
  mode?: number;
}

function header(name: string, size: number, type: string, linkname = "", mode = 0o644): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(name.slice(0, 100), 0, 100, "utf8");
  h.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  h.write("0000000\0", 108, 8, "ascii");
  h.write("0000000\0", 116, 8, "ascii");
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  h.write("14000000000\0", 136, 12, "ascii");
  h.write("        ", 148, 8, "ascii");
  h.write(type, 156, 1, "ascii");
  h.write(linkname, 157, 100, "utf8");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return h;
}

const pad = (b: Buffer): Buffer => (b.length % 512 ? Buffer.concat([b, Buffer.alloc(512 - (b.length % 512), 0)]) : b);

function paxBody(records: Record<string, string>): Buffer {
  let out = "";
  for (const [k, v] of Object.entries(records)) {
    const rest = ` ${k}=${v}\n`;
    let len = rest.length + 1;
    while (String(len).length + rest.length !== len) len = String(len).length + rest.length;
    out += `${len}${rest}`;
  }
  return Buffer.from(out, "utf8");
}

/** A gzipped tarball holding exactly the given entries, in order. */
export function tarGz(entries: TarFixtureEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    if (e.pax) {
      const body = paxBody(e.pax);
      blocks.push(header("PaxHeader/entry", body.length, "x"), pad(body));
    }
    const body = typeof e.body === "string" ? Buffer.from(e.body) : (e.body ?? Buffer.alloc(0));
    const type = e.type ?? "0";
    const carriesBody = type === "0" || type === "7";
    blocks.push(header(e.name, carriesBody ? body.length : 0, type, e.linkname ?? "", e.mode));
    if (carriesBody && body.length) blocks.push(pad(body));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

export interface ZipFixtureEntry {
  name: string;
  body?: Buffer | string;
  /** Full Unix mode (type + permissions), written to the high 16 bits of the external attributes. */
  mode?: number;
}

/** A zip holding the given entries. A `mode` makes the entry a Unix-made one with that mode. */
export function zip(entries: ZipFixtureEntry[]): Buffer {
  const z = new AdmZip();
  entries.forEach((e, i) => {
    const placeholder = `entry-${i}`;
    z.addFile(placeholder, typeof e.body === "string" ? Buffer.from(e.body) : (e.body ?? Buffer.alloc(0)));
    const entry = z.getEntry(placeholder)!;
    // addFile normalises names; set the raw one afterwards so `..`, `/` and `\` names survive.
    entry.entryName = e.name;
    if (e.mode !== undefined) {
      entry.header.made = (3 << 8) | 20; // host: Unix
      entry.header.attr = ((e.mode << 16) >>> 0);
    }
  });
  return z.toBuffer();
}

/** Rewrite the LOCAL file header name of the entry whose central name is `central` (same length). */
export function patchZipLocalName(buf: Buffer, central: string, local: string): Buffer {
  if (Buffer.byteLength(central) !== Buffer.byteLength(local)) throw new Error("names must have the same byte length");
  const out = Buffer.from(buf);
  const entry = new AdmZip(out).getEntry(central);
  if (!entry) throw new Error(`no entry ${central}`);
  out.write(local, entry.header.offset + 30, "utf8");
  return out;
}

export const SKILL_MD = (slug: string) => `---\nname: ${slug}\ndescription: archive fixture\n---\n# ${slug}\n`;
