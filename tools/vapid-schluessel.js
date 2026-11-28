// Erzeugt das VAPID-Schlüsselpaar für Web Push:  npm run vapid
// (oder direkt auf dem HEX-FARM-Rechner: node tools/vapid-schluessel.js)
// Nur VAPID_PRIVATE gehört in die .env auf dem HEX-FARM-Rechner – nie in git oder einen Sync-Ordner.
// Der öffentliche Schlüssel wird daraus berechnet. Ein neuer Schlüssel
// macht alle bisherigen Push-Abos ungültig (Geräte müssen Push neu einschalten).
const { vapidErzeugen } = require('../src/push/webpush');

const { privat, oeffentlich } = vapidErzeugen();
console.log('\nEnter this in the .env on the HEX-FARM computer:\n');
console.log(`VAPID_PRIVATE=${privat}`);
console.log('PUSH_CONTACT=mailto:<your address>');
console.log(`\n(public key, for information only – it does not go in the .env: ${oeffentlich})\n`);
