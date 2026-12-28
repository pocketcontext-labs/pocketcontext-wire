import * as esbuild from "esbuild";
import { cpSync, existsSync, mkdirSync } from "node:fs";

const devHotReload = process.env.DEV_HOT_RELOAD === "1" ? "1" : "0";
const define = {
  "process.env.DEV_HOT_RELOAD": JSON.stringify(devHotReload),
};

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

cpSync("manifest.json", "dist/manifest.json");
cpSync("src/popup.html", "dist/popup.html");
console.log(`Built Chrome extension into extension/dist/ (DEV_HOT_RELOAD=${devHotReload})`);
