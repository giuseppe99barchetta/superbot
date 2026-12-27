<script lang="ts">
  // The only file both Developers touch: one component per line.
  import { untrack } from "svelte";
  import { store } from "./lib/store.svelte.ts";
  import ConnBanner from "./components/ConnBanner.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import Chat from "./components/Chat.svelte";
  import Bridge from "./components/Bridge.svelte";
  import Office from "./components/Office.svelte";
  import SearchView from "./components/SearchView.svelte";
  import Workspace from "./components/Workspace.svelte";
  import Resize from "./components/Resize.svelte";
  import Details from "./components/Details.svelte";
  import PagePanel from "./components/PagePanel.svelte";
  import Screen from "./components/Screen.svelte";
  import SettingsView from "./components/SettingsView.svelte";
  import CommandPalette from "./components/CommandPalette.svelte";
  import NewProject from "./components/NewProject.svelte";
  import Meeting from "./components/Meeting.svelte";
  import ChangesDialog from "./components/ChangesDialog.svelte";
  import Toasts from "./components/Toasts.svelte";
  import TitleBar from "./components/TitleBar.svelte";
  import Login from "./components/Login.svelte";
  import DebugPanel from "./components/DebugPanel.svelte";
  import ConfirmDialog from "./components/ConfirmDialog.svelte";
  import RecallPanel from "./components/RecallPanel.svelte";
  import SecretDialog from "./components/SecretDialog.svelte";

  let secret = $state<SecretDialog>();
  $effect(() => { const want = store.wantSecret; if (want && secret) untrack(() => { store.wantSecret = null; secret!.open(want); }); });
</script>

<TitleBar />
{#if store.auth === "login"}<Login />
{:else if store.auth === "in"}
<ConnBanner />
<div class="app" class:is-stale={!store.online || store.stale} class:compact={store.compact} class:page-over={store.pageOver} class:collapsed={store.collapsed && !store.phone} data-view={store.pane}>
  <Sidebar />
  <div class="scrim" aria-hidden="true"></div>
  {#if store.view === "workspace"}<Workspace />{:else if store.view === "bridge"}<Bridge />{:else if store.view === "office"}<Office />{:else if store.view === "search"}<SearchView />{:else}<Chat />{/if}
  {#if store.panel === "details"}<Details />{:else if store.panel === "screen"}<Screen />{:else if store.panel === "page" && store.pageOpen}{#key store.pageOpen.id}<PagePanel />{/key}{/if}
  <Resize />
</div>
<SettingsView />
<CommandPalette />
<NewProject />
<Meeting />
<ChangesDialog />
<SecretDialog bind:this={secret} />
{/if}
<ConfirmDialog />
<RecallPanel />
<Toasts />
<DebugPanel />
