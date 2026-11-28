// Erzeugt LOGIN_HASH für die .env:  npm run passwort
// Das Passwort wird verdeckt abgefragt und nirgends gespeichert.
const readline = require('readline');
const { hashErzeugen } = require('../src/web/auth');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (text) => { if (!rl.stummschalten) rl.output.write(text); };
rl.question('New password for HEX-FARM: ', (pw) => {
  rl.stummschalten = false;
  rl.close();
  if (!pw || pw.length < 10) {
    console.error('\nPlease use at least 10 characters.');
    process.exit(1);
  }
  console.log(`\n\nEnter this in the .env on the HEX-FARM computer:\nLOGIN_HASH=${hashErzeugen(pw)}`);
});
rl.stummschalten = true;
