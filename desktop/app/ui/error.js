document.getElementById("m").textContent = new URLSearchParams(location.search).get("m") || "";
document.getElementById("f").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try { await window.__TAURI__.core.invoke("change_address"); }
  catch (err) { document.getElementById("e").textContent = String(err); }
});
