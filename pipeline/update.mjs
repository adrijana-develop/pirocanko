// Preuzima javne cenovnike trgovaca (CSV, Pravilnik o objavljivanju cena) i pravi JSON za aplikaciju u ../data
// Pokretanje: node pipeline/update.mjs [--no-download]   (Node 20+, bez biblioteka)
// Izvori: sajtovi trgovaca i portal data.gov.rs; podaci su pod Srpskom licencom za otvorene podatke
// (uslov: navesti izvor/trgovca, datum preuzimanja i da su podaci obrađeni).
import fs from 'fs';

const HERE = import.meta.dirname, OUT = HERE + '/../data', RAW = HERE + '/raw';
const NO_DL = process.argv.includes('--no-download');
const TODAY = new Date().toLocaleDateString('sv');                    // YYYY-MM-DD, lokalno vreme
const HISTORY_DAYS = 400;                                             // koliko dugo čuvamo istoriju (mesečni preseci + dnevne promene)

// id izvora -> adresa CSV-a; map = "Naziv trgovca - formata" -> radnja u aplikaciji, all = sve u jednu radnju
const SOURCES = [
  { id: 'delhaize', url: 'https://tsmdelhaizeserbia.delhaize.rs/PublicDoc/cene_proizvoda_Delhaize.csv',
    map: { 'Maxi': 'maxi', 'Mega Maxi': 'megamaxi', 'Shop and Go': 'shopandgo', 'Profi': 'profi', 'Maxi Online': 'maxionline' } },
  { id: 'idea', url: 'https://ideacenovnici.blob.core.windows.net/cenovnici/drzavni/cene_proizvoda_ideamarketi.csv',
    map: { 'IDEA': 'idea', 'MERCATOR': 'mercator', 'RODA': 'roda' } },
  { id: 'lidl', url: 'https://www.lidl.rs/explore/assets/webPriceData/rs/cene_proizvoda_Lidl.csv', all: 'lidl' },
  { id: 'dm', url: 'https://www.dm.rs/prikaz-cena-dm', all: 'dm' },
  { id: 'lilly', url: 'https://mis.lilly.rs/cene_proizvoda_Lilly_Drogerie.csv', all: 'lilly' },
  { id: 'metro', url: 'https://data.gov.rs/sr/datasets/r/c1d29f13-5087-4b60-81d4-22614cb0f90e', all: 'metro' },
  { id: 'univer', url: 'https://ucloud.univerexport.rs/opendata/univer.csv', map: { 'UNIVEREXPORT - S': 'univers', 'UNIVEREXPORT - M': 'univerm', 'UNIVEREXPORT - L': 'univerl' } },
  // Super Vero objavljuje cenovnik na Azure blob adresi (potpisan link, javno objavljen); ako fali, preskače se
  { id: 'vero', url: fs.existsSync(HERE + '/vero-url.txt') ? fs.readFileSync(HERE + '/vero-url.txt', 'utf8').trim() : null, all: 'vero' },
];

