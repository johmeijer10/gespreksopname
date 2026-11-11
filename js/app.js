import * as store from './store.js';
import { Recorder, pickMime } from './recorder.js';
import { Transcriber, MODELS, detectGpu, pickModel, decodeAudio, appendParagraphs } from './transcriber.js';
import { DEFAULT_PROMPT, fmtTime, fmtDate, fmtDur, fileBase, transcriptText, summaryText, exportTxt, exportDocx, downloadBlob, copyText, audioExt } from './export.js';

const $view = document.getElementById('view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const mb = (b) => `${Math.round(b / 1048576)} MB`;
const pref = {
  get(k, d) { try { return localStorage.getItem('go_' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('go_' + k, v); } catch { /* niets */ } },
};

let rec = null; // lopende opname {recorder, meeting, ui}
let job = null; // lopende transcriptie {id, meeting, tr, state, text, pct, ui}
let hasGpu = false;
let cleanup = null;
let detailUi = null; // scherm van het geopende gesprek, voor live voortgang

// ---------- routing ----------
async function route() {
  cleanup?.(); cleanup = null;
  const h = location.hash || '#/';
  if (rec && !h.startsWith('#/opnemen')) { location.hash = '#/opnemen'; return; }
  if (h.startsWith('#/opnemen')) return viewRecord();
  const m = h.match(/^#\/gesprek\/(.+)$/);
  if (m) return viewDetail(decodeURIComponent(m[1]));
  return viewList();
}
window.addEventListener('hashchange', route);

function toast(msg, ms = 3500) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), ms);
}

// ---------- lijst ----------
async function viewList() {
  const [list, use] = await Promise.all([store.listMeetings(), store.usage()]);
  $view.innerHTML = `
    <section class="hero">
      <a class="btn big rec" href="#/opnemen">● Nieuw gesprek opnemen</a>
      <label class="btn ghost">Audiobestand importeren<input id="imp" type="file" accept="audio/*,video/mp4,video/webm" hidden></label>
    </section>
    <h2>Gesprekken</h2>
    ${list.length ? '' : '<p class="muted">Nog geen gesprekken. Start een opname of importeer een audiobestand.</p>'}
    <ul class="list">${list.map((m) => `
      <li><a href="#/gesprek/${encodeURIComponent(m.id)}">
        <strong>${esc(m.title)}</strong>
        <span class="muted">${fmtDate(m.createdAt)} · ${m.durationMs ? fmtDur(m.durationMs) : 'duur onbekend'}</span>
        <span class="badge ${badgeClass(m)}">${badgeText(m)}</span>
      </a></li>`).join('')}</ul>
    <p class="muted small">${use ? `Opslag op dit apparaat: ${mb(use.used)} in gebruik. ` : ''}Alles blijft op dit apparaat; er wordt niets verstuurd.</p>`;

  $('#imp').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const m = newMeeting(f.name.replace(/\.[^.]+$/, ''), f.type || 'audio/mpeg');
    m.status = 'opgenomen'; m.imported = true; m.consentAt = null;
    await store.putMeeting(m); await store.addChunk(m.id, f);
    location.hash = `#/gesprek/${encodeURIComponent(m.id)}`;
  });
}

function badgeText(m) {
  if (job?.id === m.id && ['loading', 'running'].includes(job.state)) return 'Bezig met uitschrijven…';
  if (m.status === 'onderbroken') return 'Opname onderbroken';
  if (m.transcript?.done) return 'Uitgeschreven';
  if (m.transcript?.paragraphs?.length) return 'Deels uitgeschreven';
  return 'Nog niet uitgeschreven';
}
const badgeClass = (m) => (m.transcript?.done ? 'ok' : job?.id === m.id ? 'busy' : m.status === 'onderbroken' ? 'warn' : '');

function newMeeting(title, mime) {
  const now = Date.now();
  return {
    id: crypto.randomUUID(), title: title || `Gesprek ${fmtDate(now)}`, createdAt: now,
    status: 'opgenomen', durationMs: 0, mime, transcript: null,
  };
}

