// Korpica – svakodnevno osvežavanje cena.
// Skida zvanične cenovnike Lidla, Maxija i IDEA-e, izvlači samo naše namirnice
// (po barkodu, a za povrće na meru po nazivu) i pravi mali fajl cene.json za aplikaciju.
// Pokretanje: node osvezi.js
// Za probu sa već skinutim fajlovima: LIDL=putanja MAXI=putanja IDEA=putanja node osvezi.js
const fs = require('fs');

const IZVORI = {
  lidl: 'https://www.lidl.rs/explore/assets/webPriceData/rs/cene_proizvoda_Lidl.csv',
  maxi: 'https://tsmdelhaizeserbia.delhaize.rs/PublicDoc/cene_proizvoda_Delhaize.csv',
  idea: 'https://ideacenovnici.blob.core.windows.net/cenovnici/drzavni/cene_proizvoda_ideamarketi.csv',
};
// Rezervni put: stranica skupa podataka na data.gov.rs (ako lanac promeni adresu fajla)
const SKUP = {
  lidl: 'cenovnici-proizvoda-prema-pravilniku-o-uslovima-sadrzaju-i-nacinu-objavljivanja-cenovnika-lidl',
  maxi: 'cenovnici-proizvoda-prema-pravilniku-o-uslovima-sadrzaju-i-nacinu-objavljivanja-cenovnika-delhaize-serbia-doo-beograd',
  idea: 'cenovnici-proizvoda-prema-pravilniku-o-uslovima-sadrzaju-i-nacinu-objavljivanja-cenovnika-idea-marketi-doo',
};
const NM = 'na meru';
// Roda i IDEA objavljuju cene u istom fajlu (razlikuju se po kolini "format")
const FAJL = { lidl: 'lidl', maxi: 'maxi', idea: 'idea', roda: 'idea' };
const PRODAVNICE = Object.keys(FAJL);
const MAX_PROMENA = 0.6; // promena veća od 60% se ne prihvata bez provere čoveka

const danas = new Date().toISOString().slice(0, 10);
const izvestaj = [];
const log = s => { console.log(s); izvestaj.push(s); };

async function skini(st) {
  if (process.env[st.toUpperCase()]) return fs.readFileSync(process.env[st.toUpperCase()], 'utf8');
  const pokusaj = async url => {
    const r = await fetch(url, { headers: { 'User-Agent': 'Korpica/1.0 (cene za plan obroka)' } });
    if (!r.ok) throw new Error(url + ' -> ' + r.status);
    return await r.text();
  };
  try { return await pokusaj(IZVORI[st]); } catch (e) {
    log(`! ${st}: glavna adresa ne radi (${e.message}), probam preko data.gov.rs`);
    const d = await (await fetch('https://data.gov.rs/api/1/datasets/' + SKUP[st] + '/')).json();
    const res = (d.resources || []).find(x => /cene_proizvoda/i.test(x.title + x.url) && /csv/i.test(x.format + x.url));
    if (!res) throw new Error('nema CSV fajla na data.gov.rs');
    return await pokusaj(res.url);
  }
}

