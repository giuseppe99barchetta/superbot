// node --test: compiles *.svelte.ts (runes) the way Vite does, so the store's tests run on the real code.
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import { compileModule } from "svelte/compiler";

registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".svelte.ts")) return next(url, context);
    const { js } = compileModule(stripTypeScriptTypes(readFileSync(new URL(url), "utf8")), { filename: url, generate: "client" });
    return { format: "module", source: js.code, shortCircuit: true };
  },
});
