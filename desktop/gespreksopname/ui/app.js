import { copyText, speakerName, flagText } from '/js/export.js';
import { DEFAULT_VOCAB, hotwords, prepareLexicon, findMarks, replaceAll } from '/js/review.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const app = $('#app'), dlg = $('#dlg'), pop = $('#pop'), speler = $('#speler');
const SLEUTEL = new URLSearchParams(location.hash.slice(1)).get('sleutel') || '';
const AANTAL = [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [0, 'Weet ik niet']];
const TALEN = { nl: 'Nederlands', fy: 'Fries' };

let S = null;        // laatste status van de server
let inst = null;     // instellingen
let G = null;        // geopend gesprek
let scherm = 'start';
let zoek = '';
let golven = [];

// ---------- hulp ----------
async function api(pad, body, methode) {
  const opt = { method: methode || (body === undefined ? 'GET' : 'POST'), headers: { 'X-Sleutel': SLEUTEL } };
  if (body instanceof Blob || body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  let r;
  try { r = await fetch(`/api/${pad}`, opt); } catch { throw new Error('De app reageert niet meer. Sluit hem en start hem opnieuw.'); }
  const soort = r.headers.get('Content-Type') || '';
  const d = soort.includes('json') ? await r.json() : await r.blob();
  if (!r.ok) throw new Error(d.fout || `Er ging iets mis (${r.status}).`);
  return d;
}
let meldTimer;
function meld(t) { const m = $('#melding'); m.textContent = t; m.classList.add('zien'); clearTimeout(meldTimer); meldTimer = setTimeout(() => m.classList.remove('zien'), 4500); }
const probeer = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); meld(e.message); } };
const klok = (s) => { s = Math.max(0, Math.floor(s || 0)); const u = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0'); return u ? `${u}:${String(m).padStart(2, '0')}:${r}` : `${String(m).padStart(2, '0')}:${r}`; };
const duur = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? '< 1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} u ${m % 60} min`; };
const restTekst = (s) => (s == null ? '' : s < 60 ? 'nog minder dan een minuut' : `nog ongeveer ${Math.round(s / 60)} min`);
function dag(t) {
  const d = new Date(t), nu = new Date(), tijd = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  const g = new Date(nu); g.setDate(nu.getDate() - 1);
  if (d.toDateString() === nu.toDateString()) return `Vandaag ${tijd}`;
  if (d.toDateString() === g.toDateString()) return `Gisteren ${tijd}`;
  return d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', ...(d.getFullYear() !== nu.getFullYear() && { year: 'numeric' }) });
}
const mapnaam = (pad) => pad.split(/[\\/]/).filter(Boolean).at(-1) || pad;
const woordenlijst = () => inst.woordenlijst ?? DEFAULT_VOCAB;

function vraag(html, breed) {
  return new Promise((klaar) => {
    dlg.className = breed ? 'breed' : '';
    dlg.innerHTML = `<form method="dialog">${html}</form>`;
    dlg.returnValue = '';
    dlg.onclose = () => klaar(dlg.returnValue && dlg.returnValue !== 'nee' ? { knop: dlg.returnValue, data: new FormData($('form', dlg)) } : null);
    dlg.showModal();
  });
}
const bevestig = async (kop, uitleg, knop) => !!(await vraag(`<h2>${esc(kop)}</h2><p>${esc(uitleg)}</p><div class="onder"><button class="knop" value="nee" formnovalidate>Annuleren</button><button class="knop hoofd" value="ja">${esc(knop)}</button></div>`));

const keuze = (naam, opties, nu, label) => `<div class="keuze" role="group" aria-label="${label}">${(Array.isArray(opties) ? opties : Object.entries(opties)).map(([k, l]) => `<button type="button" data-keuze="${naam}" data-w="${k}" aria-pressed="${k === String(nu)}">${l}</button>`).join('')}</div>`;

// ---------- startscherm ----------
function toonStart() {
  scherm = 'start'; G = null; speler.pause(); speler.removeAttribute('src'); sluitPop();
  app.innerHTML = `<header class="kop"><strong>Gespreksopname</strong><button class="knop kaal" id="inst">Instellingen</button></header>
  <main class="start">
    <section class="opnemen">
      <button class="rond" id="opnemen">Opnemen</button>
      <div class="rij">${keuze('taal', TALEN, inst.taal, 'Taal van het gesprek')}</div>
      <p class="stil" style="margin:0">Of sleep een bestaande opname hierheen, of <button class="link" id="kies">kies een bestand</button></p>
      <input type="file" id="bestand" multiple hidden accept="audio/*,video/mp4,.m4a,.mp3,.wav,.wma,.amr,.ogg,.opus,.flac,.aac,.webm,.3gp">
    </section>
    <section><div class="lijstkop"><h1>Gesprekken</h1><input type="search" id="zoek" aria-label="Zoeken in gesprekken" placeholder="Zoeken" value="${esc(zoek)}"></div><div id="bewaking"></div><div id="voortgang"></div><div id="lijst"></div></section>
  </main>`;
  $('#opnemen').onclick = probeer(startOpname);
  $('#inst').onclick = probeer(toonInstellingen);
  $('#kies').onclick = probeer(async () => (S.kiezer ? voegToe(await api('kies', {})) : $('#bestand').click()));
  $('#bestand').onchange = probeer(async (e) => { const f = [...e.target.files]; e.target.value = ''; await voegToe(f); });
  $('#zoek').oninput = (e) => { zoek = e.target.value; toonLijst(); };
  vorigeLijst = ''; toonLijst(); toonVoortgang(); toonBewaking();
}

function statusTekst(m) {
  if (m.status === 'klaar') return m.teControleren === 0 ? ['Klaar'] : ['Nalezen', 'let'];
  if (m.status === 'bezig') return [S.bezig?.id === m.id ? `Bezig ${Math.round(S.bezig.deel * 100)}%` : 'Bezig'];
  return { wacht: ['In de wachtrij'], nieuw: ['Toevoegen'], opname: ['Neemt op', 'let'], fout: ['Mislukt', 'let'] }[m.status] || [m.status];
}
let vorigeLijst = '';
function toonLijst() {
  const q = zoek.trim().toLowerCase();
  const rijen = S.gesprekken.filter((m) => !q || m.title.toLowerCase().includes(q));
  const html = rijen.map((m) => {
    const [t, k] = statusTekst(m);
    return `<button class="gesprek" data-id="${m.id}"><b>${esc(m.title)}</b><span>${dag(m.createdAt)}</span><span class="smal">${duur(m.durationMs)}</span><span class="${k || ''}">${t}</span></button>`;
  }).join('') || `<p class="leeg stil">${q ? 'Geen gesprek gevonden.' : 'Nog geen gesprekken. Druk op Opnemen, of voeg een bestaande opname toe.'}</p>`;
  if (html === vorigeLijst) return;
  vorigeLijst = html;
  const focus = document.activeElement?.dataset?.id;
  $('#lijst').innerHTML = html;
  $('#lijst').querySelectorAll('[data-id]').forEach((b) => { b.onclick = probeer(() => openGesprek(b.dataset.id)); if (b.dataset.id === focus) b.focus(); });
}
function voortgangHtml() {
  const d = S.download, b = S.bezig;
  if (d) return `<div class="kader" style="margin-bottom:16px"><span><b>Spraakmodel ophalen (${esc(d.label)})</b>, eenmalig: ${d.mb} van ${d.totaal} MB</span><div class="balk"><i style="width:${(100 * d.mb) / d.totaal}%"></i></div></div>`;
  if (b) return `<div class="kader" style="margin-bottom:16px"><span><b>${esc(b.stap)}</b> ${restTekst(b.rest)}</span><div class="balk"><i style="width:${100 * b.deel}%"></i></div></div>`;
  return '';
}
function toonVoortgang() {
  const el = $('#voortgang'); if (!el) return;
  const hier = scherm === 'start' || (G && ['wacht', 'bezig'].includes(G.status) && (S.download || S.bezig?.id === G.id));
  const h = hier ? voortgangHtml() : '';
  if (el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h; }
}

function toonBewaking() {
  const el = $('#bewaking'); if (!el) return;
  const b = S.bewaken, n = b.onleesbaar.length;
  const h = (b.aan ? `<p class="stil">Nieuwe opnames in de map <b title="${esc(b.map)}">${esc(mapnaam(b.map))}</b> worden vanzelf uitgeschreven.</p>` : '')
    + (b.probleem ? `<p class="fout">${esc(b.probleem)}</p>` : '')
    + (n ? `<p><span class="fout">Niet te lezen als opname: ${esc(b.onleesbaar.join(', '))}.</span> <button class="link" id="gelezen">Melding weg</button></p>` : '');
  if (el.dataset.h === h) return;
  el.dataset.h = h; el.innerHTML = h;
  if (n) $('#gelezen').onclick = probeer(async () => { S.bewaken = await api('bewaken/gelezen', {}); toonBewaking(); });
}

// ---------- opnemen en toevoegen ----------
async function vraagGegevens(kop, knop, vast = {}) {
  const std = `Gesprek ${new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}`;
  const r = await vraag(`<h2>${esc(kop)}</h2>
    ${vast.meer ? '' : `<label>Waar gaat het gesprek over?<input type="text" name="title" id="v-titel" value="${esc(vast.title || '')}" placeholder="${esc(std)}" autofocus></label>`}
    <div class="veld"><span>Hoeveel mensen praten er?</span>${keuze('aantal', AANTAL, 2, 'Aantal sprekers')}<input type="hidden" name="aantal" value="2"><span class="uitleg">Tel jezelf mee. Hiermee kan de app stemmen beter uit elkaar houden.</span></div>
    <label>Namen en bijzondere woorden<input type="text" name="vocab" id="v-woorden" placeholder="Bijvoorbeeld: Hoekstra, Dekra, Boalsert"><span class="uitleg">Mag leeg blijven. De app let hier extra op bij Nederlandse gesprekken.</span></label>
    <label class="vink"><input type="checkbox" required id="v-ok"><span>Iedereen weet dat het gesprek wordt opgenomen en vindt dat goed.</span></label>
    <div class="onder"><button class="knop" value="nee" formnovalidate>Annuleren</button><button class="knop hoofd" value="ja">${esc(knop)}</button></div>`);
  if (!r) return null;
  const vocab = r.data.get('vocab').split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
  return { title: (r.data.get('title') || '').trim() || std, taal: inst.taal, aantal: Number(r.data.get('aantal')), vocab: vocab.join('\n'),
    hotwords: hotwords(woordenlijst(), vocab), consentAt: Date.now() };
}

async function startOpname() {
  const v = await vraagGegevens('Voor je begint', 'Start opname');
  if (!v) return;
  await api('opname/start', v);
  await ververs();
}
async function voegToe(bestanden) {
  if (!bestanden.length) return;
  const meer = bestanden.length > 1, naam = (f) => f.name.replace(/\.[^.]+$/, '');
  const v = await vraagGegevens(meer ? `${bestanden.length} opnames toevoegen` : 'Opname toevoegen', 'Toevoegen', { meer, title: naam(bestanden[0]) });
  if (!v) return;
  for (const f of bestanden) {
    meld(`${f.name} toevoegen…`);
    const fd = new FormData();
    fd.append('velden', JSON.stringify({ ...v, title: meer ? naam(f) : v.title, createdAt: f.lastModified || Date.now() }));
    if (f.keuze) fd.append('keuze', f.keuze); else fd.append('bestand', f);
    try { await api('bestand', fd); } catch (e) { meld(`${f.name}: ${e.message}`); await new Promise((k) => setTimeout(k, 2500)); }
  }
  $('#melding').classList.remove('zien');
  await ververs();
}

function toonOpname() {
  scherm = 'opname'; golven = []; sluitPop();
  const m = S.gesprekken.find((x) => x.id === S.opname.id);
  app.innerHTML = `<main class="loopt"><div><h1 style="font-size:28px">${esc(m?.title)}</h1><p class="stil" style="margin:6px 0 0">${TALEN[m?.taal] || ''}</p></div>
    <div class="klok" id="klok">00:00</div><canvas id="golf" aria-hidden="true"></canvas><p id="mic" role="status" style="margin:0;font-size:18px"></p>
    <div class="rij"><button class="knop" id="pauze">Pauze</button><button class="knop" id="markeer">Moment markeren</button><button class="knop hoofd" id="stop">Stoppen en uitschrijven</button></div></main>`;
  $('#pauze').onclick = probeer(async () => { await api('opname/pauze', {}); await ververs(); });
  $('#markeer').onclick = probeer(async () => { await api('opname/markeer', {}); meld('Moment gemarkeerd. Je vindt het straks terug in de tekst.'); });
  $('#stop').onclick = probeer(async (e) => {
    const b = $('#stop'); b.disabled = true;
    try { await api('opname/stop', {}); } finally { b.disabled = false; }
    await ververs();
  });
  werkOpnameBij();
}
function werkOpnameBij() {
  const o = S.opname; if (!o) return;
  $('#klok').textContent = klok(o.sec);
  $('#pauze').textContent = o.pauze ? 'Verder opnemen' : 'Pauze';
  $('#mic').textContent = o.fout || (o.pauze ? 'De opname staat op pauze.' : o.stil > 6 ? 'De app hoort niets. Controleer de microfoon.' : o.niveau > 0.25 ? 'Het geluid is erg hard. Zet de laptop iets verder weg.' : 'De microfoon hoort jullie goed.');
  $('#mic').className = o.fout || (!o.pauze && o.stil > 6) ? 'fout' : '';
  golven.push(o.pauze ? 0 : Math.min(1, Math.sqrt(o.niveau) * 2.4)); golven = golven.slice(-84);
  const c = $('#golf'), p = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight, x = c.getContext('2d');
  c.width = w * p; c.height = h * p; x.scale(p, p); x.fillStyle = getComputedStyle(c).color;
  const st = w / 84;
  golven.forEach((v, i) => { const bh = Math.max(4, v * h); x.beginPath(); x.roundRect((84 - golven.length + i) * st, (h - bh) / 2, st * 0.5, bh, 3); x.fill(); });
}

// ---------- nalezen ----------
const alineas = () => G.transcript?.paragraphs || [];
const sleutelVan = (p, k) => `${Math.round(p.start)}|${k.text.toLowerCase()}`;
let lex;
function marks(p) {
  const ok = new Set(G.gecontroleerd || []);
  const l = findMarks(p.text, lex).filter((k) => k.kind !== 'getal').map((k) => ({ ...k, ok: ok.has(sleutelVan(p, k)) }));
  for (const w of new Set(p.onzeker || [])) {
    const i = p.text.indexOf(w);
    if (i >= 0 && !l.some((k) => i < k.end && i + w.length > k.start)) l.push({ start: i, end: i + w.length, kind: 'onzeker', text: w, ok: true });
  }
  return l.sort((a, b) => a.start - b.start);
}
const open = () => alineas().flatMap((p, i) => [...(p.flag && !(G.gecontroleerd || []).includes(`vlag|${Math.round(p.start)}`) ? [{ i, vlag: true }] : []), ...marks(p).filter((k) => !k.ok).map((k) => ({ i, k }))]);

function tekstHtml(p) {
  let uit = '', pos = 0;
  marks(p).forEach((k) => {
    uit += esc(p.text.slice(pos, k.start));
    const t = esc(p.text.slice(k.start, k.end));
    uit += k.kind === 'onzeker' ? `<span class="twijfel" title="De app was hier onzeker">${t}</span>` : `<mark class="${k.ok ? 'ok' : ''}" data-s="${k.start}">${t}</mark>`;
    pos = k.end;
  });
  return uit + esc(p.text.slice(pos));
}

async function openGesprek(id) {
  G = await api(`gesprek/${id}`);
  scherm = 'gesprek'; sluitPop();
  lex = prepareLexicon(`${woordenlijst()}\n${G.vocab || ''}`);
  toonGesprek();
}
function toonGesprek() {
  const klaar = G.status === 'klaar';
  app.innerHTML = `<header class="kop"><button class="link" id="terug">Alle gesprekken</button><div><button class="knop" id="meer" aria-haspopup="true">Meer</button><button class="knop" id="opslaan" ${klaar ? '' : 'disabled'}>Opslaan</button><button class="knop hoofd" id="kopie" ${klaar ? '' : 'disabled'}>Kopieer voor Claude</button></div></header>
  <main class="lezen"><textarea class="titel" id="titel" rows="1" aria-label="Titel">${esc(G.title)}</textarea><p class="stil meta"><span id="meta"></span><br><span id="plaats"></span></p><div id="voortgang"></div><div id="tekst"></div></main>
  <footer class="speelbalk"><button class="speel" id="speel" aria-label="Afspelen"></button><span id="nu" style="font-weight:600">00:00</span><svg class="golf" id="balkgolf" viewBox="0 0 1600 100" preserveAspectRatio="none" aria-hidden="true"></svg><span class="stil">${klok(G.durationMs / 1000)}</span><button class="knop" id="tempo" aria-label="Afspeelsnelheid">1×</button></footer>`;
  $('#terug').onclick = probeer(async () => { await bewaarFocus(); await ververs(); toonStart(); });
  const titel = $('#titel');
  titel.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); titel.blur(); } };
  titel.onchange = probeer(async () => { G.title = titel.value.replace(/\s+/g, ' ').trim() || 'Gesprek'; titel.value = G.title; await (bewaring = bewaarGesprek({ title: G.title })); });
  $('#meer').onclick = (e) => { e.stopPropagation(); meerMenu(e.currentTarget); };
  $('#opslaan').onclick = probeer(() => bewaarAls('tekst'));
  $('#kopie').onclick = probeer(kopieer);
  if (speler.dataset.id !== G.id || !speler.src) { speler.src = `/api/gesprek/${G.id}/audio?sleutel=${encodeURIComponent(SLEUTEL)}`; speler.dataset.id = G.id; speler.playbackRate = 1; }
  $('#speel').onclick = () => (speler.paused ? speler.play().catch(() => meld('Deze opname kan niet worden afgespeeld.')) : speler.pause());
  $('#balkgolf').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); spring(((e.clientX - r.left) / r.width) * (G.durationMs / 1000), !speler.paused); };
  $('#tempo').onclick = (e) => { const t = [1, 1.25, 1.5, 0.75]; speler.playbackRate = t[(t.indexOf(speler.playbackRate) + 1) % t.length]; e.currentTarget.textContent = `${String(speler.playbackRate).replace('.', ',')}×`; };
  toonTekst(); toonGolf(); speelKnop(); toonVoortgang();
}
function toonMeta() {
  const n = G.status === 'klaar' ? open().length : 0;
  $('#meta').innerHTML = `${TALEN[G.taal]}, ${dag(G.createdAt).toLowerCase()}, ${duur(G.durationMs)}. ${G.status === 'klaar' && alineas().length ? (n ? `<button class="link" id="volgende">Nog ${n} ${n === 1 ? 'plek' : 'plekken'} controleren</button>` : ((G.gecontroleerd || []).length ? 'Alles is gecontroleerd.' : 'Geen bedragen of data gevonden om te controleren.')) : ''}`;
  const map = (G.tekstpad || '').split(/[\\/]/);
  $('#plaats').textContent = { goed: `Opgeslagen als ${map.at(-1)} in ${map.at(-2)}.`, weg: 'Het tekstbestand is verplaatst of verwijderd. Verbeteringen komen er niet meer in; klik op Opslaan voor een nieuw bestand.',
    aangepast: 'Het tekstbestand is buiten de app aangepast en wordt niet meer bijgewerkt. Klik op Opslaan voor een nieuw bestand.', fout: 'Het tekstbestand opslaan lukte niet. Klik op Opslaan en kies zelf een map.' }[G.tekststaat] || '';
  $('#opslaan').hidden = G.tekststaat === 'goed';
  const v = $('#volgende'); if (v) v.onclick = volgendePlek;
  if (G.status === 'klaar' && G.teControleren !== n) { G.teControleren = n; api(`gesprek/${G.id}`, { teControleren: n }).catch(() => {}); }
}
function toonTekst() {
  const klaar = G.status === 'klaar', T = G.transcript || {};
  const kop = G.status === 'fout' ? `<div class="kader"><span class="fout">Uitschrijven is mislukt. ${esc(G.fout)}</span><div><button class="knop hoofd" id="nogeens">Probeer opnieuw</button></div></div>`
    : G.status === 'wacht' ? '<p class="stil">Dit gesprek staat in de wachtrij en wordt vanzelf uitgeschreven.</p>'
    : klaar && !alineas().length ? '<p class="stil">Er is geen spraak herkend in deze opname. Luister of er geluid op staat.</p>'
    : T.sprekersfout ? '<p class="fout">De tekst is klaar, maar sprekers herkennen lukte niet. Kies Meer, Opnieuw uitschrijven om het nog eens te proberen.</p>' : '';
  const mt = G.markeringen || [];
  $('#tekst').innerHTML = kop + alineas().map((p, i) => {
    const gem = mt.some((t) => t >= p.start && t < (alineas()[i + 1]?.start ?? Infinity));
    const vlagOpen = p.flag && !(G.gecontroleerd || []).includes(`vlag|${Math.round(p.start)}`);
    return `<div class="al" data-i="${i}"><button class="tijd" title="Beluister vanaf hier">${klok(p.start)}</button><div>${p.speaker != null ? `<button class="wie" title="Naam wijzigen">${esc(speakerName(G, p.speaker))}</button>` : ''}<p class="txt" ${klaar ? 'contenteditable="plaintext-only" role="textbox" aria-label="Tekst bewerken" spellcheck="false"' : ''}>${tekstHtml(p)}</p>${vlagOpen ? `<button class="vlag" data-vlag>${esc(flagText(p).replace('⚠ ', ''))}</button>` : ''}${gem ? '<span class="stil" style="font-size:14px;font-weight:600">Door jou gemarkeerd</span>' : ''}</div></div>`;
  }).join('');
  const nog = $('#nogeens'); if (nog) nog.onclick = probeer(async () => { G = await api(`gesprek/${G.id}/opnieuw`, {}); await ververs(); toonGesprek(); });
  toonMeta();
}
function hertekenAlinea(i) { const el = $(`.al[data-i="${i}"] .txt`); if (el) el.innerHTML = tekstHtml(alineas()[i]); toonMeta(); }
async function bewaarGesprek(velden) {
  const id = G.id, m = await api(`gesprek/${id}`, velden);
  if (G?.id === id) { Object.assign(G, { tekstpad: m.tekstpad, tekststaat: m.tekststaat }); if (scherm === 'gesprek') toonMeta(); }
}
const bewaarTekst = () => (bewaring = bewaarGesprek({ transcript: G.transcript, gecontroleerd: G.gecontroleerd || [], speakerNames: G.speakerNames }));
let bewaring = null;

