/* HEX-FARM – Browser-Logik (kein Inline-JS wegen CSP).
   Bewusst altes, framework-freies JavaScript (läuft ohne Build auch auf alten Geräten).
   Rahmen: Darstellung (System/Hell/Dunkel), Seitenleiste einklappen, Live-Anzeige und
   Abzeichen der Navigation (SSE „gesamt"); Seiten: Formulare, Drucker-Seite (Ansicht, Größe,
   Sortierung, Suche, Filter, Live-Karten), Kameras, Sprungmarken (Katalog, Einstellungen). */
(function () {
  'use strict';

  // Texte: Deutsch liefert die Seite in <script id="texte"> (src/web/rahmen.js), sonst gilt der englische Text
  var TEXTE = (function () {
    try { var el = document.getElementById('texte'); return el ? JSON.parse(el.textContent) : {}; } catch (e) { return {}; }
  })();
  function t(text, werte) {
    var s = Object.prototype.hasOwnProperty.call(TEXTE, text) ? TEXTE[text] : text;
    return werte ? s.replace(/\{(\w+)\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(werte, k) ? String(werte[k]) : m; }) : s;
  }

  var toast = document.getElementById('toast');
  function zeigeToast(text, ok) {
    if (!toast) return;
    toast.textContent = text;
    toast.className = ok ? 'gruen' : 'rot';
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toast.className = ''; toast.style.display = 'none'; }, ok ? 1800 : 3200);
    toast.style.display = 'block';
  }
  window.zeigeToast = zeigeToast;

  function seitendaten() {
    var el = document.getElementById('seitendaten');
    if (!el) return null;
    try { return JSON.parse(el.textContent); } catch (e) { return null; }
  }
  window.seitendaten = seitendaten;

  var html = document.documentElement;

  // ---- Darstellung: System → Hell → Dunkel (data-thema an <html>, localStorage hexfarm.thema).
  //      Vor dem ersten Zeichnen setzt /static/thema.js die gemerkte Wahl. ----
  var THEMEN = ['system', 'hell', 'dunkel'];
  var THEMA_TEXT = { system: t('System'), hell: t('Light'), dunkel: t('Dark') };

  function themaJetzt() {
    var wahl = html.getAttribute('data-thema');
    return wahl === 'hell' || wahl === 'dunkel' ? wahl : 'system';
  }

  function themaZeigen() {
    var jetzt = themaJetzt();
    var naechstes = THEMEN[(THEMEN.indexOf(jetzt) + 1) % THEMEN.length];
    var knopf = document.getElementById('thema-knopf');
    if (knopf) {
      knopf.setAttribute('aria-label', t('Appearance: {thema}', { thema: THEMA_TEXT[jetzt] }));
      knopf.title = t('Appearance: {thema} – tap for {naechstes}', { thema: THEMA_TEXT[jetzt], naechstes: THEMA_TEXT[naechstes] });
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-thema-wert]'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-thema-wert') === jetzt ? 'true' : 'false');
    });
  }

  function themaSetzen(wahl, merken) {
    if (wahl === 'hell' || wahl === 'dunkel') html.setAttribute('data-thema', wahl); else html.removeAttribute('data-thema');
    if (merken) {
      try {
        if (wahl === 'hell' || wahl === 'dunkel') window.localStorage.setItem('hexfarm.thema', wahl);
        else window.localStorage.removeItem('hexfarm.thema');
      } catch (e) { /* gilt dann bis zum Neuladen */ }
    }
    themaZeigen();
  }

  function themaEinrichten() {
    var knopf = document.getElementById('thema-knopf');
    if (knopf) {
      knopf.hidden = false;
      knopf.addEventListener('click', function () {
        themaSetzen(THEMEN[(THEMEN.indexOf(themaJetzt()) + 1) % THEMEN.length], true);
      });
    }
    // die Wahl (Einstellungen › Darstellung, Mehr) ist schon sichtbar – CSS zeigt den Stand aus data-thema
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-thema-wert]');
      if (b) themaSetzen(b.getAttribute('data-thema-wert'), true);
    });
    // in einem anderen Tab umgeschaltet
    window.addEventListener('storage', function (e) {
      if (e.key === 'hexfarm.thema') themaSetzen(e.newValue === 'hell' || e.newValue === 'dunkel' ? e.newValue : 'system', false);
    });
    themaZeigen();
  }

  // ---- Seitenleiste einklappen (Knopf nur am Desktop sichtbar; localStorage hexfarm.leiste) ----
  function leisteEinrichten() {
    var knopf = document.getElementById('leiste-knopf');
    if (!knopf) return;
    function zeigen() {
      var schmal = html.getAttribute('data-leiste') === 'schmal';
      var text = schmal ? t('Expand sidebar') : t('Collapse sidebar');
      knopf.setAttribute('aria-expanded', schmal ? 'false' : 'true');
      knopf.setAttribute('aria-label', text);
      knopf.title = text;
    }
    knopf.hidden = false;
    knopf.addEventListener('click', function () {
      var schmal = html.getAttribute('data-leiste') !== 'schmal';
      if (schmal) html.setAttribute('data-leiste', 'schmal'); else html.removeAttribute('data-leiste');
      try {
        if (schmal) window.localStorage.setItem('hexfarm.leiste', 'schmal'); else window.localStorage.removeItem('hexfarm.leiste');
      } catch (e) { /* gilt dann bis zum Neuladen */ }
      zeigen();
    });
    zeigen();
  }

  // ---- Sprungmarken (Katalog-Reiter, Einstellungen): der Abschnitt, der gerade oben steht, bekommt
  //      aria-current="location" (ohne JavaScript bleibt der erste markiert – oben steht ja der erste) ----
  function sprungmarkenEinrichten() {
    Array.prototype.forEach.call(document.querySelectorAll('nav[data-sprungmarken]'), function (nav) {
      var eintraege = [];
      Array.prototype.forEach.call(nav.querySelectorAll('a[href^="#"]'), function (a) {
        var ziel = document.getElementById(a.getAttribute('href').slice(1));
        if (ziel) eintraege.push({ link: a, ziel: ziel });
      });
      if (!eintraege.length) return;
      var markiert = null;
      function setzen(link) {
        if (link === markiert) return;
        markiert = link;
        eintraege.forEach(function (e) {
          if (e.link === link) e.link.setAttribute('aria-current', 'location'); else e.link.removeAttribute('aria-current');
        });
        // waagerechte Leiste (Handy): den aktuellen Eintrag ins Bild schieben – nur die Leiste, nie die Seite
        if (nav.scrollWidth > nav.clientWidth + 1) {
          var r = link.getBoundingClientRect();
          var n = nav.getBoundingClientRect();
          if (r.left < n.left || r.right > n.right) nav.scrollLeft += r.left - n.left - 16;
        }
      }
      function pruefen() {
        var grenze = Math.min(160, window.innerHeight * 0.3);
        var aktuell = eintraege[0].link;
        eintraege.forEach(function (e) { if (e.ziel.getBoundingClientRect().top <= grenze) aktuell = e.link; });
        // ganz unten angekommen: kurze Abschnitte am Ende erreichen die Grenze nie – dann gilt der Abschnitt aus
        // der Adresse (eben angetippt), wenn er zu sehen ist, sonst der letzte
        var unten = document.documentElement.scrollHeight - window.innerHeight;
        if (unten > 2 && window.scrollY >= unten - 2) {
          var ausAdresse = null;
          eintraege.forEach(function (e) {
            var r = e.ziel.getBoundingClientRect();
            if ('#' + e.ziel.id === window.location.hash && r.top < window.innerHeight && r.bottom > 0) ausAdresse = e.link;
          });
          aktuell = ausAdresse || eintraege[eintraege.length - 1].link;
        }
        setzen(aktuell);
      }
      var geplant = false;
      window.addEventListener('scroll', function () {
        if (geplant) return;
        geplant = true;
        window.requestAnimationFrame(function () { geplant = false; pruefen(); });
      }, { passive: true });
      window.addEventListener('hashchange', pruefen);
      window.addEventListener('resize', pruefen);
      pruefen();
    });
  }

  // ---- Abzeichen an der Navigation (Zahl, Tooltip „Braucht dich: 2", versteckt bei 0) ----
  function abzeichenSetzen(art, wert) {
    var n = Math.max(0, Math.floor(Number(wert) || 0));
    Array.prototype.forEach.call(document.querySelectorAll('[data-abzeichen="' + art + '"]'), function (el) {
      var zahl = el.querySelector('b');
      if (zahl) zahl.textContent = String(n);
      var vor = el.querySelector('.vh');
      if (vor) el.title = vor.textContent + n;
      el.hidden = !n;
    });
  }

  function knoepfeSperren(f, gesperrt) {
    Array.prototype.forEach.call(f.querySelectorAll('button[type="submit"], button:not([type])'), function (b) { b.disabled = gesperrt; });
  }

  // Formular mit data-schnell: per fetch absenden (Seite bleibt stehen, Kamerabilder
  // laden nicht neu), Antwort als JSON { ok, meldung } → Meldung einblenden.
  function schnellSenden(f) {
    knoepfeSperren(f, true);
    var freigeben = function () { f.removeAttribute('data-gesendet'); knoepfeSperren(f, false); };
    window.fetch(f.getAttribute('action'), {
      method: 'POST',
      body: new URLSearchParams(new FormData(f)),
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      redirect: 'manual',
    }).then(function (r) {
      if (r.type === 'opaqueredirect') { window.location.reload(); return null; } // abgemeldet → Login
      var typ = r.headers.get('content-type') || '';
      if (typ.indexOf('application/json') < 0) return { ok: false, meldung: t('Unexpected response ({status}).', { status: r.status }) };
      return r.json();
    }).then(function (d) {
      if (!d) return;
      zeigeToast(d.meldung || (d.ok ? t('Done.') : t('Failed.')), Boolean(d.ok));
      if (!d.ok) freigeben();
    }).catch(function () {
      zeigeToast(t('No connection – please try again.'), false);
      freigeben();
    });
  }

  // Formulare/Knöpfe mit data-bestaetigen="Text?" fragen vorher nach.
  // Nach dem Absenden werden die Knöpfe gesperrt – verhindert Doppeltippen
  // (z. B. zwei Rollenwechsel oder doppelter Wareneingang).
  document.addEventListener('submit', function (e) {
    var f = e.target;
    var frage = f.getAttribute && f.getAttribute('data-bestaetigen');
    if (frage && !window.confirm(frage)) { e.preventDefault(); return; }
    if (f.getAttribute && f.getAttribute('data-gesendet') === '1') { e.preventDefault(); return; }
    if (f.setAttribute) f.setAttribute('data-gesendet', '1');
    if (f.hasAttribute && f.hasAttribute('data-schnell') && window.fetch && window.FormData && window.URLSearchParams) {
      e.preventDefault();
      schnellSenden(f);
      return;
    }
    setTimeout(function () { knoepfeSperren(f, true); }, 0);
  }, true);
  // Zurück-Navigation aus dem Cache: Formulare wieder freigeben
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    Array.prototype.forEach.call(document.querySelectorAll('form[data-gesendet]'), function (f) {
      f.removeAttribute('data-gesendet');
      Array.prototype.forEach.call(f.querySelectorAll('button'), function (b) { b.disabled = false; });
    });
  });

  var uebersicht = document.getElementById('uebersicht');
  var kameraPruefen = function () {};
  var filternAnwenden = function () {};

  function speicherLesen(schluessel) {
    try { return window.localStorage.getItem(schluessel); } catch (e) { return null; }
  }
  function speicherSetzen(schluessel, wert) {
    try {
      if (wert == null) window.localStorage.removeItem(schluessel); else window.localStorage.setItem(schluessel, wert);
    } catch (e) { /* privates Fenster / gesperrt: gilt bis zum Neuladen */ }
  }

  // ---- Drucker-Seite: Ansicht Karten (S/M/L) oder Liste ----
  //      data-ansicht="liste" und data-groesse="s|m|l" an <html> – gesetzt schon vor dem Zeichnen von
  //      /static/thema.js; ohne gemerkte Größe: Handy S, sonst M (per CSS). localStorage hexfarm.ansicht
  //      (karten|liste) und hexfarm.groesse (s|m|l).
  var schmal = window.matchMedia ? window.matchMedia('(max-width: 760px)') : null;

  function ansichtJetzt() { return html.getAttribute('data-ansicht') === 'liste' ? 'liste' : 'karten'; }
  function groesseJetzt() {
    var g = html.getAttribute('data-groesse');
    return g === 's' || g === 'm' || g === 'l' ? g : (schmal && schmal.matches ? 's' : 'm');
  }

  // Wahl von vor 0.6 umschreiben: Kacheln → Karten M, Kompakt (oder „Kameras aus") → Karten S, Liste bleibt
  function alteAnsichtUebernehmen() {
    var alt = speicherLesen('hexfarm.ansicht');
    var kamerasAus = speicherLesen('hexfarm.kameras') === 'aus';
    if (alt === 'kacheln' || alt === 'kompakt' || (!alt && kamerasAus)) {
      speicherSetzen('hexfarm.ansicht', 'karten');
      if (!speicherLesen('hexfarm.groesse')) speicherSetzen('hexfarm.groesse', alt === 'kacheln' ? 'm' : 's');
    }
    if (kamerasAus) speicherSetzen('hexfarm.kameras', null);
  }

  function ansichtZeigen() {
    var a = ansichtJetzt();
    var g = groesseJetzt();
    Array.prototype.forEach.call(document.querySelectorAll('[data-ansicht-wert]'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-ansicht-wert') === a ? 'true' : 'false');
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-groesse-wert]'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-groesse-wert') === g ? 'true' : 'false');
    });
    var groessen = document.querySelector('.ue-groessen');
    if (groessen) groessen.hidden = a === 'liste'; // Größe gilt nur für Karten
    kameraPruefen();
  }

  function ansichtEinrichten() {
    if (!uebersicht) return;
    alteAnsichtUebernehmen();
    Array.prototype.forEach.call(uebersicht.querySelectorAll('[data-nur-js]'), function (el) { el.hidden = false; });
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-ansicht-wert], [data-groesse-wert]');
      if (!b) return;
      var a = b.getAttribute('data-ansicht-wert');
      if (a === 'karten' || a === 'liste') {
        if (a === 'liste') html.setAttribute('data-ansicht', 'liste'); else html.removeAttribute('data-ansicht');
        speicherSetzen('hexfarm.ansicht', a);
      }
      var g = b.getAttribute('data-groesse-wert');
      if (g === 's' || g === 'm' || g === 'l') {
        html.setAttribute('data-groesse', g);
        speicherSetzen('hexfarm.groesse', g);
      }
      ansichtZeigen();
    });
    // ohne eigene Wahl folgt die Größe dem Bildschirm (Handy S, sonst M)
    if (schmal && schmal.addEventListener) schmal.addEventListener('change', ansichtZeigen);
    ansichtZeigen();
  }

  // ---- Sortierung: Dringlichkeit (Bereiche „Braucht dich" / „Läuft & frei") oder Name (ein Raster) ----
  //      localStorage hexfarm.sortierung = name. SSE „reihenfolge" ordnet nur in der Dringlichkeit um –
  //      nach Name merkt es sich die Reihenfolge für den Rückweg und zählt nur „Braucht dich".
  var sortierung = 'dringlichkeit';
  var letzteBereiche = null;

  function karten() { return uebersicht ? uebersicht.querySelectorAll('.dk[data-id]') : []; }

  function bereicheAusDom() {
    return ['dich', 'rest'].map(function (id) {
      var feld = document.getElementById('farm-' + id);
      var ids = [];
      if (feld) Array.prototype.forEach.call(feld.children, function (k) { ids.push(k.getAttribute('data-id')); });
      return { id: id, ids: ids };
    });
  }

  function zaehlerZeigen(bereiche) {
    for (var i = 0; i < bereiche.length; i += 1) {
      if (bereiche[i].id !== 'dich' || !bereiche[i].ids) continue;
      var anzahl = document.getElementById('anzahl-dich');
      if (anzahl) anzahl.textContent = String(bereiche[i].ids.length);
      var gut = document.getElementById('alles-gut');
      if (gut) gut.hidden = bereiche[i].ids.length > 0;
    }
  }

  // Karten in „Braucht dich" / „Läuft & frei" verschieben (insertBefore – Bilder laden nicht neu)
  function nachDringlichkeitOrdnen(bereiche) {
    for (var j = 0; j < bereiche.length; j += 1) {
      var b = bereiche[j];
      var feld = document.getElementById('farm-' + b.id);
      if (!feld || !b.ids) continue;
      for (var i = 0; i < b.ids.length; i += 1) {
        var knoten = document.getElementById('k-' + b.ids[i]);
        if (knoten && feld.children[i] !== knoten) feld.insertBefore(knoten, feld.children[i] || null);
      }
      var bereich = document.getElementById('b-' + b.id);
      if (bereich) bereich.hidden = b.ids.length === 0;
    }
    // was noch im Namens-Raster steht (sollte nicht vorkommen), kommt zum Rest
    var nachName = document.getElementById('farm-name');
    var rest = document.getElementById('farm-rest');
    while (nachName && rest && nachName.firstElementChild) rest.appendChild(nachName.firstElementChild);
    var bn = document.getElementById('b-name');
    if (bn) bn.hidden = true;
  }

  function nachNameOrdnen() {
    var feld = document.getElementById('farm-name');
    if (!feld) return;
    var liste = Array.prototype.slice.call(karten());
    liste.sort(function (a, b) {
      return String(a.getAttribute('data-name') || '').localeCompare(String(b.getAttribute('data-name') || ''), 'de', { numeric: true })
        || String(a.getAttribute('data-id')).localeCompare(String(b.getAttribute('data-id')));
    });
    liste.forEach(function (k, i) { if (feld.children[i] !== k) feld.insertBefore(k, feld.children[i] || null); });
    ['b-dich', 'b-rest'].forEach(function (id) { var b = document.getElementById(id); if (b) b.hidden = true; });
    var bn = document.getElementById('b-name');
    if (bn) bn.hidden = !liste.length;
  }

  function sortierungAnwenden(s) {
    sortierung = s === 'name' ? 'name' : 'dringlichkeit';
    var wahl = document.getElementById('ue-sortierung');
    if (wahl) wahl.value = sortierung;
    if (sortierung === 'name') nachNameOrdnen(); else nachDringlichkeitOrdnen(letzteBereiche || bereicheAusDom());
    filternAnwenden();
  }

  function sortierungEinrichten() {
    if (!uebersicht) return;
    letzteBereiche = bereicheAusDom(); // Stand vom Server, bevor etwas umsortiert wird
    var wahl = document.getElementById('ue-sortierung');
    if (wahl) {
      wahl.addEventListener('change', function () {
        speicherSetzen('hexfarm.sortierung', wahl.value === 'name' ? 'name' : null);
        sortierungAnwenden(wahl.value);
      });
    }
    sortierungAnwenden(speicherLesen('hexfarm.sortierung'));
  }

  // ---- Suche (Name, Teil, Datei aus data-suche) und „Offline ausblenden" (localStorage hexfarm.offline) ----
  //      data-versteckt an der Karte; leere Bereiche klemmet CSS aus. Der Status-Filter (Chips) bleibt CSS.
  var offlineAus = false;

  function suchfeld() { return document.getElementById('ue-suche'); }
  function suchWoerter() {
    var feld = suchfeld();
    // wie suchText() auf dem Server: klein, ß → ss („STRASSE" findet „Straße")
    var q = feld ? String(feld.value || '').toLocaleLowerCase('de-DE').replace(/ß/g, 'ss').replace(/\s+/g, ' ').trim() : '';
    return q ? q.split(' ') : [];
  }

  function karteFiltern(k, woerter, ohneOffline) {
    var grund = '';
    if (woerter.length) {
      var s = k.getAttribute('data-suche') || '';
      for (var i = 0; i < woerter.length; i += 1) {
        if (s.indexOf(woerter[i]) < 0) { grund = 'suche'; break; }
      }
    }
    if (!grund && ohneOffline) {
      var g = k.getAttribute('data-gruppe');
      if (g === 'offline' || g === 'ohne') grund = 'offline';
    }
    if (grund) k.setAttribute('data-versteckt', grund); else k.removeAttribute('data-versteckt');
  }

  // ausdrücklich „Störung" gewählt (Chip, umfasst offline): dann nicht ausblenden
  function ohneOfflineJetzt() { return offlineAus && uebersicht.getAttribute('data-filter') !== 'stoerung'; }

  // „Kein Drucker passt …" nur, wenn Suche oder Schalter wirken und keine Karte mehr zu sehen ist
  function leerPruefen(woerter, ohneOffline) {
    var leer = document.getElementById('such-leer');
    if (!leer) return;
    var aktiv = woerter.length > 0 || ohneOffline;
    var sichtbar = aktiv && Array.prototype.some.call(karten(), function (k) { return k.getClientRects().length > 0; });
    var filterLeer = uebersicht.querySelector('.filter-leer');
    leer.hidden = !aktiv || sichtbar || Boolean(filterLeer && filterLeer.getClientRects().length);
    if (leer.hidden) return;
    var text = document.getElementById('such-leer-text');
    if (text) {
      text.textContent = woerter.length ? t('No printer matches “{suche}”.', { suche: suchfeld().value.trim() })
        : t('All printers here are offline and hidden.');
    }
    var knopf = document.getElementById('such-leeren');
    if (knopf) knopf.textContent = woerter.length ? t('Clear search') : t('Show offline again');
  }

  filternAnwenden = function () {
    if (!uebersicht) return;
    var woerter = suchWoerter();
    var ohneOffline = ohneOfflineJetzt();
    Array.prototype.forEach.call(karten(), function (k) { karteFiltern(k, woerter, ohneOffline); });
    leerPruefen(woerter, ohneOffline);
    kameraPruefen();
  };

  // nach einer Live-Aktualisierung nur diese Karte (bis zu 1×/s je Drucker); die Leer-Meldung misst
  // nur, solange Suche oder Schalter wirken (Gruppe kann gewechselt haben → Chip-Filter per CSS)
  function eineKarteFiltern(k) {
    if (!uebersicht || !k) return;
    var woerter = suchWoerter();
    var ohneOffline = ohneOfflineJetzt();
    karteFiltern(k, woerter, ohneOffline);
    leerPruefen(woerter, ohneOffline);
  }

  function offlineSetzen(aus) {
    offlineAus = Boolean(aus);
    speicherSetzen('hexfarm.offline', offlineAus ? 'aus' : null);
    var knopf = document.getElementById('ue-offline');
    if (knopf) knopf.setAttribute('aria-pressed', offlineAus ? 'true' : 'false');
    filternAnwenden();
  }

  function sucheEinrichten() {
    if (!uebersicht) return;
    var knopf = document.getElementById('ue-offline');
    if (knopf) {
      offlineAus = speicherLesen('hexfarm.offline') === 'aus';
      knopf.setAttribute('aria-pressed', offlineAus ? 'true' : 'false');
      knopf.addEventListener('click', function () { offlineSetzen(!offlineAus); });
    }
    var feld = suchfeld();
    if (feld) {
      feld.addEventListener('input', filternAnwenden);
      feld.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && feld.value) { feld.value = ''; filternAnwenden(); }
        if (e.key === 'Enter') e.preventDefault();
      });
    }
    var leeren = document.getElementById('such-leeren');
    if (leeren) {
      leeren.addEventListener('click', function () {
        if (feld && feld.value) { feld.value = ''; filternAnwenden(); feld.focus(); } else offlineSetzen(false);
      });
    }
    filternAnwenden(); // z. B. vom Browser wiederhergestellter Suchtext
  }

  // ---- Filter über die Ampel-Chips (?filter=… in der URL, Positivliste; alte Filter führen auf ihre Ampel) ----
  var FILTER = ['stoerung', 'dich', 'druckt'];
  var FILTER_ALT = { offline: 'stoerung', abnehmen: 'dich', pause: 'dich', frei: 'dich' };

  function filterEinrichten() {
    if (!uebersicht) return;
    function setzen(f, merken) {
      if (FILTER_ALT[f]) f = FILTER_ALT[f];
      if (FILTER.indexOf(f) < 0) f = '';
      if (f) uebersicht.setAttribute('data-filter', f); else uebersicht.removeAttribute('data-filter');
      Array.prototype.forEach.call(uebersicht.querySelectorAll('.chip[data-filter]'), function (a) {
        var an = a.getAttribute('data-filter') === f;
        a.classList.toggle('aktiv', an);
        if (an) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
      });
      if (merken && window.history && window.history.replaceState) {
        window.history.replaceState(null, '', f ? '?filter=' + f : window.location.pathname);
      }
      filternAnwenden();
    }
    var start = '';
    try { start = new URLSearchParams(window.location.search).get('filter') || ''; } catch (x) { start = ''; }
    setzen(start || uebersicht.getAttribute('data-filter') || '', false);
    uebersicht.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[data-filter]');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; // neuer Tab bleibt möglich
      e.preventDefault();
      var f = a.getAttribute('data-filter');
      if (f && uebersicht.getAttribute('data-filter') === f) f = ''; // nochmal tippen = alle
      setzen(f, true);
    });
  }

  // ---- Kamerabilder: alle 10 s, nur Karten in Größe M oder L, Tab sichtbar, Karte im Bild ----
  //      Je Topf (data-kamera-topf: ffmpeg | port6000) höchstens so viele Kameras, wie der
  //      Kamera-Dienst erlaubt (data-kamera-max/-max6000 an #uebersicht) – in Kartenreihenfolge,
  //      also nach Dringlichkeit; die übrigen Karten zeigen ihr Teil-Bild. Sonst würden sich die
  //      Kameras am Limit im 10-s-Takt gegenseitig verdrängen.
  //      Das <img> bleibt bei jeder Live-Aktualisierung dasselbe (liveKacheln hängt es um); Bilder,
  //      die erst später dazukommen (Drucker wieder online), werden beim nächsten Takt eingerichtet.
  function kameraBilder() {
    var wurzel = document.getElementById('uebersicht');
    if (!wurzel) return;
    function grenze(attr) {
      var n = parseInt(wurzel.getAttribute(attr), 10);
      return n > 0 ? n : Infinity;
    }
    var grenzen = { ffmpeg: grenze('data-kamera-max'), port6000: grenze('data-kamera-max6000') };
    function darf() {
      return document.visibilityState === 'visible' && ansichtJetzt() === 'karten' && groesseJetzt() !== 's';
    }
    function laden(img) {
      img._geladen = Date.now();
      img.src = '/kamera/' + encodeURIComponent(img.getAttribute('data-kamera')) + '/bild.jpg?t=' + Date.now();
    }
    // Sichtbarkeit gehört zur Karte (.dk), nicht zum <img>: das Bild kann wechseln (offline → online),
    // die Karte bleibt – ein zweites observe() derselben Karte meldete nichts Neues
    var io = window.IntersectionObserver ? new window.IntersectionObserver(function (eintraege) {
      var neu = false;
      eintraege.forEach(function (x) {
        if (x.isIntersecting && !x.target._sichtbar) neu = true;
        x.target._sichtbar = x.isIntersecting;
      });
      if (neu) ladeSichtbare(true);
    }, { rootMargin: '150px' }) : null;
    var FEHLER_PAUSE_MS = 60000; // ein Bild, das nicht lädt, gibt seinen Platz so lange an die nächste Kamera ab
    function einrichten(img) {
      if (img._eingerichtet) return;
      img._eingerichtet = true;
      img.addEventListener('error', function () { img.hidden = true; img._fehlerBis = Date.now() + FEHLER_PAUSE_MS; });
      img.addEventListener('load', function () { img.hidden = false; img._fehlerBis = 0; });
      var k = img.closest ? img.closest('.dk') : null;
      if (io && k && !k._beobachtet) { k._beobachtet = true; io.observe(k); }
    }
    function sichtbar(img) {
      if (!io) return true;
      var k = img.closest ? img.closest('.dk') : null;
      return Boolean(k && k._sichtbar);
    }
    // die Bilder dieser Runde: sichtbar, ohne frischen Ladefehler und innerhalb der Grenze ihres Topfs
    function auswahl() {
      var proTopf = {};
      var erg = [];
      var jetzt = Date.now();
      Array.prototype.forEach.call(document.querySelectorAll('img[data-kamera]'), function (img) {
        einrichten(img);
        if (!sichtbar(img) || (img._fehlerBis && img._fehlerBis > jetzt)) return;
        var topf = img.getAttribute('data-kamera-topf') === 'port6000' ? 'port6000' : 'ffmpeg';
        var n = proTopf[topf] || 0;
        if (n >= grenzen[topf]) { img.hidden = true; return; } // über der Grenze: Teil-Bild statt Kamera
        proTopf[topf] = n + 1;
        erg.push(img);
      });
      return erg;
    }
    function ladeSichtbare(nurAlte) {
      var erlaubt = auswahl();
      if (!darf()) return;
      erlaubt.forEach(function (img) {
        if (nurAlte && img._geladen && Date.now() - img._geladen < 9000) return;
        laden(img);
      });
    }
    kameraPruefen = function () { ladeSichtbare(true); };
    setInterval(function () { ladeSichtbare(false); }, 10000);
    document.addEventListener('visibilitychange', function () { ladeSichtbare(true); });
    ladeSichtbare(true);
  }

  // ---- Live-Karten per SSE ----
  var neuGeladen = false;
  function neuLaden() {
    if (neuGeladen) return;
    neuGeladen = true;
    try { // Schleifenschutz: höchstens alle 15 s
      var zuletzt = Number(window.sessionStorage.getItem('hexfarm.neuGeladen') || 0);
      if (Date.now() - zuletzt < 15000) return;
      window.sessionStorage.setItem('hexfarm.neuGeladen', String(Date.now()));
    } catch (x) { /* egal */ }
    window.location.reload();
  }

  function lesen(e) {
    try { return JSON.parse(e.data); } catch (x) { return null; }
  }

  // „Nächster fertig: <b>P2S-5</b> · heute 22:24 · in 1 h 08 ▬ 67 %" – wie naechsterHtml() auf dem Server
  function naechsterZeigen(nf, n) {
    nf.textContent = '';
    if (n) {
      var vorlage = t('Next done: {name}').split('{name}');
      nf.appendChild(document.createTextNode(vorlage[0]));
      var name = document.createElement('b');
      name.textContent = n.name;
      nf.appendChild(name);
      nf.appendChild(document.createTextNode((vorlage[1] || '') + ' · ' + n.text));
      var p = Number(n.prozent);
      if (n.prozent != null && isFinite(p)) {
        p = Math.max(0, Math.min(100, Math.round(p)));
        var mini = document.createElement('span');
        mini.className = 'mini-balken';
        mini.setAttribute('aria-hidden', 'true');
        var fuellung = document.createElement('i');
        fuellung.style.width = p + '%';
        mini.appendChild(fuellung);
        nf.appendChild(mini);
        var zahl = document.createElement('b');
        zahl.className = 'mini-prozent';
        zahl.textContent = p + ' %';
        nf.appendChild(zahl);
      }
    }
    nf.hidden = !n;
  }

  function liveKacheln() {
    var werte = document.querySelector('[data-werte]');
    if (!window.EventSource || (!uebersicht && !document.querySelector('.dk .dk-info'))) return;
    var hinweis = document.getElementById('verbindung');
    var live = document.getElementById('leiste-live'); // Anzeige im Fuß der Seitenleiste
    function liveZeigen(an) {
      if (!live) return;
      live.hidden = false;
      live.textContent = an ? 'Live' : t('disconnected');
      live.className = 'live ' + (an ? 'an' : 'aus');
    }
    var url = '/api/ereignisse' + (werte ? '?detail=' + encodeURIComponent(werte.getAttribute('data-werte')) : '');
    var quelle = new EventSource(url);
    quelle.addEventListener('open', function () {
      if (hinweis) hinweis.textContent = t('Live connected.');
      liveZeigen(true);
    });
    quelle.addEventListener('error', function () {
      if (hinweis) hinweis.textContent = t('Live connection lost – reconnecting …');
      liveZeigen(false);
    });

    // Karte: Statusband und Info ersetzen (serverseitig escapt). Das Kamerabild wandert in die
    // neue Info (sonst lädt es neu); Suche, Name und Gruppe kommen an den <article>.
    quelle.addEventListener('kachel', function (e) {
      var d = lesen(e);
      if (!d || !d.id) return;
      var kopf = document.getElementById('kopf-' + d.id);
      if (kopf) kopf.innerHTML = d.kopf;
      var info = document.getElementById('info-' + d.id);
      if (info) {
        var altesBild = info.querySelector('img[data-kamera]');
        info.innerHTML = d.html;
        var neuesBild = info.querySelector('img[data-kamera]');
        if (altesBild && neuesBild) neuesBild.parentNode.replaceChild(altesBild, neuesBild);
        // Detailseite: dieselben Kapseln im Seitenkopf
        var kapseln = document.getElementById('kopf-pills-' + d.id);
        var neueKapseln = info.querySelector('.dk-ident .pills');
        if (kapseln && neueKapseln) kapseln.innerHTML = neueKapseln.innerHTML;
      }
      var k = document.getElementById('k-' + d.id);
      if (k) {
        k.className = (k.className.replace(/\b(g|ampel)-\S+/g, ' ') + ' g-' + d.gruppe + ' ampel-' + d.ampel).replace(/\s+/g, ' ').trim();
        k.setAttribute('data-gruppe', d.gruppe);
        if (typeof d.suche === 'string') k.setAttribute('data-suche', d.suche);
        if (typeof d.name === 'string' && k.getAttribute('data-name') !== d.name) {
          k.setAttribute('data-name', d.name);
          if (sortierung === 'name') nachNameOrdnen();
        }
        eineKarteFiltern(k);
      }
    });

    // Reihenfolge: nur in der Dringlichkeit umsortieren; nach Name nur merken und „Braucht dich" zählen
    quelle.addEventListener('reihenfolge', function (e) {
      if (!uebersicht) return;
      var d = lesen(e);
      if (!d || !d.bereiche) return;
      for (var j = 0; j < d.bereiche.length; j += 1) {
        var ids = d.bereiche[j].ids || [];
        for (var i = 0; i < ids.length; i += 1) {
          if (!document.getElementById('k-' + ids[i])) { neuLaden(); return; } // neuer Drucker → Seite neu laden
        }
      }
      letzteBereiche = d.bereiche;
      if (sortierung !== 'name') nachDringlichkeitOrdnen(d.bereiche);
      zaehlerZeigen(d.bereiche);
      filternAnwenden();
    });

    // Gesamt: Farmstatus in der Seitenleiste, Abzeichen, Kopf (Kapseln, „Nächster fertig"), Zähler-Chips,
    // Meldungs-Kasten
    quelle.addEventListener('gesamt', function (e) {
      var d = lesen(e);
      if (!d) return;
      var g = document.getElementById('gesamt');
      // nur bei neuem Stand neu bauen – #gesamt ist aria-live (sonst jede Minute dieselbe Ansage)
      if (g && g.getAttribute('data-stand') !== d.ampel + '|' + d.text) {
        g.setAttribute('data-stand', d.ampel + '|' + d.text);
        g.textContent = '';
        var p = document.createElement('span');
        p.className = 'punkt ' + d.ampel;
        g.appendChild(p);
        var gt = document.createElement('span');
        gt.className = 'gesamt-text';
        gt.textContent = d.text;
        g.appendChild(gt);
        g.title = d.text;
      }
      if (d.zaehler) abzeichenSetzen('drucker', d.zaehler.dich);
      if (d.hinweise && d.hinweise.wartung != null) abzeichenSetzen('wartung', d.hinweise.wartung);
      if (d.zaehler) {
        Array.prototype.forEach.call(document.querySelectorAll('[data-zaehler]'), function (el) {
          var n = Number(d.zaehler[el.getAttribute('data-zaehler')] || 0);
          el.textContent = String(n);
          var chip = el.closest ? el.closest('.chip') : null;
          if (chip) chip.classList.toggle('null', !n);
        });
      }
      var zf = document.getElementById('ue-zf');
      if (zf && typeof d.zusammenfassung === 'string') zf.innerHTML = d.zusammenfassung; // serverseitig escapt
      var nf = document.getElementById('naechster');
      if (nf) naechsterZeigen(nf, d.naechster);
      // Kasten „Meldungen der Drucker" (serverseitig escapt). Nur bei neuem Inhalt ersetzen und
      // aufgeklappte <details> (Codes ohne Text, „Was heißt das?") offen lassen – „gesamt" kommt minütlich
      var hw = document.getElementById('hinweise');
      if (hw && d.hinweise) {
        var hwInhalt = document.getElementById('hinweise-inhalt');
        if (hwInhalt && hwInhalt._html !== d.hinweise.html) {
          var offen = Array.prototype.map.call(hwInhalt.querySelectorAll('details[open]'), function (x) { return x.className; });
          hwInhalt.innerHTML = d.hinweise.html;
          hwInhalt._html = d.hinweise.html;
          Array.prototype.forEach.call(hwInhalt.querySelectorAll('details'), function (x) {
            if (offen.indexOf(x.className) >= 0) x.open = true;
          });
        }
        var hwAnzahl = document.getElementById('anzahl-hinweise');
        if (hwAnzahl) hwAnzahl.textContent = String(d.hinweise.anzahl);
        hw.hidden = !d.hinweise.anzahl;
      }
    });

    // Detailseite: alle Live-Werte
    quelle.addEventListener('werte', function (e) {
      var d = lesen(e);
      if (!d || !d.id) return;
      var el = document.getElementById('werte-' + d.id);
      if (el) el.innerHTML = d.html; // serverseitig escapt
    });
  }

  // ---- Detailseite: Live-MJPEG an/aus ----
  function liveKamera() {
    var img = document.getElementById('live');
    var knopf = document.querySelector('[data-aktion="live-an"]');
    if (!img || !knopf) return;
    var id = img.getAttribute('data-live');
    var an = false;
    // Nach „Kamera freigeben" nicht wieder verbinden (sonst ist die Kamera
    // nach 60 s wieder belegt, z. B. für Bambu Studio) – erst auf Knopfdruck.
    if (/[?&]m=Kamera(%20|\+| )freigegeben/.test(window.location.search)) {
      img.alt = t('Camera released');
      knopf.textContent = t('Reconnect camera');
      knopf.addEventListener('click', function () { window.location.href = window.location.pathname; });
      return;
    }
    var grundFeld = document.getElementById('kamera-grund');
    function grundZeigen(text) {
      if (!grundFeld) return;
      grundFeld.textContent = text || '';
      grundFeld.hidden = !text;
    }
    img.src = '/kamera/' + encodeURIComponent(id) + '/bild.jpg?t=' + Date.now();
    var standbild = setInterval(function () {
      if (!an && document.visibilityState === 'visible') img.src = '/kamera/' + encodeURIComponent(id) + '/bild.jpg?t=' + Date.now();
    }, 10000);
    // kein Bild: den Grund vom Server holen (startet nichts) und zeigen; abgelehntes Live zurücksetzen
    img.addEventListener('error', function () {
      img.alt = t('No camera image');
      if (an) {
        an = false;
        knopf.textContent = t('Watch live');
      }
      if (!window.fetch) return;
      window.fetch('/kamera/' + encodeURIComponent(id) + '/grund', { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.ok ? r.text() : ''; })
        .then(function (grund) { grundZeigen(grund ? grund.slice(0, 300) : t('No camera image')); })
        .catch(function () { grundZeigen(t('No camera image')); });
    });
    img.addEventListener('load', function () { grundZeigen(''); });
    knopf.addEventListener('click', function () {
      an = !an;
      grundZeigen('');
      img.src = an ? '/kamera/' + encodeURIComponent(id) + '/live' : '/kamera/' + encodeURIComponent(id) + '/bild.jpg?t=' + Date.now();
      knopf.textContent = an ? t('Stop live') : t('Watch live');
    });
    // Live-Stream beim Verlassen/Verstecken beenden
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' && an) {
        an = false;
        img.src = '/kamera/' + encodeURIComponent(id) + '/bild.jpg?t=' + Date.now();
        knopf.textContent = t('Watch live');
      }
    });
    window.addEventListener('pagehide', function () { clearInterval(standbild); img.src = ''; });
  }

  // Seitenspezifische Erweiterungen können sich hier einhängen
  window.hexfarm = window.hexfarm || {};
  var seite = document.body.getAttribute('data-seite');

  themaEinrichten();
  leisteEinrichten();
  sprungmarkenEinrichten();
  kameraBilder();
  ansichtEinrichten();
  sortierungEinrichten();
  sucheEinrichten();
  filterEinrichten();
  liveKacheln();
  liveKamera();
  if (window.hexfarm[seite]) window.hexfarm[seite](seitendaten());
})();
