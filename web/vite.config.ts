import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// The worker's version is a hash of the files it keeps (and of the page that loads them): a new build is a new worker.
const swVersion = () => ({
  name: "sw-version",
  apply: "build" as const,
  closeBundle: { order: "post" as const, handler() {
    const h = createHash("sha256");
    for (const f of ["index.html", "app.js", "styles.css", "font.woff2", "manifest.webmanifest"]) h.update(readFileSync(`dist/${f}`));
    const sw = readFileSync("dist/sw.js", "utf8");
    if (!sw.includes("__BUILD__")) throw new Error("dist/sw.js has no __BUILD__");
    writeFileSync("dist/sw.js", sw.replace("__BUILD__", h.digest("hex").slice(0, 16)));
  } },
});

// Fixed names, one file per type: botd embeds web/dist/{index.html,app.js,styles.css} (+ public/) with include_bytes!.
export default defineConfig({
  plugins: [svelte(), swVersion()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { output: { entryFileNames: "app.js", assetFileNames: (a) => (a.names?.some((n) => n.endsWith(".css")) ? "styles.css" : "[name][extname]") } },
  },
  server: { proxy: { "/api": `http://127.0.0.1:${process.env.PORT ?? 3000}` } },
});
