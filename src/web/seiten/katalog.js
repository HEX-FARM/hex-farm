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
const { NAME: QUELLE } = require('../../packstation/name');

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
  const t = String(v ?? '').trim();
  return t ? t.slice(0, max) : null;
};
function zahl(v, { ganz = false, min = 0, name = 'Wert' } = {}) {
  const t = String(v ?? '').trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < min || (ganz && !Number.isInteger(n))) {
    throw new Error(`${name} muss eine ${ganz ? 'ganze ' : ''}Zahl ≥ ${min} sein`);
  }
  return n;
}
// Ein Muster je Zeile: normalisierter Dateiname oder /Regex/ (Regeln: src/katalog/zuordnung.js)
function musterPruefen(m) {
  const zeilen = String(m ?? '').split(/\r?\n/).map((z) => z.trim()).filter(Boolean).slice(0, 50);
  for (const z of zeilen) {
    if (zuordnung.istRegex(z) && !zuordnung.regexAus(z)) throw new Error(`Muster „${z}" ist kein gültiger oder ein zu riskanter regulärer Ausdruck (höchstens drei Wiederholungen, davon zwei offene wie .* oder +; keine verschachtelten wie (a+)+, keine Rückverweise)`);
  }
  return zeilen.join('\n').slice(0, 2000);
}

// ---- Datenbank ----
function teilSpeichern(db, id, b) {
  const werte = {
    name: text(b.name, 120),
    lager_sku: text(b.lager_sku, 80),
    material: text(b.material, 30) ? text(b.material, 30).toUpperCase() : null,
    db_stueck: zahl(b.db_stueck, { name: 'DB je Stück' }),
    mindestbestand: zahl(b.mindestbestand, { ganz: true, name: 'Mindestbestand' }) ?? 0,
    aktiv: b.aktiv ? 1 : 0,
  };
  if (!werte.name) throw new Error('Name fehlt');
  const doppelt = db.prepare('SELECT id FROM teil WHERE name = ? AND id <> ?').get(werte.name, id || 0);
  if (doppelt) throw new Error(`Teil „${werte.name}" gibt es schon`);
  if (id) {
    const r = db.prepare(`UPDATE teil SET name = @name, lager_sku = @lager_sku, material = @material, db_stueck = @db_stueck,
      mindestbestand = @mindestbestand, aktiv = @aktiv WHERE id = @id`).run({ ...werte, id });
    if (!r.changes) throw new Error('Teil nicht gefunden');
    return id;
  }
  return Number(db.prepare(`INSERT INTO teil (name, lager_sku, material, db_stueck, mindestbestand, aktiv)
    VALUES (@name, @lager_sku, @material, @db_stueck, @mindestbestand, 1)`).run(werte).lastInsertRowid);
}

function artikelSpeichern(db, sku, b) {
  if (sku) {
    const r = db.prepare('UPDATE artikel SET titel = ?, aktiv = ? WHERE sku = ?').run(text(b.titel), b.aktiv ? 1 : 0, sku);
    if (!r.changes) throw new Error('Artikel nicht gefunden');
    return sku;
  }
  const neu = text(b.sku, 80);
  if (!neu) throw new Error('SKU fehlt');
  if (db.prepare('SELECT 1 FROM artikel WHERE sku = ?').get(neu)) throw new Error(`SKU ${neu} gibt es schon`);
  db.prepare('INSERT INTO artikel (sku, titel) VALUES (?, ?)').run(neu, text(b.titel));
  return neu;
}

