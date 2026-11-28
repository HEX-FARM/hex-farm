// ============================================================
//  KATALOG (/katalog, eigener Bereich der Navigation): Teile, Artikel + Stückliste + ganze Sätze im Lager,
//  Druckdateien + Teile je Platte, Bestand korrigieren, Produktmix-Import,
//  Teil-Bild je Druckdatei (Upload .3mf/.png per fetch, siehe public/katalog.js).
//  Eine Seite, oben Reiter als Sprungmarken: TEILE & BESTAND (#teile, #bestand) · ARTIKEL & SÄTZE (#artikel)
//  · DRUCKDATEIEN (#druckdateien) · IMPORT (#import). Ab Tablet bleiben die Reiter oben stehen.
//  Jede Tabellenzeile ist ein eigenes Formular (HTML-Attribut form="…").
// ============================================================
const fs = require('fs');
const express = require('express');
const { rahmen, esc } = require('../rahmen');
const {
  seitenKopf, abschnitt, reiter, mikroLabel, pill, leer,
} = require('../muster');
const { leiste } = require('../abzeichen');
const lager = require('../../plan/lager');
const vorgaben = require('../../vorgaben');
const produktmix = require('../../../seed/import');
const zuordnung = require('../../katalog/zuordnung');
const bild = require('../../katalog/bild');
const { standLesen } = require('../../packstation');
const { name: QUELLE } = require('../../packstation/name');
const { t, tx, th, tn, T, aktuell } = require('../../sprache');

// Herkunft der Werte einer Druckdatei – deutsch die Schlüssel selbst
const QUELLE_WERTE = { produktmix: T('product mix'), gemessen: T('measured'), manuell: T('manual') };

// Upload-Grenze für .3mf/.png (Tests setzen config.BILD_UPLOAD_MAX kleiner)
const UPLOAD_MAX = 50 * 1024 * 1024;
const uploadGrenze = (config) => {
  const n = Number(config && config.BILD_UPLOAD_MAX);
  return Number.isSafeInteger(n) && n > 0 ? n : UPLOAD_MAX;
};
const groesseText = (bytes) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`);
// Druckdatei-ID aus der URL: nur positive Ganzzahlen, sonst null (nie Pfade aus Rohwerten bauen)
const idAus = (roh) => (/^[1-9]\d{0,14}$/.test(String(roh)) ? Number(roh) : null);

const STIL = `<style>
  .katalog input, .katalog select, .katalog textarea { min-height:40px; padding:6px; }
  .katalog textarea.b { width:220px; font-family:ui-monospace,Menlo,monospace; font-size:13px; resize:vertical; }
  .katalog input.n { width:80px; text-align:right; }
  .katalog input.m { width:130px; }
  .katalog input.b { width:190px; }
  .katalog td { vertical-align:middle; }
  .liste-klein { display:flex; flex-direction:column; gap:4px; align-items:flex-start; }
  .liste-klein form { display:flex; gap:6px; align-items:center; margin:0; flex-wrap:wrap; }
  /* Teile je Platte / Stückliste: Menge | × Teilname (bricht in sich um, auch lange Wörter – nie unter den Knopf) | Knopf */
  .liste-klein form.teil-zeile { display:grid; grid-template-columns:auto minmax(0, 1fr) auto; width:100%;
                                 overflow-wrap:anywhere; hyphens:auto; -webkit-hyphens:auto; }
  /* „+ Teil": Menge × Auswahl (mindestens 120 px) – reicht der Platz nicht, rutscht der Knopf in die nächste Zeile */
  .liste-klein form.teil-neu { width:100%; }
  .liste-klein form.teil-neu select { flex:1 1 120px; min-width:120px; max-width:100%; }
  /* Spalten mit diesen Listen: breit genug für Menge, Name und Knopf – schmaler scrollt die Tabelle in ihrer Karte */
  .katalog .stueckliste { width:260px; }
  .neu { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-top:12px; }
  button.mini { min-height:32px; padding:0 10px; font-size:13px; border-radius:8px; }
  .bild-feld { display:flex; gap:8px; align-items:center; }
  .vorschau { width:64px; height:64px; object-fit:contain; border-radius:8px; background:var(--balken); display:block; flex:none; }
  span.vorschau { display:flex; align-items:center; justify-content:center; color:var(--leise); font-size:12px; }
  .bild-knoepfe { display:flex; flex-direction:column; gap:4px; align-items:flex-start; }
  .bild-knoepfe form { margin:0; }
  label.datei-knopf { position:relative; display:inline-flex; align-items:center; min-height:32px; padding:0 10px; font-size:13px;
    font-weight:800; border-radius:8px; background:var(--knopf-haupt); color:var(--knopf-haupt-text); cursor:pointer; white-space:nowrap; overflow:hidden; }
  label.datei-knopf input { position:absolute; inset:0; width:100%; height:100%; min-height:0; padding:0; opacity:0; cursor:pointer; }
  label.datei-knopf:focus-within { outline:2px solid var(--gold); outline-offset:2px; }
  label.datei-knopf.laedt { opacity:.6; pointer-events:none; }
  .katalog .neu-titel { margin-top:18px; }
  /* Reiter bleiben oben stehen – ab Tablet (am Handy steht oben schon die Kopfzeile); Sprünge landen darunter */
  @media (min-width:761px) {
    .katalog-reiter { position:sticky; top:0; z-index:5; background:var(--seite); margin-top:-8px; padding-top:8px; }
    .katalog section[id] { scroll-margin-top:68px; }
  }
  /* Druckdateien: Name und Muster, Material und Modelle, aktiv/Quelle/speichern je untereinander –
     so passt die Tabelle am Desktop (1440 px) in die Karte; schmaler scrollt sie in der Karte */
  .dd-tabelle td { vertical-align:top; }
  .katalog .dd-tabelle input.n { width:68px; }
  .dd-tabelle .stapel { display:flex; flex-direction:column; gap:6px; align-items:flex-start; }
  .dd-tabelle .dd-datei { width:200px; }
  .dd-tabelle .dd-datei input, .katalog .dd-tabelle .dd-datei textarea { width:100%; }
  .katalog .dd-tabelle input.m { width:120px; }
  .dd-tabelle .bild-feld { flex-direction:column; align-items:flex-start; gap:6px; }
  .dd-tabelle .dd-teile { width:250px; }
  .dd-tabelle .haken-zeile { display:inline-flex; align-items:center; gap:6px; min-height:32px; font-size:14px; font-weight:700; }
  .dd-tabelle .dd-quelle { white-space:nowrap; }
