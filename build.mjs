import { build } from "esbuild";
import { readFile } from "node:fs/promises";
await build({
  entryPoints: ["worker.mjs"],
  format: "esm",
  bundle: true,
  platform: "browser",
  target: "es2022",
  loader: { ".html": "text" },
  outfile: "dist/server/index.js",
  plugins: [
    {
      name: "ui",
      setup(b) {
        b.onLoad({ filter: /app\.js\.txt$/ }, async () => ({
          contents: await readFile("public/app.js", "utf8"),
          loader: "text",
        }));
        b.onResolve({ filter: /app\.js\.txt$/ }, () => ({
          path: process.cwd() + "/public/app.js.txt",
        }));
      },
    },
  ],
});
