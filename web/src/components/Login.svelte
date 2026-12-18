<script lang="ts">
  // The login page: AUTH_PASSWORD, then an HttpOnly cookie from botd. A real form (password managers fill and save it);
  // the password goes in the request body, never in the URL. MWG: autofill-sign-in-form, forms, accessibility.
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";

  let password = $state("");
  let remember = $state(false);
  let show = $state(false);
  let busy = $state(false);
  let error = $state("");
  let wait = $state(0); // seconds until botd takes another try
  let input: HTMLInputElement;
  let timer: ReturnType<typeof setInterval> | undefined;
  const NOT_KEPT = "Signed in, but this browser didn't keep the login. Open SuperBot over HTTPS (or at localhost on its own computer).";

  $effect(() => { input.focus(); return () => clearInterval(timer); });

  function countdown(secs: number) {
    wait = secs;
    clearInterval(timer);
    timer = setInterval(() => { if (--wait <= 0) { clearInterval(timer); input.focus(); } }, 1000);
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || wait > 0) return;
    busy = true;
    error = "";
    try {
      await api.login(password, remember);
      // The browser drops a Secure cookie on a plain-HTTP page that isn't this machine: say so instead of looping.
      if (!(await api.getSession()).ok) throw new Error(NOT_KEPT);
      password = "";
      store.enter();
    } catch (err) {
      const { status, retryAfter } = err as { status?: number; retryAfter?: number };
      if (status === 429 && retryAfter) countdown(retryAfter);
      const msg = err instanceof Error ? err.message : String(err);
      error = status === 401 ? "Wrong password. Try again." : status === 429 ? `Too many attempts. Wait ${retryAfter} seconds, then try again.`
        : status ? `Couldn't sign in: ${msg}` : msg === NOT_KEPT ? msg : "Couldn't reach SuperBot. Check the connection and try again.";
      busy = false;
      input.select();
    }
  }
</script>

<main class="login">
  <form class="card" method="post" action="/api/login" aria-labelledby="login-title" onsubmit={submit}>
    <svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="var(--signal)" /><rect x="6" y="10" width="20" height="13" rx="6.5" fill="var(--visor)" /><circle cx="12.5" cy="16.5" r="2.2" fill="var(--signal)" /><circle cx="19.5" cy="16.5" r="2.2" fill="var(--signal)" /></svg>
    <h1 id="login-title">Sign in to SuperBot</h1>
    <p class="sub">Your team is waiting. Use the password set on the server.</p>
    <!-- For password managers: a password-only form still needs a username to save it under. -->
    <input type="text" name="username" autocomplete="username" value="SuperBot" hidden readonly />
    <label for="login-password">Password</label>
    <div class="pw">
      <input bind:this={input} bind:value={password} id="login-password" name="password" type={show ? "text" : "password"} autocomplete="current-password"
        required spellcheck="false" autocapitalize="off" enterkeyhint="go" aria-invalid={error ? "true" : undefined} aria-describedby="login-error" />
      <button type="button" class="btn-ghost sm" aria-pressed={show} aria-controls="login-password" onclick={() => (show = !show)}>{show ? "Hide" : "Show"}<span class="sr-only"> password</span></button>
    </div>
    <label class="remember"><input type="checkbox" bind:checked={remember} name="remember" /> Keep me signed in on this device</label>
    <p id="login-error" class="err" aria-live="assertive">{error}</p>
    <button type="submit" class="go" disabled={busy || wait > 0}>
      {wait > 0 ? `Try again in ${wait} s` : busy ? "Signing in…" : "Sign in"}
    </button>
  </form>
</main>
