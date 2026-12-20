<script lang="ts">
  // The only file both Developers touch: one component per line.
  import { store } from "./lib/store.svelte.ts";
  import ConnBanner from "./components/ConnBanner.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import Chat from "./components/Chat.svelte";
  import Today from "./components/Today.svelte";
  import TasksView from "./components/TasksView.svelte";
  import TeamView from "./components/TeamView.svelte";
  import SearchView from "./components/SearchView.svelte";
  import Workspace from "./components/Workspace.svelte";
  import Resize from "./components/Resize.svelte";
  import Details from "./components/Details.svelte";
  import Screen from "./components/Screen.svelte";
  import SettingsView from "./components/SettingsView.svelte";
  import CommandPalette from "./components/CommandPalette.svelte";
  import Toasts from "./components/Toasts.svelte";
  import TitleBar from "./components/TitleBar.svelte";
  import Login from "./components/Login.svelte";
  import DebugPanel from "./components/DebugPanel.svelte";
  import ConfirmDialog from "./components/ConfirmDialog.svelte";
  import RecallPanel from "./components/RecallPanel.svelte";
</script>

<TitleBar />
{#if store.auth === "login"}<Login />
{:else if store.auth === "in"}
<ConnBanner />
<div class="app" class:is-stale={!store.online || store.stale} class:compact={store.compact} class:collapsed={store.collapsed && !store.phone} data-view={store.pane}>
  <Sidebar />
  <div class="scrim" aria-hidden="true"></div>
  {#if store.view === "workspace"}<Workspace />{:else if store.view === "inbox"}<Today />{:else if store.view === "tasks"}<TasksView />{:else if store.view === "team"}<TeamView />{:else if store.view === "search"}<SearchView />{:else}<Chat />{/if}
  {#if store.panel === "details"}<Details />{:else if store.panel === "screen"}<Screen />{/if}
  <Resize />
</div>
<SettingsView />
<CommandPalette />
{/if}
<ConfirmDialog />
<RecallPanel />
<Toasts />
<DebugPanel />
