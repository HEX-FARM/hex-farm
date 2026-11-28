// ============================================================
//  HEX-FARM – Service Worker (ausgeliefert unter /sw.js, Scope /)
//  Nur Push-Meldungen. Kein Cache, kein Abfangen von Anfragen.
//  • push: IMMER eine Meldung zeigen (Chrome verlangt das), bei kaputtem
//    Inhalt mit Ersatztext. Text: Zeile 1 und 2 durch '\n' getrennt (bleibt).
//    Mehr als 5 min nach dem Ereignis angekommen (Gerät aus, kein Netz)?
//    → Ereigniszeit vorn: „02:13 – …", vom Vortag „gestern 22:40 – …".
//    Ältere Meldungen mit demselben Tag (je Drucker einer) werden geschlossen –
//    die neueste ersetzt sie, auch wo der Browser das Ersetzen nicht selbst kann.
//  • Klick: nur Pfade der eigenen Adresse öffnen; vorhandenes Fenster
//    nach vorn holen, sonst neues öffnen
// ============================================================
/* eslint-env serviceworker */
'use strict';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

function text(wert, max) {
  return typeof wert === 'string' ? wert.slice(0, max) : '';
}

// Sprache: aus der Meldung (src/push/melder.js nutzlast: sprache), sonst die des Browsers. Der Service Worker sieht
// keine Seite – die wenigen eigenen Texte stehen deshalb hier (statt in src/sprache/de.json).
var SW_TEXTE = {
  en: { gestern: 'yesterday ', neu: 'New notification – open HEX-FARM.', geraet: 'Device (renewed)', locale: 'en-GB' },
  de: { gestern: 'gestern ', neu: 'Neue Meldung – HEX-FARM öffnen.', geraet: 'Gerät (erneuert)', locale: 'de-DE' },
};
function swTexte(sprache) {
  if (SW_TEXTE[sprache]) return SW_TEXTE[sprache];
  var nav = self.navigator && self.navigator.language;
  return /^de\b/i.test(nav || '') ? SW_TEXTE.de : SW_TEXTE.en;
}

var VERZUG_MS = 5 * 60000;
function mitVerzug(inhalt, ereignis, jetzt, tx) {
  if (typeof ereignis !== 'number' || !isFinite(ereignis) || jetzt - ereignis <= VERZUG_MS) return inhalt;
  var e = new Date(ereignis);
  var zeit = e.toLocaleTimeString(tx.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var gestern = e.toDateString() !== new Date(jetzt).toDateString();
  return (gestern ? tx.gestern : '') + zeit + ' – ' + inhalt;
}

// gleiche Meldung (Tag) schließen, bevor die neue kommt – Fehler hier dürfen die Anzeige nie verhindern
function alteSchliessen(tag) {
  var reg = self.registration;
  if (!reg || typeof reg.getNotifications !== 'function') return Promise.resolve();
  return Promise.resolve().then(function () { return reg.getNotifications({ tag: tag }); }).then(function (alte) {
    for (var i = 0; i < (alte || []).length; i += 1) alte[i].close();
  }).catch(function () { /* egal */ });
}

// nur relative Ziele innerhalb von HEX-FARM
function eigenerPfad(url) {
  try {
    var u = new URL(typeof url === 'string' ? url : '/', self.location.origin);
    if (u.origin !== self.location.origin) return '/';
    return u.pathname + u.search + u.hash;
  } catch (e) {
    return '/';
  }
}

self.addEventListener('push', function (event) {
  var d = null;
  try { d = event.data ? event.data.json() : null; } catch (e) { d = null; }
  var titel = 'HEX-FARM';
  var optionen = {
    body: swTexte(d && d.sprache).neu,
    tag: 'hexfarm',
    icon: '/static/icon-192.png',
    data: { url: '/' },
  };
  if (d && typeof d === 'object') {
    titel = text(d.titel, 100) || titel;
    var inhalt = text(d.text, 300);
    if (inhalt) optionen.body = mitVerzug(inhalt, d.ereignis, Date.now(), swTexte(d.sprache));
    var tag = text(d.tag, 64);
    if (tag) { optionen.tag = tag; optionen.renotify = true; }
    optionen.data.url = eigenerPfad(d.url);
    if (d.dringend === true) optionen.requireInteraction = true;
    var zeit = typeof d.ereignis === 'number' && isFinite(d.ereignis) ? d.ereignis : d.zeit;
    if (typeof zeit === 'number' && isFinite(zeit)) optionen.timestamp = zeit;
  }
  event.waitUntil(alteSchliessen(optionen.tag).then(function () {
    return self.registration.showNotification(titel, optionen);
  }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var ziel = eigenerPfad(event.notification.data && event.notification.data.url);
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (fenster) {
    for (var i = 0; i < fenster.length; i += 1) {
      var c = fenster[i];
      var gleich = false;
      try { gleich = new URL(c.url).origin === self.location.origin; } catch (e) { gleich = false; }
      if (gleich && 'focus' in c) {
        return c.focus().then(function (f) {
          if (f && 'navigate' in f) return f.navigate(ziel).catch(function () { return f; });
          return f;
        });
      }
    }
    return self.clients.openWindow(ziel);
  }));
});

// Browser hat das Abo erneuert (selten): neues Abo beim Server melden
self.addEventListener('pushsubscriptionchange', function (event) {
  var alt = event.oldSubscription;
  var schluessel = alt && alt.options ? alt.options.applicationServerKey : null;
  if (!event.newSubscription && !schluessel) return;
  event.waitUntil(Promise.resolve(event.newSubscription
    || self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: schluessel }))
    .then(function (neu) {
      var j = neu.toJSON();
      return fetch('/api/push/abo', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, geraet: swTexte().geraet }),
      });
    }).catch(function () { /* beim nächsten Öffnen der Einstellungen neu einschalten */ }));
});