</style>`;

const zurueck = (res, meldung, anker = '', fehler = false) =>
  res.redirect(`/katalog?${fehler ? 'f' : 'm'}=${encodeURIComponent(meldung)}${anker ? `#${anker}` : ''}`);

// ---- Eingaben prüfen ----
const text = (v, max = 200) => {
  const tl = String(v ?? '').trim();
  return tl ? tl.slice(0, max) : null;
};
function zahl(v, { ganz = false, min = 0, name = t('Value') } = {}) {
  const tl = String(v ?? '').trim().replace(',', '.');
  if (tl === '') return null;
  const n = Number(tl);
  if (!Number.isFinite(n) || n < min || (ganz && !Number.isInteger(n))) {
    throw new Error(ganz ? t('{name} must be a whole number ≥ {min}', { name, min }) : t('{name} must be a number ≥ {min}', { name, min }));
  }
  return n;
}
// Ein Muster je Zeile: normalisierter Dateiname oder /Regex/ (Regeln: src/katalog/zuordnung.js)
function musterPruefen(m) {
  const zeilen = String(m ?? '').split(/\r?\n/).map((z) => z.trim()).filter(Boolean).slice(0, 50);
  for (const z of zeilen) {
    if (zuordnung.istRegex(z) && !zuordnung.regexAus(z)) throw new Error(t('Pattern “{muster}” is not a valid or a too risky regular expression (at most three repetitions, two of them open like .* or +; no nested ones like (a+)+, no back references)', { muster: z }));
  }
  return zeilen.join('\n').slice(0, 2000);
}

// ---- Datenbank ----
function teilSpeichern(db, id, b) {
  const werte = {
    name: text(b.name, 120),
    lager_sku: text(b.lager_sku, 80),
    material: text(b.material, 30) ? text(b.material, 30).toUpperCase() : null,
    db_stueck: zahl(b.db_stueck, { name: t('Margin per piece') }),
    mindestbestand: zahl(b.mindestbestand, { ganz: true, name: t('Minimum stock') }) ?? 0,
    aktiv: b.aktiv ? 1 : 0,
  };
  if (!werte.name) throw new Error(t('Name missing'));
  const doppelt = db.prepare('SELECT id FROM teil WHERE name = ? AND id <> ?').get(werte.name, id || 0);
  if (doppelt) throw new Error(t('Part “{name}” already exists', { name: werte.name }));
  if (id) {
    const r = db.prepare(`UPDATE teil SET name = @name, lager_sku = @lager_sku, material = @material, db_stueck = @db_stueck,
      mindestbestand = @mindestbestand, aktiv = @aktiv WHERE id = @id`).run({ ...werte, id });
    if (!r.changes) throw new Error(t('Part not found'));
    return id;
  }
  return Number(db.prepare(`INSERT INTO teil (name, lager_sku, material, db_stueck, mindestbestand, aktiv)
    VALUES (@name, @lager_sku, @material, @db_stueck, @mindestbestand, 1)`).run(werte).lastInsertRowid);
}

function artikelSpeichern(db, sku, b) {
  if (sku) {
    const r = db.prepare('UPDATE artikel SET titel = ?, aktiv = ? WHERE sku = ?').run(text(b.titel), b.aktiv ? 1 : 0, sku);
    if (!r.changes) throw new Error(t('Product not found'));
    return sku;
  }
  const neu = text(b.sku, 80);
  if (!neu) throw new Error(t('SKU missing'));
  if (db.prepare('SELECT 1 FROM artikel WHERE sku = ?').get(neu)) throw new Error(t('SKU {sku} already exists', { sku: neu }));
  db.prepare('INSERT INTO artikel (sku, titel) VALUES (?, ?)').run(neu, text(b.titel));
  return neu;
}

// SKUs (mit Titel) aus dem letzten Stand der Bedarfsquelle als Artikel anlegen – vorhandene
// bleiben unverändert (Vergleich ohne Groß-/Kleinschreibung). Die Stückliste trägst du danach ein.
function artikelAusPackstation(db) {
  const s = standLesen(db);
  if (!s) throw new Error(t('No data from the {quelle} yet – check DEMAND_SOURCE_URL (Settings › Operation).', { quelle: QUELLE() }));
  const d = s.daten || {};
  const artikel = (d.artikel && d.artikel.je_sku) || [];
  const liste = artikel.length ? artikel
    : [...((d.bestellungen && d.bestellungen.je_sku) || []), ...((d.verkauf && d.verkauf.je_sku) || [])];
  const vorhanden = new Set(db.prepare('SELECT UPPER(TRIM(sku)) AS s FROM artikel').all().map((r) => r.s));
  const einf = db.prepare('INSERT INTO artikel (sku, titel) VALUES (?, ?)');
  let neu = 0;
  db.transaction(() => {
    for (const a of liste) {
      if (vorhanden.has(a.sku)) continue;
      einf.run(a.sku, a.titel || null);
      vorhanden.add(a.sku);
      neu += 1;
    }
  })();
  return { neu, gesamt: vorhanden.size };
}

function stuecklisteSetzen(db, sku, teilId, menge) {
  const n = zahl(menge, { ganz: true, name: t('Quantity') });
  if (n === null) throw new Error(t('Quantity missing – 0 removes the part from the bill of materials'));
  if (!db.prepare('SELECT 1 FROM artikel WHERE sku = ?').get(sku)) throw new Error(t('Product not found'));
  if (!db.prepare('SELECT 1 FROM teil WHERE id = ?').get(teilId)) throw new Error(t('Part not found'));
  if (n === 0) {
    db.prepare('DELETE FROM artikel_teil WHERE sku = ? AND teil_id = ?').run(sku, teilId);
  } else {
    db.prepare(`INSERT INTO artikel_teil (sku, teil_id, menge) VALUES (?, ?, ?)
      ON CONFLICT(sku, teil_id) DO UPDATE SET menge = excluded.menge`).run(sku, teilId, n);
  }
}

// Geänderte Druckzeit/Gewicht/Platten → werte_quelle 'manuell' (Import überschreibt dann nicht mehr)
function druckdateiSpeichern(db, id, b) {
  const werte = {
    name: text(b.name, 120),
    muster: musterPruefen(b.muster),
    platten: zahl(b.platten, { ganz: true, min: 1, name: t('Plates') }) ?? 1,
    minuten_platte: zahl(b.minuten_platte, { ganz: true, name: t('Minutes per plate') }),
    gramm_platte: zahl(b.gramm_platte, { name: t('Grams per plate') }),
    material: text(b.material, 30) ? text(b.material, 30).toUpperCase() : null,
    modelle: text(b.modelle, 120),
    aktiv: b.aktiv ? 1 : 0,
  };
  if (!werte.name) throw new Error(t('Name missing'));
  if (id) {
    const alt = db.prepare('SELECT * FROM druckdatei WHERE id = ?').get(id);
    if (!alt) throw new Error(t('Print file not found'));
    const werteGeaendert = ['platten', 'minuten_platte', 'gramm_platte'].some((f) => alt[f] !== werte[f]);
    const quelle = werteGeaendert ? 'manuell' : alt.werte_quelle;
    db.prepare(`UPDATE druckdatei SET name = @name, muster = @muster, platten = @platten, minuten_platte = @minuten_platte,
      gramm_platte = @gramm_platte, material = @material, modelle = @modelle, aktiv = @aktiv, werte_quelle = @quelle
      WHERE id = @id`).run({ ...werte, quelle, id });
    return id;
  }
  return Number(db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle, werte_quelle)
    VALUES (@name, @muster, @platten, @minuten_platte, @gramm_platte, @material, @modelle, 'manuell')`).run(werte).lastInsertRowid);
}

