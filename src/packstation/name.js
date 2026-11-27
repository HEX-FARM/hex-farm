// ============================================================
//  Anzeigename der Bedarfsquelle (HTTP) in der Oberfläche und in Meldungen.
//  Der Code heißt weiter „packstation", die .env-Namen (PACKSTATION_URL …) bleiben.
//  Eigener Name: BEDARFSQUELLE_NAME in der .env (weiblich gedacht: „die …", „von der …"),
//  z. B. BEDARFSQUELLE_NAME=Shop. Nur Buchstaben, Ziffern, Leerzeichen, . _ - (höchstens 30 Zeichen).
// ============================================================
const config = require('../config');

const VORGABE = 'Bedarfsquelle';
const nameAus = (wert) => {
  const t = String(wert || '').trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u.test(t) ? t : VORGABE;
};
const NAME = nameAus(config.BEDARFSQUELLE_NAME);
// in der Auswahl „Bedarfsquelle“: „Bedarfsquelle (HTTP)“, ein eigener Name steht für sich
const AUSWAHL = NAME === VORGABE ? `${VORGABE} (HTTP)` : NAME;
// hinter „Bedarfsquelle:“ (Druckplan): „HTTP“ bzw. der eigene Name
const KURZ = NAME === VORGABE ? 'HTTP' : NAME;

module.exports = { NAME, AUSWAHL, KURZ, VORGABE, nameAus };
