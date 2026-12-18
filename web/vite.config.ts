import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// Fixed names, one file per type: botd embeds web/dist/{index.html,app.js,styles.css} (+ public/) with include_bytes!.
export default defineConfig({
  plugins: [svelte()],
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