// Modelle, die es bei keinem Drucker gibt (z. B. „Ender-5 Max" statt ENDER5MAX): für sie gilt die
// Druckdatei nie (kein Rückfall, siehe zuordnung.js) – nur ein Hinweis, gespeichert wird trotzdem.
function modelleHinweis(db, modelle) {
  const eingetragen = String(text(modelle, 120) || '').split(',').map((m) => m.trim()).filter(Boolean);
  if (!eingetragen.length) return ''; // leer = alle Modelle
  const vorhanden = new Set(db.prepare('SELECT DISTINCT UPPER(TRIM(modell)) AS m FROM drucker').all().map((r) => r.m));
  const fremd = eingetragen.filter((m) => !vorhanden.has(m.toUpperCase()));
  if (!fremd.length) return '';
  const folge = fremd.length === eingetragen.length ? t('then this print file fits no printer') : t('check the spelling');
  const liste = fremd.map((m) => t('“{name}”', { name: m })).join(', ');
  return ` ${fremd.length === 1 ? t('Attention: model {liste} does not exist on any printer – {folge}.', { liste, folge }) : t('Attention: models {liste} do not exist on any printer – {folge}.', { liste, folge })}`;
}

function druckdateiTeilSetzen(db, ddId, teilId, stueck) {
  const n = zahl(stueck, { ganz: true, name: t('Pieces per plate') });
  if (n === null) throw new Error(t('Pieces per plate missing – 0 removes the part from the plate'));
  if (!db.prepare('SELECT 1 FROM druckdatei WHERE id = ?').get(ddId)) throw new Error(t('Print file not found'));
  if (!db.prepare('SELECT 1 FROM teil WHERE id = ?').get(teilId)) throw new Error(t('Part not found'));
  db.transaction(() => {
    if (n === 0) db.prepare('DELETE FROM druckdatei_teil WHERE druckdatei_id = ? AND teil_id = ?').run(ddId, teilId);
    else {
      db.prepare(`INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, ?)
        ON CONFLICT(druckdatei_id, teil_id) DO UPDATE SET stueck_platte = excluded.stueck_platte`).run(ddId, teilId, n);
    }
    db.prepare("UPDATE druckdatei SET werte_quelle = 'manuell' WHERE id = ?").run(ddId);
  })();
}

// ---- Seite ----
const haken = (formId, an) => `<input type="checkbox" name="aktiv" value="1" form="${esc(formId)}"${an ? ' checked' : ''} aria-label="${esc(t('active'))}">`;
const feld = (formId, name, wert, klasse = 'm', typ = 'text', extra = '') =>
  `<input class="${klasse}" type="${typ}" name="${name}" value="${esc(wert ?? '')}" form="${esc(formId)}" ${extra}>`;

function teilOptionen(teile) {
  return teile.map((tl) => `<option value="${esc(tl.id)}">${esc(tl.name)}</option>`).join('');
}

