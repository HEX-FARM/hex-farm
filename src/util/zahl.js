// ============================================================
//  Zahlen, wie man sie tippt (die Seiten zeigen „3.000 h", „327,3 kg"):
//    „2500", „2.500" und „1.234,5" (Punkt vor drei Ziffern = Tausender), „1000,5",
//    „12.5" (Punkt vor ein, zwei Ziffern = Komma), Leerzeichen egal
//  → Zahl | null (leer) | NaN (Unsinn, auch negativ)
// ============================================================
function zahlLesen(text) {
  const t = String(text ?? '').replace(/\s+/g, '');
  if (!t) return null;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
  if (/^\d+(,\d+)?$/.test(t)) return Number(t.replace(',', '.'));
  if (/^\d+\.\d{1,2}$/.test(t)) return Number(t);
  return NaN;
}

module.exports = { zahlLesen };
