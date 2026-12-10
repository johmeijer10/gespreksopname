import * as store from './store.js';
import { DEFAULT_VOCAB, prepareLexicon, findMarks, markHtml, replaceAll } from './review.js';
import { parseTime, encodeWav, trimTranscript } from './trim.js';
import { Recorder, pickMime } from './recorder.js';
import { Transcriber, MODELS, modelAvailable, detectGpu, pickModel, decodeAudio, appendParagraphs, buildParagraphs, cleanupLoops, speechRegions } from './transcriber.js';
import { fillGaps, turnsToRegions } from './diarize.js';
import { wer } from './testbench.js';
import {
  TYPES, typeOf, DEFAULT_PROMPTS, LEGACY_PROMPT, fmtTime, fmtDate, fmtDur, clockTime, fileBase, speakerName,
  transcriptText, summaryText, exportTxt, exportDocx, downloadBlob, copyText, audioExt, AI_SERVICES, flagText, participantList,
} from './export.js';

const $view = document.getElementById('view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const mb = (b) => `${Math.round(b / 1048576)} MB`;
const DAY = 864e5;
const pref = {
  get(k, d) { try { return localStorage.getItem('go_' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('go_' + k, v); } catch { /* niets */ } },
};
const promptFor = (type) => pref.get('prompt_' + type, DEFAULT_PROMPTS[type]);
// Fries model (experimenteel), geplaatst op Hugging Face. Leeg maken onder Instellingen = uitzetten.
const FY_MODEL = 'johmeijer10/whisper-small-fy-NL-onnx';
const retentionDays = () => Number(pref.get('retention', '0')) || 0;
const aiService = () => {
  const key = AI_SERVICES[pref.get('ai', 'claude')] ? pref.get('ai', 'claude') : 'claude';
  return { key, label: AI_SERVICES[key].label, url: key === 'eigen' ? pref.get('aiUrl', '') : AI_SERVICES[key].url };
};
const summaryFor = (m) => summaryText(m, promptFor(typeOf(m)), { vocab: vocabText() });
const vocabText = () => pref.get('vocab', DEFAULT_VOCAB);

let rec = null; // lopende opname {recorder, meeting, ui}
let job = null; // lopende transcriptie {id, meeting, state, text, pct, ui}
let queue = []; // id's die nog uitgeschreven moeten worden
let hasGpu = false;
let cleanup = null;
let detailUi = null; // scherm van het geopende gesprek, voor live voortgang
let listUi = null; // lijstscherm, voor live status
const tr = new Transcriber(); // één exemplaar: model blijft geladen voor de hele wachtrij

const isBusy = (id) => (job?.id === id && ['loading', 'running'].includes(job.state)) || queue.includes(id);

// ---------- routing ----------
async function route() {
  cleanup?.(); cleanup = null;
  const h = location.hash || '#/';
  if (rec && !h.startsWith('#/opnemen')) { location.hash = '#/opnemen'; return; }
  if (h.startsWith('#/opnemen')) return viewRecord();
  if (h.startsWith('#/test')) return viewTest();
  const m = h.match(/^#\/gesprek\/(.+)$/);
  if (m) return viewDetail(decodeURIComponent(m[1]));
  return viewList();
}
window.addEventListener('hashchange', route);

function toast(msg, ms = 3500) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), ms);
}

function newMeeting(title, mime, type) {
  const now = Date.now();
  return {
    id: crypto.randomUUID(), type, title: title || `${TYPES[type].label} gesprek ${clockTime(now)}`,
    createdAt: now, addedAt: now, status: 'opgenomen', durationMs: 0, mime, transcript: null,
    employee: pref.get('name', '') || undefined,
  };
}

// Deelnemers en woorden voor dit gesprek (vóór de opname, bij importeren en op de gesprekspagina).
const prepFields = (m = {}) => `
    <label class="field">Deelnemers <span class="muted small">(één per regel: naam – rol)</span>
      <textarea id="ppl" rows="3" placeholder="J. de Vries – klant&#10;A. de Vries-Bakker – partner&#10;${esc(pref.get('name', '') || 'Jouw naam')} – adviseur">${esc(m.participants || '')}</textarea></label>
    <label class="field">Woorden voor dit gesprek <span class="muted small">(optioneel: werkgever, straat, bank … één per regel)</span>
      <textarea id="vocab" rows="2" placeholder="Werkgever BV&#10;Tsjerkestrjitte">${esc(m.vocab || '')}</textarea></label>`;
const readPrepFields = (m) => {
  const ppl = $('#ppl')?.value.trim(), voc = $('#vocab')?.value.trim();
  if (ppl != null) { if (ppl) m.participants = ppl; else delete m.participants; }
  if (voc != null) { if (voc) m.vocab = voc; else delete m.vocab; }
};
// Verwacht aantal sprekers: uit de keuze bij het gesprek, anders het aantal deelnemers (2 t/m 6), anders zelf bepalen.
const speakerCount = (m) => {
  if (m.speakerCount) return m.speakerCount;
  const n = participantList(m).length;
  return n >= 2 && n <= 6 ? n : 0;
};
const participantNames = (m) => participantList(m).map((l) => l.split(/\s[–-]\s|,/)[0].trim()).filter(Boolean);
const lexiconFor = (m) => prepareLexicon(`${vocabText()}\n${m.vocab || ''}`, participantNames(m));

const typeChip = (m) => `<span class="chip t-${typeOf(m)}">${TYPES[typeOf(m)].label}</span>`;

function expiryText(m) {
  const days = retentionDays();
  if (!days || m.keep) return '';
  const left = Math.ceil(((m.addedAt || m.createdAt) + days * DAY - Date.now()) / DAY);
  return left <= 3 ? `Wordt over ${Math.max(left, 0)} dag${left === 1 ? '' : 'en'} verwijderd` : '';
}

// ---------- automatisch opruimen ----------
async function autoCleanup() {
  const days = retentionDays();
  if (!days) return;
  let n = 0;
  for (const m of await store.listMeetings()) {
    if (m.keep || m.status === 'recording' || isBusy(m.id) || rec?.meeting.id === m.id) continue;
    if (Date.now() - (m.addedAt || m.createdAt) > days * DAY) { await store.deleteMeeting(m.id); n++; }
  }
  if (n) toast(`${n} gesprek${n === 1 ? '' : 'ken'} automatisch verwijderd (bewaartermijn ${days} dagen).`, 6000);
}

