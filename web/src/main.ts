import "./tokens.css";
import "./ui.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { store } from "./lib/store.svelte.ts";
import "./motion.css"; // last: its transitions refine the ones above

mount(App, { target: document.getElementById("app")! });
store.start();
