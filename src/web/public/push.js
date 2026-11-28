// ============================================================
//  HEX-FARM – Push einschalten (Einstellungen, Abschnitt #push)
//  Registriert /sw.js nur in einer sicheren Umgebung (https/localhost),
//  abonniert erst nach einem Tipp und erklärt, was fehlt.
//  Server: src/web/seiten/push.js · Kein Inline-JS (CSP).
// ============================================================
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
  var bereich = document.getElementById('push');
  if (!bereich) return;
  var statusEl = document.getElementById('push-status');
  var schluessel = bereich.getAttribute('data-vapid') || '';
  var sollOrigin = bereich.getAttribute('data-origin') || '';
  var an = document.getElementById('push-an');
  var test = document.getElementById('push-test');
  var aus = document.getElementById('push-aus');

  function zeigen(text, fehler) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = fehler ? 'var(--rot)' : '';
  }
  function knoepfe(zustand) {
    [an, test, aus].forEach(function (b) { if (b) b.disabled = !zustand; });
  }
  function b64uZuBytes(s) {
    var p = s.replace(/-/g, '+').replace(/_/g, '/');
    while (p.length % 4) p += '=';
    var bin = atob(p);
    var a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) a[i] = bin.charCodeAt(i);
    return a;
  }
  function gleicherSchluessel(abo) {
    var k = abo && abo.options && abo.options.applicationServerKey;
    if (!k) return true; // ältere Browser verraten ihn nicht
    var a = new Uint8Array(k);
    var b = b64uZuBytes(schluessel);
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }
  function post(url, daten) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten || {}),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.meldung || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function geraetName() {
    var ua = navigator.userAgent;
    var os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Mac OS X/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android'
      : /Windows/.test(ua) ? 'Windows' : t('Device');
    var br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox'
      : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    var app = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ? ' (App)' : '';
    return os + ' · ' + br + app;
  }

  // Was fehlt?
  var fehlt = null;
  if (!window.isSecureContext) {
    fehlt = t('Push needs a secure connection. Open HEX-FARM via {adresse} (https over Tailscale or http://localhost on the Mac).', { adresse: sollOrigin || 'https://…' });
  } else if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    fehlt = t('This browser cannot do push notifications here. On the iPhone: first “Add to Home Screen” and open HEX-FARM from there.');
  } else if (!schluessel) {
    fehlt = t('Push is not set up on the server yet (see above).');
  }
  if (fehlt) {
    zeigen(fehlt, true);
    knoepfe(false);
    return;
  }

  var registrierung = navigator.serviceWorker.register('/sw.js', { scope: '/' });
  function aktuellesAbo() {
    return registrierung.then(function (reg) { return reg.pushManager.getSubscription(); });
  }

  function zustandZeigen() {
    if (Notification.permission === 'denied') {
      zeigen(t('Notifications are blocked for HEX-FARM. In Chrome: icon left of the address → Notifications → Allow. On the Mac also: System Settings → Notifications → Google Chrome → Allow notifications.'), true);
      return Promise.resolve();
    }
    return aktuellesAbo().then(function (abo) {
      if (abo && !gleicherSchluessel(abo)) zeigen(t('This device has a subscription with an old key – please tap “Switch on push”.'), true);
      else zeigen(abo ? t('Push is switched on on this device.') : t('Push is off on this device.'));
      // eigenes Abo still mit dieser (frischen) Sitzung neu melden – nach einem Abmelden anderswo gilt es so wieder als
      // „von dieser Sitzung"; der Gerätename bleibt (nur senden, wenn Erlaubnis und Schlüssel stimmen)
      if (abo && gleicherSchluessel(abo) && Notification.permission === 'granted') {
        var j = abo.toJSON();
        post('/api/push/abo', { endpoint: j.endpoint, keys: j.keys, geraet: geraetName() }).catch(function () { /* still */ });
      }
    }).catch(function (e) { zeigen(t('Service worker not available: {fehler}', { fehler: e.message }), true); });
  }

  if (an) {
    an.addEventListener('click', function () {
      zeigen(t('Asking for permission …'));
      // requestPermission direkt im Tipp aufrufen (Safari verlangt das)
      Promise.resolve(Notification.requestPermission()).then(function (erlaubnis) {
        if (erlaubnis !== 'granted') return zustandZeigen();
        return registrierung.then(function (reg) {
          return reg.pushManager.getSubscription().then(function (abo) {
            if (abo && !gleicherSchluessel(abo)) return abo.unsubscribe().then(function () { return null; });
            return abo;
          }).then(function (abo) {
            return abo || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uZuBytes(schluessel) });
          });
        }).then(function (abo) {
          var j = abo.toJSON();
          return post('/api/push/abo', { endpoint: j.endpoint, keys: j.keys, geraet: geraetName() });
        }).then(function () {
          zeigen(t('Push is switched on. Now tap “Send a test notification”.'));
          setTimeout(function () { window.location.reload(); }, 1500);
        });
      }).catch(function (e) { zeigen(t('Switching on failed: {fehler}', { fehler: e.message }), true); });
    });
  }

  if (test) {
    test.addEventListener('click', function () {
      test.disabled = true;
      zeigen(t('Sending a test notification …'));
      post('/api/push/test').then(function (j) { zeigen(j.meldung || t('Sent.')); })
        .catch(function (e) { zeigen(t('Test failed: {fehler}', { fehler: e.message }), true); })
        .then(function () { test.disabled = false; });
    });
  }

  if (aus) {
    aus.addEventListener('click', function () {
      aktuellesAbo().then(function (abo) {
        if (!abo) { zeigen(t('Push is already off on this device.')); return null; }
        var endpoint = abo.endpoint;
        return abo.unsubscribe().then(function () { return post('/api/push/abo/loeschen', { endpoint: endpoint }); })
          .then(function () { zeigen(t('Push switched off on this device.')); setTimeout(function () { window.location.reload(); }, 1000); });
      }).catch(function (e) { zeigen(t('Switching off failed: {fehler}', { fehler: e.message }), true); });
    });
  }

  zustandZeigen();
}());