// ---------- lijst ----------
async function viewList() {
  await autoCleanup();
  const filter = pref.get('filter', 'alle');
  // Bewaartermijn "Nooit" is een AVG-risico: altijd zichtbaar waarschuwen (niet weg te klikken).
  const showHint = !retentionDays();
  $view.innerHTML = `
    <section class="hero">
      <a class="btn big rec" href="#/opnemen">● Nieuw gesprek opnemen</a>
      <label class="btn ghost">Audiobestanden importeren<input id="imp" type="file" accept="audio/*,video/mp4,video/webm,.m4a,.mp3,.wav,.ogg,.flac,.aac" multiple hidden></label>
    </section>
    ${showHint ? `<div class="hint warnhint">⚠ <b>Er is geen bewaartermijn ingesteld</b>: gesprekken met klantgegevens blijven dan onbeperkt op dit apparaat staan. Stel onder <button class="link" id="hintSet">Instellingen</button> een termijn in (aanbevolen: 30 dagen).</div>` : ''}
    <div class="toolbar">
      <div class="chips" role="group" aria-label="Filter op soort">
        ${[['alle', 'Alle'], ...Object.entries(TYPES).map(([k, v]) => [k, v.label])].map(([k, l]) => `<button class="fchip ${filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}
      </div>
      <input id="search" type="search" placeholder="Zoeken op titel…" autocomplete="off">
    </div>
    <div id="queueBar"></div>
    <ul class="list" id="list"></ul>
    <p class="muted small" id="usage"></p>`;

  $('#imp').addEventListener('change', (e) => importFiles([...e.target.files]));
  $('#hintSet')?.addEventListener('click', openSettings);
  $view.querySelectorAll('.fchip').forEach((b) => b.addEventListener('click', () => {
    pref.set('filter', b.dataset.f);
    $view.querySelectorAll('.fchip').forEach((x) => x.classList.toggle('on', x === b));
    renderList();
  }));
  $('#search').addEventListener('input', renderList);

  let all = await store.listMeetings();
  async function renderList(reload) {
    if (reload === true) all = await store.listMeetings();
    const f = pref.get('filter', 'alle');
    const q = ($('#search')?.value || '').trim().toLowerCase();
    const list = all.filter((m) => (f === 'alle' || typeOf(m) === f) && (!q || (m.title || '').toLowerCase().includes(q)));
    const host = $('#list'); if (!host) return;
    host.innerHTML = list.length ? list.map((m) => `
      <li><a href="#/gesprek/${encodeURIComponent(m.id)}">
        <strong>${esc(m.title)}</strong>
        <span class="muted">${fmtDate(m.createdAt)} · ${m.durationMs ? fmtDur(m.durationMs) : 'duur onbekend'}</span>
        <span class="badges">${typeChip(m)}<span class="badge ${badgeClass(m)}">${badgeText(m)}</span>${expiryText(m) ? `<span class="badge warn">${expiryText(m)}</span>` : ''}${m.keep ? '<span class="badge">Bewaard</span>' : ''}</span>
      </a></li>`).join('') : `<p class="muted">${all.length ? 'Geen gesprekken gevonden met dit filter.' : 'Nog geen gesprekken. Start een opname of importeer audiobestanden.'}</p>`;

    const todo = all.filter((m) => !m.transcript?.done && m.status !== 'recording' && !isBusy(m.id));
    const running = job && ['loading', 'running'].includes(job.state);
    $('#queueBar').innerHTML = running || queue.length
      ? `<div class="hint">Bezig met uitschrijven${queue.length ? `, nog ${queue.length} in de wachtrij` : ''}. Laat de app open staan. <button class="link" id="qStop">Pauzeren</button></div>`
      : todo.length ? `<button class="btn" id="qAll">Alles uitschrijven (${todo.length})</button>` : '';
    $('#qAll')?.addEventListener('click', () => enqueue(todo.map((m) => m.id)));
    $('#qStop')?.addEventListener('click', pauseQueue);
  }
  await renderList();
  const use = await store.usage();
  $('#usage').textContent = `${use ? `Opslag op dit apparaat: ${mb(use.used)} in gebruik. ` : ''}Alles blijft op dit apparaat; er wordt niets verstuurd.`;

  let pending = 0;
  listUi = { refresh: () => { clearTimeout(pending); pending = setTimeout(() => renderList(true), 300); } };
  cleanup = () => { listUi = null; };
}

function badgeText(m) {
  if (job?.id === m.id && job.state === 'loading') return 'Model laden…';
  if (job?.id === m.id && job.state === 'running') return `Bezig… ${Math.round(job.pct)}%`;
  if (queue.includes(m.id)) return 'In wachtrij';
  if (m.status === 'onderbroken' && !m.transcript?.done) return 'Opname onderbroken';
  if (m.transcript?.done) return 'Uitgeschreven';
  if (m.lastError) return 'Mislukt';
  if (m.transcript?.paragraphs?.length) return 'Deels uitgeschreven';
  return 'Nog niet uitgeschreven';
}
const badgeClass = (m) => (isBusy(m.id) ? 'busy' : m.transcript?.done ? 'ok' : m.lastError || m.status === 'onderbroken' ? 'warn' : '');

// ---------- importeren (één of meerdere bestanden) ----------
const UNSUPPORTED = /\.(wma|amr)$/i;
async function importFiles(files) {
  if (!files.length) return;
  const bad = files.filter((f) => UNSUPPORTED.test(f.name));
  files = files.filter((f) => !UNSUPPORTED.test(f.name));
  if (bad.length) toast(`${bad.map((f) => f.name).join(', ')}: dit formaat kan de browser niet lezen. Zet het eerst om naar mp3 of wav.`, 8000);
  if (!files.length) return;

  const dlg = $('#importDlg');
  const lastType = pref.get('type', 'algemeen');
  $('#impCount').textContent = files.length === 1 ? `1 bestand: ${files[0].name}` : `${files.length} bestanden`;
  $('#impTypes').innerHTML = Object.entries(TYPES).map(([k, v]) => `<label class="seg"><input type="radio" name="impType" value="${k}" ${k === lastType ? 'checked' : ''}><span>${v.label}</span></label>`).join('');
  $('#impNow').checked = pref.get('impNow', '1') === '1';
  $('#impPplWrap').hidden = files.length !== 1; $('#impPpl').value = '';
  $('#impConsent').checked = false;
  dlg.returnValue = '';
  dlg.showModal();
  const ok = await new Promise((res) => { dlg.addEventListener('close', () => res(dlg.returnValue === 'ok'), { once: true }); });
  if (!ok) return;

  const type = $('input[name=impType]:checked').value;
  const now = $('#impNow').checked;
  pref.set('type', type); pref.set('impNow', now ? '1' : '0');
  const ids = [];
  for (const f of files) {
    const m = newMeeting(f.name.replace(/\.[^.]+$/, ''), f.type || 'audio/mpeg', type);
    if (f.lastModified) m.createdAt = f.lastModified; // datum van het gesprek, niet van importeren
    m.imported = true;
    m.consentAt = Date.now(); m.consentNote = 'bevestigd bij importeren';
    if (files.length === 1 && $('#impPpl').value.trim()) m.participants = $('#impPpl').value.trim();
    await store.putMeeting(m); await store.addChunk(m.id, f);
    ids.push(m.id);
  }
  store.requestPersistence();
  toast(`${ids.length} gesprek${ids.length === 1 ? '' : 'ken'} toegevoegd${now ? ' en in de wachtrij gezet' : ''}.`);
  if (now) enqueue(ids);
  if (ids.length === 1 && !now) location.hash = `#/gesprek/${encodeURIComponent(ids[0])}`;
  else route();
}

