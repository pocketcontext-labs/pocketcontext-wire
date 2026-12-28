import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

const devHotReload = process.env.DEV_HOT_RELOAD === "1" ? "1" : "0";
const define = {
  "process.env.DEV_HOT_RELOAD": JSON.stringify(devHotReload),
};

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function resolveExtensionVersion(rawEnv, fallbackVersion) {
  const raw = String(rawEnv ?? "").trim().replace(/^v/i, "").trim();
  if (!raw) {
    return { version: fallbackVersion, versionName: "" };
  }
  const match = raw.match(/^(\d+(?:\.\d+){0,3})/);
  if (!match) {
    return { version: fallbackVersion, versionName: raw };
  }
  const sanitized = match[1]
    .split(".")
    .map((seg) => {
      const n = Number.parseInt(seg, 10);
      return String(Number.isFinite(n) && n >= 0 ? Math.min(n, 65535) : 0);
    })
    .join(".");
  const hasSuffix = raw !== match[1];
  return {
    version: sanitized,
    versionName: hasSuffix ? raw : "",
  };
}

function collectFiles(rootDir, prefix = "") {
  const out = [];
  const entries = readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push({ rel, abs });
    }
  }
  return out;
}

function buildDeterministicZip(srcDir) {
  const files = collectFiles(srcDir).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  if (files.length === 0) {
    throw new Error(`No files found in ${srcDir} to pack into ZIP`);
  }

  // Fixed DOS timestamp: 1980-01-01 00:00:00
  const dosTime = 0x0000;
  const dosDate = 0x0021;
  const utf8Flag = 0x0800;

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.rel, "utf8");
    const raw = readFileSync(file.abs);
    const crc = crc32(raw);
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? deflated : raw;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(utf8Flag, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(utf8Flag, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, body);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + body.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function verifyZipBuffer(zipPath) {
  const st = statSync(zipPath);
  if (!st.isFile() || st.size < 22) {
    throw new Error(`Invalid extension ZIP at ${zipPath}: size=${st.size}`);
  }
  const buf = readFileSync(zipPath);
  if (buf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error(`Invalid extension ZIP header at ${zipPath}`);
  }
  if (buf.readUInt32LE(buf.length - 22) !== 0x06054b50) {
    throw new Error(`Invalid extension ZIP EOCD at ${zipPath}`);
  }
  return {
    bytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

mkdirSync("dist/icons", { recursive: true });

for (const sz of [16, 48, 128]) {
  const src = `icons/icon${sz}.png`;
  if (!existsSync(src)) {
    throw new Error(`Missing ${src}; run 'node scripts/icons.mjs' from ui/ first.`);
  }
  cpSync(src, `dist/icons/icon${sz}.png`);
}

await esbuild.build({
  entryPoints: {
    content: "src/content.ts",
  },
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  minifySyntax: true,
  sourcemap: false,
  define,
});

await esbuild.build({
  entryPoints: {
    background: "src/background.ts",
    popup: "src/popup.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  minifySyntax: true,
  sourcemap: false,
  define,
});

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const stamped = resolveExtensionVersion(process.env.EXTENSION_VERSION, manifest.version);
manifest.version = stamped.version;
if (stamped.versionName) {
  manifest.version_name = stamped.versionName;
} else {
  delete manifest.version_name;
}
writeFileSync("dist/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
cpSync("src/popup.html", "dist/popup.html");

mkdirSync("bundle", { recursive: true });
const zipBuf = buildDeterministicZip("dist");
const zipPath = "bundle/extension.zip";
writeFileSync(zipPath, zipBuf);
const info = verifyZipBuffer(zipPath);

console.log(
  `Built Chrome extension v${manifest.version_name || manifest.version} into extension/dist/ and ${zipPath} (${info.bytes} bytes, sha256=${info.sha256}, DEV_HOT_RELOAD=${devHotReload})`,
);
