# 0006: The web app is written in Svelte 5 and TypeScript, built by Vite

Date: 2026-12-18. Status: accepted.

## Decision

- The browser UI in `web/` moves to Svelte 5 + TypeScript, compiled by Vite. No SvelteKit, no router, no UI or state library.
- This is an exception to "Rust first": server, adapters, computer daemon and CLI stay Rust. The browser is still the only place with JS, now compiled from Svelte/TS.
- Node is needed only to build. `npm --prefix web ci --ignore-scripts && npm --prefix web run build` writes `web/dist/` (fixed names: `index.html`, `app.js`, `styles.css`, plus `public/`, including the UI font `font.woff2`, OFL). `botd` embeds `web/dist/` with `include_bytes!` and needs no Node at run time.
- `web/dist/` is not committed. `cargo build` without it fails on the missing path, on purpose. `prepare.sh` builds the UI before cargo, under the same lock.
- Versions are pinned exactly in `package.json`, `package-lock.json` is committed, installs run with `--ignore-scripts`. Updates are their own commit, reviewed.
- Same behavior as before: the store (`web/src/lib/store.svelte.ts`) ports the old client's reads, update order, reconnects and retries one to one.
- New look, decided 2026-12-18: "Graphite & Signal". `web/src/tokens.css` + `web/src/ui.css` are the one global stylesheet; components use their classes, no `<style>` blocks.
- Amended 2026-12-19: components may keep a scoped `<style>` block for their own layout, with tokens only (no colour values, sizes from the scale). Shared patterns stay in `ui.css`. Why: 27 components already did, Svelte scoping keeps those rules from leaking, and moving them gains nothing for the user. Rules: `web/DESIGN.md` §8.

## Why

- The UI grew to hand-written string rendering and manual `render*()` calls. State bugs ("view not updated") and focus loss need `write()`/`place()` workarounds. Keyed `{#each}` and reactive state remove them.
- TypeScript types the `/api/*` payloads.
- Svelte compiles to small code (a few KB of runtime), with no virtual DOM.

## Limits

- Node and a npm supply chain are now needed to build. Mitigation: lockfile, exact versions, `--ignore-scripts`, build under `prepare.sh`.
- The fork can no longer take `web/` changes from upstream. Upstream server changes are cherry-picked, web changes are rewritten by hand. UI contributions to upstream are no longer possible.
- A worktree without `web/dist` does not compile `botd`. See the README.