// ---------- opnemen ----------
function viewRecord() {
  if (rec) return renderRecording();
  const supported = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  let type = pref.get('type', 'algemeen');
  $view.innerHTML = `
    <h2>Nieuw gesprek</h2>
    ${supported ? '' : '<p class="error">Deze browser kan niet opnemen. Gebruik Chrome, Edge of Safari (iOS 14.5+).</p>'}
    <div class="segs" role="radiogroup" aria-label="Soort gesprek">
      ${Object.entries(TYPES).map(([k, v]) => `<label class="seg"><input type="radio" name="type" value="${k}" ${k === type ? 'checked' : ''}><span>${v.label}</span></label>`).join('')}
    </div>
    <p id="typeHint" class="hint small"></p>
    <label class="field">Titel (optioneel)
      <input id="title" type="text" placeholder="bijv. TEM Expertise Dekra en herstelafspraak" autocomplete="off"></label>
    ${prepFields()}
    <label class="check"><input id="consent" type="checkbox"> De gesprekspartner weet van de opname en heeft toestemming gegeven.</label>
    <p class="muted small">Tip: vraag na het starten nog één keer hardop om toestemming ("Vindt u het goed dat ik dit gesprek opneem?"). Dan staat die ook in de opname.</p>
    <button id="start" class="btn big rec" disabled>● Opname starten</button>
    <p class="muted small">Leg de telefoon of laptop met de microfoon naar de tafel gericht, midden tussen de sprekers. Laat het scherm aan staan tijdens de opname.</p>`;
  const setHint = () => { $('#typeHint').textContent = `💡 ${TYPES[type].hint}`; };
  setHint();
  $view.querySelectorAll('input[name=type]').forEach((r) => r.addEventListener('change', () => { type = r.value; pref.set('type', type); setHint(); }));
  const consent = $('#consent'), start = $('#start');
  consent.addEventListener('change', () => { start.disabled = !consent.checked || !supported; });
  start.addEventListener('click', async () => {
    start.disabled = true;
    const m = newMeeting($('#title').value.trim(), pickMime(), type);
    m.status = 'recording'; m.consentAt = Date.now();
    readPrepFields(m);
    const recorder = new Recorder({
      onTick: (ms) => rec?.ui?.tick(ms),
      onLevel: (v) => rec?.ui?.level(v),
      onError: (e) => { toast(e.message || String(e), 8000); },
    });
    try {
      m.mime = await recorder.start(m);
      await store.putMeeting(m);
      store.requestPersistence();
      rec = { recorder, meeting: m };
      renderRecording();
    } catch (e) {
      start.disabled = false;
      toast(e.name === 'NotAllowedError' ? 'Geen toegang tot de microfoon. Sta de microfoon toe in je browser.' : `Opname starten mislukt: ${e.message}`, 7000);
    }
  });
}

function renderRecording() {
  const { recorder, meeting } = rec;
  $view.innerHTML = `
    <h2>${esc(meeting.title)}</h2>
    <p>${typeChip(meeting)}</p>
    <div class="recbox"><div class="dot ${recorder.state === 'paused' ? 'paused' : ''}"></div>
      <div id="timer" class="timer">${fmtTime(recorder.elapsedMs / 1000)}</div>
      <div class="meter"><i id="lvl"></i></div>
      <p class="muted">${recorder.state === 'paused' ? 'Gepauzeerd' : 'Neemt op…'}</p>
      <p class="hint small">💡 ${esc(TYPES[typeOf(meeting)].hint)}</p></div>
    <div class="row">
      <button id="pause" class="btn">${recorder.state === 'paused' ? 'Hervatten' : 'Pauze'}</button>
      <button id="stop" class="btn big">■ Stoppen en bewaren</button>
    </div>
    <p class="muted small">Elke 5 seconden wordt de opname veilig op dit apparaat bewaard.</p>`;
  rec.ui = {
    tick: (ms) => { const t = $('#timer'); if (t) t.textContent = fmtTime(ms / 1000); },
    level: (v) => { const l = $('#lvl'); if (l) l.style.width = `${Math.round(v * 100)}%`; },
  };
  $('#pause').addEventListener('click', () => {
    if (recorder.state === 'recording') recorder.pause(); else recorder.resume();
    renderRecording();
  });
  $('#stop').addEventListener('click', async () => {
    $('#stop').disabled = true;
    const ms = await recorder.stop();
    meeting.durationMs = ms; meeting.status = 'opgenomen';
    await store.putMeeting(meeting);
    rec = null;
    location.hash = `#/gesprek/${encodeURIComponent(meeting.id)}`;
  });
  cleanup = () => { if (rec) rec.ui = null; };
}

window.addEventListener('beforeunload', (e) => { if (rec || job?.state === 'running' || job?.state === 'loading' || queue.length) { e.preventDefault(); e.returnValue = ''; } });

// ---------- detail ----------
const toLocalInput = (t) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };

async function viewDetail(id) {
  const m = job?.id === id ? job.meeting : await store.getMeeting(id);
  if (!m) { $view.innerHTML = '<p>Gesprek niet gevonden.</p><a class="btn" href="#/">Terug</a>'; return; }
  const audio = await store.getAudio(id, m.mime);
  const url = URL.createObjectURL(audio);
  const save = () => store.putMeeting(m);

  $view.innerHTML = `
    <a href="#/" class="back">← Alle gesprekken</a>
    <input id="title" class="titleinput" value="${esc(m.title)}" aria-label="Titel">
    <div class="metarow">
      <label>Soort <select id="type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${typeOf(m) === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
      <label>Datum gesprek <input id="date" type="datetime-local" value="${toLocalInput(m.createdAt)}"></label>
      <label class="check inline"><input id="keep" type="checkbox" ${m.keep ? 'checked' : ''}> Niet automatisch verwijderen</label>
    </div>
    <p class="muted small" id="meta"></p>
    <details class="prep" ${m.participants ? '' : 'open'}><summary>Deelnemers en woorden voor dit gesprek</summary>${prepFields(m)}</details>
    <audio id="player" controls preload="metadata" src="${url}"></audio>
    <details class="panel trim" id="trimBox"></details>
    <section class="panel" id="tpanel"></section>
    <section class="panel review" id="review" hidden></section>
    <section id="transcript"></section>
    <section class="actions" id="actions"></section>`;

  const renderMeta = () => { $('#meta').innerHTML = `${m.durationMs ? fmtDur(m.durationMs) : 'duur onbekend'}${m.employee ? ` · ${esc(m.employee)}` : ''}${expiryText(m) ? ` · <b>${expiryText(m)}</b>` : ''}${m.status === 'onderbroken' ? ' · <b>opname onderbroken, audio tot dat moment is bewaard</b>' : ''}`; };
  renderMeta();
  fixSeekable($('#player'));
  $('#title').addEventListener('change', (e) => { m.title = e.target.value.trim() || m.title; save(); });
  $('#type').addEventListener('change', (e) => { m.type = e.target.value; save(); renderActions(m, audio); });
  $('#date').addEventListener('change', (e) => { const t = new Date(e.target.value).getTime(); if (t) { m.createdAt = t; save(); } });
  $('#keep').addEventListener('change', (e) => { m.keep = e.target.checked; save(); });
  $view.querySelector('.prep').addEventListener('change', () => { readPrepFields(m); save(); renderTranscript(); });

  const renderTranscript = () => {
    const lex = lexiconFor(m);
    $('#transcript').innerHTML = (m.transcript?.paragraphs || []).map((p, i) => paraHtml(m, p, i, lex)).join('');
    if (!job || job.id !== m.id) renderReview(m, lex, renderTranscript);
  };
  renderTranscript();
  $('#transcript').addEventListener('click', (e) => {
    const b = e.target.closest('.ts, .flag'); if (!b) return;
    const p = $('#player'); p.currentTime = Number(b.dataset.t); p.play().catch(() => {});
  });
  let t;
  $('#transcript').addEventListener('input', (e) => {
    const el = e.target.closest('.txt'); if (!el) return;
    const p = m.transcript.paragraphs[Number(el.dataset.i)];
    p.text = el.innerText.trim(); p.edited = true;
    clearTimeout(t); t = setTimeout(save, 600);
  });

  renderPanel(m);
  renderActions(m, audio);
  renderTrim(m);
  $('#tpanel').addEventListener('click', (e) => {
    const b = e.target.closest('.ts'); if (!b) return;
    const p = $('#player'); p.currentTime = Number(b.dataset.t); p.play().catch(() => {});
  });
  // Spreker van één alinea aanpassen: klik op het label.
  $('#transcript').addEventListener('click', (e) => {
    const lab = e.target.closest('button.spk'); if (!lab || !m.transcript?.diarized) return;
    const i = Number(lab.dataset.i), paras = m.transcript.paragraphs;
    const n = Math.max(0, ...paras.map((p) => (p.speaker ?? -1) + 1));
    const sel = document.createElement('select');
    sel.className = 'spkpick';
    sel.innerHTML = [...Array.from({ length: n }, (_, s) => [s, speakerName(m, s)]), [-1, 'Spreker ?']]
      .map(([s, name]) => `<option value="${s}" ${paras[i].speaker === s ? 'selected' : ''}>${esc(name)}</option>`).join('');
    lab.replaceWith(sel); sel.focus();
    const done = async () => { paras[i].speaker = Number(sel.value); await save(); renderTranscript(); };
    sel.addEventListener('change', done); sel.addEventListener('blur', () => renderTranscript());
  });

  const ui = {
    status: () => renderPanel(m),
    append: (from) => {
      const host = $('#transcript'); if (!host) return;
      host.querySelectorAll('.para').forEach((el, i) => { if (i >= from) el.remove(); });
      const lex = lexiconFor(m);
    host.insertAdjacentHTML('beforeend', m.transcript.paragraphs.slice(from).map((p, k) => paraHtml(m, p, from + k, lex)).join(''));
    },
    rebuild: renderTranscript,
    done: () => { renderPanel(m); renderActions(m, audio); renderTranscript(); renderMeta(); },
  };
  detailUi = { id, ui, m };
  if (job?.id === id) job.ui = ui;
  cleanup = () => { URL.revokeObjectURL(url); detailUi = null; if (job) job.ui = null; };
}

