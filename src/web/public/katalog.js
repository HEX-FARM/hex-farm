/* HEX-FARM – Katalog: Teil-Bild hochladen (.3mf oder .png).
   Die Katalogseite läuft unter data-seite="katalog"; app.js ruft
   window.hexfarm.katalog(seitendaten) auf. Ein schon registrierter
   Handler (andere Skripte der Seite) wird mit aufgerufen.
   Kein Inline-JS (CSP), bewusst altes JavaScript wie app.js. */
(function () {
  'use strict';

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
      toast('Bitte eine .3mf oder ein .png wählen', false);
      fertig();
      return;
    }
    if (datei.size > max) {
      toast('Datei zu groß (höchstens ' + Math.round(max / 1024 / 1024) + ' MB)', false);
      fertig();
      return;
    }
    if (!datei.size) {
      toast('Leere Datei', false);
      fertig();
      return;
    }
    feld.disabled = true;
    if (label && label.classList) label.classList.add('laedt');
    toast('Lade hoch …', true);
    window.fetch(feld.getAttribute('data-bild-upload'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: datei,
      credentials: 'same-origin',
    }).then(function (r) {
      if (r.redirected) return { ok: false, meldung: 'Nicht mehr angemeldet – bitte Seite neu laden' };
      return r.json().catch(function () {
        return { ok: false, meldung: r.status === 413 ? 'Datei zu groß' : 'Fehler ' + r.status };
      });
    }).then(function (d) {
      var ok = Boolean(d && d.ok);
      toast((d && d.meldung) || (ok ? 'Bild gespeichert' : 'Upload fehlgeschlagen'), ok);
      if (ok) setTimeout(function () { window.location.reload(); }, 900);
      else fertig();
    }).catch(function () {
      toast('Upload fehlgeschlagen – Verbindung prüfen', false);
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
