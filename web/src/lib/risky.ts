// Approve on a card with a title like this asks first. The Bot wrote the title, so in doubt it asks: a false positive
// costs one extra tap, a miss could cost what can't be undone. Word starts, English and Italian; too long to take in at a glance counts too.
const RISKY = new RegExp(`\\b(?:${[
  "delet|remov|rm\\b|eras|drop|destroy|truncat|reset|revert|rollback|roll back|forc|overwrit|replac|wipe|purg|clean|clear|format|kill|stop|terminat|revok|uninstall|prune",
  "deploy|releas|push|merg|publish|send|sent|post|repl(?:y|ies)|e-?mail|share|upload|transfer|submit|tweet",
  "pay|buy|purchas|order|subscrib|renew|charg|refund|sell|book",
  "sudo|chmod|chown|root|reboot|restart|shut|power|install|updat|upgrad|downgrad|migrat|restor|disabl|enabl|mov(?:e|ing)|renam|writ|edit|chang|modif|creat|grant|rotat|open port|expos|approv|run|exec|curl|dd|mkfs|git",
  "elimin|cancell|rimuov|sovrascriv|sostitu|svuot|azzer|ripulisc|pulisc|formatt|ferm|spegn|termin|revoc|disinstall",
  "pubblic|invi|mand|spedi|rispond|condivid|caric|trasfer|rilasc",
  "pag(?:a|are|ato|amento|amenti)\\b|acquist|compr|ordin|abbon|rinnov|rimbors|vend|prenot",
  "riavvi|install|aggiorn|migr|ripristin|disattiv|attiv|abilit|disabilit|spost|rinomin|scriv|modific|cambi|crea|esegu|lanci|avvi|approv|conced|apri",
].join("|")})`);
const LONG = 120;

export function risky(title: string): boolean {
  return title.length > LONG || RISKY.test(title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
}
