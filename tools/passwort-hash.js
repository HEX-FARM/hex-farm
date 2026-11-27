// Erzeugt LOGIN_HASH für die .env:  npm run passwort
// Das Passwort wird verdeckt abgefragt und nirgends gespeichert.
const readline = require('readline');
const { hashErzeugen } = require('../src/web/auth');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (text) => { if (!rl.stummschalten) rl.output.write(text); };
rl.question('Neues Passwort für HEX-FARM: ', (pw) => {
  rl.stummschalten = false;
  rl.close();
  if (!pw || pw.length < 10) {
    console.error('\nBitte mindestens 10 Zeichen verwenden.');
    process.exit(1);
  }
  console.log(`\n\nIn die .env auf dem HEX-FARM-Rechner eintragen:\nLOGIN_HASH=${hashErzeugen(pw)}`);
});
rl.stummschalten = true;
