// Erzeugt das VAPID-Schlüsselpaar für Web Push:  npm run vapid
// (oder direkt auf dem HEX-FARM-Rechner: node tools/vapid-schluessel.js)
// Nur VAPID_PRIVAT gehört in die .env auf dem HEX-FARM-Rechner – nie in git oder einen Sync-Ordner.
// Der öffentliche Schlüssel wird daraus berechnet. Ein neuer Schlüssel
// macht alle bisherigen Push-Abos ungültig (Geräte müssen Push neu einschalten).
const { vapidErzeugen } = require('../src/push/webpush');

const { privat, oeffentlich } = vapidErzeugen();
console.log('\nIn die .env auf dem HEX-FARM-Rechner eintragen:\n');
console.log(`VAPID_PRIVAT=${privat}`);
console.log('PUSH_KONTAKT=mailto:<deine Adresse>');
console.log(`\n(öffentlicher Schlüssel, nur zur Info – steht nicht in der .env: ${oeffentlich})\n`);
