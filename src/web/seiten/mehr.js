// ============================================================
//  MEHR (/mehr) – am Handy der fünfte Knopf der Leiste unten: alle Bereiche, die
//  dort keinen Platz haben, plus Geräte & Passkeys und die Darstellung.
//  Nur Links – geht ohne JavaScript; die Wahl der Darstellung braucht JavaScript
//  (wird im Browser gespeichert) und bleibt bis dahin versteckt.
// ============================================================
const { rahmen, esc, ABZEICHEN } = require('../rahmen');
const { symbol } = require('../symbole');
const { seitenKopf, themaWahl } = require('../muster');
const { leiste } = require('../abzeichen');
const { t, tx, T } = require('../../sprache');

const EINTRAEGE = [
  { pfad: '/katalog', symbol: 'katalog', titel: T('Catalog'), text: T('Parts, products and sets, print files, import') },
  { pfad: '/wartung', symbol: 'wartung', titel: T('Maintenance'), text: T('Maintenance schedule by print hours'), abzeichen: 'wartung' },
  { pfad: '/statistik', symbol: 'statistik', titel: T('Statistics'), text: T('Utilisation, print hours, parts and filament') },
  { pfad: '/einstellungen', symbol: 'einstellungen', titel: T('Settings'), text: T('Printers, operation, push notifications, cameras, system') },
  { pfad: '/geraete', symbol: 'schluessel', titel: T('Devices & passkeys'), text: T('Sign in with Touch ID, manage devices') },
];

const STIL = `<style>
  .mehr-liste { padding:4px 0; overflow:hidden; }
  .mehr-zeile { display:flex; align-items:center; gap:14px; min-height:68px; padding:10px 18px; border-top:1px solid var(--linie);
                color:var(--text); text-decoration:none; }
  .mehr-zeile:first-child { border-top:none; }
  .mehr-zeile:hover { background:var(--einsatz); }
  .mehr-sym { display:flex; align-items:center; justify-content:center; width:42px; height:42px; flex:none; border-radius:10px;
              background:var(--ton-gold); color:var(--ton-gold-text); }
  .mehr-text { display:flex; flex-direction:column; gap:2px; flex:1; min-width:0; }
  .mehr-text b { font-size:17px; font-weight:800; }
  .mehr-text span { font-size:14px; color:var(--leise); }
  .mehr-pfeil { flex:none; color:var(--leise); }
  .mehr-pfeil .sym { transform:scaleX(-1); width:18px; height:18px; }
</style>`;

function seiteMehr(ctx) {
  const { gesamt, abzeichen } = leiste(ctx);
  const zeile = (e) => {
    const n = e.abzeichen ? abzeichen[e.abzeichen] : 0;
    const zahl = n ? `<span class="anzahl ton-warn" title="${esc(`${t(ABZEICHEN[e.abzeichen].text)}: ${n}`)}">`
      + `<span class="vh">${esc(t(ABZEICHEN[e.abzeichen].text))}: </span>${esc(n)}</span>` : '';
    return `<a class="mehr-zeile" href="${e.pfad}"><span class="mehr-sym">${symbol(e.symbol)}</span>`
      + `<span class="mehr-text"><b>${esc(t(e.titel))}</b><span>${esc(t(e.text))}</span></span>${zahl}`
      + `<span class="mehr-pfeil">${symbol('zurueck')}</span></a>`;
  };
  const inhalt = `${STIL}
<section class="mehr-liste">${EINTRAEGE.map(zeile).join('')}</section>
<section id="darstellung">
  <h2>${tx('Appearance')}</h2>
  <p class="klein">${tx('Light, dark or as the device is set – applies to this browser.')}</p>
  ${themaWahl()}
</section>`;
  return rahmen('mehr', inhalt, {
    titel: `HEX-FARM · ${t('More')}`, gesamt, abzeichen,
    kopf: seitenKopf({ symbol: 'mehr', titel: t('More'), unterzeile: t('Everything that has no room in the bar at the bottom') }),
  });
}

function routen(app, ctx) {
  app.get('/mehr', (req, res) => res.send(seiteMehr(ctx)));
}

module.exports = { routen, seiteMehr };
