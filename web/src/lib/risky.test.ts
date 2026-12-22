import { test } from "node:test";
import assert from "node:assert/strict";
import { risky } from "./risky.ts";

test("what can't be undone asks first, in English and Italian", () => {
  for (const t of ["Delete old logs", "Elimina il branch", "Deploy", "git push", "Update to v1.2", "RIAVVIA il server", "Run rm -rf /tmp/x", "Sovrascrivi il file",
    "sudo systemctl daemon-reload", "chmod 600 on the key file", "Reboot the test machine", "Install the new package", "Disable the nightly job", "Move the photos to the other disk",
    "Rename the main folder", "Svuota il cestino", "Sposta la cartella delle foto", "Installa il pacchetto", "Disattiva l'allarme", "Ripristina la copia di ieri", "Modifica la configurazione", "Approva la spesa",
    "Replying to the customer with the new price", "Pay the invoice of the hosting", "Buy the domain for a year", "Transfer 20 euro to the shared account", "Revoke the old access", "Manda la mail ai clienti", "Rispondi all'annuncio", "È ora: cancellare tutto?"])
    assert.equal(risky(t), true, t);
});
test("harmless titles go with one tap", () => {
  for (const t of ["Read the docs", "Summarize", "Set the night temperature to 18°", "Look at the page again", "Leggi il registro", "Use the second photo", ""]) assert.equal(risky(t), false, t);
});
test("a title too long to read at a glance asks, whatever it says", () => {
  assert.equal(risky(`Look at ${"the page ".repeat(13)}`), true);
  assert.equal(risky("a".repeat(120)), false);
});