$('#app').addEventListener('focusout', probeer(async (e) => {
  if (!e.target.matches?.('.txt') || !G) return;
  const i = Number(e.target.closest('.al').dataset.i), p = alineas()[i], t = e.target.textContent.replace(/\s+/g, ' ').trim();
  if (t === p.text) return;
  if (t) { p.text = t; p.edited = true; } else alineas().splice(i, 1);
  if (t) hertekenAlinea(i); else toonTekst();
  await bewaarTekst();
}));
async function bewaarFocus() { if (document.activeElement?.matches('.txt, .titel')) { document.activeElement.blur(); await new Promise((k) => setTimeout(k, 60)); } await bewaring; }

function spring(t, speel = true) { speler.currentTime = Math.max(0, t); if (speel) speler.play().catch(() => {}); volg(); }
let plek = -1;
function volgendePlek() {
  const l = open(); if (!l.length) return;
  plek = (plek + 1) % l.length;
  const { i, k } = l[plek], el = $(`.al[data-i="${i}"]`), doel = k ? $(`mark[data-s="${k.start}"]`, el) : $('[data-vlag]', el);
  doel.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  setTimeout(() => doel.click(), 350);
}

app.addEventListener('click', (e) => {
  if (scherm !== 'gesprek') return;
  const al = e.target.closest('.al'); if (!al) return;
  const i = Number(al.dataset.i), p = alineas()[i];
  if (e.target.matches('.tijd')) { spring(p.start); return; }
  if (G.status !== 'klaar') return;
  if (e.target.matches('.wie')) { e.stopPropagation(); sprekerMenu(e.target, p); }
  if (e.target.matches('mark')) { e.stopPropagation(); plekMenu(e.target, i, marks(p).find((k) => k.start === Number(e.target.dataset.s))); }
  if (e.target.matches('[data-vlag]')) { e.stopPropagation(); spring(p.start); menu(e.target, [['Nagelezen, melding weg', async () => { (G.gecontroleerd ||= []).push(`vlag|${Math.round(p.start)}`); toonTekst(); await bewaarTekst(); }]], 'De herkenning bleef hier hangen. Luister mee en pas de tekst aan.'); }
});
app.addEventListener('contextmenu', (e) => {
  if (!e.target.matches('.tijd') || G?.status !== 'klaar') return;
  e.preventDefault(); knipMenu(e.target, Number(e.target.closest('.al').dataset.i));
});

