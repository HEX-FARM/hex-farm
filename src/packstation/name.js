// ============================================================
//  Anzeigename der Bedarfsquelle (HTTP) in der Oberfläche und in Meldungen.
//  Der Code heißt weiter „packstation", die .env-Namen (PACKSTATION_URL …) bleiben.
//  Eigener Name: BEDARFSQUELLE_NAME in der .env (deutsch weiblich gedacht: „die …", „von der …"),
//  z. B. BEDARFSQUELLE_NAME=Shop. Nur Buchstaben, Ziffern, Leerzeichen, . _ - (höchstens 30 Zeichen).
// ============================================================
const config = require('../config');
const { t, T } = require('../sprache');

// Vorgabe in der Sprache der Oberfläche: „Demand source" bzw. „Bedarfsquelle" – deshalb Funktionen statt fester Werte
const VORGABE = T('Demand source');
const eigenerName = (wert) => {
  const s = String(wert || '').trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u.test(s) ? s : '';
};
const nameAus = (wert) => eigenerName(wert) || t(VORGABE);
const EIGEN = eigenerName(config.BEDARFSQUELLE_NAME);
const name = () => EIGEN || t(VORGABE);
// in der Auswahl: „Demand source (HTTP)“, ein eigener Name steht für sich
const auswahl = () => EIGEN || `${t(VORGABE)} (HTTP)`;
// hinter „Demand source:“ (Druckplan): „HTTP“ bzw. der eigene Name
const kurz = () => EIGEN || 'HTTP';

module.exports = { name, auswahl, kurz, VORGABE, nameAus };
