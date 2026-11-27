// Kleine Express-App nur mit den Routen einer Seite – für Formular-Tests ohne Simulation.
// Formulare werden wie in src/web/routen.js gelesen; Login und Herkunftsprüfung testen
// zugang.test.js und review-befunde.test.js an der echten App.
const express = require('express');

async function miniApp(routen, ctx) {
  const app = express();
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(express.json({ limit: '200kb' }));
  routen(app, ctx);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const basis = `http://127.0.0.1:${server.address().port}`;
  return {
    basis,
    get: async (pfad) => (await fetch(`${basis}${pfad}`)).text(),
    post: (pfad, felder = {}) => fetch(`${basis}${pfad}`, { method: 'POST', redirect: 'manual', body: new URLSearchParams(felder) }),
    stop: () => new Promise((ok) => server.close(ok)),
  };
}

// Weiterleitung nach einem Formular → { status, pfad, m, f }
function weiter(r) {
  const u = new URL(r.headers.get('location') || '/', 'http://x');
  return { status: r.status, pfad: u.pathname, m: u.searchParams.get('m'), f: u.searchParams.get('f') };
}

module.exports = { miniApp, weiter };
