const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const watch = process.argv.includes("--watch");

function copyCodicons() {
  const srcDir = path.join(__dirname, "node_modules", "@vscode", "codicons", "dist");
  const dstDir = path.join(__dirname, "media", "codicons");
  if (fs.existsSync(srcDir)) {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const fname of ["codicon.css", "codicon.ttf"]) {
      const src = path.join(srcDir, fname);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(dstDir, fname));
      }
    }
  }

  const elkWorkerSrc = path.join(__dirname, "node_modules", "elkjs", "lib", "elk-worker.min.js");
  const elkWorkerDst = path.join(__dirname, "media", "elk-worker.min.js");
  if (fs.existsSync(elkWorkerSrc)) {
    fs.mkdirSync(path.dirname(elkWorkerDst), { recursive: true });
    fs.copyFileSync(elkWorkerSrc, elkWorkerDst);
  }
}

async function main() {
  copyCodicons();

  const extCtx = await esbuild.context({
    entryPoints: ["src/extension.ts"],
    bundle: true,
    format: "cjs",
    minify: false,
    sourcemap: true,
    sourcesContent: false,
    platform: "node",
    outfile: "dist/extension.js",
    external: ["vscode"],
    logLevel: "info",
  });

  const webCtx = await esbuild.context({
    entryPoints: ["src/webview/schematicRenderer.ts"],
    bundle: true,
    format: "iife",
    globalName: "VerifSchematic",
    minify: false,
    sourcemap: false,
    platform: "browser",
    outfile: "media/schematic.bundle.js",
    logLevel: "info",
  });

  if (watch) {
    await Promise.all([extCtx.watch(), webCtx.watch()]);
  } else {
    await Promise.all([extCtx.rebuild(), webCtx.rebuild()]);
    await Promise.all([extCtx.dispose(), webCtx.dispose()]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