// ---------- kleine menu's ----------
function plaatsPop(bij) {
  pop.hidden = false;
  const r = bij.getBoundingClientRect(), h = pop.offsetHeight;
  pop.style.left = `${Math.max(12, Math.min(innerWidth - 292, r.left))}px`;
  pop.style.top = `${r.bottom + h + 12 < innerHeight ? r.bottom + 6 : Math.max(12, r.top - h - 6)}px`;
}
function menu(bij, items, uitleg) {
  pop.innerHTML = (uitleg ? `<p>${esc(uitleg)}</p>` : '') + items.map(([t], n) => `<button data-n="${n}">${esc(t)}</button>`).join('');
  pop.querySelectorAll('button').forEach((b) => { b.onclick = probeer(async (e) => { e.stopPropagation(); sluitPop(); await items[b.dataset.n][1](); }); });
  plaatsPop(bij);
}
const sluitPop = () => { pop.hidden = true; pop.innerHTML = ''; };
document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target)) sluitPop(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') sluitPop();
  if (e.code === 'Space' && e.ctrlKey && scherm === 'gesprek') { e.preventDefault(); $('#speel').click(); }
});

function plekMenu(el, i, k) {
  const p = alineas()[i];
  if (!k) return;
  const keur = async () => { (G.gecontroleerd ||= []).push(sleutelVan(p, k)); hertekenAlinea(i); plek = -1; await bewaarTekst(); };
  const deel = k.start / Math.max(1, p.text.length);
  menu(el, [
    ['Luister', async () => spring(p.start + deel * (p.end - p.start) - 2)],
    ...(k.suggestion ? [[`Vervang door ${k.suggestion}`, async () => { p.text = p.text.slice(0, k.start) + k.suggestion + p.text.slice(k.end); p.edited = true; hertekenAlinea(i); await bewaarTekst(); }],
      [`Overal vervangen door ${k.suggestion}`, async () => { const n = replaceAll(alineas(), k.text, k.suggestion); toonTekst(); await bewaarTekst(); meld(`${n} keer vervangen.`); }]] : []),
    ...(k.ok ? [] : [['Klopt', keur]]),
  ], k.suggestion ? `Bedoeld: ${k.suggestion}?` : `Klopt dit ${{ bedrag: 'bedrag', percentage: 'percentage', datum: 'datum' }[k.kind] || 'woord'}? Aanpassen kan door in de tekst te typen.`);
  if (k.kind === 'datum') $('p', pop).textContent = 'Klopt deze datum? Aanpassen kan door in de tekst te typen.';
}
function sprekerMenu(el, p) {
  const nu = speakerName(G, p.speaker), alle = [...new Set(alineas().map((a) => a.speaker).filter((s) => s != null && s !== p.speaker && s >= 0))].sort();
  pop.innerHTML = `<form><label class="veld" style="font-size:14px">Naam van deze spreker<input type="text" id="spreker" value="${esc(/^Spreker/.test(nu) ? '' : nu)}" placeholder="${esc(nu)}"></label><button class="knop hoofd" style="text-align:center">Opslaan bij hele gesprek</button></form>${alle.length ? '<p>Of alleen deze alinea is van:</p>' : ''}${alle.map((s) => `<button data-s="${s}">${esc(speakerName(G, s))}</button>`).join('')}`;
  $('form', pop).onsubmit = probeer(async (e) => {
    e.preventDefault(); const n = $('#spreker').value.trim(); sluitPop(); if (!n) return;
    if (p.speaker < 0) { p.speaker = Math.max(-1, ...alineas().map((a) => a.speaker ?? -1)) + 1; }
    const namen = [...(G.speakerNames || [])]; for (let s = 0; s <= p.speaker; s++) namen[s] ??= G.transcript.split && s < 2 ? speakerName(G, s) : null;
    namen[p.speaker] = n; G.speakerNames = namen; toonTekst(); await bewaarTekst();
  });
  pop.querySelectorAll('[data-s]').forEach((b) => { b.onclick = probeer(async () => { p.speaker = Number(b.dataset.s); sluitPop(); toonTekst(); await bewaarTekst(); }); });
  plaatsPop(el); $('#spreker').focus();
}
function knipMenu(el, i) {
  const p = alineas()[i], eind = G.durationMs / 1000;
  const knip = (van, tot, wat) => async () => {
    if (!(await bevestig('Definitief wegknippen?', `${wat} wordt verwijderd uit de opname en de tekst. Dit kun je niet terugdraaien.`, 'Wegknippen'))) return;
    speler.pause(); speler.removeAttribute('src'); speler.load();
    G = await api(`gesprek/${G.id}/knip`, { van, tot }); G.gecontroleerd = []; await bewaarTekst(); toonGesprek(); meld('Weggeknipt.');
  };
  menu(el, [
    ...(i > 0 ? [[`Alles vóór ${klok(p.start)} wegknippen`, knip(Math.max(alineas()[i - 1].end, p.start - 0.3), eind, `Alles vóór ${klok(p.start)}`)]] : []),
    ...(i < alineas().length - 1 ? [[`Alles na ${klok(p.end)} wegknippen`, knip(0, Math.min(alineas()[i + 1].start, p.end + 0.3), `Alles na ${klok(p.end)}`)]] : []),
  ], 'Bijvoorbeeld voor privépraat aan het begin of einde.');
}
function meerMenu(el) {
  const bezig = G.status === 'bezig';
  menu(el, [
    ...(G.status === 'klaar' && alineas().length > 1 ? [['Begin of einde wegknippen', async () => meld('Klik met rechts op een tijd links van de tekst om alles ervoor of erna weg te knippen.')]] : []),
    ['Opnieuw uitschrijven', opnieuw],
    ...(G.status === 'klaar' ? [['Tekst ergens anders opslaan', async () => bewaarAls('tekst')]] : []),
    ['Audio opslaan', async () => bewaarAls('audio')],
    [G.bewaren ? 'Weer automatisch verwijderen' : 'Niet automatisch verwijderen', async () => { G.bewaren = !G.bewaren; await api(`gesprek/${G.id}`, { bewaren: G.bewaren }); meld(G.bewaren ? 'Dit gesprek blijft staan.' : 'De bewaartermijn geldt weer voor dit gesprek.'); }],
    [bezig ? 'Stoppen en verwijderen' : 'Gesprek verwijderen', async () => {
      if (!(await bevestig('Gesprek verwijderen?', 'De opname en de tekst verdwijnen definitief uit de app. Het tekstbestand en je eigen geluidsbestand in de map blijven staan.', 'Verwijderen'))) return;
      speler.pause(); speler.removeAttribute('src'); speler.load();
      await api(`gesprek/${G.id}`, undefined, 'DELETE'); await ververs(); toonStart(); meld('Gesprek verwijderd.');
    }],
  ], !G.bewaren && inst.bewaardagen > 0 ? `Wordt verwijderd op ${new Date(G.toegevoegd + inst.bewaardagen * 864e5).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}.` : '');
}
async function opnieuw() {
  const r = await vraag(`<h2>Opnieuw uitschrijven</h2><p>De huidige tekst wordt vervangen, met alles wat je erin hebt verbeterd.</p>
    <div class="veld"><span>Taal</span>${keuze('taal2', TALEN, G.taal, 'Taal')}<input type="hidden" name="taal2" value="${G.taal}"></div>
    <div class="veld"><span>Hoeveel mensen praten er?</span>${keuze('aantal', AANTAL, G.aantal, 'Aantal sprekers')}<input type="hidden" name="aantal" value="${G.aantal}"></div>
    <div class="onder"><button class="knop" value="nee">Annuleren</button><button class="knop hoofd" value="ja">Opnieuw uitschrijven</button></div>`);
  if (!r) return;
  G = await api(`gesprek/${G.id}/opnieuw`, { taal: r.data.get('taal2'), aantal: Number(r.data.get('aantal')) });
  await ververs(); toonGesprek();
}

