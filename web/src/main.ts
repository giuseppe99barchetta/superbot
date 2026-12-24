import "./tokens.css";
import "./ui.css";
import "./bridge.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { store } from "./lib/store.svelte.ts";
import * as desktop from "./lib/desktop.ts";
import * as notify from "./lib/notify.ts";
import { hist } from "./lib/nav.ts";
import { navlog } from "./lib/navlog.ts";
import { followViewport } from "./lib/viewport.ts";
import { followChrome } from "./lib/chrome.ts";
import * as push from "./lib/push.ts";
import { register } from "./lib/sw.ts";
import "./motion.css"; // last: its transitions refine the ones above

document.addEventListener("touchstart", () => {}, { passive: true }); // iOS Safari applies :active (press feedback) only with a touch listener
if (navlog.wanted()) navlog.start(hist); // first: the start of the app is in it
mount(App, { target: document.getElementById("app")! });
followViewport();
followChrome();
store.start();
desktop.watch(store);
notify.watch(store);
register(store);
push.watchPresence(() => store.auth === "in");