// ---------- opnemen ----------
function viewRecord() {
  if (rec) return renderRecording();
  const supported = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  $view.innerHTML = `
    <h2>Nieuw gesprek</h2>
    ${supported ? '' : '<p class="error">Deze browser kan niet opnemen. Gebruik Chrome, Edge of Safari (iOS 14.5+).</p>'}
    <label class="field">Klant of onderwerp (optioneel)
      <input id="title" type="text" placeholder="bijv. Familie de Vries – oriëntatie" autocomplete="off"></label>
    <label class="check"><input id="consent" type="checkbox"> De klant heeft toestemming gegeven voor de opname.</label>
    <button id="start" class="btn big rec" disabled>● Opname starten</button>
    <p class="muted small">Tip: leg de telefoon of laptop met de microfoon naar de tafel gericht, midden tussen de sprekers. Laat het scherm aan staan tijdens de opname.</p>`;
  const consent = $('#consent'), start = $('#start');
  consent.addEventListener('change', () => { start.disabled = !consent.checked || !supported; });
  start.addEventListener('click', async () => {
    start.disabled = true;
    const m = newMeeting($('#title').value.trim(), pickMime());
    m.status = 'recording'; m.consentAt = Date.now();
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
    <div class="recbox"><div class="dot ${recorder.state === 'paused' ? 'paused' : ''}" id="dot"></div>
      <div id="timer" class="timer">${fmtTime(recorder.elapsedMs / 1000)}</div>
      <div class="meter"><i id="lvl"></i></div>
      <p id="state" class="muted">${recorder.state === 'paused' ? 'Gepauzeerd' : 'Neemt op…'}</p></div>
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

window.addEventListener('beforeunload', (e) => { if (rec || job?.state === 'running') { e.preventDefault(); e.returnValue = ''; } });

// ---------- detail ----------
async function viewDetail(id) {
  const m = job?.id === id ? job.meeting : await store.getMeeting(id);
  if (!m) { $view.innerHTML = '<p>Gesprek niet gevonden.</p><a class="btn" href="#/">Terug</a>'; return; }
  const audio = await store.getAudio(id, m.mime);
  const url = URL.createObjectURL(audio);
  const paras = m.transcript?.paragraphs || [];

  $view.innerHTML = `
    <a href="#/" class="back">← Alle gesprekken</a>
    <input id="title" class="titleinput" value="${esc(m.title)}" aria-label="Titel">
    <p class="muted">${fmtDate(m.createdAt)} · ${m.durationMs ? fmtDur(m.durationMs) : 'duur onbekend'}${m.status === 'onderbroken' ? ' · <b>opname onderbroken, audio tot dat moment is bewaard</b>' : ''}</p>
    <audio id="player" controls preload="metadata" src="${url}"></audio>
    <section class="panel" id="tpanel"></section>
    <section id="transcript">${paras.map(paraHtml).join('')}</section>
    <section class="actions" id="actions"></section>`;

  fixSeekable($('#player'));
  $('#title').addEventListener('change', async (e) => { m.title = e.target.value.trim() || m.title; await store.putMeeting(m); });

  $('#transcript').addEventListener('click', (e) => {
    const b = e.target.closest('.ts'); if (!b) return;
    const p = $('#player'); p.currentTime = Number(b.dataset.t); p.play().catch(() => {});
  });
  let t;
  $('#transcript').addEventListener('input', (e) => {
    const el = e.target.closest('.txt'); if (!el) return;
    m.transcript.paragraphs[Number(el.dataset.i)].text = el.innerText.trim();
    clearTimeout(t); t = setTimeout(() => store.putMeeting(m), 600);
  });

  renderPanel(m, audio);
  renderActions(m, audio);

  const ui = {
    status: () => renderPanel(m, audio),
    append: (newParas, from) => {
      const host = $('#transcript'); if (!host) return;
      // Alinea's kunnen aan het einde nog groeien; hertekenen vanaf de laatste bekende.
      const all = m.transcript.paragraphs;
      host.querySelectorAll('.para').forEach((el, i) => { if (i >= from) el.remove(); });
      host.insertAdjacentHTML('beforeend', all.slice(from).map((p, k) => paraHtml(p, from + k)).join(''));
    },
    done: () => { renderPanel(m, audio); renderActions(m, audio); },
  };
  detailUi = ui;
  if (job?.id === id) job.ui = ui;
  cleanup = () => { URL.revokeObjectURL(url); detailUi = null; if (job) job.ui = null; };
}

const paraHtml = (p, i) => `<div class="para"><button class="ts" data-t="${Math.floor(p.start)}">${fmtTime(p.start)}</button><div class="txt" contenteditable="true" spellcheck="false" data-i="${i ?? ''}">${esc(p.text)}</div></div>`;

// De inhoud van MediaRecorder-webm heeft geen duur; dit trucje maakt springen naar tijdstempels mogelijk.
function fixSeekable(a) {
  a.addEventListener('loadedmetadata', () => {
    if (a.duration === Infinity) {
      a.currentTime = 1e101;
      a.addEventListener('timeupdate', function f() { a.removeEventListener('timeupdate', f); a.currentTime = 0; });
    }
  });
}

function renderPanel(m, audio) {
  const host = $('#tpanel'); if (!host) return;
  const busy = job?.id === m.id && ['loading', 'running'].includes(job.state);
  const tr = m.transcript;
  if (busy) {
    host.innerHTML = `<h3>Uitschrijven</h3><p>${esc(job.text)}</p><div class="bar"><i style="width:${job.pct}%"></i></div>
      <button id="pausejob" class="btn">Pauzeren</button>
      <p class="muted small">Laat dit scherm open en het apparaat aan staan tot het klaar is. Je kunt intussen de tekst die al klaar is nalezen.</p>`;
    $('#pausejob').addEventListener('click', () => job.tr.cancel());
    return;
  }
  if (tr?.done) {
    host.innerHTML = `<h3>Uitgeschreven</h3><p class="muted small">Model: ${esc(tr.modelLabel || '')}. Klik op een tijdstempel om naar die plek in de opname te springen. Tekst is te corrigeren door erop te klikken.</p>
      <button id="again" class="btn ghost small">Opnieuw uitschrijven…</button>`;
    $('#again').addEventListener('click', () => { if (confirm('Opnieuw uitschrijven? Je correcties in de tekst gaan verloren.')) { m.transcript = null; store.putMeeting(m).then(() => viewDetail(m.id)); } });
    return;
  }
  const partial = tr?.paragraphs?.length;
  host.innerHTML = `<h3>${partial ? 'Uitschrijven hervatten' : 'Uitschrijven'}</h3>
    ${job?.id === m.id && job.state === 'error' ? `<p class="error">${esc(job.text)}</p>` : ''}
    <label class="field">Model
      <select id="model"><option value="auto">Automatisch (${hasGpu ? 'nauwkeurigste' : 'standaard'})</option>
      ${Object.entries(MODELS).filter(([, v]) => hasGpu || !v.gpuOnly).map(([k, v]) => `<option value="${k}" ${pref.get('model', 'auto') === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
    <button id="go" class="btn big">${partial ? `Hervatten vanaf ${fmtTime(tr.doneUntil || 0)}` : 'Uitschrijven starten'}</button>
    <p class="muted small">De eerste keer wordt het spraakmodel gedownload (daarna offline). Fries wordt als Nederlands uitgeschreven. ${hasGpu ? '' : 'Deze browser heeft geen WebGPU: uitschrijven gaat dan trager; gebruik bij voorkeur Chrome of Edge op de laptop.'}</p>`;
  $('#go').addEventListener('click', () => startJob(m, audio, $('#model').value));
}

function renderActions(m, audio) {
  const host = $('#actions'); if (!host) return;
  const has = m.transcript?.paragraphs?.length > 0;
  host.innerHTML = `
    ${has ? `<h3>Gebruik de tekst</h3>
      <button id="cSum" class="btn big">Kopieer voor samenvatting (Claude / Copilot)</button>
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
  const base = fileBase(m);
  if (has) {
    $('#cSum').addEventListener('click', async () => toast((await copyText(summaryText(m, pref.get('prompt', DEFAULT_PROMPT)))) ? 'Gekopieerd. Plak het nu in Claude of Copilot.' : 'Kopiëren mislukt'));
    $('#cTxt').addEventListener('click', async () => toast((await copyText(transcriptText(m))) ? 'Transcript gekopieerd' : 'Kopiëren mislukt'));
    $('#docx').addEventListener('click', async () => downloadBlob(await exportDocx(m), `${base}.docx`));
    $('#txt').addEventListener('click', () => downloadBlob(exportTxt(m), `${base}.txt`));
  }
  $('#aud').addEventListener('click', () => downloadBlob(audio, `${base}.${audioExt(m.mime)}`));
  $('#share')?.addEventListener('click', async () => {
    const files = [new File([audio], `${base}.${audioExt(m.mime)}`, { type: audio.type })];
    if (has) files.push(new File([exportTxt(m)], `${base}.txt`, { type: 'text/plain' }));
    try { if (navigator.canShare({ files })) await navigator.share({ files, title: m.title }); else toast('Delen van bestanden wordt hier niet ondersteund; gebruik "Audio opslaan".'); } catch { /* geannuleerd */ }
  });
  $('#del').addEventListener('click', async () => {
    if (!confirm(`"${m.title}" definitief verwijderen, inclusief audio en tekst?`)) return;
    await store.deleteMeeting(m.id); location.hash = '#/';
  });
}

// ---------- transcriptie-taak ----------
async function startJob(m, audio, choice) {
  if (job && ['loading', 'running'].includes(job.state)) { toast('Er loopt al een uitschrijving.'); return; }
  pref.set('model', choice);
  const key = pickModel(choice, hasGpu);
  const tr = new Transcriber();
  job = { id: m.id, meeting: m, tr, state: 'loading', text: 'Audio voorbereiden…', pct: 0, ui: detailUi };
  const upd = (state, text, pct) => { Object.assign(job, { state, text }); if (pct != null) job.pct = pct; job.ui?.status(); };
  let wake;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optioneel */ }
  upd('loading', 'Audio voorbereiden…', 2);
  try {
    const pcm = await decodeAudio(audio);
    if (!m.durationMs || m.imported) { m.durationMs = Math.round((pcm.length / 16000) * 1000); }
    tr.onDownload = (l, t) => upd('loading', `Spraakmodel laden (eerste keer downloaden): ${mb(l)} van ${mb(t)}`, Math.min(90, (l / t) * 100));
    tr.onWarn = (w) => console.warn('model-poging mislukt:', w);
    const device = await tr.load(key, hasGpu);
    m.transcript ||= { paragraphs: [], doneUntil: 0, done: false };
    m.transcript.modelLabel = `${MODELS[key].id.split('/')[1]} (${device === 'webgpu' ? 'videokaart' : 'processor'})`;
    const startSec = m.transcript.doneUntil || 0;
    upd('running', 'Uitschrijven…', Math.round((startSec / (pcm.length / 16000)) * 100));
    await tr.transcribe(pcm, startSec, (chunks, until) => {
      const from = Math.max(0, m.transcript.paragraphs.length - 1);
      appendParagraphs(m.transcript.paragraphs, chunks);
      m.transcript.doneUntil = until;
      store.putMeeting(m);
      job.ui?.append(m.transcript.paragraphs, from);
    }, ({ doneSec, totalSec, speed }) => {
      const left = (totalSec - doneSec) / Math.max(speed, 0.01);
      upd('running', `Uitschrijven… ${fmtTime(doneSec)} van ${fmtTime(totalSec)} (nog ± ${Math.max(1, Math.round(left / 60))} min)`, (doneSec / totalSec) * 100);
    });
    m.transcript.done = true;
    await store.putMeeting(m);
    upd('done', 'Klaar', 100);
    job.ui?.done();
  } catch (e) {
    if (e.name === 'AbortError') { upd('paused', 'Gepauzeerd', job.pct); }
    else { console.error(e); upd('error', `Uitschrijven mislukt: ${e.message}`); }
    await store.putMeeting(m);
    job.ui?.done();
  } finally {
    tr.dispose(); wake?.release().catch(() => {});
  }
}

// ---------- instellingen ----------
function setupSettings() {
  const dlg = $('#settings');
  $('#btnSettings').addEventListener('click', async () => {
    $('#setPrompt').value = pref.get('prompt', DEFAULT_PROMPT);
    const u = await store.usage();
    $('#setUsage').textContent = u ? `Opslag in gebruik: ${mb(u.used)} (modelbestanden meegeteld).` : '';
    dlg.showModal();
  });
  $('#setSave').addEventListener('click', () => { pref.set('prompt', $('#setPrompt').value); });
  $('#setReset').addEventListener('click', () => { $('#setPrompt').value = DEFAULT_PROMPT; });
}

// ---------- start ----------
(async function init() {
  hasGpu = await detectGpu();
  await store.recoverInterrupted().catch(console.error);
  setupSettings();
  route();
  // Offline gebruik + multi-thread rekenen: na de eerste installatie van de service worker eenmalig herladen.
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      if (!crossOriginIsolated && !rec && !job && !sessionStorage.getItem('go_coi')) {
        sessionStorage.setItem('go_coi', '1'); location.reload();
      }
    } catch { /* app werkt ook zonder */ }
  }
})();
