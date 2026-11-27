// ============================================================
//  HEX-FARM – Push einschalten (Einstellungen, Abschnitt #push)
//  Registriert /sw.js nur in einer sicheren Umgebung (https/localhost),
//  abonniert erst nach einem Tipp und erklärt, was fehlt.
//  Server: src/web/seiten/push.js · Kein Inline-JS (CSP).
// ============================================================
(function () {
  'use strict';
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
      : /Windows/.test(ua) ? 'Windows' : 'Gerät';
    var br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox'
      : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    var app = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ? ' (App)' : '';
    return os + ' · ' + br + app;
  }

  // Was fehlt?
  var fehlt = null;
  if (!window.isSecureContext) {
    fehlt = 'Push braucht eine sichere Verbindung. HEX-FARM über ' + (sollOrigin || 'https://…') + ' öffnen (https über Tailscale oder http://localhost am Mac).';
  } else if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    fehlt = 'Dieser Browser kann hier keine Push-Meldungen. Am iPhone: erst „Zum Home-Bildschirm" und HEX-FARM von dort öffnen.';
  } else if (!schluessel) {
    fehlt = 'Push ist auf dem Server noch nicht eingerichtet (siehe oben).';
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
      zeigen('Benachrichtigungen sind für HEX-FARM blockiert. In Chrome: Symbol links neben der Adresse → Benachrichtigungen → Zulassen. '
        + 'Am Mac zusätzlich: Systemeinstellungen → Mitteilungen → Google Chrome → Mitteilungen erlauben.', true);
      return Promise.resolve();
    }
    return aktuellesAbo().then(function (abo) {
      if (abo && !gleicherSchluessel(abo)) zeigen('Dieses Gerät hat ein Abo mit altem Schlüssel – bitte „Push einschalten" tippen.', true);
      else zeigen(abo ? 'Push ist auf diesem Gerät eingeschaltet.' : 'Push ist auf diesem Gerät aus.');
      // eigenes Abo still mit dieser (frischen) Sitzung neu melden – nach einem Abmelden anderswo gilt es so wieder als
      // „von dieser Sitzung"; der Gerätename bleibt (nur senden, wenn Erlaubnis und Schlüssel stimmen)
      if (abo && gleicherSchluessel(abo) && Notification.permission === 'granted') {
        var j = abo.toJSON();
        post('/api/push/abo', { endpoint: j.endpoint, keys: j.keys, geraet: geraetName() }).catch(function () { /* still */ });
      }
    }).catch(function (e) { zeigen('Service Worker nicht verfügbar: ' + e.message, true); });
  }

  if (an) {
    an.addEventListener('click', function () {
      zeigen('Frage nach Erlaubnis …');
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
          zeigen('Push ist eingeschaltet. Jetzt „Testmeldung senden" tippen.');
          setTimeout(function () { window.location.reload(); }, 1500);
        });
      }).catch(function (e) { zeigen('Einschalten fehlgeschlagen: ' + e.message, true); });
    });
  }

  if (test) {
    test.addEventListener('click', function () {
      test.disabled = true;
      zeigen('Sende Testmeldung …');
      post('/api/push/test').then(function (j) { zeigen(j.meldung || 'Gesendet.'); })
        .catch(function (e) { zeigen('Test fehlgeschlagen: ' + e.message, true); })
        .then(function () { test.disabled = false; });
    });
  }

  if (aus) {
    aus.addEventListener('click', function () {
      aktuellesAbo().then(function (abo) {
        if (!abo) { zeigen('Push ist auf diesem Gerät schon aus.'); return null; }
        var endpoint = abo.endpoint;
        return abo.unsubscribe().then(function () { return post('/api/push/abo/loeschen', { endpoint: endpoint }); })
          .then(function () { zeigen('Push auf diesem Gerät ausgeschaltet.'); setTimeout(function () { window.location.reload(); }, 1000); });
      }).catch(function (e) { zeigen('Ausschalten fehlgeschlagen: ' + e.message, true); });
    });
  }

  zustandZeigen();
}());