const simplify = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/đ/g, 'dj').replace(/[^a-z0-9]/g, '');
const isoDate = s => { const m = /^(\d\d)-(\d\d)-(\d{4})$/.exec((s || '').trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const para = s => { const v = parseFloat(String(s || '').replace(',', '.')); return Number.isFinite(v) ? Math.round(v * 100) : null; };
const barcode = s => { const d = String(s || '').replace(/\D/g, '').replace(/^0+/, ''); return d ? d.padStart(13, '0') : null; };   // isto kao u starom izvoru: ključevi u korpi ostaju isti

async function download(src) {
  const file = `${RAW}/${src.id}.csv`;
  if (!NO_DL && src.url) {
    try {
      const r = await fetch(src.url, { redirect: 'follow' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 50_000) throw new Error('premali fajl (' + buf.length + ' B)');
      fs.mkdirSync(RAW, { recursive: true }); fs.writeFileSync(file, buf);
      return { file, fresh: true };
    } catch (e) { console.warn(`  ! ${src.id}: preuzimanje nije uspelo (${e.message})`); }
  }
  if (fs.existsSync(file)) { console.warn(`  ~ ${src.id}: koristim prethodno preuzet fajl`); return { file, fresh: false }; }
  return null;
}

function parse(file) {
  const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const head = lines[0].split(';').map(simplify), col = (...names) => head.findIndex(h => names.some(n => h === n || (n.endsWith('*') && h.startsWith(n.slice(0, -1)))));
  const I = { cat: col('kategorija'), name: col('nazivproizvoda*'), brand: col('robnamarka'), bc: col('barkod*'), unit: col('jedinicamere'), fmt: col('nazivtrgovca*'),
    date: col('datumcenovnika'), reg: col('redovnacena'), sale: col('snizenacena'), from: col('datumpocetkasnizenja'), to: col('datumkrajasnizenja'), kind: col('vrstacenovnika') };
  for (const [k, v] of Object.entries(I)) if (v < 0) throw new Error('nema kolone ' + k);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const c = lines[i].split(';'); if (c.length < head.length) continue;
    const bc = barcode(c[I.bc]), reg = para(c[I.reg]), date = isoDate(c[I.date]); if (!bc || !reg || reg <= 0 || !date) continue;
    let sale = para(c[I.sale]); if (!sale || sale <= 0 || sale >= reg) sale = null;
    rows.push({ fmt: c[I.fmt].trim(), bc, name: c[I.name].trim(), brand: c[I.brand].trim(), cat: +c[I.cat] || 0, unit: c[I.unit].trim(), date, reg, sale,
      from: sale ? isoDate(c[I.from]) : null, to: sale ? isoDate(c[I.to]) : null,
      cur: simplify(c[I.kind]).startsWith('vazec') });
  }
  return rows;
}

const eff = r => r.sale ?? r.reg;
function current(rows) {   // važeći cenovnik; ako je to samo mali deo (npr. Lilly), preko poslednjeg mesečnog preseka
  const cur = rows.filter(r => r.cur), snaps = rows.filter(r => !r.cur), last = snaps.reduce((m, r) => r.date > m ? r.date : m, '');
  const lastSnap = snaps.filter(r => r.date === last), map = new Map();
  const put = r => { const o = map.get(r.bc); if (!o || eff(r) < eff(o)) map.set(r.bc, r); };   // više prodavnica istog proizvoda: najjeftinija
  if (!cur.length || cur.length < lastSnap.length * 0.5) lastSnap.forEach(put);
  cur.forEach(put);
  return [...map.values()];
}

function history(rows, prev) {   // [datum, cena, akcija, početakAkcije, krajAkcije] po barkodu; čuva se samo kad se nešto promeni
  const by = new Map();
  for (const r of rows) {
    let d = by.get(r.bc); if (!d) by.set(r.bc, d = new Map());
    const o = d.get(r.date); if (!o || eff(r) < eff(o)) d.set(r.date, r);
  }
  const out = {}, cutoff = new Date(Date.now() - HISTORY_DAYS * 864e5).toLocaleDateString('sv');
  for (const [bc, d] of by) {
    const obs = new Map((prev?.[bc] || []).map(o => [o[0], o]));
    for (const [date, r] of d) obs.set(date, [date, r.reg, r.sale, r.from, r.to]);
    const list = [...obs.values()].sort((a, b) => a[0] < b[0] ? -1 : 1), keep = [];
    for (const o of list) { const p = keep[keep.length - 1]; if (!p || p[1] !== o[1] || p[2] !== o[2] || p[3] !== o[3] || p[4] !== o[4]) keep.push(o); }
    const i = keep.findIndex(o => o[0] >= cutoff), cut = i < 0 ? keep.slice(-1) : keep.slice(Math.max(0, i - 1));
    if (cut.length > 1 || cut[0][2] != null) out[bc] = cut;
  }
  return out;
}

const index = { generated: new Date().toISOString(), source: 'Javni cenovnici trgovaca (Pravilnik o objavljivanju cena, Sl. glasnik RS 76/2026), data.gov.rs; licenca SODL', chains: {} };
fs.mkdirSync(OUT + '/history', { recursive: true });
let ok = 0;
for (const src of SOURCES) {
  console.log(`> ${src.id}`);
  if (!src.url && !fs.existsSync(`${RAW}/${src.id}.csv`)) { console.warn('  ~ nema adrese, preskačem'); continue; }
  const dl = await download(src); if (!dl) { console.warn('  ! nema fajla, preskačem'); continue; }
  let rows; try { rows = parse(dl.file); } catch (e) { console.warn('  ! ' + e.message); continue; }
  const groups = new Map();
  for (const r of rows) { const id = src.all || src.map[r.fmt]; if (id) (groups.get(id) ?? groups.set(id, []).get(id)).push(r); }
  for (const [id, g] of groups) {
    const cur = current(g).filter(r => !r.to || r.to >= TODAY);   // istekle akcije se ne prikazuju
    if (cur.length < 100) { console.warn(`  ! ${id}: samo ${cur.length} proizvoda, ne diram stare podatke`); continue; }
    const date = cur.reduce((m, r) => r.date > m ? r.date : m, '');
    const outRows = cur.map(r => [r.bc, r.name, r.brand, r.cat, r.unit, r.reg, r.sale && (!r.from || r.from <= TODAY) && (!r.to || r.to >= TODAY) ? r.sale : null, r.sale && r.to ? r.to : null]);
    fs.writeFileSync(`${OUT}/${id}.json`, JSON.stringify({ chain: id, date, fields: ['barcode', 'name', 'brand', 'category', 'unit', 'price', 'sale', 'saleEnds'], rows: outRows }));
    const hf = `${OUT}/history/${id}.json`, prev = fs.existsSync(hf) ? JSON.parse(fs.readFileSync(hf, 'utf8')).products : null;
    const products = history(g, prev);
    fs.writeFileSync(hf, JSON.stringify({ chain: id, fields: ['date', 'price', 'sale', 'saleStarts', 'saleEnds'], products }));
    index.chains[id] = { date, products: outRows.length, history: Object.keys(products).length, downloaded: dl.fresh ? TODAY : 'ranije' };
    console.log(`  ${id}: ${outRows.length} proizvoda, cene od ${date}, istorija ${Object.keys(products).length}`);
    ok++;
  }
}
if (!ok) { console.error('Nijedan izvor nije uspeo.'); process.exit(1); }
const old = fs.existsSync(OUT + '/index.json') ? JSON.parse(fs.readFileSync(OUT + '/index.json', 'utf8')).chains : {};
index.chains = { ...old, ...index.chains };   // radnja koja ovaj put nije uspela ostaje sa starim podacima
fs.writeFileSync(OUT + '/index.json', JSON.stringify(index, null, 1));
console.log(`Gotovo: ${ok} radnji.`);