// SKUs (mit Titel) aus dem letzten Stand der Bedarfsquelle als Artikel anlegen – vorhandene
// bleiben unverändert (Vergleich ohne Groß-/Kleinschreibung). Die Stückliste trägst du danach ein.
function artikelAusPackstation(db) {
  const s = standLesen(db);
  if (!s) throw new Error(`Noch kein Stand von der ${QUELLE} – PACKSTATION_URL prüfen (Einstellungen › Betrieb).`);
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
  const n = zahl(menge, { ganz: true, name: 'Menge' });
  if (n === null) throw new Error('Menge fehlt – 0 entfernt das Teil aus der Stückliste');
  if (!db.prepare('SELECT 1 FROM artikel WHERE sku = ?').get(sku)) throw new Error('Artikel nicht gefunden');
  if (!db.prepare('SELECT 1 FROM teil WHERE id = ?').get(teilId)) throw new Error('Teil nicht gefunden');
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
    platten: zahl(b.platten, { ganz: true, min: 1, name: 'Platten' }) ?? 1,
    minuten_platte: zahl(b.minuten_platte, { ganz: true, name: 'Minuten je Platte' }),
    gramm_platte: zahl(b.gramm_platte, { name: 'Gramm je Platte' }),
    material: text(b.material, 30) ? text(b.material, 30).toUpperCase() : null,
    modelle: text(b.modelle, 120),
    aktiv: b.aktiv ? 1 : 0,
  };
  if (!werte.name) throw new Error('Name fehlt');
  if (id) {
    const alt = db.prepare('SELECT * FROM druckdatei WHERE id = ?').get(id);
    if (!alt) throw new Error('Druckdatei nicht gefunden');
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
  const folge = fremd.length === eingetragen.length ? 'diese Druckdatei passt dann zu keinem Drucker' : 'Schreibweise prüfen';
  return ` Achtung: ${fremd.length === 1 ? 'Modell' : 'Modelle'} ${fremd.map((m) => `„${m}"`).join(', ')} gibt es bei keinem Drucker – ${folge}.`;
}

