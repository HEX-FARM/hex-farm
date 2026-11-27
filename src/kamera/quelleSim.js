// ============================================================
//  Kameraquelle für die Simulation (SIM_ALLE=1 oder kamera='sim').
//  1. ffmpeg-Testbild (testsrc2, 2 Bilder/s) mit Druckername per drawtext
//  2. ohne drawtext (Filter oder Schrift fehlt): schlichtes testsrc2
//  3. ohne ffmpeg: fest eingebautes Platzhalterbild alle 2 s
//  Ereignisse wie die echten Quellen: 'bild', 'fehler', 'ende'.
// ============================================================
const { EventEmitter } = require('events');
const { QuelleFfmpeg, lavfiEingabe } = require('./quelleFfmpeg');

// 320×180, „HEX-FARM · Kamera-Simulation" (mit ffmpeg erzeugt)
const PLATZHALTER = Buffer.from([
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMQD/2wBDAAgUFBcUFxsbGxsbGyAeICEhISAgICAhISEkJCQqKiok',
  'JCQhISQkKCgqKi4vLisrKisvLzIyMjw8OTlGRkhWVmf/xACWAAEBAQEBAQEBAAAAAAAAAAAABQYEAwIHAQEBAQEBAQAAAAAAAAAA',
  'AAAAAAMCBAEQAAICAQMDAgQEAgcJAQAAAAABAwIRBBIhMRNRIkGRcWEygUIjFDPwoXLCBfFiQ8HR4VM0gpI1g1IRAQACAQEFBgYD',
  'AQEAAAAAAAABEQIhQTFhURKRA6HB0XETIoHwQnLSkuHCM//AABEIALQBQAMBIgACEQADEQD/2gAMAwEAAhEDEQA/APxsAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANDqYaRw6e1Vh3q3Z5fL9Pl/X2JzlETEc/S',
  '2q38GeBY0cdZdRSl1mrzlcr8rftydEMVLazttZpvusZfRZxznJic4iZjXTHq+j2r7aZ8Gpkk0sd70/a522dc92/OHgk3khtarrDs',
  'S+6u+1t348NfgeRnM/hlH9f5FcY8fRMBodXBSipLF/CkXHvtfh/z5Pvsxw6bfIs3k/h1y1hf/p4a/nB58SKiddZqtt/5te9Ms2AU',
  'NPSt5o62WU7JNf4F5momeTCeDWzX0sMlqfts7XjPduskGa8V8duLtefW7Z+PQjjnOVfLlETtnp8sramK2x4+jgBvqaOFwqjX69o3',
  'Inl+eFjOPp0MCMO8jO6vT7v2JigG11C0um7aen37qK2e5ddfpycE0EV4O/DmqVttqN5w/o/gTjvYmtMoidIma8plrp4xozINboIY',
  'ZVK5VlV2YeWsZz4aIE8ThltG/Z8fVez+BSM4nKcdbj70ZrSJcIN1JpIY9JZtfq0Vdzy+HZrjGcdH4MKMM4zur0miYoAB0MAAAAAA',
  'AAAAAAAAAAAAAAAAAABvZ7xU0+l7kXdzTj1uuOK+OuTBGn1d62g0qVqt1o8pNNrivXwcXeReWG/fO64/GdsLY6RP3tUtHLp7aiip',
  'p9lucW7lrY9L9msHDp//AGH/ANJP7RwaG1aamN2aqlu5bwvtfuzpgvVa7c7JV7l3uyse/v0OfLGpzq//AD2zM8+dtxO79nRNNplL',
  'InptzV7ZfdusvPXGOCDNeK7Xbi7Xn1u2fiXJdKryXstRpsWtZrMnl58Ei+n2XrXuw23e9b5rX+s+MFcOjTXK62zly5TNMzfDsho/',
  '7u9dJKSJOHj7uitlYS+fuRtc5HqL7+McVXtt9sHvq5aKtYInmlOXZfnt5Pe16arTJ2tVSxceppb6/j1f+35kouMviVplpXK90/Xa',
  '1O7p5ePBOppN9Vbv6euVnFpMNfNYPqCnb1cdd1bYvXmrzV/JkIpaVqs8TbSSust8JHXlE1lrek6UlFaNDqZtNWeRW0257ubd2yz+',
  'CXBHjpTU6ilaU2VbWa7nbCXXlnjq7K2okaaadnhrlFLR3rDSaV2qrqu2iys5ful144Oeuju7jqvpiI1ynWeEypvy2VfKFe7n/fKR',
  'RSbavZ9lsbej9vmzOa2Ls6i69n6l8n/x4OX9zP8A86X/AM7f7yzqb1n08N9yclfRZZW5rzjr/ieY45YZY7qro0v3iyZiYntWNXp+',
  '84f1Iqfp1WL2w38lgl6lrTQrTLLbe+9sYT+lfPTr9Dw/vC9b2i22rbEVU8NPD544OmktNXF2prKslF6JLPGfo2yGMZRjhM3OMTrF',
  'axynjTc1c83jpP8AptX/AFaf2ivGqaikWou+YE1J/m281/n3ImntWkGqra1U2qpLcucbunn8DOq1kmk2k+qzw8eV7l5w68s6mvmj',
  'XhOMRLF1Ee3m2NZHLpNVd9bXq/6UYo08N6rRT1dqqztXCysvldF1MwX7uKnP9v8AmGMtnt5gAOxIAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAafSad6iKatap3zFtb/AC5bzz7Lycsva3Vhr6a1eLSOmb2t',
  '7vHXHivxAhAuy6Rxx9xb9u5V9cbjfKymubJrjyddtFRSSRKb1Rq1nmjVcV5fOW8pe238QMuCvbTp0peOzurX7eHXa93GPzW4efJ7',
  'W01f1K1k3XjTdltxV7fu22zzj6pAQgWJIKRVo7SPN6VukqdN3s27L4rPyOq2j/Tvejkaos5tE6Vss49Ntzz8ngDOg7HBLWu9x3Ve',
  'HudbKvPTnGOTXWivlPTxQzRbV+Wl7vjnd/qJ58YAwoLuzdA3itczqv25us1fG7PT6Y6nS9HHvljU3qi3O2aNVxV84eW8rxjH1AzI',
  'Ln7atu06XbrJJ28uuHW3HtueeHlcnhWDc51u/hVtbp92LKvnjr9QJQNLPVXelTbqnBXlLc/uv0S656H9/adtxXe/ZaRVe+Pbbz9r',
  's00/OQMyDXuOP91NWmHjv5reNba7U+K4v8HxjwSawUVKWkk2dzO1Ku7jON1vUsLPjLAjAvftNqm7l9nZtWrxXdndnpyvHGThmi7W',
  'xq26t67qvGHjLWGsvDTXlgTwAAAAAAAAAAAAAAAAAAAAAAAAABVimUcM1PVuu48Nf5W3zz8CrXVx745rVt3Vmt3XGLJ1aV+vF18s',
  'MyoAvWmi7N46uS1rXrbdZJdFb23W8+Xk9nqaPUTy4tiSsiXTPrrhZ5+JmwBZpqFHDWqzurMpV44Xzz1O+XVqTe+9qVuT/T3Zos+2',
  '7fzX6behlwBZvPW14bJZ7dI00/d06+eGULamLM9szWtLS1VuVcVzZPH3PK468fIywAGgrfTUkrJXvLa1ZU9PVe3c3Zx/25M+ALr1',
  'KtSyae606leOmMPK6/U9P3NO9qL4tiWsir0yt/TPPx6meAFqmoVIo6pPdSbufTGK8efbwdffgr33XuNy1sllVSrmytj7nnp14+Rm',
  'gBp66ulbxvFvTA4m1jdVvd6q8+2foeFp46xVpTuWalUm66Szxjom8fFmfAGl78KnvKu5+opc1da+l3Txh7uVl9cI5+7DJSNS7041',
  't9KT3VznDy1tfL55IQAvyapS11GU1aW9LLHRKu7j+lexxSy1kpDVZ/To6vPnc3x8SaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//2Q==',
].join(''), 'base64');

