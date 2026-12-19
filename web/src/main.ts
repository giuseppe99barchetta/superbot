import "./tokens.css";
import "./ui.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { store } from "./lib/store.svelte.ts";
import * as desktop from "./lib/desktop.ts";
import * as notify from "./lib/notify.ts";
import { followViewport } from "./lib/viewport.ts";
import { followChrome } from "./lib/chrome.ts";
import * as push from "./lib/push.ts";
import { register } from "./lib/sw.ts";
import "./motion.css"; // last: its transitions refine the ones above

mount(App, { target: document.getElementById("app")! });
followViewport();
followChrome();
store.start();
desktop.watch(store);
notify.watch(store);
register(store);
push.watchPresence(() => store.auth === "in");
