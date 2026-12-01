// e2e: SKILLY_SPEC.md §6 *Clean archives only* against the live dev stack. A bundle whose archive
// holds a symbolic link, hard link or traversal name is refused by both hosted upload doors — the
// single-shot POST /api/uploads and the chunked finaliser — with the ordinary 422 `invalid bundle`
// response, so it is never stored and can never be downloaded.
//
// API-driven (page.request shares the signed-in cookie jar). A refused upload writes nothing — no
// artifact object, scan report or proposal — so the spec leaves no state behind (PARALLEL).
import { gzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import { test, expect, devSignIn } from "./fixtures";

const SLUG = "bundle-links-e2e-fixture";
const SKILL_MD = Buffer.from(`---\nname: ${SLUG}\ndescription: §6 clean-archive e2e fixture (never stored)\n---\n# ${SLUG}\n`);

/** A .skill (zip) whose second entry is a Unix symlink to /etc/passwd. */
function zipWithSymlink(): Buffer {
  const zip = new AdmZip();
  zip.addFile("SKILL.md", SKILL_MD);
  zip.addFile("scripts/evil-link", Buffer.from("/etc/passwd"));
  const link = zip.getEntry("scripts/evil-link")!;
  link.header.made = (3 << 8) | 20; // made on Unix
  link.header.attr = (0o120777 << 16) >>> 0; // S_IFLNK | 0777
  return zip.toBuffer();
}

function tarHeader(name: string, type: string, size = 0, linkname = ""): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100, 8, "ascii");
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

/** A .tar.gz with a hard link and a `..` entry next to a valid SKILL.md. */
function tarWithHardLinkAndTraversal(): Buffer {
  const body = Buffer.concat([SKILL_MD, Buffer.alloc(512 - (SKILL_MD.length % 512), 0)]);
  return gzipSync(Buffer.concat([
    tarHeader("SKILL.md", "0", SKILL_MD.length), body,
    tarHeader("scripts/hard", "1", 0, "SKILL.md"),
    tarHeader("../escape.txt", "0", 0),
    Buffer.alloc(1024, 0),
  ]));
}

test("single-shot upload refuses a .skill holding a symbolic link (422, nothing stored)", async ({ page }) => {
  await devSignIn(page);
  const res = await page.request.post("/api/uploads", {
    multipart: {
      bundle: { name: `${SLUG}.skill`, mimeType: "application/zip", buffer: zipWithSymlink() },
      skillSlug: SLUG,
    },
  });
  expect(res.status(), await res.text()).toBe(422);
  const body = await res.json();
  expect(body.error).toBe("invalid bundle");
  expect(body.details).toEqual(['symbolic link not allowed: "scripts/evil-link"']);
  expect(body.artifactObjectKey).toBeUndefined();
});

test("chunked upload refuses a .tar.gz holding a hard link and a `..` entry at completion", async ({ page }) => {
  await devSignIn(page);
  const bundle = tarWithHardLinkAndTraversal();
  const start = await page.request.post("/api/uploads/chunked", {
    data: { skillSlug: SLUG, filename: `${SLUG}.tar.gz`, totalBytes: bundle.length },
  });
  expect(start.status(), await start.text()).toBe(201);
  const { uploadId } = await start.json();
  const put = await page.request.put(`/api/uploads/chunked/${uploadId}/parts/0`, {
    headers: { "content-type": "application/octet-stream" },
    data: bundle,
  });
  expect(put.ok(), await put.text()).toBeTruthy();

  const complete = await page.request.post(`/api/uploads/chunked/${uploadId}/complete`);
  expect(complete.status(), await complete.text()).toBe(422);
  const body = await complete.json();
  expect(body.error).toBe("invalid bundle");
  expect(body.details).toEqual(['hard link not allowed: "scripts/hard"', 'unsafe path: "../escape.txt"']);
});
