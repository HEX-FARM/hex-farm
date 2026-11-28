/* HEX-FARM – Katalog: Teil-Bild hochladen (.3mf oder .png).
   Die Katalogseite läuft unter data-seite="katalog"; app.js ruft
   window.hexfarm.katalog(seitendaten) auf. Ein schon registrierter
   Handler (andere Skripte der Seite) wird mit aufgerufen.
   Kein Inline-JS (CSP), bewusst altes JavaScript wie app.js. */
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

  var MAX_VORGABE = 50 * 1024 * 1024;

  function toast(text, ok) {
    if (window.zeigeToast) window.zeigeToast(text, ok);
    else window.alert(text);
  }

  function hochladen(feld) {
    var datei = feld.files && feld.files[0];
    if (!datei) return;
    var max = parseInt(feld.getAttribute('data-max'), 10) || MAX_VORGABE;
    var label = feld.parentNode;
    function fertig() {
      feld.disabled = false;
      feld.value = '';
      if (label && label.classList) label.classList.remove('laedt');
    }
    if (!/\.(3mf|png)$/i.test(datei.name || '')) {
      toast(t('Please choose a .3mf or a .png'), false);
      fertig();
      return;
    }
    if (datei.size > max) {
      toast(t('File too large (at most {max})', { max: Math.round(max / 1024 / 1024) + ' MB' }), false);
      fertig();
      return;
    }
    if (!datei.size) {
      toast(t('Empty file'), false);
      fertig();
      return;
    }
    feld.disabled = true;
    if (label && label.classList) label.classList.add('laedt');
    toast(t('Uploading …'), true);
    window.fetch(feld.getAttribute('data-bild-upload'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: datei,
      credentials: 'same-origin',
    }).then(function (r) {
      if (r.redirected) return { ok: false, meldung: t('No longer signed in – please reload the page') };
      return r.json().catch(function () {
        return { ok: false, meldung: r.status === 413 ? t('File too large') : t('Error {status}', { status: r.status }) };
      });
    }).then(function (d) {
      var ok = Boolean(d && d.ok);
      toast((d && d.meldung) || (ok ? t('Image saved') : t('Upload failed')), ok);
      if (ok) setTimeout(function () { window.location.reload(); }, 900);
      else fertig();
    }).catch(function () {
      toast(t('Upload failed – check the connection'), false);
      fertig();
    });
  }

  function bildUpload() {
    var felder = document.querySelectorAll('input[type="file"][data-bild-upload]');
    Array.prototype.forEach.call(felder, function (feld) {
      feld.addEventListener('change', function () { hochladen(feld); });
    });
  }

  window.hexfarm = window.hexfarm || {};
  var vorher = window.hexfarm.katalog;
  window.hexfarm.katalog = function (daten) {
    if (typeof vorher === 'function') vorher(daten);
    bildUpload();
  };
})();