// Bild-Zelle: Vorschau, Datei wählen (Upload per fetch in public/katalog.js), entfernen
function bildZelle(d, pfad, grenze) {
  const url = bild.bildUrl(d);
  const vorschau = url
    ? `<img class="vorschau" src="${esc(url)}" alt="${esc(t('Image {name}', { name: d.name }))}" width="64" height="64" loading="lazy">`
    : `<span class="vorschau" aria-hidden="true">${tx('no image')}</span>`;
  return `<td class="l"><div class="bild-feld">${vorschau}<div class="bild-knoepfe">
    <label class="datei-knopf">${url ? tx('replace') : tx('Image …')}<input type="file" accept=".3mf,.png,image/png"
      data-bild-upload="${esc(`${pfad}/bild`)}" data-max="${esc(grenze)}"
      aria-label="${esc(t('Upload an image for {name} (.3mf or .png)', { name: d.name }))}"></label>
    ${url ? `<form method="post" action="${esc(`${pfad}/bild-loeschen`)}" data-bestaetigen="${esc(t('Remove the image of “{name}”?', { name: d.name }))}">
      <button class="mini aus" type="submit">${tx('remove')}</button></form>` : ''}
  </div></div></td>`;
}

// Ganze Sätze im Lager (lager.saetze): Zahl, bei mehreren Teilen darunter die knappsten; ohne Stückliste „–"
function saetzeZelle(s) {
  if (!s) return '<td>–</td>';
  const engpass = s.teileAnzahl > 1 ? `<div class="klein">${th('Bottleneck: {teile}', { teile: esc(s.engpass.map((tl) => tl.name).join(', ')) })}</div>` : '';
  return `<td><b>${esc(s.saetze)}</b>${engpass}</td>`;
}