// Jednostavan CSV čitač (separator ;, podržava navodnike)
function redovi(txt) {
  txt = txt.replace(/^﻿/, '');
  const out = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"') { if (txt[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ';') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); out.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}
const broj = s => { const x = parseFloat(String(s || '').replace('\u0000', '').replace(',', '.')); return isFinite(x) ? x : 0; };
const datum = s => { const m = String(s || '').match(/(\d{2})-(\d{2})-(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const kg = x => x.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

function indeks(txt) {
  const rows = redovi(txt);
  const h = rows[0].map(x => x.trim().toLowerCase());
  const k = n => h.findIndex(x => x.startsWith(n));
  const C = { naziv: k('naziv proizvoda'), barkod: k('barkod'), format: k('naziv trgovca'), datum: k('datum cenovnika'),
    cena: k('redovna cena'), snizena: k('snižena cena'), kraj: k('datum kraja'), vrsta: k('vrsta') };
  if (Object.values(C).some(v => v < 0)) throw new Error('promenjen raspored kolona: ' + rows[0].join(';'));
  const map = new Map();
  for (const r of rows.slice(1)) {
    if (r.length < h.length - 1) continue;
    const e = { naziv: r[C.naziv].trim(), barkod: r[C.barkod].trim(), format: r[C.format].trim(), datum: datum(r[C.datum]),
      cena: broj(r[C.cena]), snizena: broj(r[C.snizena]), kraj: datum(r[C.kraj]), vazeci: /VAZECI/i.test(r[C.vrsta] || 'VAZECI') };
    for (const key of [e.format + '|b|' + e.barkod, e.format + '|n|' + e.naziv]) {
      const old = map.get(key);
      // važeći cenovnik ima prednost nad mesečnim presekom, pa noviji datum
      if (!old || (e.vazeci && !old.vazeci) || (e.vazeci === old.vazeci && e.datum > old.datum)) map.set(key, e);
    }
  }
  return map;
}

(async () => {
  const proizvodi = JSON.parse(fs.readFileSync('proizvodi.json', 'utf8'));
  const staro = fs.existsSync('cene.json') ? JSON.parse(fs.readFileSync('cene.json', 'utf8')) : { P: {} };
  const P = {};
  let nadjeno = 0, nije = 0;
  const fajlovi = {};
  for (const st of PRODAVNICE) {
    let map;
    try {
      const f = FAJL[st];
      if (!fajlovi[f]) fajlovi[f] = indeks(await skini(f));
      map = fajlovi[f]; log(`${st}: cenovnik spreman (${map.size} zapisa)`);
    }
    catch (e) { log(`! ${st}: cenovnik nije skinut (${e.message}). Ostaju stare cene.`); }
    for (const [id, po] of Object.entries(proizvodi)) {
      const c = po[st]; P[id] = P[id] || {};
      if (!c) continue;
      const stara = staro.P[id] && staro.P[id][st];
      const e = map && ((c.barkod && map.get(c.format + '|b|' + c.barkod)) || map.get(c.format + '|n|' + c.naziv_u_cenovniku));
      if (!e || !e.cena) {
        if (map) { log(`! ${st}: nema proizvoda "${c.naziv_u_cenovniku}" (${id}) – izbačen ili promenjen. Ostaje stara cena.`); nije++; }
        if (stara) P[id][st] = stara; continue;
      }
      const deli = c.na_meru ? 10 : 1;
      let cena = +(e.cena / deli).toFixed(2);
      const staraCena = stara ? stara[1] : null;
      if (staraCena && Math.abs(cena - staraCena) / staraCena > MAX_PROMENA) {
        log(`! ${st}: ${c.naziv} – cena skočila sa ${staraCena} na ${cena}. Nije prihvaćeno, proveri ručno.`);
        P[id][st] = stara; nije++; continue;
      }
      const naziv = c.na_meru ? `${c.naziv.split(',')[0]}, ${kg(e.cena)} din/kg` : c.naziv;
      const v = [c.na_meru ? 100 : c.pakovanje, cena, c.na_meru ? NM : c.opis, naziv];
      if (e.snizena && e.snizena < e.cena && e.kraj >= danas) v.push(+(e.snizena / deli).toFixed(2), e.kraj);
      P[id][st] = v; nadjeno++;
    }
  }
  const out = { datum: danas, nadjeno, nedostaje: nije, P };
  fs.writeFileSync('cene.json', JSON.stringify(out));
  log(`Gotovo: ${nadjeno} cena osveženo, ${nije} problema.`);
  fs.writeFileSync('izvestaj.txt', izvestaj.join('\n') + '\n');
  if (nije > 0) process.exitCode = 1; // GitHub ti tada pošalje mejl
})().catch(e => { log('! Greška: ' + e.message); fs.writeFileSync('izvestaj.txt', izvestaj.join('\n') + '\n'); process.exit(1); });
