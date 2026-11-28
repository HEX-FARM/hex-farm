// ============================================================
//  Kamera-Routen (hinter dem Login – ohne Anmeldung 401 JSON):
//    GET  /kamera/:id/bild.jpg    Standbild (image/jpeg, no-store)
//    GET  /kamera/:id/live        MJPEG (multipart/x-mixed-replace)
//    GET  /kamera/:id/grund       Text: warum gerade kein Bild kommt (startet nichts)
//    POST /kamera/:id/freigeben   Verbindung beenden, 60 s Sperre
//    GET  /kamera/status.json     laufende Relays (für Einstellungen/Diagnose)
//  :id wird nur gegen die bekannte Druckerliste geprüft und nie in Pfade
//  oder URLs eingesetzt.
// ============================================================
const { t } = require('../../sprache');

// sitzungPruefMs: wie oft ein laufender Live-Stream die Sitzung nachprüft (Tests: kürzer)
function routen(app, ctx, { sitzungPruefMs = 20000 } = {}) {
  const dienst = () => (ctx.dienste && ctx.dienste.kamera) || null;

  // nur IDs aus ctx.manager.drucker
  const bekannteId = (req) => {
    const id = String(req.params.id || '');
    return ctx.manager && ctx.manager.drucker && ctx.manager.drucker.has(id) ? id : null;
  };

  const text = (res, status, meldung) => res.status(status)
    .set('Cache-Control', 'no-store')
    .type('text/plain; charset=utf-8')
    .send(meldung);

  const fehlerAntwort = (res, e, next) => {
    if (e && e.status) return text(res, e.status, e.message);
    return next(e);
  };

  app.get('/kamera/status.json', (req, res) => {
    const k = dienst();
    res.set('Cache-Control', 'no-store');
    if (!k) return res.status(503).json({ ok: false, meldung: t('Camera service not loaded') });
    return res.json({ ok: true, ...k.status() });
  });

  app.get('/kamera/:id/bild.jpg', async (req, res, next) => {
    const id = bekannteId(req);
    if (!id) return text(res, 404, t('Unknown printer'));
    const k = dienst();
    if (!k) return text(res, 503, t('Camera service not loaded'));
    try {
      const bild = await k.bild(id);
      if (res.headersSent || res.writableEnded) return undefined;
      if (!bild) return text(res, 503, k.hinweis(id));
      res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': String(bild.length) });
      return res.end(bild);
    } catch (e) {
      return fehlerAntwort(res, e, next);
    }
  });

  // Warum kein Bild? Kurzer Text für die Druckerseite – startet keine Verbindung
  app.get('/kamera/:id/grund', (req, res) => {
    const id = bekannteId(req);
    if (!id) return text(res, 404, t('Unknown printer'));
    const k = dienst();
    if (!k) return text(res, 503, t('Camera service not loaded'));
    return text(res, 200, typeof k.grund === 'function' ? k.grund(id) : k.hinweis(id));
  });

  // offene Live-Streams: nach Abmelden oder Passkey-Entfernen sofort nachprüfen, nicht erst nach bis zu 20 s
  const offeneStreams = new Set();
  ctx.kameraSitzungenPruefen = () => { for (const pruefen of [...offeneStreams]) pruefen(); };

  app.get('/kamera/:id/live', (req, res, next) => {
    const id = bekannteId(req);
    if (!id) return text(res, 404, t('Unknown printer'));
    const k = dienst();
    if (!k) return text(res, 503, t('Camera service not loaded'));
    try {
      k.live(id, req, res);
      // Sitzung während des Streams alle 20 s nachprüfen (Passkey entfernt → Ende)
      if (typeof ctx.sitzungGueltig === 'function') {
        const pruefen = () => {
          if (!ctx.sitzungGueltig(req)) { clearInterval(waechter); offeneStreams.delete(pruefen); try { res.destroy(); } catch (e) { /* egal */ } }
        };
        const waechter = setInterval(pruefen, sitzungPruefMs);
        if (waechter.unref) waechter.unref();
        offeneStreams.add(pruefen);
        res.on('close', () => { clearInterval(waechter); offeneStreams.delete(pruefen); });
      }
      return undefined;
    } catch (e) {
      if (res.headersSent) { res.end(); return undefined; }
      return fehlerAntwort(res, e, next);
    }
  });

  app.post('/kamera/:id/freigeben', (req, res, next) => {
    const id = bekannteId(req);
    if (!id) return text(res, 404, t('Unknown printer'));
    const k = dienst();
    if (!k) return text(res, 503, t('Camera service not loaded'));
    try {
      k.freigeben(id);
    } catch (e) {
      return fehlerAntwort(res, e, next);
    }
    return res.redirect(303, `/drucker/${encodeURIComponent(id)}?m=${encodeURIComponent('Kamera freigegeben')}`);
  });
}

module.exports = { routen };