// Name für drawtext: nur harmlose Zeichen (keine Filtergraph-Sonderzeichen)
const textFuerDrawtext = (name) => String(name || '').replace(/[^A-Za-z0-9 ._-]/g, ' ').trim().slice(0, 40);

function testbildGraph(name, mitText) {
  const basis = 'testsrc2=size=640x360:rate=2';
  const text = textFuerDrawtext(name);
  if (!mitText || !text) return basis;
  return `${basis},drawtext=text='${text}':fontsize=32:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=8:x=16:y=16`;
}

class QuelleSim extends EventEmitter {
  constructor({ ffmpeg = 'ffmpeg', name = '', log = null, platzhalterMs = 2000 } = {}) {
    super();
    this.ffmpeg = ffmpeg;
    this.name = name;
    this.log = log;
    this.platzhalterMs = platzhalterMs;
    this.stufe = null; // 'drawtext' | 'testbild' | 'platzhalter'
    this.innen = null;
    this.timer = null;
    this.gestoppt = false;
    this.beendet = false;
    this.bilder = 0;
  }

  start() {
    if (this.stufe || this.beendet) return;
    this.mitFfmpeg(!!textFuerDrawtext(this.name));
  }

  mitFfmpeg(mitText) {
    this.stufe = mitText ? 'drawtext' : 'testbild';
    const q = new QuelleFfmpeg({
      ffmpeg: this.ffmpeg,
      eingabe: lavfiEingabe(testbildGraph(this.name, mitText)),
      breite: 640,
      qualitaet: 6,
      ersteBildMs: 10000,
      log: this.log,
      name: 'sim',
    });
    this.innen = q;
    let fehler = null;
    q.on('bild', (b) => { this.bilder += 1; this.emit('bild', b); });
    q.on('fehler', (e) => { fehler = e; });
    q.on('ende', () => {
      if (this.innen !== q) return;
      this.innen = null;
      if (this.gestoppt) { this.abschliessen(null); return; }
      if (q.bilder === 0 && fehler && fehler.code === 'ENOENT') { this.platzhalterStarten(); return; }
      if (q.bilder === 0 && mitText) { this.mitFfmpeg(false); return; } // drawtext nicht verfügbar
      if (q.bilder === 0) { this.platzhalterStarten(); return; }
      if (fehler) this.emit('fehler', fehler);
      this.abschliessen(fehler); // lief schon – Relay startet neu
    });
    q.start();
  }

  platzhalterStarten() {
    this.stufe = 'platzhalter';
    const senden = () => { this.bilder += 1; this.emit('bild', PLATZHALTER); };
    setImmediate(() => { if (!this.gestoppt) senden(); });
    this.timer = setInterval(senden, this.platzhalterMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    this.gestoppt = true;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.innen) { this.innen.stop(); return; } // 'ende' der inneren Quelle schließt ab
    this.abschliessen(null);
  }

  abschliessen(fehler) {
    if (this.beendet) return;
    this.beendet = true;
    this.emit('ende', this.gestoppt ? null : fehler);
  }

  laeuft() {
    return !this.beendet && (this.stufe === 'platzhalter' || (!!this.innen && this.innen.laeuft()));
  }
}

module.exports = { QuelleSim, PLATZHALTER, testbildGraph, textFuerDrawtext };
