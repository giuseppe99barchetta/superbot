// Approve on a card with a title like this asks first. A false positive costs one extra tap; a miss is as before.
const RISKY = /\b(delete|remove|rm -|drop|truncate|reset|force|overwrite|wipe|purge|deploy|push|merge|publish|send|pay|elimina|cancella|rimuovi|sovrascriv|pubblica|invia|paga|riavvia|restart|shutdown|update)/;

export function risky(title: string): boolean {
  return RISKY.test(title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
}