const paraHtml = (m, p, i, lex) => `<div class="para"><button class="ts" data-t="${Math.floor(p.start)}">${fmtTime(p.start)}</button><div>${p.speaker != null ? (m.transcript?.diarized ? `<button class="spk spk${p.speaker}" data-i="${i}" type="button" title="Andere spreker kiezen">${esc(speakerName(m, p.speaker))}</button>` : `<span class="spk spk${p.speaker}">${esc(speakerName(m, p.speaker))}</span>`) : ''}<div class="txt" contenteditable="true" spellcheck="false" data-i="${i}">${lex ? markHtml(p.text, findMarks(p.text, lex), esc) : esc(p.text)}</div>${p.flag ? `<button class="flag" data-t="${Math.floor(p.start)}" title="Afspelen vanaf dit punt">${esc(flagText(p))}</button>` : ''}</div></div>`;

// Begin en einde wegknippen: het deel erbuiten wordt definitief verwijderd uit audio en tekst.
function renderTrim(m) {
  const host = $('#trimBox'); if (!host) return;
  const total = (m.durationMs || 0) / 1000;
  host.innerHTML = `<summary>Begin en einde wegknippen <span class="muted small">(bijv. privépraat vóór of na het gesprek)</span></summary>
    <p class="muted small">Zet de speler op het moment waarop het echte gesprek begint en klik op <b>Begin hier</b>. Doe hetzelfde voor het einde. Je kunt ook een tijd intypen, zoals 4:30. Wat erbuiten valt, wordt <b>definitief verwijderd</b> uit de opname en uit de tekst.${m.trimmed ? ` Eerder ingekort op ${esc(fmtDate(m.trimmed.at))}.` : ''}</p>
    <div class="trimrow">
      <label>Begin <input id="tFrom" type="text" inputmode="numeric" value="${fmtTime(0)}"></label>
      <button class="btn ghost small" id="tFromNow" type="button">Begin hier</button>
      <button class="btn ghost small" id="tPlayFrom" type="button">▶ Beluister begin</button>
    </div>
    <div class="trimrow">
      <label>Einde <input id="tTo" type="text" inputmode="numeric" value="${fmtTime(total)}"></label>
      <button class="btn ghost small" id="tToNow" type="button">Einde hier</button>
      <button class="btn ghost small" id="tPlayTo" type="button">▶ Beluister einde</button>
    </div>
    <button id="tCut" class="btn danger" type="button">Knippen…</button>
    <p id="tInfo" class="muted small"></p>`;
  const pl = $('#player');
  const at = () => Math.floor(pl.currentTime || 0);
  $('#tFromNow').onclick = () => { $('#tFrom').value = fmtTime(at()); };
  $('#tToNow').onclick = () => { $('#tTo').value = fmtTime(at()); };
  let stopAt = null;
  pl.addEventListener('timeupdate', () => { if (stopAt != null && pl.currentTime >= stopAt) { pl.pause(); stopAt = null; } });
  $('#tPlayFrom').onclick = () => { const t = parseTime($('#tFrom').value); if (t >= 0) { stopAt = null; pl.currentTime = t; pl.play().catch(() => {}); } };
  $('#tPlayTo').onclick = () => { const t = parseTime($('#tTo').value); if (t > 0) { stopAt = t; pl.currentTime = Math.max(0, t - 8); pl.play().catch(() => {}); } };
  $('#tCut').onclick = async () => {
    const from = parseTime($('#tFrom').value), to = parseTime($('#tTo').value);
    if (!(from >= 0) || !(to > from + 5)) { toast('Vul een geldig begin en einde in (einde minstens 5 seconden na het begin).'); return; }
    if (isBusy(m.id)) { toast('Dit gesprek wordt nog uitgeschreven. Pauzeer eerst.'); return; }
    if (!confirm(`Alles vóór ${fmtTime(from)} en na ${fmtTime(to)} definitief verwijderen uit de opname en de tekst?\n\nDit kan niet ongedaan worden gemaakt. De opname wordt opnieuw opgeslagen als WAV (± 115 MB per uur).`)) return;
    $('#tCut').disabled = true; $('#tInfo').textContent = 'Bezig met knippen…';
    try {
      const dec = await decodeAudio(await store.getAudio(m.id, m.mime));
      const SR = 16000, len = dec.mono.length / SR, f = Math.max(0, from), t = Math.min(len, to);
      if (t - f < 5) throw new Error('het fragment is korter dan 5 seconden');
      const chans = dec.dual ? dec.channels : [dec.mono];
      await store.replaceAudio(m.id, encodeWav(chans.map((c) => c.subarray(Math.floor(f * SR), Math.floor(t * SR))), SR));
      m.mime = 'audio/wav'; m.durationMs = Math.round((t - f) * 1000);
      m.trimmed = { at: Date.now(), removedStartSec: Math.round(f), removedEndSec: Math.round(len - t) };
      if (m.transcript) m.transcript = trimTranscript(m.transcript, f, t);
      await store.putMeeting(m);
      toast(`Geknipt: ${fmtTime(f)} aan het begin en ${fmtTime(len - t)} aan het einde verwijderd.`, 6000);
      viewDetail(m.id);
    } catch (e) {
      console.error(e); $('#tCut').disabled = false; $('#tInfo').textContent = `Knippen mislukt: ${e.message}`;
    }
  };
}