function druckdateiTeilSetzen(db, ddId, teilId, stueck) {
  const n = zahl(stueck, { ganz: true, name: 'Stück je Platte' });
  if (n === null) throw new Error('Stück je Platte fehlt – 0 entfernt das Teil von der Platte');
  if (!db.prepare('SELECT 1 FROM druckdatei WHERE id = ?').get(ddId)) throw new Error('Druckdatei nicht gefunden');
  if (!db.prepare('SELECT 1 FROM teil WHERE id = ?').get(teilId)) throw new Error('Teil nicht gefunden');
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
const haken = (formId, an) => `<input type="checkbox" name="aktiv" value="1" form="${esc(formId)}"${an ? ' checked' : ''} aria-label="aktiv">`;
const feld = (formId, name, wert, klasse = 'm', typ = 'text', extra = '') =>
  `<input class="${klasse}" type="${typ}" name="${name}" value="${esc(wert ?? '')}" form="${esc(formId)}" ${extra}>`;

function teilOptionen(teile) {
  return teile.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
}

// Bild-Zelle: Vorschau, Datei wählen (Upload per fetch in public/katalog.js), entfernen
function bildZelle(d, pfad, grenze) {
  const url = bild.bildUrl(d);
  const vorschau = url
    ? `<img class="vorschau" src="${esc(url)}" alt="${esc(`Bild ${d.name}`)}" width="64" height="64" loading="lazy">`
    : '<span class="vorschau" aria-hidden="true">kein Bild</span>';
  return `<td class="l"><div class="bild-feld">${vorschau}<div class="bild-knoepfe">
    <label class="datei-knopf">${url ? 'ersetzen' : 'Bild …'}<input type="file" accept=".3mf,.png,image/png"
      data-bild-upload="${esc(`${pfad}/bild`)}" data-max="${esc(grenze)}"
      aria-label="${esc(`Bild für ${d.name} hochladen (.3mf oder .png)`)}"></label>
    ${url ? `<form method="post" action="${esc(`${pfad}/bild-loeschen`)}" data-bestaetigen="${esc(`Bild von „${d.name}“ entfernen?`)}">
      <button class="mini aus" type="submit">entfernen</button></form>` : ''}
  </div></div></td>`;
}

// Ganze Sätze im Lager (lager.saetze): Zahl, bei mehreren Teilen darunter die knappsten; ohne Stückliste „–"
function saetzeZelle(s) {
  if (!s) return '<td>–</td>';
  const engpass = s.teileAnzahl > 1 ? `<div class="klein">Engpass: ${esc(s.engpass.map((t) => t.name).join(', '))}</div>` : '';
  return `<td><b>${esc(s.saetze)}</b>${engpass}</td>`;
}

function seiteKatalog(ctx, { meldung = '', fehler = '' } = {}) {
  const db = ctx.db;
  const materialVorgabe = vorgaben.material(db); // Vorgabe für neue Druckdateien (Einstellungen › Betrieb)
  const teile = lager.bestandListe(db);
  const teilName = new Map(teile.map((t) => [t.id, t.name]));
  const materialien = db.prepare('SELECT code FROM material ORDER BY code').all().map((m) => m.code);
  const artikel = db.prepare('SELECT * FROM artikel ORDER BY sku').all();
  const bom = db.prepare('SELECT * FROM artikel_teil ORDER BY sku, teil_id').all();
  const saetze = lager.saetze(db);
  const dateien = db.prepare('SELECT * FROM druckdatei ORDER BY name, id').all();
  const ddTeile = db.prepare('SELECT * FROM druckdatei_teil ORDER BY druckdatei_id, teil_id').all();

  const teileHtml = `<div class="breit"><table class="tabelle"><thead><tr><th>Name</th><th class="l">Lager-SKU</th>
    <th class="l">Material</th><th>DB €/Stück</th><th>Mindest&shy;bestand</th><th>aktiv</th><th>Bestand</th><th></th></tr></thead><tbody>
    ${teile.map((t) => {
    const f = `t-${t.id}`;
    return `<tr><td>${feld(f, 'name', t.name, 'b', 'text', 'required aria-label="Name"')}</td>
      <td class="l">${feld(f, 'lager_sku', t.lager_sku, 'm', 'text', 'aria-label="Lager-SKU"')}</td>
      <td class="l">${feld(f, 'material', t.material, 'n', 'text', 'list="materialien" aria-label="Material"')}</td>
      <td>${feld(f, 'db_stueck', t.db_stueck, 'n', 'number', 'step="0.01" min="0" aria-label="DB je Stück"')}</td>
      <td>${feld(f, 'mindestbestand', t.mindestbestand, 'n', 'number', 'step="1" min="0" aria-label="Mindestbestand"')}</td>
      <td>${haken(f, t.aktiv)}</td><td><b>${esc(t.bestand)}</b></td>
      <td><form id="${esc(f)}" method="post" action="/katalog/teil/${encodeURIComponent(t.id)}"><button class="klein haupt" type="submit">speichern</button></form></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <datalist id="materialien">${materialien.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
  <div class="neu-titel">${mikroLabel('Neues Teil', { ebene: 3 })}</div>
  <form method="post" action="/katalog/teil" class="neu">
    <input class="b" name="name" placeholder="Neues Teil" required aria-label="Name">
    <input class="m" name="lager_sku" placeholder="Lager-SKU (optional)" aria-label="Lager-SKU">
    <input class="n" name="material" value="${esc(materialVorgabe)}" list="materialien" aria-label="Material">
    <input class="n" name="db_stueck" type="number" step="0.01" min="0" placeholder="DB €" aria-label="DB je Stück">
    <input class="n" name="mindestbestand" type="number" step="1" min="0" placeholder="Mindest" aria-label="Mindestbestand">
    <button class="haupt" type="submit">Teil anlegen</button>
  </form>`;

  const bestandHtml = teile.length ? `<div class="breit"><table class="tabelle"><thead><tr><th>Teil</th><th>Bestand</th>
    <th>neuer Bestand</th><th class="l">Grund</th><th class="l">Notiz</th><th></th></tr></thead><tbody>
    ${teile.map((t) => {
    const f = `l-${t.id}`;
    return `<tr><td>${esc(t.name)}</td><td><b>${esc(t.bestand)}</b></td>
      <td>${feld(f, 'bestand', '', 'n', 'number', 'step="1" min="0" required aria-label="neuer Bestand"')}</td>
      <td class="l"><select name="grund" form="${esc(f)}" aria-label="Grund"><option value="korrektur">Korrektur</option><option value="inventur">Inventur</option></select></td>
      <td class="l">${feld(f, 'notiz', '', 'm', 'text', 'placeholder="optional" aria-label="Notiz"')}</td>
      <td><form id="${esc(f)}" method="post" action="/katalog/bestand/${encodeURIComponent(t.id)}"><button class="klein gold" type="submit">buchen</button></form></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <p class="klein">Gebucht wird nur die Differenz zum aktuellen Bestand. Eine Inventur wird auch ohne Differenz vermerkt.</p>`
    : '<p class="leer">Noch keine Teile.</p>';

  const artikelHtml = `${artikel.length ? `<div class="breit"><table class="tabelle"><thead><tr><th>SKU</th><th class="l">Titel</th>
    <th>aktiv</th><th class="l">Stückliste</th><th>ganze Sätze im Lager</th><th></th></tr></thead><tbody>
    ${artikel.map((a) => {
    const f = `a-${a.sku}`;
    const zeilen = bom.filter((z) => z.sku === a.sku);
    const pfad = `/katalog/artikel/${encodeURIComponent(a.sku)}`;
    return `<tr><td class="mono">${esc(a.sku)}</td><td class="l">${feld(f, 'titel', a.titel, 'b', 'text', 'aria-label="Titel"')}</td><td>${haken(f, a.aktiv)}</td>
      <td class="l"><div class="liste-klein stueckliste">
        ${zeilen.map((z) => `<form method="post" action="${pfad}/teil" class="teil-zeile"><input type="hidden" name="teil_id" value="${esc(z.teil_id)}">
          <input class="n" type="number" name="menge" min="0" step="1" value="${esc(z.menge)}" required aria-label="Menge">×&nbsp;${esc(teilName.get(z.teil_id) || `#${z.teil_id}`)}
          <button class="mini aus" type="submit">ändern</button></form>`).join('')}
        ${zeilen.length ? '' : '<span class="klein">keine Teile – SKU wird nicht eingeplant</span>'}
        <form method="post" action="${pfad}/teil" class="teil-neu"><input class="n" type="number" name="menge" min="1" step="1" value="1" required aria-label="Menge">×
          <select name="teil_id" aria-label="Teil">${teilOptionen(teile)}</select><button class="mini haupt" type="submit">+ Teil</button></form>
      </div></td>${saetzeZelle(saetze.get(a.sku))}
      <td><form id="${esc(f)}" method="post" action="${pfad}"><button class="klein haupt" type="submit">speichern</button></form></td></tr>`;
  }).join('')}
  </tbody></table></div><p class="klein">Menge 0 → Teil aus der Stückliste entfernen.
  Ganze Sätze im Lager: so oft lässt sich der Artikel aus dem Teile-Bestand vollständig zusammenstellen – das knappste Teil
  begrenzt, negativer Bestand zählt als 0. Jeder Artikel ist für sich gerechnet; Artikel mit gemeinsamen Teilen nicht addieren.</p>`
    : leer({ symbol: 'katalog', text: 'Noch keine Artikel – SKUs im Produktmix eintragen und importieren oder hier anlegen.' })}
  ${standLesen(db) ? `<form method="post" action="/katalog/artikel-aus-packstation" class="neu">
    <button class="gold" type="submit">Artikel aus der ${esc(QUELLE)} übernehmen</button>
    <span class="klein">legt fehlende SKUs mit Titel an – die Teile je Artikel trägst du danach ein</span>
  </form>` : ''}
  <div class="neu-titel">${mikroLabel('Neuer Artikel', { ebene: 3 })}</div>
  <form method="post" action="/katalog/artikel" class="neu">
    <input class="m" name="sku" placeholder="SKU" required aria-label="SKU">
    <input class="b" name="titel" placeholder="Titel" aria-label="Titel">
    <button class="haupt" type="submit">Artikel anlegen</button>
  </form>`;

  const grenze = uploadGrenze(ctx.config);
  const dateienHtml = `${dateien.length ? `<div class="breit"><table class="tabelle dd-tabelle"><thead><tr><th class="l">Bild</th>
    <th class="l">Name · Muster</th><th>Platten</th><th>min/Platte</th><th>g/Platte</th><th class="l">Material · Modelle</th>
    <th class="l">Teile je Platte</th><th class="l">aktiv · Quelle</th></tr></thead><tbody>
    ${dateien.map((d) => {
    const f = `d-${d.id}`;
    const pfad = `/katalog/druckdatei/${encodeURIComponent(d.id)}`;
    const zeilen = ddTeile.filter((z) => z.druckdatei_id === d.id);
    // Muster, die (z. B. nach strengeren Regeln) nicht mehr gelten, ordnen nichts zu – hier sichtbar machen
    const ungueltig = zuordnung.musterListe(d.muster).filter((m) => zuordnung.istRegex(m) && !zuordnung.regexAus(m));
    return `<tr${d.muster && !ungueltig.length ? '' : ' class="pruefen"'}>${bildZelle(d, pfad, grenze)}
      <td class="l"><div class="stapel dd-datei">${feld(f, 'name', d.name, 'b', 'text', 'required aria-label="Name"')}
        <textarea class="b" name="muster" form="${esc(f)}" rows="${Math.min(4, Math.max(1, String(d.muster || '').split('\n').length))}"
        placeholder="Dateiname oder /Regex/" aria-label="Muster">${esc(d.muster || '')}</textarea>
        ${ungueltig.length ? `<span class="klein muster-ungueltig">⚠ wird ignoriert (zu riskant oder ungültig): ${ungueltig.map((m) => `<span class="mono">${esc(m)}</span>`).join(', ')}
          – vereinfachen, z. B. höchstens zwei <span class="mono">.*</span></span>` : ''}</div></td>
      <td>${feld(f, 'platten', d.platten, 'n', 'number', 'min="1" step="1" aria-label="Platten"')}</td>
      <td>${feld(f, 'minuten_platte', d.minuten_platte, 'n', 'number', 'min="0" step="1" aria-label="Minuten je Platte"')}</td>
      <td>${feld(f, 'gramm_platte', d.gramm_platte, 'n', 'number', 'min="0" step="0.1" aria-label="Gramm je Platte"')}</td>
      <td class="l"><div class="stapel">${feld(f, 'material', d.material, 'n', 'text', 'list="materialien" aria-label="Material"')}
        ${feld(f, 'modelle', d.modelle, 'm', 'text', 'placeholder="leer = alle" aria-label="Modelle"')}</div></td>
      <td class="l"><div class="liste-klein dd-teile">
        ${zeilen.map((z) => `<form method="post" action="${pfad}/teil" class="teil-zeile"><input type="hidden" name="teil_id" value="${esc(z.teil_id)}">
          <input class="n" type="number" name="stueck_platte" min="0" step="1" value="${esc(z.stueck_platte)}" required aria-label="Stück je Platte">×&nbsp;${esc(teilName.get(z.teil_id) || `#${z.teil_id}`)}
          <button class="mini aus" type="submit">ändern</button></form>`).join('')}
        <form method="post" action="${pfad}/teil" class="teil-neu"><input class="n" type="number" name="stueck_platte" min="1" step="1" value="1" required aria-label="Stück je Platte">×
          <select name="teil_id" aria-label="Teil">${teilOptionen(teile)}</select><button class="mini haupt" type="submit">+ Teil</button></form>
      </div></td>
      <td class="l"><div class="stapel"><label class="haken-zeile">${haken(f, d.aktiv)} aktiv</label>
        <span class="klein dd-quelle" title="Quelle der Werte">Quelle: ${esc(d.werte_quelle || '–')}</span>
        <form id="${esc(f)}" method="post" action="${pfad}"><button class="klein haupt" type="submit">speichern</button></form></div></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <p class="klein">Muster: ein Eintrag je Zeile – normalisierter Dateiname (klein, ä→ae, ohne Endung, _ und - als Leerzeichen,
  z. B. „schiene v5 griff“) oder /Regex/. Im Protokoll zugeordnete Drucke ergänzen Muster automatisch.
  Gelb = noch kein Muster: Drucke dieser Datei werden nicht erkannt. Platten &gt; 1 = PrintFlow-Datei (nur auf PrintFlow-Druckern).
  Modelle kommagetrennt (z. B. „P2S, A1") – die Druckdatei gilt dann nur für diese Modelle; passt für einen Drucker keine,
  bleibt sein Druck nicht zugeordnet. Passen mehrere, gewinnt ein exakter Name vor einem /Regex/,
  dann die Druckdatei mit den wenigsten Modellen.
  Geänderte Zeit/Gewicht setzen die Quelle auf „manuell" – der Produktmix-Import überschreibt sie dann nicht mehr.<br>
  Bild: die geslicte <span class="mono">.3mf</span> aus Bambu Studio/Orca wählen (höchstens ${esc(groesseText(grenze))}) –
  übernommen wird nur das Vorschaubild der Platte (<span class="mono">Metadata/plate_1.png</span>). Alternativ ein PNG bis 2048×2048 px und 2 MB.</p>`
    : '<p class="leer">Noch keine Druckdateien.</p>'}
  <div class="neu-titel">${mikroLabel('Neue Druckdatei', { ebene: 3 })}</div>
  <form method="post" action="/katalog/druckdatei" class="neu">
    <input class="b" name="name" placeholder="Neue Druckdatei" required aria-label="Name">
    <input class="b" name="muster" placeholder="Muster" aria-label="Muster">
    <input class="n" name="platten" type="number" min="1" step="1" value="1" aria-label="Platten">
    <input class="n" name="minuten_platte" type="number" min="0" step="1" placeholder="min" aria-label="Minuten je Platte">
    <input class="n" name="gramm_platte" type="number" min="0" step="0.1" placeholder="g" aria-label="Gramm je Platte">
    <input class="n" name="material" value="${esc(materialVorgabe)}" list="materialien" aria-label="Material">
    <input class="m" name="modelle" placeholder="Modelle (leer = alle)" aria-label="Modelle">
    <button class="haupt" type="submit">Druckdatei anlegen</button>
  </form>`;

  const mix = produktmix.dateiFinden(ctx.config.DATEN_DIR);
  const importHtml = `<p>Übernimmt <span class="mono">produktmix.csv</span> aus dem Datenordner: Teile, Druckdateien und – sobald dort SKUs
  eingetragen sind – Artikel mit Stückliste. Wiederholbar; gefüllte CSV-Felder überschreiben, leere nicht. Druckdateien mit Quelle
  „gemessen" oder „manuell" bleiben unverändert. Format: <span class="mono">seed/produktmix.beispiel.csv</span> (erfundene Produkte).</p>
  ${mix ? `<p class="klein">Datei: Datenordner</p>
  <form method="post" action="/katalog/import" data-bestaetigen="Produktmix jetzt importieren?">
    <button class="gold" type="submit">Produktmix importieren</button>
  </form>` : `<p class="klein">Keine <span class="mono">produktmix.csv</span> im Datenordner <span class="mono">${esc(ctx.config.DATEN_DIR)}</span> – erst dort ablegen.</p>`}`;

  const ohneMuster = dateien.filter((d) => !d.muster).length;
  const inhalt = `${STIL}
<p class="klein nur-handy">Tipp: Den Katalog am besten am Mac bearbeiten – am Handy lassen sich die Tabellen seitlich wischen.</p>
<div class="katalog">
${abschnitt({ titel: 'Teile', anzahl: teile.length, id: 'teile', inhalt: teileHtml })}
${abschnitt({ titel: 'Bestand korrigieren', id: 'bestand', inhalt: bestandHtml })}
${abschnitt({ titel: 'Artikel & Stückliste', anzahl: artikel.length, id: 'artikel', inhalt: artikelHtml })}
${abschnitt({
    titel: 'Druckdateien', anzahl: dateien.length, id: 'druckdateien', inhalt: dateienHtml,
    aktionen: ohneMuster ? pill({ ton: 'warn', symbol: 'warnung', text: `${ohneMuster} ohne Muster`, titel: 'Drucke dieser Dateien werden nicht erkannt' }) : '',
  })}
${abschnitt({ titel: 'Produktmix importieren', id: 'import', inhalt: importHtml })}
</div>`;
  const reiterHtml = reiter([
    { href: '#teile', text: 'Teile & Bestand', aktiv: true, anzahl: teile.length },
    { href: '#artikel', text: 'Artikel & Sätze', anzahl: artikel.length },
    { href: '#druckdateien', text: 'Druckdateien', anzahl: dateien.length },
    { href: '#import', text: 'Import' },
  ], { label: 'Katalog', aktuell: 'location', klasse: 'katalog-reiter', sprungmarken: true });
  return rahmen('katalog', inhalt, {
    titel: 'HEX-FARM · Katalog', meldung, fehler, skripte: ['katalog.js'], ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'katalog', titel: 'Katalog',
      unterzeile: 'Teile und Bestand, Artikel mit Stückliste, Druckdateien – die Grundlage für Druckplan und Protokoll',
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
    if (!mix) throw new Error('Keine produktmix.csv im Datenordner – erst dort ablegen.');
    const erg = produktmix.importierenDatei(db, mix.datei);
    const fehler = erg.fehler.length ? ` Fehler: ${erg.fehler.slice(0, 3).map((f) => `Zeile ${f.zeile}: ${f.text}`).join(' · ')}` : '';
    zurueck(res, `Produktmix importiert – ${produktmix.zusammenfassung(erg)}.${fehler}`);
  }));

  app.post('/katalog/teil', sicher('teile', (req, res) => {
    teilSpeichern(db, null, req.body);
    zurueck(res, 'Teil angelegt.', 'teile');
  }));
  app.post('/katalog/teil/:id', sicher('teile', (req, res) => {
    teilSpeichern(db, parseInt(req.params.id, 10), req.body);
    zurueck(res, 'Teil gespeichert.', 'teile');
  }));

  app.post('/katalog/bestand/:id', sicher('bestand', (req, res) => {
    const grund = req.body.grund === 'inventur' ? 'inventur' : 'korrektur';
    const neu = zahl(req.body.bestand, { ganz: true, name: 'Bestand' });
    if (neu == null) throw new Error('Neuen Bestand eintragen');
    const erg = lager.korrektur(db, parseInt(req.params.id, 10), neu, text(req.body.notiz, 300), { grund });
    zurueck(res, `Bestand ${erg.alt} → ${erg.neu} (${erg.differenz >= 0 ? '+' : ''}${erg.differenz}) gebucht.`, 'bestand');
  }));

  app.post('/katalog/artikel', sicher('artikel', (req, res) => {
    const sku = artikelSpeichern(db, null, req.body);
    zurueck(res, `Artikel ${sku} angelegt.`, 'artikel');
  }));
  app.post('/katalog/artikel-aus-packstation', sicher('artikel', (req, res) => {
    const erg = artikelAusPackstation(db);
    zurueck(res, `${erg.neu} Artikel aus der ${QUELLE} übernommen. Jetzt je Artikel die Teile eintragen.`, 'artikel');
  }));
  app.post('/katalog/artikel/:sku', sicher('artikel', (req, res) => {
    artikelSpeichern(db, req.params.sku, req.body);
    zurueck(res, `Artikel ${req.params.sku} gespeichert.`, 'artikel');
  }));
  app.post('/katalog/artikel/:sku/teil', sicher('artikel', (req, res) => {
    stuecklisteSetzen(db, req.params.sku, parseInt(req.body.teil_id, 10), req.body.menge);
    zurueck(res, `Stückliste ${req.params.sku} gespeichert.`, 'artikel');
  }));

  app.post('/katalog/druckdatei', sicher('druckdateien', (req, res) => {
    druckdateiSpeichern(db, null, req.body);
    zurueck(res, `Druckdatei angelegt – jetzt Teile je Platte eintragen.${modelleHinweis(db, req.body.modelle)}`, 'druckdateien');
  }));
  app.post('/katalog/druckdatei/:id', sicher('druckdateien', (req, res) => {
    druckdateiSpeichern(db, parseInt(req.params.id, 10), req.body);
    zurueck(res, `Druckdatei gespeichert.${modelleHinweis(db, req.body.modelle)}`, 'druckdateien');
  }));
  app.post('/katalog/druckdatei/:id/teil', sicher('druckdateien', (req, res) => {
    druckdateiTeilSetzen(db, parseInt(req.params.id, 10), parseInt(req.body.teil_id, 10), req.body.stueck_platte);
    zurueck(res, 'Teile je Platte gespeichert.', 'druckdateien');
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
    if (!druckdateiDa(idAus(req.params.id))) return antwort(res, 404, false, 'Druckdatei nicht gefunden');
    if (uploadsLaufend >= UPLOADS_MAX) return antwort(res, 429, false, 'Gerade laufen schon Uploads – gleich noch einmal versuchen');
    uploadsLaufend += 1;
    let frei = false;
    const freigeben = () => { if (!frei) { frei = true; uploadsLaufend -= 1; } };
    res.on('finish', freigeben);
    res.on('close', freigeben);
    return rohLeser(req, res, (err) => {
      if (!err) return next();
      if (err.status === 413 || err.type === 'entity.too.large') {
        return antwort(res, 413, false, `Datei zu groß (höchstens ${groesseText(grenze)})`);
      }
      if (err.status === 415) return antwort(res, 415, false, 'Komprimierte Uploads werden nicht angenommen');
      return antwort(res, 400, false, 'Upload fehlgeschlagen');
    });
  }, (req, res) => {
    const id = idAus(req.params.id);
    if (!Buffer.isBuffer(req.body)) return antwort(res, 415, false, 'Upload bitte als application/octet-stream senden');
    if (!req.body.length) return antwort(res, 400, false, 'Leere Datei');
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
      ctx.log.error(`Bild für Druckdatei ${id} nicht gespeichert:`, e.message);
      return antwort(res, 500, false, 'Bild konnte nicht gespeichert werden – siehe Log');
    }
    db.prepare('UPDATE druckdatei SET bild_stand = ? WHERE id = ?').run(Date.now(), id);
    return antwort(res, 200, true, `Bild gespeichert (${masse.breite}×${masse.hoehe} px).`);
  });

  app.post('/katalog/druckdatei/:id/bild-loeschen', (req, res) => {
    const id = idAus(req.params.id);
    try {
      if (!druckdateiDa(id)) throw new Error('Druckdatei nicht gefunden');
      bild.loeschen(ctx.config.DATEN_DIR, id);
      db.prepare('UPDATE druckdatei SET bild_stand = NULL WHERE id = ?').run(id);
    } catch (e) {
      if (!e.code) return zurueck(res, e.message, 'druckdateien', true);
      ctx.log.error(`Bild für Druckdatei ${id} nicht entfernt:`, e.message);
      return zurueck(res, 'Bild konnte nicht entfernt werden – siehe Log', 'druckdateien', true);
    }
    return zurueck(res, 'Bild entfernt.', 'druckdateien');
  });

  app.get('/bilder/druckdatei/:id.png', (req, res) => {
    const id = idAus(req.params.id);
    const zeile = id ? db.prepare('SELECT bild_stand FROM druckdatei WHERE id = ?').get(id) : null;
    if (!zeile || !zeile.bild_stand) return res.status(404).send('Nicht gefunden');
    return fs.readFile(bild.bildPfad(ctx.config.DATEN_DIR, id), (err, daten) => {
      if (err) {
        if (err.code !== 'ENOENT') ctx.log.error(`Bild ${id} nicht lesbar:`, err.message);
        return res.status(404).send('Nicht gefunden');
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
