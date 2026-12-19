const f = document.getElementById("f"), e = document.getElementById("e");
f.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  e.textContent = "";
  try { await window.__TAURI__.core.invoke("save_url", { url: document.getElementById("u").value }); }
  catch (err) { e.textContent = String(err); }
});