// Paneel "Te controleren": waarschuwingen, mogelijke naamfouten en alle bedragen/percentages/data met tijdstip.
const KIND_GROUPS = [
  ['warn', 'Waarschuwingen (inhoud kan ontbreken)'],
  ['naam', 'Namen en begrippen: mogelijk verkeerd verstaan'],
  ['bedrag', 'Bedragen'], ['percentage', 'Percentages'], ['datum', 'Data en jaartallen'], ['getal', 'Overige getallen'],
];
function renderReview(m, lex, rerender) {
  const host = $('#review'); if (!host) return;
  const paras = m.transcript?.paragraphs || [];
  if (!paras.length) { host.hidden = true; return; }
  const items = Object.fromEntries(KIND_GROUPS.map(([k]) => [k, []]));
  paras.forEach((p, i) => {
    if (p.flag) items.warn.push({ i, t: p.start, html: esc(flagText(p)) });
    for (const mk of findMarks(p.text, lex)) {
      const ctx = `${esc(p.text.slice(Math.max(0, mk.start - 40), mk.start))}<b>${esc(mk.text)}</b>${esc(p.text.slice(mk.end, mk.end + 40))}`;
      if (mk.suggestion) items.naam.push({ i, t: p.start, html: `"${esc(mk.text)}" → bedoeld: <b>${esc(mk.suggestion)}</b>?`, mk });
      else items[mk.kind].push({ i, t: p.start, html: `…${ctx}…` });
    }
  });
  const total = Object.values(items).reduce((a, b) => a + b.length, 0);
  host.hidden = false;
  host.innerHTML = `<h3>Te controleren (${total})</h3>
    <p class="muted small">Luister deze plekken terug: klik op het tijdstip. Bedragen, percentages en data zijn in de tekst geel gemarkeerd, mogelijke naamfouten oranje.</p>
    ${KIND_GROUPS.filter(([k]) => items[k].length).map(([k, label]) => `
      <details ${k === 'warn' || k === 'naam' ? 'open' : ''}><summary>${label} (${items[k].length})</summary><ul class="rlist">
      ${items[k].map((it, n) => `<li><button class="ts" data-t="${Math.floor(it.t)}">${fmtTime(it.t)}</button> <span>${it.html}</span>${it.mk ? ` <button class="link small fix" data-k="${n}">Vervang</button> <button class="link small fixall" data-k="${n}">Vervang overal</button>` : ''}</li>`).join('')}
      </ul></details>`).join('')}`;
  host.onclick = async (e) => {
    const ts = e.target.closest('.ts');
    if (ts) { const pl = $('#player'); pl.currentTime = Number(ts.dataset.t); pl.play().catch(() => {}); return; }
    const b = e.target.closest('.fix, .fixall'); if (!b) return;
    const it = items.naam[Number(b.dataset.k)], { mk } = it;
    if (b.classList.contains('fix')) {
      const p = paras[it.i];
      if (p.text.slice(mk.start, mk.end) === mk.text) { p.text = p.text.slice(0, mk.start) + mk.suggestion + p.text.slice(mk.end); p.edited = true; }
    } else {
      const n = replaceAll(paras, mk.text, mk.suggestion);
      if (confirm(`${n}× vervangen. Onthouden voor volgende gesprekken? Dan komt "${mk.suggestion} = ${mk.text}" in de woordenlijst onder Instellingen.`)) {
        pref.set('vocab', `${vocabText().replace(/\s*$/, '')}\n${mk.suggestion} = ${mk.text}\n`);
      }
    }
    await store.putMeeting(m);
    rerender();
  };
}

// De inhoud van MediaRecorder-webm heeft geen duur; dit trucje maakt springen naar tijdstempels mogelijk.
function fixSeekable(a) {
  a.addEventListener('loadedmetadata', () => {
    if (a.duration === Infinity) {
      a.currentTime = 1e101;
      a.addEventListener('timeupdate', function f() { a.removeEventListener('timeupdate', f); a.currentTime = 0; });
    }
  });
}

