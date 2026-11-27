// ============================================================
//  HEX-FARM – Passkeys im Browser (Login, Geräte, Bestätigung)
//  • Login: #passkey-anmelden → Touch ID → Sitzung
//  • Geräte: #passkey-neu → neuen Passkey anlegen (ggf. vorher bestätigen)
//  • Formulare mit data-stufe="1" (Drucker ändern, Passkey entfernen):
//    vor dem Absenden frische Bestätigung (Cookie 5 min), dann absenden
//  Server: src/web/seiten/geraete.js · Kein Inline-JS (CSP script-src 'self').
// ============================================================
(function () {
  'use strict';

  function b64uZuPuffer(s) {
    var p = s.replace(/-/g, '+').replace(/_/g, '/');
    while (p.length % 4) p += '=';
    var bin = atob(p);
    var a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) a[i] = bin.charCodeAt(i);
    return a.buffer;
  }
  function pufferZuB64u(buf) {
    var a = new Uint8Array(buf);
    var s = '';
    for (var i = 0; i < a.length; i += 1) s += String.fromCharCode(a[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function post(url, daten) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten || {}),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.ok === false) {
          var f = new Error(j.meldung || ('HTTP ' + r.status));
          f.stufe = Boolean(j.stufe);
          throw f;
        }
        return j;
      });
    });
  }

  var meldungEl = document.getElementById('passkey-meldung');
  function zeigen(text, fehler) {
    if (!meldungEl) { if (fehler) window.alert(text); return; }
    meldungEl.textContent = text;
    meldungEl.style.color = fehler ? 'var(--rot)' : '';
  }
  function fehlerText(e) {
    if (!e) return 'Unbekannter Fehler';
    if (e.name === 'NotAllowedError') return 'Abgebrochen oder Zeit abgelaufen – bitte erneut versuchen.';
    if (e.name === 'InvalidStateError') return 'Auf diesem Gerät gibt es schon einen HEX-FARM-Passkey.';
    if (e.name === 'SecurityError') return 'Passkeys gehen nur unter der richtigen Adresse (https bzw. localhost).';
    return e.message || String(e);
  }

  // Passkeys nutzbar? Sonst Hinweis zeigen (http://100.x, falsche Adresse, alter Browser)
  var rahmen = document.querySelector('[data-origin]');
  var sollOrigin = rahmen ? rahmen.getAttribute('data-origin') : '';
  var nutzbar = Boolean(window.isSecureContext && window.PublicKeyCredential && navigator.credentials)
    && (!sollOrigin || sollOrigin === window.location.origin);
  var unsicher = document.getElementById('passkey-unsicher');
  if (!nutzbar && unsicher) unsicher.hidden = false;

  function anfrageOptionen(o) {
    var p = {
      challenge: b64uZuPuffer(o.challenge), rpId: o.rpId, timeout: o.timeout,
      userVerification: o.userVerification || 'required',
      allowCredentials: (o.allowCredentials || []).map(function (c) {
        var e = { type: 'public-key', id: b64uZuPuffer(c.id) };
        if (c.transports && c.transports.length) e.transports = c.transports;
        return e;
      }),
    };
    return { publicKey: p };
  }

  function assertionJson(cred) {
    var r = cred.response;
    return {
      id: cred.id, type: cred.type,
      response: {
        clientDataJSON: pufferZuB64u(r.clientDataJSON),
        authenticatorData: pufferZuB64u(r.authenticatorData),
        signature: pufferZuB64u(r.signature),
        userHandle: r.userHandle ? pufferZuB64u(r.userHandle) : null,
      },
    };
  }

  // ---- Anmelden ----
  function anmelden(weiter) {
    return post('/api/passkey/anmelden/start').then(function (j) {
      return navigator.credentials.get(anfrageOptionen(j.optionen));
    }).then(function (cred) {
      if (!cred) throw new Error('Kein Passkey gewählt.');
      var daten = assertionJson(cred);
      daten.weiter = weiter || '/';
      return post('/api/passkey/anmelden/ende', daten);
    });
  }

  // ---- Bestätigen (Step-up) ----
  function bestaetigen() {
    return post('/api/passkey/bestaetigen/start').then(function (j) {
      if (j.frisch) return true;
      return navigator.credentials.get(anfrageOptionen(j.optionen)).then(function (cred) {
        if (!cred) throw new Error('Kein Passkey gewählt.');
        return post('/api/passkey/bestaetigen/ende', assertionJson(cred));
      });
    });
  }
  window.hexfarmBestaetigen = bestaetigen;

  // ---- Registrieren ----
  function registrieren(name) {
    return post('/api/passkey/registrieren/start').then(function (j) {
      var o = j.optionen;
      var p = {
        challenge: b64uZuPuffer(o.challenge), rp: o.rp,
        user: { id: b64uZuPuffer(o.user.id), name: o.user.name, displayName: o.user.displayName },
        pubKeyCredParams: o.pubKeyCredParams, authenticatorSelection: o.authenticatorSelection,
        attestation: o.attestation, timeout: o.timeout,
        excludeCredentials: (o.excludeCredentials || []).map(function (c) {
          var e = { type: 'public-key', id: b64uZuPuffer(c.id) };
          if (c.transports && c.transports.length) e.transports = c.transports;
          return e;
        }),
      };
      return navigator.credentials.create({ publicKey: p });
    }).then(function (cred) {
      if (!cred) throw new Error('Kein Passkey angelegt.');
      var r = cred.response;
      return post('/api/passkey/registrieren/ende', {
        id: cred.id, type: cred.type, name: name,
        response: {
          clientDataJSON: pufferZuB64u(r.clientDataJSON),
          attestationObject: pufferZuB64u(r.attestationObject),
          transports: typeof r.getTransports === 'function' ? r.getTransports() : [],
        },
      });
    });
  }

  // ---- Verdrahtung ----
  var knopf = document.getElementById('passkey-anmelden');
  if (knopf) {
    if (!nutzbar) knopf.disabled = true;
    knopf.addEventListener('click', function () {
      knopf.disabled = true;
      zeigen('Touch ID bestätigen …');
      anmelden(knopf.getAttribute('data-weiter')).then(function (j) {
        zeigen('Angemeldet.');
        window.location.href = j.weiter || '/';
      }).catch(function (e) {
        zeigen(fehlerText(e), true);
        knopf.disabled = false;
      });
    });
  }

  var neu = document.getElementById('passkey-neu');
  if (neu) {
    var bereich = document.getElementById('geraete');
    var stufeNoetig = bereich && bereich.getAttribute('data-stufe') === '1';
    if (!nutzbar) Array.prototype.forEach.call(neu.querySelectorAll('button'), function (b) { b.disabled = true; });
    // Capture auf document: läuft vor app.js (dessen Doppeltipp-Sperre hier nicht passt)
    document.addEventListener('submit', function (e) {
      if (e.target !== neu) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      var b = neu.querySelector('button');
      if (b && b.disabled) return;
      if (b) b.disabled = true;
      var name = (neu.querySelector('input[name="name"]') || {}).value || 'Passkey';
      zeigen(stufeNoetig ? 'Erst mit einem vorhandenen Passkey bestätigen …' : 'Touch ID bestätigen …');
      (stufeNoetig ? bestaetigen() : Promise.resolve(true)).then(function () {
        zeigen('Neuen Passkey anlegen – Touch ID bestätigen …');
        return registrieren(name);
      }).then(function (j) {
        zeigen('Passkey angelegt.');
        window.location.href = j.weiter || '/geraete';
      }).catch(function (f) {
        zeigen(fehlerText(f), true);
        if (b) b.disabled = false;
      });
    }, true);
  }

  // Formulare mit data-stufe="1": vor dem Absenden bestätigen. Läuft VOR app.js
  // (wird vorher geladen) und übernimmt dessen Rückfrage (data-bestaetigen).
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.getAttribute || f.getAttribute('data-stufe') !== '1') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (f.getAttribute('data-laeuft') === '1') return;
    var frage = f.getAttribute('data-bestaetigen');
    if (frage && !window.confirm(frage)) return;
    if (!nutzbar) {
      window.alert('Diese Änderung braucht eine Bestätigung mit Passkey – das geht nur über ' + (sollOrigin || 'https') + '.');
      return;
    }
    f.setAttribute('data-laeuft', '1');
    var knoepfe = f.querySelectorAll('button');
    Array.prototype.forEach.call(knoepfe, function (b) { b.disabled = true; });
    bestaetigen().then(function () {
      HTMLFormElement.prototype.submit.call(f); // löst kein neues submit-Ereignis aus
    }).catch(function (fehler) {
      f.removeAttribute('data-laeuft');
      Array.prototype.forEach.call(knoepfe, function (b) { b.disabled = false; });
      window.alert('Nicht bestätigt: ' + fehlerText(fehler));
    });
  }, true);
}());
