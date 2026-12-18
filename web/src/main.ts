import "./tokens.css";
import "./ui.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { store } from "./lib/store.svelte.ts";

mount(App, { target: document.getElementById("app")! });
store.start();