function renderPanel(m) {
  const host = $('#tpanel'); if (!host) return;
  const busy = job?.id === m.id && ['loading', 'running'].includes(job.state);
  const trs = m.transcript;
  if (busy) {
    host.innerHTML = `<h3>Uitschrijven</h3><p>${esc(job.text)}</p><div class="bar"><i style="width:${job.pct}%"></i></div>
      <button id="pausejob" class="btn">Pauzeren</button>
      <p class="muted small">Laat de app open en het apparaat aan staan tot het klaar is${queue.length ? `; daarna volgen nog ${queue.length} gesprek(ken) uit de wachtrij` : ''}.</p>`;
    $('#pausejob').addEventListener('click', pauseQueue);
    return;
  }
  if (queue.includes(m.id)) {
    host.innerHTML = `<h3>In de wachtrij</h3><p class="muted">Dit gesprek wordt uitgeschreven zodra de gesprekken ervoor klaar zijn.</p>`;
    return;
  }
  if (trs?.done) {
    host.innerHTML = `<h3>Uitgeschreven</h3><p class="muted small">Model: ${esc(trs.modelLabel || '')}${trs.split ? ' · sprekers gescheiden via stereokanalen' : trs.diarized ? ' · sprekers herkend op stem' : m.channelInfo === 'mono' ? ' · sprekers niet herkend' : ''}. Klik op een tijdstempel om naar die plek te springen; klik in de tekst om te corrigeren.</p>
      ${trs.loops ? `<p class="warnline">⚠ ${trs.loops} stuk${trs.loops === 1 ? '' : 'ken'} waar de spraakherkenning bleef hangen of niets verstond. Ze staan geel gemarkeerd; klik erop om die audio te beluisteren.</p>` : ''}
      ${trs.diarized ? speakerNamer(m) : ''}
      <div class="row">${trs.split ? '<button id="swap" class="btn ghost small">Wissel sprekers</button>' : ''}<button id="again" class="btn ghost small">Opnieuw uitschrijven…</button></div>`;
    host.querySelectorAll('.spkname').forEach((sel) => sel.addEventListener('change', async () => {
      let v = sel.value;
      if (v === '__other') { v = (prompt('Naam van deze spreker:') || '').trim(); if (!v) { sel.value = ''; return; } }
      const names = [...(m.speakerNames || [])];
      names[Number(sel.dataset.s)] = v || undefined;
      m.speakerNames = names;
      await store.putMeeting(m); detailUi?.ui.rebuild(); renderPanel(m);
    }));
    $('#swap')?.addEventListener('click', async () => {
      m.speakerNames = [...(m.speakerNames || ['Medewerker', 'Gesprekspartner'])].reverse();
      await store.putMeeting(m); detailUi?.ui.rebuild();
    });
    $('#again').addEventListener('click', async () => {
      if (!confirm('Opnieuw uitschrijven? Je correcties in de tekst gaan verloren.')) return;
      m.transcript = null; await store.putMeeting(m); viewDetail(m.id);
    });
    return;
  }
  const partial = trs?.paragraphs?.length || trs?.segments?.length;
  const err = m.lastError ? `<p class="error">${esc(m.lastError)}</p>` : '';
  host.innerHTML = `<h3>${partial ? 'Uitschrijven hervatten' : 'Uitschrijven'}</h3>${err}
    <label class="field">Model
      <select id="model"><option value="auto">Automatisch (${hasGpu ? 'nauwkeurigste' : 'standaard'})</option>
      ${Object.keys(MODELS).filter((k) => modelAvailable(k, hasGpu)).map((k) => [k, MODELS[k]]).map(([k, v]) => `<option value="${k}" ${(m.modelChoice || pref.get('model', 'auto')) === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
    ${partial ? '' : `<label class="check"><input id="diarize" type="checkbox" ${pref.get('diarize', '1') === '1' ? 'checked' : ''}> Sprekers herkennen op stem (tafelgesprek met één microfoon; kost op de laptop een paar minuten extra)</label>
      <label class="field inline">Aantal sprekers
        <select id="spkCount"><option value="0">Automatisch${speakerCount({ ...m, speakerCount: 0 }) ? ` (${speakerCount({ ...m, speakerCount: 0 })}, volgens deelnemers)` : ''}</option>${[2, 3, 4, 5].map((n) => `<option value="${n}" ${m.speakerCount === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="check"><input id="split" type="checkbox" ${pref.get('split', '1') === '1' ? 'checked' : ''}> Sprekers scheiden via de kanalen als de opname stereo is (elke spreker op een eigen kanaal, zoals bij veel telefooncentrales)</label>`}
    ${m.channelInfo === 'mono' && !partial ? '<p class="muted small">Eerder vastgesteld: deze opname is mono, dus sprekers scheiden kan hier niet.</p>' : ''}
    ${partial || m.trimmed ? '' : '<p class="hint small">💡 Tip: knip eerst privépraat aan het begin en einde weg (hierboven). Dat scheelt rekentijd en die tekst komt dan nooit in het transcript.</p>'}
    <button id="go" class="btn big">${partial ? 'Hervatten' : 'Uitschrijven starten'}</button>
    <p class="muted small">De eerste keer wordt het spraakmodel gedownload (daarna offline). ${MODELS.fries.id ? 'Nederlands gesprek: kies Automatisch. Veel Fries: kies het Friese model (geldt alleen voor dit gesprek).' : 'De standaardmodellen kennen geen Fries en schrijven het als Nederlands uit.'} ${hasGpu ? '' : 'Deze browser heeft geen WebGPU: uitschrijven gaat dan trager; gebruik bij voorkeur Chrome of Edge op de laptop.'}</p>`;
  $('#go').addEventListener('click', async () => {
    // Keuze geldt voor dit gesprek. Het Friese model wordt niet de standaard voor volgende (vaak Nederlandse) gesprekken.
    m.modelChoice = $('#model').value;
    if (m.modelChoice !== 'fries') pref.set('model', m.modelChoice);
    if ($('#split')) pref.set('split', $('#split').checked ? '1' : '0');
    if ($('#diarize')) pref.set('diarize', $('#diarize').checked ? '1' : '0');
    if ($('#spkCount')) { const n = Number($('#spkCount').value); if (n) m.speakerCount = n; else delete m.speakerCount; }
    await store.putMeeting(m);
    enqueue([m.id]);
  });
}

// Sprekers koppelen aan namen. Niet gekoppeld = "Spreker 1" enz.; de app vult nooit zelf een naam in.
function speakerNamer(m) {
  const paras = m.transcript?.paragraphs || [];
  const n = Math.max(0, ...paras.map((p) => (p.speaker ?? -1) + 1));
  if (!n) return '';
  const names = participantNames(m);
  const time = (s) => paras.filter((p) => p.speaker === s).reduce((t, p) => t + (p.end - p.start), 0);
  return `<div class="namer"><p class="muted small">Luister naar een stuk van elke spreker (klik op een tijdstip) en kies wie het is. "Spreker ?" betekent dat de app niet zeker weet wie het was; klik op het label bij de tekst om dat zelf aan te passen.</p>
    ${Array.from({ length: n }, (_, s) => {
      const cur = m.speakerNames?.[s] || '';
      const first = paras.find((p) => p.speaker === s);
      return `<label class="namerow"><span class="spk spk${s}">Spreker ${s + 1}</span> ${first ? `<button class="ts" data-t="${Math.floor(first.start)}" type="button">${fmtTime(first.start)}</button>` : ''} <span class="muted small">${Math.round(time(s) / 60)} min</span>
        <select class="spkname" data-s="${s}"><option value="">— nog niet gekoppeld —</option>${[...new Set([...names, ...(cur ? [cur] : [])])].map((x) => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('')}<option value="__other">Andere naam…</option></select></label>`;
    }).join('')}</div>`;
}

function renderActions(m, audio) {
  const host = $('#actions'); if (!host) return;
  const has = m.transcript?.paragraphs?.length > 0;
  const label = TYPES[typeOf(m)].label.toLowerCase();
  host.innerHTML = `
    ${has ? `<h3>Gebruik de tekst</h3>
      <button id="cSum" class="btn big">Maak samenvatting in ${esc(aiService().label)}</button>
      <div id="sumHelp" class="hint" hidden></div>
      <p class="muted small">Kopieert de opdracht voor soort "${TYPES[typeOf(m)].label}" met het transcript (inclusief tijdstippen) en opent ${esc(aiService().label)} in een nieuw tabblad. De AI stelt je eerst vragen over onduidelijkheden en maakt daarna het verslag. Andere dienst kiezen: <i>Instellingen</i>.</p>
      <div class="row">
        <button id="cTxt" class="btn">Kopieer transcript</button>
        <button id="docx" class="btn">Word (.docx)</button>
        <button id="txt" class="btn">Tekst (.txt)</button>
      </div>` : ''}
    <div class="row">
      <button id="aud" class="btn">Audio opslaan</button>
      ${navigator.canShare ? '<button id="share" class="btn">Delen…</button>' : ''}
      <button id="del" class="btn danger">Verwijderen</button>
    </div>`;
  const base = () => fileBase(m); // titel/datum kunnen intussen gewijzigd zijn
  // Na een export: herinneren dat de klantgegevens daarna niet in de app (en in Downloads) horen te blijven staan.
  const afterExport = () => {
    let box = $('#afterExport');
    if (!box) { host.insertAdjacentHTML('beforeend', '<div id="afterExport" class="hint"></div>'); box = $('#afterExport'); }
    box.innerHTML = `<b>Opgeslagen in het klantdossier?</b> Verwijder het gesprek dan uit de app, en ruim ook de map <i>Downloads</i> op (het bestand staat daar nog).
      <div class="row"><button id="delNow" class="btn danger small">Gesprek nu uit de app verwijderen</button><button id="keepNow" class="btn ghost small">Nog niet</button></div>`;
    $('#delNow').onclick = () => $('#del').click();
    $('#keepNow').onclick = () => box.remove();
  };
  if (has) {
    $('#cSum').addEventListener('click', async () => {
      const ai = aiService();
      const ok = await copyText(summaryFor(m));
      const help = $('#sumHelp');
      if (!ok) { help.hidden = false; help.innerHTML = '<b>Kopiëren is mislukt.</b> Probeer het opnieuw, of gebruik "Kopieer transcript".'; return; }
      if (ai.url) { try { window.open(ai.url, '_blank', 'noopener'); } catch { /* geblokkeerd: link hieronder */ } }
      help.hidden = false;
      help.innerHTML = ai.url
        ? `<b>De opdracht staat op het klembord.</b> Ga naar het nieuwe tabblad van ${esc(ai.label)} (niet geopend? <a href="${esc(ai.url)}" target="_blank" rel="noopener">Open ${esc(ai.label)}</a>). Klik in het invoerveld, plak met <kbd>Ctrl</kbd>+<kbd>V</kbd> (Mac: <kbd>⌘</kbd>+<kbd>V</kbd>) en druk op Enter. Beantwoord daarna de vragen van de AI.`
        : '<b>De opdracht staat op het klembord.</b> Stel onder <i>Instellingen</i> het adres van je AI-dienst in, dan opent die voortaan vanzelf. Plak nu met Ctrl+V in je AI-dienst.';
    });
    $('#cTxt').addEventListener('click', async () => toast((await copyText(transcriptText(m))) ? 'Transcript gekopieerd' : 'Kopiëren mislukt'));
    $('#docx').addEventListener('click', async () => { downloadBlob(await exportDocx(m), `${base()}.docx`); afterExport(); });
    $('#txt').addEventListener('click', () => { downloadBlob(exportTxt(m), `${base()}.txt`); afterExport(); });
  }
  $('#aud').addEventListener('click', () => { downloadBlob(audio, `${base()}.${audioExt(m.mime)}`); afterExport(); });
  $('#share')?.addEventListener('click', async () => {
    const files = [new File([audio], `${base()}.${audioExt(m.mime)}`, { type: audio.type })];
    if (has) files.push(new File([exportTxt(m)], `${base()}.txt`, { type: 'text/plain' }));
    try { if (navigator.canShare({ files })) await navigator.share({ files, title: m.title }); else toast('Delen van bestanden wordt hier niet ondersteund; gebruik "Audio opslaan".'); } catch { /* geannuleerd */ }
  });
  $('#del').addEventListener('click', async () => {
    if (isBusy(m.id)) { toast('Dit gesprek wordt nog uitgeschreven. Pauzeer eerst.'); return; }
    if (!confirm(`"${m.title}" definitief verwijderen, inclusief audio en tekst?`)) return;
    await store.deleteMeeting(m.id); location.hash = '#/';
  });
}

// ---------- wachtrij en transcriptie ----------
function enqueue(ids) {
  for (const id of ids) if (!isBusy(id)) queue.push(id);
  listUi?.refresh();
  if (detailUi && ids.includes(detailUi.id)) detailUi.ui.status();
  pump();
}

let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  let wake;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optioneel */ }
  try {
    while (queue.length) {
      const id = queue.shift();
      // Staat het gesprek open, dan hetzelfde object gebruiken zodat scherm en uitschrijving gelijk lopen.
      const m = (detailUi?.id === id ? detailUi.m : null) || await store.getMeeting(id);
      if (!m || m.transcript?.done) continue;
      const state = await runJob(m);
      if (state === 'paused') { queue = []; break; }
    }
  } finally {
    pumping = false;
    wake?.release().catch(() => {});
    listUi?.refresh();
  }
}

function pauseQueue() {
  queue = [];
  if (job) job.cancel = true;
  tr.cancel();
  listUi?.refresh();
}

async function runJob(m) {
  const key = pickModel(m.modelChoice || pref.get('model', 'auto'), hasGpu);
  job = { id: m.id, meeting: m, state: 'loading', text: 'Audio voorbereiden…', pct: 0, ui: detailUi?.id === m.id ? detailUi.ui : null };
  const upd = (state, text, pct) => {
    Object.assign(job, { state, text }); if (pct != null) job.pct = pct;
    job.ui?.status(); listUi?.refresh();
  };
  upd('loading', 'Audio voorbereiden…', 1);
  delete m.lastError;
  try {
    const dec = await decodeAudio(await store.getAudio(m.id, m.mime));
    const totalSec = dec.mono.length / 16000;
    m.channelInfo = dec.dual ? 'stereo' : 'mono';
    const checkCancel = () => { if (job.cancel) { const e = new Error('afgebroken'); e.name = 'AbortError'; throw e; } };
    checkCancel();
    if (!m.durationMs || m.imported) m.durationMs = Math.round(totalSec * 1000);

    tr.onDownload = (l, t) => upd('loading', `Spraakmodel laden (eerste keer downloaden): ${mb(l)} van ${mb(t)}`, Math.min(90, (l / t) * 100));
    tr.onWarn = (w) => console.warn('model-poging mislukt:', w);
    tr.onRetry = (from, to) => console.info(`herhaling bij ${fmtTime(from)}–${fmtTime(to)}: opnieuw in kleinere stukken`);
    upd('loading', 'Spraakmodel laden…');
    const device = await tr.load(key, hasGpu);
    checkCancel();

    const fresh = !m.transcript || (!m.transcript.paragraphs?.length && !m.transcript.segments?.length && !m.transcript.turns);
    if (fresh) {
      const split = dec.dual && pref.get('split', '1') === '1';
      m.transcript = { paragraphs: [], doneUntil: 0, done: false, split, diarize: !split && pref.get('diarize', '1') === '1' };
    }
    const T = m.transcript;
    T.modelLabel = `${MODELS[key].id.split('/')[1]} (${device === 'webgpu' ? 'videokaart' : 'processor'})`;
    if (T.split && !dec.dual) T.split = false; // zou niet mogen gebeuren; dan als mono verder

    // Sprekerherkenning (mono): eerst wie wanneer spreekt, daarna per sprekerbeurt uitschrijven.
    const DIA = T.diarize ? 12 : 0; // deel van de voortgangsbalk
    if (T.diarize && !T.turns) {
      tr.onDiarizeStatus = (text) => upd('running', text, 1);
      tr.onDiarizeProgress = (f) => upd('running', `Sprekers herkennen… ${Math.round(f * 100)}%`, f * DIA);
      upd('running', 'Sprekers herkennen…', 1);
      const r = await tr.diarize(dec.mono, speakerCount(m));
      dec.mono = r.audio;
      const speech = speechRegions(dec.mono).map((x) => ({ start: x.s / 16000, end: x.e / 16000 }));
      T.turns = fillGaps(r.turns, speech);
      T.diarized = true;
      await store.putMeeting(m);
      checkCancel();
    }

    const progress = (base, scale) => ({ doneSec, speed }) => {
      const pct = base + (doneSec / totalSec) * scale;
      const leftSec = ((100 - pct) / 100) * totalSec * (T.split ? 2 : 1) / Math.max(speed, 0.01);
      upd('running', `Uitschrijven… ${Math.round(pct)}% (nog ± ${Math.max(1, Math.round(leftSec / 60))} min)${T.split ? ' · sprekers apart' : ''}`, pct);
    };

    if (T.split) {
      T.segments ||= []; T.doneCh ||= [0, 0];
      for (const ch of [0, 1]) {
        if (T.doneCh[ch] >= totalSec - 0.5) continue;
        upd('running', `Uitschrijven ${speakerName(m, ch).toLowerCase()}…`, ch * 50 + (T.doneCh[ch] / totalSec) * 50);
        await tr.transcribeSpeech(dec.channels[ch], T.doneCh[ch], (chunks, until) => {
          T.segments.push(...chunks.map((c) => ({ ...c, speaker: ch })));
          T.doneCh[ch] = until;
          T.paragraphs = buildParagraphs(T.segments);
          store.putMeeting(m);
          job.ui?.rebuild();
        }, progress(ch * 50, 50), dec.channels[1 - ch]);
      }
    } else {
      upd('running', 'Uitschrijven…', DIA + ((T.doneUntil || 0) / totalSec) * (100 - DIA));
      await tr.transcribe(dec.mono, T.doneUntil || 0, (chunks, until) => {
        const from = Math.max(0, T.paragraphs.length - 1);
        appendParagraphs(T.paragraphs, chunks);
        T.doneUntil = until;
        store.putMeeting(m);
        job.ui?.append(from);
      }, progress(DIA, 100 - DIA), { regions: T.turns ? turnsToRegions(T.turns) : null });
    }
    T.paragraphs = cleanupLoops(T.split ? buildParagraphs(T.segments) : T.paragraphs);
    T.loops = T.paragraphs.filter((p) => p.flag).length;
    T.done = true;
    await store.putMeeting(m);
    upd('done', 'Klaar', 100);
  } catch (e) {
    if (e.name === 'AbortError') upd('paused', 'Gepauzeerd', job.pct);
    else { console.error(e); m.lastError = `Uitschrijven mislukt: ${e.message}`; upd('error', m.lastError); }
    await store.putMeeting(m);
  }
  job.ui?.done();
  const state = job.state;
  listUi?.refresh();
  return state;
}

// ---------- testbank ----------
// Modellen vergelijken op een testopname met bekende juiste tekst. Er wordt niets opgeslagen.
function viewTest() {
  const avail = Object.keys(MODELS).filter((k) => modelAvailable(k, hasGpu));
  $view.innerHTML = `
    <a href="#/" class="back">← Alle gesprekken</a>
    <h2>Testbank: modellen vergelijken</h2>
    <p class="hint small">⚠ Gebruik <b>geen klantopnames</b>. Neem bijvoorbeeld een nagespeeld gesprek met verzonnen gegevens op, en typ de juiste tekst uit. Er wordt hier niets bewaard.</p>
    <label class="field">Testopname <input id="tbAudio" type="file" accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg"></label>
    <label class="field">Juiste tekst (plakken of een .txt-bestand kiezen)
      <textarea id="tbRef" rows="6" placeholder="De volledige, correcte tekst van de testopname"></textarea>
      <input id="tbRefFile" type="file" accept=".txt,text/plain"></label>
    <p class="field">Modellen</p>
    ${avail.map((k) => `<label class="check"><input type="checkbox" class="tbm" value="${k}" checked> ${esc(MODELS[k].label)}</label>`).join('')}
    ${MODELS.fries.id ? '' : '<p class="muted small">Het Friese model staat er nog niet bij: vul eerst onder <i>Instellingen</i> de Hugging Face-naam in.</p>'}
    <button id="tbGo" class="btn big">Vergelijken</button>
    <div id="tbOut"></div>`;
  $('#tbRefFile').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) $('#tbRef').value = await f.text(); });
  $('#tbGo').addEventListener('click', async () => {
    const file = $('#tbAudio').files[0], ref = $('#tbRef').value.trim();
    const keys = [...$view.querySelectorAll('.tbm:checked')].map((c) => c.value);
    if (!file || !ref || !keys.length) { toast('Kies een testopname, vul de juiste tekst in en kies minstens één model.'); return; }
    if (job && ['loading', 'running'].includes(job.state) || queue.length) { toast('Er wordt nog een gesprek uitgeschreven. Wacht tot dat klaar is of pauzeer het.'); return; }
    $('#tbGo').disabled = true;
    const out = $('#tbOut'), rows = [];
    const show = (status) => {
      out.innerHTML = `${status ? `<p>${esc(status)}</p>` : ''}<table class="tb"><tr><th>Model</th><th>Woordfouten</th><th>Herhalingen</th><th>Tijd</th></tr>
        ${rows.map((r) => `<tr><td>${esc(r.label)}</td><td><b>${r.err ? 'mislukt' : `${(r.wer * 100).toFixed(1)}%`}</b></td><td>${r.err ? '' : r.loops}</td><td>${r.err ? esc(r.err) : `${Math.round(r.sec)} s (${r.speed.toFixed(1)}× sneller dan afspelen)`}</td></tr>`).join('')}</table>
        ${rows.filter((r) => r.text).map((r) => `<details><summary>Uitkomst ${esc(r.label)}</summary><p class="small">${esc(r.text)}</p></details>`).join('')}
        <p class="muted small">Woordfouten = vervangen + weggelaten + toegevoegde woorden, gedeeld door het aantal juiste woorden (lager is beter). Leestekens en hoofdletters tellen niet mee.</p>`;
    };
    try {
      const dec = await decodeAudio(file);
      const len = dec.mono.length / 16000;
      for (const k of keys) {
        const label = MODELS[k].label.split(':')[0] + ` (${MODELS[k].id.split('/').pop()})`;
        try {
          tr.onDownload = (l, t) => show(`${label}: model downloaden ${mb(l)} van ${mb(t)}…`);
          show(`${label}: model laden…`);
          const device = await tr.load(k, hasGpu);
          const t0 = performance.now(), paras = [];
          await tr.transcribe(dec.mono.slice(), 0, (chunks) => appendParagraphs(paras, chunks),
            ({ doneSec }) => show(`${label} (${device === 'webgpu' ? 'videokaart' : 'processor'}): ${Math.round((doneSec / len) * 100)}%`));
          const sec = (performance.now() - t0) / 1000, clean = cleanupLoops(paras);
          const text = clean.map((p) => p.text).join(' ');
          rows.push({ label, ...wer(ref, text), loops: clean.filter((p) => p.flag).length, sec, speed: len / sec, text });
        } catch (e) { console.error(e); rows.push({ label, err: e.message }); }
        show(rows.length < keys.length ? 'Volgende model…' : 'Klaar.');
      }
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
    $('#tbGo').disabled = false;
  });
}