// ---------- kopiëren en opslaan ----------
async function kopieer() {
  await bewaarFocus();
  const { tekst } = await api(`gesprek/${G.id}/tekst`);
  if (!(await copyText(tekst))) throw new Error('Kopiëren lukte niet.');
  meld('Gekopieerd. Plak in Claude met Ctrl+V.');
}
async function bewaarAls(wat) {
  await bewaarFocus();
  const id = G.id, r = await api(`gesprek/${id}/bewaar/${wat}`, {});
  if (r instanceof Blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(r); a.download = wat === 'audio' ? 'gesprek.wav' : 'gesprek.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e4); return; }
  if (!r.pad) return;
  meld(`Opgeslagen: ${r.pad}`);
  if (wat === 'tekst' && G?.id === id) { G = await api(`gesprek/${id}`); toonMeta(); }
}

// ---------- instellingen ----------
async function toonInstellingen() {
  inst = await api('instellingen');
  const b = S.bewaken; let keus = null;
  const antwoord = vraag(`<h2>Instellingen</h2>
    <label>Microfoon<select name="microfoon" id="i-mic"><option value="">Standaardmicrofoon van Windows</option>${inst.microfoons.map((m) => `<option ${m === inst.microfoon ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
    <label>Gesprekken automatisch verwijderen<select name="bewaardagen" id="i-dagen">${[[7, 'Na 7 dagen'], [14, 'Na 14 dagen'], [30, 'Na 30 dagen'], [60, 'Na 60 dagen'], [90, 'Na 90 dagen'], [0, 'Nooit']].map(([d, t]) => `<option value="${d}" ${d === inst.bewaardagen ? 'selected' : ''}>${t}</option>`).join('')}</select><span class="uitleg">Gerekend vanaf het moment van opnemen of toevoegen.</span></label>
    <label>Woordenlijst<textarea name="woordenlijst" id="i-woorden" rows="7" spellcheck="false">${esc(woordenlijst())}</textarea><span class="uitleg">Eén naam of vakterm per regel. Vaak verkeerd verstaan? Schrijf dan bijvoorbeeld: Tresoar = het resort</span></label>
    <fieldset><legend>Map in de gaten houden</legend>
      <label class="vink"><input type="checkbox" id="i-bewaak" ${b.aan ? 'checked' : ''}><span>Nieuwe opnames in een map vanzelf uitschrijven</span></label>
      <div id="i-bewaakdeel">
        <div class="maprij"><button type="button" class="knop" id="i-kiesmap" ${S.mapkiezer ? '' : 'disabled'}>Kies een map</button><span id="i-map"></span></div>
        <label class="vink" id="i-okrij"><input type="checkbox" id="i-ok"><span>Iedereen in deze opnames weet dat er wordt opgenomen en vindt dat goed.</span></label>
        <span class="uitleg">Wat er al in de map staat, wordt overgeslagen. De tekst komt naast de opname. De app moet openstaan. Kies liever een aparte map dan Downloads.</span>
      </div></fieldset>
    <p class="uitleg">Alles staat op deze laptop, onversleuteld, in ${esc(inst.map)}. Laat BitLocker aanstaan. Tekstbestanden naast je opnames blijven staan, ook na het automatisch verwijderen. Versie ${esc(S.versie)}.</p>
    <div class="onder"><button class="knop" value="nee" formnovalidate>Annuleren</button><button class="knop hoofd" value="ja">Opslaan</button></div>`, true);
  const aan = $('#i-bewaak'), ok = $('#i-ok');
  const werkBij = () => {
    const map = keus?.map || b.map;
    $('#i-bewaakdeel').hidden = !aan.checked;
    $('#i-map').textContent = map || (S.mapkiezer ? 'Nog geen map gekozen' : 'Een map kiezen kan alleen in het venster van de app.');
    $('#i-okrij').hidden = !(ok.required = aan.checked && (!b.aan || map !== b.map));
    aan.setCustomValidity(aan.checked && !map ? 'Kies eerst een map.' : '');
  };
  aan.onchange = werkBij;
  $('#i-kiesmap').onclick = probeer(async (e) => {
    const knop = e.currentTarget; knop.disabled = true;
    try { const k = await api('bewaken/kies', {}); if (k.keuze) { keus = k; ok.checked = false; } } finally { knop.disabled = false; }
    if (aan.isConnected) werkBij();
  });
  werkBij();
  const r = await antwoord;
  if (!r) return;
  const d = r.data, w = d.get('woordenlijst').replace(/\r\n/g, '\n'), dagen = Number(d.get('bewaardagen'));
  inst = await api('instellingen', { microfoon: d.get('microfoon'), bewaardagen: dagen, woordenlijst: w === DEFAULT_VOCAB ? null : w, hotwords: hotwords(w) });
  if (aan.checked !== b.aan || keus) { S.bewaken = await api('bewaken', { aan: aan.checked, keuze: keus?.keuze, bevestigd: ok.checked }); toonBewaking(); }
  meld('Instellingen opgeslagen.');
}

// ---------- keuzeknoppen, slepen, speler ----------
document.addEventListener('click', probeer(async (e) => {
  const b = e.target.closest?.('[data-keuze]'); if (!b) return;
  b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
  const veld = $(`input[type=hidden][name="${b.dataset.keuze}"]`, dlg); if (veld && dlg.open) { veld.value = b.dataset.w; return; }
  inst[b.dataset.keuze] = b.dataset.w; await api('instellingen', { [b.dataset.keuze]: b.dataset.w });
}));
addEventListener('dragover', (e) => { e.preventDefault(); if (scherm === 'start' && !dlg.open) document.body.classList.add('sleep'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('sleep'); });
addEventListener('drop', probeer(async (e) => { e.preventDefault(); document.body.classList.remove('sleep'); if (scherm === 'start' && !dlg.open) await voegToe([...e.dataTransfer.files]); }));

function toonGolf() {
  const g = G.golf || [], deel = speler.currentTime / (G.durationMs / 1000 || 1);
  $('#balkgolf').innerHTML = g.map((v, i) => { const h = Math.max(6, Math.min(1, v) * 96); return `<rect x="${i * 10}" y="${50 - h / 2}" width="5" height="${h}" rx="2.5" fill="currentColor" opacity="${i / g.length <= deel ? 1 : 0.25}"></rect>`; }).join('');
}
function speelKnop() {
  const k = $('#speel'); if (!k) return;
  k.setAttribute('aria-label', speler.paused ? 'Afspelen' : 'Pauzeren');
  k.innerHTML = `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="${speler.paused ? 'M4 2 L16 9 L4 16 Z' : 'M3 2h4v14H3z M11 2h4v14h-4z'}" fill="currentColor"></path></svg>`;
}
let nuIndex = -1;
function volg() {
  if (scherm !== 'gesprek' || !G) return;
  const t = speler.currentTime; $('#nu').textContent = klok(t);
  const rects = $('#balkgolf').children, tot = Math.floor((t / (G.durationMs / 1000 || 1)) * rects.length);
  for (let i = 0; i < rects.length; i++) rects[i].setAttribute('opacity', i <= tot ? 1 : 0.25);
  const i = speler.currentTime ? alineas().findLastIndex((p) => p.start <= t + 0.05) : -1;
  $('.al.nu')?.classList.remove('nu');
  const el = i >= 0 && $(`.al[data-i="${i}"]`);
  if (el) { el.classList.add('nu'); if (i !== nuIndex && !speler.paused && !document.activeElement?.matches('.txt')) el.scrollIntoView({ block: 'nearest' }); }
  nuIndex = i;
}
speler.ontimeupdate = volg; speler.onplay = speler.onpause = speelKnop;

// ---------- bijhouden ----------
async function ververs() {
  S = await api('status');
  if (S.opname && scherm !== 'opname' && !dlg.open) toonOpname();
  else if (!S.opname && scherm === 'opname') toonStart();
  if (scherm === 'opname') werkOpnameBij();
  if (scherm === 'start') { toonLijst(); toonVoortgang(); toonBewaking(); }
  if (scherm === 'gesprek' && G && G.status !== 'klaar') {
    toonVoortgang();
    const oud = G.status, n = alineas().length, id = G.id, nieuw = await api(`gesprek/${id}`);
    if (G?.id !== id || scherm !== 'gesprek') return;
    G = nieuw;
    if (G.status !== oud) toonGesprek(); else if (alineas().length !== n) toonTekst();
  }
}
let uit = 0;
async function lus() {
  try { await ververs(); uit = 0; } catch (e) { if (++uit === 5) meld(e.message); }
  setTimeout(lus, S?.opname ? 200 : S?.bezig || S?.download ? 800 : 2000);
}
(async () => {
  try { [S, inst] = [await api('status'), await api('instellingen')]; } catch (e) { app.innerHTML = `<main><p class="fout">${esc(e.message)}</p></main>`; return; }
  // De server gebruikt deze woorden voor opnames uit de bewaakte map. Na een update kunnen ze anders zijn.
  const hw = hotwords(woordenlijst());
  if (String(hw) !== String(inst.hotwords)) api('instellingen', { hotwords: hw }).catch(console.error);
  if (S.opname) toonOpname(); else toonStart();
  lus();
})();