function seiteKatalog(ctx, { meldung = '', fehler = '' } = {}) {
  const db = ctx.db;
  const materialVorgabe = vorgaben.material(db); // Vorgabe für neue Druckdateien (Einstellungen › Betrieb)
  const teile = lager.bestandListe(db);
  const teilName = new Map(teile.map((tl) => [tl.id, tl.name]));
  const materialien = db.prepare('SELECT code FROM material ORDER BY code').all().map((m) => m.code);
  const artikel = db.prepare('SELECT * FROM artikel ORDER BY sku').all();
  const bom = db.prepare('SELECT * FROM artikel_teil ORDER BY sku, teil_id').all();
  const saetze = lager.saetze(db);
  const dateien = db.prepare('SELECT * FROM druckdatei ORDER BY name, id').all();
  const ddTeile = db.prepare('SELECT * FROM druckdatei_teil ORDER BY druckdatei_id, teil_id').all();

  const teileHtml = `<div class="breit"><table class="tabelle"><thead><tr><th>${tx('Name')}</th><th class="l">${tx('Stock SKU')}</th>
    <th class="l">${tx('Material')}</th><th>${tx('Margin €/piece')}</th><th>${th('Minimum{shy}stock', { shy: '&shy;' })}</th><th>${tx('active')}</th><th>${tx('Stock')}</th><th></th></tr></thead><tbody>
    ${teile.map((tl) => {
    const f = `t-${tl.id}`;
    return `<tr><td>${feld(f, 'name', tl.name, 'b', 'text', `required aria-label="${esc(t('Name'))}"`)}</td>
      <td class="l">${feld(f, 'lager_sku', tl.lager_sku, 'm', 'text', `aria-label="${esc(t('Stock SKU'))}"`)}</td>
      <td class="l">${feld(f, 'material', tl.material, 'n', 'text', `list="materialien" aria-label="${esc(t('Material'))}"`)}</td>
      <td>${feld(f, 'db_stueck', tl.db_stueck, 'n', 'number', `step="0.01" min="0" aria-label="${esc(t('Margin per piece'))}"`)}</td>
      <td>${feld(f, 'mindestbestand', tl.mindestbestand, 'n', 'number', `step="1" min="0" aria-label="${esc(t('Minimum stock'))}"`)}</td>
      <td>${haken(f, tl.aktiv)}</td><td><b>${esc(tl.bestand)}</b></td>
      <td><form id="${esc(f)}" method="post" action="/katalog/teil/${encodeURIComponent(tl.id)}"><button class="klein haupt" type="submit">${tx('save')}</button></form></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <datalist id="materialien">${materialien.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
  <div class="neu-titel">${mikroLabel(t('New part'), { ebene: 3 })}</div>
  <form method="post" action="/katalog/teil" class="neu">
    <input class="b" name="name" placeholder="${esc(t('New part'))}" required aria-label="${esc(t('Name'))}">
    <input class="m" name="lager_sku" placeholder="${esc(t('Stock SKU (optional)'))}" aria-label="${esc(t('Stock SKU'))}">
    <input class="n" name="material" value="${esc(materialVorgabe)}" list="materialien" aria-label="${esc(t('Material'))}">
    <input class="n" name="db_stueck" type="number" step="0.01" min="0" placeholder="${esc(t('Margin €'))}" aria-label="${esc(t('Margin per piece'))}">
    <input class="n" name="mindestbestand" type="number" step="1" min="0" placeholder="${esc(t('Minimum'))}" aria-label="${esc(t('Minimum stock'))}">
    <button class="haupt" type="submit">${tx('Add part')}</button>
  </form>`;

  const bestandHtml = teile.length ? `<div class="breit"><table class="tabelle"><thead><tr><th>${tx('Part')}</th><th>${tx('Stock')}</th>
    <th>${tx('new stock')}</th><th class="l">${tx('Reason')}</th><th class="l">${tx('Note')}</th><th></th></tr></thead><tbody>
    ${teile.map((tl) => {
    const f = `l-${tl.id}`;
    return `<tr><td>${esc(tl.name)}</td><td><b>${esc(tl.bestand)}</b></td>
      <td>${feld(f, 'bestand', '', 'n', 'number', `step="1" min="0" required aria-label="${esc(t('new stock'))}"`)}</td>
      <td class="l"><select name="grund" form="${esc(f)}" aria-label="${esc(t('Reason'))}"><option value="korrektur">${tx('Correction')}</option><option value="inventur">${tx('Stocktake')}</option></select></td>
      <td class="l">${feld(f, 'notiz', '', 'm', 'text', `placeholder="${esc(t('optional'))}" aria-label="${esc(t('Note'))}"`)}</td>
      <td><form id="${esc(f)}" method="post" action="/katalog/bestand/${encodeURIComponent(tl.id)}"><button class="klein gold" type="submit">${tx('book')}</button></form></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <p class="klein">${tx('Only the difference to the current stock is booked. A stocktake is noted even without a difference.')}</p>`
    : `<p class="leer">${tx('No parts yet.')}</p>`;

  const artikelHtml = `${artikel.length ? `<div class="breit"><table class="tabelle"><thead><tr><th>SKU</th><th class="l">${tx('Title')}</th>
    <th>${tx('active')}</th><th class="l">${tx('Bill of materials')}</th><th>${tx('complete sets in storage')}</th><th></th></tr></thead><tbody>
    ${artikel.map((a) => {
    const f = `a-${a.sku}`;
    const zeilen = bom.filter((z) => z.sku === a.sku);
    const pfad = `/katalog/artikel/${encodeURIComponent(a.sku)}`;
    return `<tr><td class="mono">${esc(a.sku)}</td><td class="l">${feld(f, 'titel', a.titel, 'b', 'text', `aria-label="${esc(t('Title'))}"`)}</td><td>${haken(f, a.aktiv)}</td>
      <td class="l"><div class="liste-klein stueckliste">
        ${zeilen.map((z) => `<form method="post" action="${pfad}/teil" class="teil-zeile"><input type="hidden" name="teil_id" value="${esc(z.teil_id)}">
          <input class="n" type="number" name="menge" min="0" step="1" value="${esc(z.menge)}" required aria-label="${esc(t('Quantity'))}">×&nbsp;${esc(teilName.get(z.teil_id) || `#${z.teil_id}`)}
          <button class="mini aus" type="submit">${tx('change')}</button></form>`).join('')}
        ${zeilen.length ? '' : `<span class="klein">${tx('no parts – the SKU is not planned')}</span>`}
        <form method="post" action="${pfad}/teil" class="teil-neu"><input class="n" type="number" name="menge" min="1" step="1" value="1" required aria-label="${esc(t('Quantity'))}">×
          <select name="teil_id" aria-label="${esc(t('Part'))}">${teilOptionen(teile)}</select><button class="mini haupt" type="submit">${tx('+ Part')}</button></form>
      </div></td>${saetzeZelle(saetze.get(a.sku))}
      <td><form id="${esc(f)}" method="post" action="${pfad}"><button class="klein haupt" type="submit">${tx('save')}</button></form></td></tr>`;
  }).join('')}
  </tbody></table></div><p class="klein">${tx('Quantity 0 → remove the part from the bill of materials.')}
  ${tx('Complete sets in storage: how often the product can be put together completely from the parts stock – the scarcest part limits it, negative stock counts as 0. Each product is counted on its own; do not add up products that share parts.')}</p>`
    : leer({ symbol: 'katalog', text: t('No products yet – enter SKUs in the product mix and import it, or add them here.') })}
  ${standLesen(db) ? `<form method="post" action="/katalog/artikel-aus-packstation" class="neu">
    <button class="gold" type="submit">${tx('Take over products from the {quelle}', { quelle: QUELLE() })}</button>
    <span class="klein">${tx('adds missing SKUs with their title – you enter the parts per product afterwards')}</span>
  </form>` : ''}
  <div class="neu-titel">${mikroLabel(t('New product'), { ebene: 3 })}</div>
  <form method="post" action="/katalog/artikel" class="neu">
    <input class="m" name="sku" placeholder="SKU" required aria-label="SKU">
    <input class="b" name="titel" placeholder="${esc(t('Title'))}" aria-label="${esc(t('Title'))}">
    <button class="haupt" type="submit">${tx('Add product')}</button>
  </form>`;

  const grenze = uploadGrenze(ctx.config);
  const dateienHtml = `${dateien.length ? `<div class="breit"><table class="tabelle dd-tabelle"><thead><tr><th class="l">${tx('Image')}</th>
    <th class="l">${tx('Name · pattern')}</th><th>${tx('Plates')}</th><th>${tx('min/plate')}</th><th>${tx('g/plate')}</th><th class="l">${tx('Material · models')}</th>
    <th class="l">${tx('Parts per plate')}</th><th class="l">${tx('active · source')}</th></tr></thead><tbody>
    ${dateien.map((d) => {
    const f = `d-${d.id}`;
    const pfad = `/katalog/druckdatei/${encodeURIComponent(d.id)}`;
    const zeilen = ddTeile.filter((z) => z.druckdatei_id === d.id);
    // Muster, die (z. B. nach strengeren Regeln) nicht mehr gelten, ordnen nichts zu – hier sichtbar machen
    const ungueltig = zuordnung.musterListe(d.muster).filter((m) => zuordnung.istRegex(m) && !zuordnung.regexAus(m));
    return `<tr${d.muster && !ungueltig.length ? '' : ' class="pruefen"'}>${bildZelle(d, pfad, grenze)}
      <td class="l"><div class="stapel dd-datei">${feld(f, 'name', d.name, 'b', 'text', `required aria-label="${esc(t('Name'))}"`)}
        <textarea class="b" name="muster" form="${esc(f)}" rows="${Math.min(4, Math.max(1, String(d.muster || '').split('\n').length))}"
        placeholder="${esc(t('File name or /regex/'))}" aria-label="${esc(t('Pattern'))}">${esc(d.muster || '')}</textarea>
        ${ungueltig.length ? `<span class="klein muster-ungueltig">⚠ ${tx('ignored (too risky or invalid):')} ${ungueltig.map((m) => `<span class="mono">${esc(m)}</span>`).join(', ')}
          – ${th('simplify it, e.g. at most two {code}', { code: '<span class="mono">.*</span>' })}</span>` : ''}</div></td>
      <td>${feld(f, 'platten', d.platten, 'n', 'number', `min="1" step="1" aria-label="${esc(t('Plates'))}"`)}</td>
      <td>${feld(f, 'minuten_platte', d.minuten_platte, 'n', 'number', `min="0" step="1" aria-label="${esc(t('Minutes per plate'))}"`)}</td>
      <td>${feld(f, 'gramm_platte', d.gramm_platte, 'n', 'number', `min="0" step="0.1" aria-label="${esc(t('Grams per plate'))}"`)}</td>
      <td class="l"><div class="stapel">${feld(f, 'material', d.material, 'n', 'text', `list="materialien" aria-label="${esc(t('Material'))}"`)}
        ${feld(f, 'modelle', d.modelle, 'm', 'text', `placeholder="${esc(t('empty = all'))}" aria-label="${esc(t('Models'))}"`)}</div></td>
      <td class="l"><div class="liste-klein dd-teile">
        ${zeilen.map((z) => `<form method="post" action="${pfad}/teil" class="teil-zeile"><input type="hidden" name="teil_id" value="${esc(z.teil_id)}">
          <input class="n" type="number" name="stueck_platte" min="0" step="1" value="${esc(z.stueck_platte)}" required aria-label="${esc(t('Pieces per plate'))}">×&nbsp;${esc(teilName.get(z.teil_id) || `#${z.teil_id}`)}
          <button class="mini aus" type="submit">${tx('change')}</button></form>`).join('')}
        <form method="post" action="${pfad}/teil" class="teil-neu"><input class="n" type="number" name="stueck_platte" min="1" step="1" value="1" required aria-label="${esc(t('Pieces per plate'))}">×
          <select name="teil_id" aria-label="${esc(t('Part'))}">${teilOptionen(teile)}</select><button class="mini haupt" type="submit">${tx('+ Part')}</button></form>
      </div></td>
      <td class="l"><div class="stapel"><label class="haken-zeile">${haken(f, d.aktiv)} ${tx('active')}</label>
        <span class="klein dd-quelle" title="${esc(t('Source of the values'))}">${tx('Source: {quelle}', { quelle: QUELLE_WERTE[d.werte_quelle] ? t(QUELLE_WERTE[d.werte_quelle]) : d.werte_quelle || '–' })}</span>
        <form id="${esc(f)}" method="post" action="${pfad}"><button class="klein haupt" type="submit">${tx('save')}</button></form></div></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <p class="klein">${tx('Pattern: one entry per line – normalised file name (lower case, ä→ae, without extension, _ and - as spaces, e.g. “shelf box l”) or /regex/. Prints assigned in the log add patterns automatically. Yellow = no pattern yet: prints of this file are not recognised. Plates > 1 = PrintFlow file (only on PrintFlow printers). Models separated by commas (e.g. “P2S, A1”) – the print file then only applies to these models; if none fits a printer, its print stays unassigned. If several fit, an exact name wins over a /regex/, then the print file with the fewest models. Changed time/weight set the source to “manual” – the product mix import then no longer overwrites them.')}<br>
  ${th('Image: choose the sliced {dreimf} from Bambu Studio/Orca (at most {max}) – only the preview image of the plate ({datei}) is taken over. Alternatively a PNG up to 2048×2048 px and 2 MB.', { dreimf: '<span class="mono">.3mf</span>', max: esc(groesseText(grenze)), datei: '<span class="mono">Metadata/plate_1.png</span>' })}</p>`
    : `<p class="leer">${tx('No print files yet.')}</p>`}
  <div class="neu-titel">${mikroLabel(t('New print file'), { ebene: 3 })}</div>
  <form method="post" action="/katalog/druckdatei" class="neu">
    <input class="b" name="name" placeholder="${esc(t('New print file'))}" required aria-label="${esc(t('Name'))}">
    <input class="b" name="muster" placeholder="${esc(t('Pattern'))}" aria-label="${esc(t('Pattern'))}">
    <input class="n" name="platten" type="number" min="1" step="1" value="1" aria-label="${esc(t('Plates'))}">
    <input class="n" name="minuten_platte" type="number" min="0" step="1" placeholder="min" aria-label="${esc(t('Minutes per plate'))}">
    <input class="n" name="gramm_platte" type="number" min="0" step="0.1" placeholder="g" aria-label="${esc(t('Grams per plate'))}">
    <input class="n" name="material" value="${esc(materialVorgabe)}" list="materialien" aria-label="${esc(t('Material'))}">
    <input class="m" name="modelle" placeholder="${esc(t('Models (empty = all)'))}" aria-label="${esc(t('Models'))}">
    <button class="haupt" type="submit">${tx('Add print file')}</button>
  </form>`;

  const mix = produktmix.dateiFinden(ctx.config.DATEN_DIR);
  const importHtml = `<p>${th('Takes over {datei} from the data folder: parts, print files and – as soon as SKUs are entered there – products with a bill of materials. Repeatable; filled CSV fields overwrite, empty ones do not. Print files with the source “measured” or “manual” stay unchanged. Format: {beispiel} (made-up products).', { datei: '<span class="mono">produktmix.csv</span>', beispiel: `<span class="mono">seed/${aktuell() === 'de' ? 'produktmix.beispiel.csv' : 'produktmix.example.csv'}</span>` })}</p>
  ${mix ? `<p class="klein">${tx('File: data folder')}</p>
  <form method="post" action="/katalog/import" data-bestaetigen="${esc(t('Import the product mix now?'))}">
    <button class="gold" type="submit">${tx('Import product mix')}</button>
  </form>` : `<p class="klein">${th('No {datei} in the data folder {ordner} – put it there first.', { datei: '<span class="mono">produktmix.csv</span>', ordner: `<span class="mono">${esc(ctx.config.DATEN_DIR)}</span>` })}</p>`}`;

  const ohneMuster = dateien.filter((d) => !d.muster).length;
  const inhalt = `${STIL}
<p class="klein nur-handy">${tx('Tip: edit the catalog on a computer if you can – on the phone the tables scroll sideways.')}</p>
<div class="katalog">
${abschnitt({ titel: t('Parts'), anzahl: teile.length, id: 'teile', inhalt: teileHtml })}
${abschnitt({ titel: t('Correct stock'), id: 'bestand', inhalt: bestandHtml })}
${abschnitt({ titel: t('Products & bill of materials'), anzahl: artikel.length, id: 'artikel', inhalt: artikelHtml })}
${abschnitt({
    titel: t('Print files'), anzahl: dateien.length, id: 'druckdateien', inhalt: dateienHtml,
    aktionen: ohneMuster ? pill({ ton: 'warn', symbol: 'warnung', text: t('{n} without pattern', { n: ohneMuster }), titel: t('Prints of these files are not recognised') }) : '',
  })}
${abschnitt({ titel: t('Import product mix'), id: 'import', inhalt: importHtml })}
</div>`;
  const reiterHtml = reiter([
    { href: '#teile', text: t('Parts & stock'), aktiv: true, anzahl: teile.length },
    { href: '#artikel', text: t('Products & sets'), anzahl: artikel.length },
    { href: '#druckdateien', text: t('Print files'), anzahl: dateien.length },
    { href: '#import', text: t('Import') },
  ], { label: t('Catalog'), aktuell: 'location', klasse: 'katalog-reiter', sprungmarken: true });
  return rahmen('katalog', inhalt, {
    titel: `HEX-FARM · ${t('Catalog')}`, meldung, fehler, skripte: ['katalog.js'], ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'katalog', titel: t('Catalog'),
      unterzeile: t('Parts and stock, products with a bill of materials, print files – the basis for print plan and log'),
    }) + reiterHtml,
  });
}

function routen(app, ctx) {
  const db = ctx.db;
  const sicher = (anker, fn) => (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      zurueck(res, e.message, anker, true);
    }
  };

  app.get('/katalog', (req, res) => {
    res.send(seiteKatalog(ctx, {
      meldung: typeof req.query.m === 'string' ? req.query.m : '',
      fehler: typeof req.query.f === 'string' ? req.query.f : '',
    }));
  });

  app.post('/katalog/import', sicher('', (req, res) => {
    const mix = produktmix.dateiFinden(ctx.config.DATEN_DIR);
    if (!mix) throw new Error(t('No produktmix.csv in the data folder – put it there first.'));
    const erg = produktmix.importierenDatei(db, mix.datei);
    const fehler = erg.fehler.length ? ` ${t('Errors: {liste}', { liste: erg.fehler.slice(0, 3).map((f) => t('Row {zeile}: {text}', { zeile: f.zeile, text: f.text })).join(' · ') })}` : '';
    zurueck(res, `${t('Product mix imported – {zusammenfassung}.', { zusammenfassung: produktmix.zusammenfassung(erg) })}${fehler}`);
  }));

  app.post('/katalog/teil', sicher('teile', (req, res) => {
    teilSpeichern(db, null, req.body);
    zurueck(res, t('Part added.'), 'teile');
  }));
  app.post('/katalog/teil/:id', sicher('teile', (req, res) => {
    teilSpeichern(db, parseInt(req.params.id, 10), req.body);
    zurueck(res, t('Part saved.'), 'teile');
  }));

  app.post('/katalog/bestand/:id', sicher('bestand', (req, res) => {
    const grund = req.body.grund === 'inventur' ? 'inventur' : 'korrektur';
    const neu = zahl(req.body.bestand, { ganz: true, name: t('Stock') });
    if (neu == null) throw new Error(t('Enter the new stock'));
    const erg = lager.korrektur(db, parseInt(req.params.id, 10), neu, text(req.body.notiz, 300), { grund });
    zurueck(res, t('Stock {alt} → {neu} ({differenz}) booked.', { alt: erg.alt, neu: erg.neu, differenz: `${erg.differenz >= 0 ? '+' : ''}${erg.differenz}` }), 'bestand');
  }));

  app.post('/katalog/artikel', sicher('artikel', (req, res) => {
    const sku = artikelSpeichern(db, null, req.body);
    zurueck(res, t('Product {sku} added.', { sku }), 'artikel');
  }));
  app.post('/katalog/artikel-aus-packstation', sicher('artikel', (req, res) => {
    const erg = artikelAusPackstation(db);
    zurueck(res, t('{n} products taken over from the {quelle}. Now enter the parts per product.', { n: erg.neu, quelle: QUELLE() }), 'artikel');
  }));
  app.post('/katalog/artikel/:sku', sicher('artikel', (req, res) => {
    artikelSpeichern(db, req.params.sku, req.body);
    zurueck(res, t('Product {sku} saved.', { sku: req.params.sku }), 'artikel');
  }));
  app.post('/katalog/artikel/:sku/teil', sicher('artikel', (req, res) => {
    stuecklisteSetzen(db, req.params.sku, parseInt(req.body.teil_id, 10), req.body.menge);
    zurueck(res, t('Bill of materials {sku} saved.', { sku: req.params.sku }), 'artikel');
  }));

  app.post('/katalog/druckdatei', sicher('druckdateien', (req, res) => {
    druckdateiSpeichern(db, null, req.body);
    zurueck(res, `${t('Print file added – now enter the parts per plate.')}${modelleHinweis(db, req.body.modelle)}`, 'druckdateien');
  }));
  app.post('/katalog/druckdatei/:id', sicher('druckdateien', (req, res) => {
    druckdateiSpeichern(db, parseInt(req.params.id, 10), req.body);
    zurueck(res, `${t('Print file saved.')}${modelleHinweis(db, req.body.modelle)}`, 'druckdateien');
  }));
  app.post('/katalog/druckdatei/:id/teil', sicher('druckdateien', (req, res) => {
    druckdateiTeilSetzen(db, parseInt(req.params.id, 10), parseInt(req.body.teil_id, 10), req.body.stueck_platte);
    zurueck(res, t('Parts per plate saved.'), 'druckdateien');
  }));

  bildRouten(app, ctx);
}

// ---- Teil-Bild: Upload (JSON-Antwort für fetch), entfernen (Formular), ausliefern ----
// Alle Routen liegen hinter der Login-Middleware (routen.js ruft routen() erst danach auf).
function bildRouten(app, ctx) {
  const db = ctx.db;
  const grenze = uploadGrenze(ctx.config);
  const druckdateiDa = (id) => Boolean(id && db.prepare('SELECT 1 FROM druckdatei WHERE id = ?').get(id));
  const antwort = (res, status, ok, meldung) => res.status(status).json({ ok, meldung });
  // express.raw nur hier: die globalen Parser (urlencoded/json) lassen octet-stream liegen
  const rohLeser = express.raw({ type: 'application/octet-stream', limit: grenze, inflate: false });

  // höchstens zwei Uploads gleichzeitig (jeder liegt bis zu UPLOAD_MAX im Speicher – auf dem Pi zählt das)
  let uploadsLaufend = 0;
  const UPLOADS_MAX = 2;
  app.post('/katalog/druckdatei/:id/bild', (req, res, next) => {
    if (!druckdateiDa(idAus(req.params.id))) return antwort(res, 404, false, t('Print file not found'));
    if (uploadsLaufend >= UPLOADS_MAX) return antwort(res, 429, false, t('Uploads are already running – try again in a moment'));
    uploadsLaufend += 1;
    let frei = false;
    const freigeben = () => { if (!frei) { frei = true; uploadsLaufend -= 1; } };
    res.on('finish', freigeben);
    res.on('close', freigeben);
    return rohLeser(req, res, (err) => {
      if (!err) return next();
      if (err.status === 413 || err.type === 'entity.too.large') {
        return antwort(res, 413, false, t('File too large (at most {max})', { max: groesseText(grenze) }));
      }
      if (err.status === 415) return antwort(res, 415, false, t('Compressed uploads are not accepted'));
      return antwort(res, 400, false, t('Upload failed'));
    });
  }, (req, res) => {
    const id = idAus(req.params.id);
    if (!Buffer.isBuffer(req.body)) return antwort(res, 415, false, t('Please send the upload as application/octet-stream'));
    if (!req.body.length) return antwort(res, 400, false, t('Empty file'));
    let png;
    let masse;
    try {
      png = bild.pngAusUpload(req.body);
      masse = bild.pngPruefen(png);
    } catch (e) {
      return antwort(res, 422, false, e.message);
    }
    try {
      bild.speichern(ctx.config.DATEN_DIR, id, png);
    } catch (e) {
      ctx.log.error(`Image for print file ${id} not saved:`, e.message);
      return antwort(res, 500, false, t('The image could not be saved – see the log'));
    }
    db.prepare('UPDATE druckdatei SET bild_stand = ? WHERE id = ?').run(Date.now(), id);
    return antwort(res, 200, true, t('Image saved ({breite}×{hoehe} px).', { breite: masse.breite, hoehe: masse.hoehe }));
  });

  app.post('/katalog/druckdatei/:id/bild-loeschen', (req, res) => {
    const id = idAus(req.params.id);
    try {
      if (!druckdateiDa(id)) throw new Error(t('Print file not found'));
      bild.loeschen(ctx.config.DATEN_DIR, id);
      db.prepare('UPDATE druckdatei SET bild_stand = NULL WHERE id = ?').run(id);
    } catch (e) {
      if (!e.code) return zurueck(res, e.message, 'druckdateien', true);
      ctx.log.error(`Image for print file ${id} not removed:`, e.message);
      return zurueck(res, t('The image could not be removed – see the log'), 'druckdateien', true);
    }
    return zurueck(res, t('Image removed.'), 'druckdateien');
  });

  app.get('/bilder/druckdatei/:id.png', (req, res) => {
    const id = idAus(req.params.id);
    const zeile = id ? db.prepare('SELECT bild_stand FROM druckdatei WHERE id = ?').get(id) : null;
    if (!zeile || !zeile.bild_stand) return res.status(404).send(t('Not found'));
    return fs.readFile(bild.bildPfad(ctx.config.DATEN_DIR, id), (err, daten) => {
      if (err) {
        if (err.code !== 'ENOENT') ctx.log.error(`Image ${id} not readable:`, err.message);
        return res.status(404).send(t('Not found'));
      }
      res.set({
        'Content-Type': 'image/png',
        'Cache-Control': 'private, max-age=31536000, immutable', // URL trägt ?v=<bild_stand> → neues Bild = neue URL
        'X-Content-Type-Options': 'nosniff',
      });
      return res.send(daten);
    });
  });
}

module.exports = {
  seiteKatalog, routen, UPLOAD_MAX,
  teilSpeichern, artikelSpeichern, stuecklisteSetzen, druckdateiSpeichern, druckdateiTeilSetzen, artikelAusPackstation,
};