// ---------- instellingen ----------
function openSettings() {
  const dlg = $('#settings');
  const draft = Object.fromEntries(Object.keys(TYPES).map((k) => [k, promptFor(k)]));
  let cur = $('#setType').value || 'schade';
  $('#setName').value = pref.get('name', '');
  $('#setRetention').value = String(retentionDays());
  $('#setPrompt').value = draft[cur];
  $('#setAi').value = aiService().key;
  $('#setVocab').value = vocabText();
  $('#setFy').value = pref.get('fyModel', FY_MODEL);
  $('#setVocabReset').onclick = () => { if (confirm('Standaard woordenlijst terugzetten? Je eigen aanvullingen gaan verloren.')) $('#setVocab').value = DEFAULT_VOCAB; };
  $('#setAiUrl').value = pref.get('aiUrl', '');
  const showUrl = () => { $('#setAiUrl').hidden = $('#setAi').value !== 'eigen'; };
  showUrl(); $('#setAi').onchange = showUrl;
  $('#setType').onchange = () => { draft[cur] = $('#setPrompt').value; cur = $('#setType').value; $('#setPrompt').value = draft[cur]; };
  $('#setReset').onclick = () => { $('#setPrompt').value = DEFAULT_PROMPTS[cur]; };
  $('#setSave').onclick = () => {
    draft[cur] = $('#setPrompt').value;
    for (const [k, v] of Object.entries(draft)) pref.set('prompt_' + k, v);
    pref.set('name', $('#setName').value.trim());
    pref.set('retention', $('#setRetention').value);
    pref.set('ai', $('#setAi').value);
    pref.set('vocab', $('#setVocab').value);
    pref.set('fyModel', $('#setFy').value.trim()); MODELS.fries.id = pref.get('fyModel', FY_MODEL);
    pref.set('aiUrl', $('#setAiUrl').value.trim());
    if (retentionDays()) pref.set('retHintSeen', '1');
  };
  store.usage().then((u) => { $('#setUsage').textContent = u ? `Opslag in gebruik: ${mb(u.used)} (modelbestanden meegeteld).` : ''; });
  dlg.addEventListener('close', () => { if (['', '#/', '#'].includes(location.hash)) route(); }, { once: true });
  dlg.showModal();
}

// Eenmalig: een aangepaste opdracht uit de eerste versie bewaren als Hypotheek-opdracht.
// Nieuwe installatie: bewaartermijn standaard 30 dagen. Staan er al gesprekken, dan niets automatisch wijzigen
// (anders kunnen ze ongemerkt verdwijnen); de lijst toont dan een waarschuwing tot er een termijn is gekozen.
async function defaultRetention() {
  if (pref.get('retention', null) != null) return;
  if (!(await store.listMeetings()).length) pref.set('retention', '30');
}

function migratePrefs() {
  const old = pref.get('prompt', null);
  if (old == null) return;
  if (old.trim() !== LEGACY_PROMPT.trim() && pref.get('prompt_hypotheek', null) == null) {
    pref.set('prompt_hypotheek', old.replace(/\s*TRANSCRIPT:\s*$/, '').trim());
  }
  try { localStorage.removeItem('go_prompt'); } catch { /* niets */ }
}

// ---------- start ----------
(async function init() {
  hasGpu = await detectGpu();
  MODELS.fries.id = pref.get('fyModel', FY_MODEL);
  migratePrefs();
  await defaultRetention().catch(console.error);
  await store.recoverInterrupted().catch(console.error);
  $('#btnSettings').addEventListener('click', openSettings);
  route();
  // Offline gebruik + multi-thread rekenen: na de eerste installatie van de service worker eenmalig herladen.
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      if (!crossOriginIsolated && !rec && !job && !queue.length && !sessionStorage.getItem('go_coi')) {
        sessionStorage.setItem('go_coi', '1'); location.reload();
      }
    } catch { /* app werkt ook zonder */ }
  }
})();
