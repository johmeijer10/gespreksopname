// Opnemen met MediaRecorder. Elk stukje van 5 s wordt direct in IndexedDB bewaard.
import * as store from './store.js';

const MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
export const pickMime = () => (window.MediaRecorder ? MIMES.find((m) => MediaRecorder.isTypeSupported(m)) || '' : '');

export class Recorder {
  constructor({ onTick, onLevel, onError } = {}) {
    this.onTick = onTick; this.onLevel = onLevel; this.onError = onError;
    this.elapsedBefore = 0; this.startedAt = 0; this.state = 'idle';
  }

  get elapsedMs() {
    return this.elapsedBefore + (this.state === 'recording' ? performance.now() - this.startedAt : 0);
  }

  async start(meeting) {
    this.meeting = meeting;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });
    this.stream.getAudioTracks()[0].addEventListener('ended', () => this.onError?.(new Error('De microfoon is losgekoppeld of in gebruik genomen door een andere app.')));

    this.mime = pickMime();
    this.mr = new MediaRecorder(this.stream, { ...(this.mime ? { mimeType: this.mime } : {}), audioBitsPerSecond: 64000 });
    this.mime = this.mr.mimeType || this.mime;
    this.writes = Promise.resolve();
    this.mr.ondataavailable = (e) => {
      if (e.data?.size) this.writes = this.writes.then(() => store.addChunk(meeting.id, e.data)).catch((err) => this.onError?.(err));
    };
    this.mr.start(5000);

    this.state = 'recording';
    this.startedAt = performance.now();
    this._meter();
    this._timer = setInterval(() => {
      this.onTick?.(this.elapsedMs);
      // Elke 30 s de duur in de metadata bijwerken, zodat een onderbroken opname toch klopt.
      if (Math.floor(this.elapsedMs / 1000) % 30 === 0) { meeting.durationMs = this.elapsedMs; store.putMeeting(meeting).catch(() => {}); }
    }, 500);
    await this._lock();
    this._vis = () => { if (document.visibilityState === 'visible' && this.state === 'recording') this._lock(); };
    document.addEventListener('visibilitychange', this._vis);
    return this.mime;
  }

  pause() {
    if (this.state !== 'recording') return;
    this.mr.pause(); this.elapsedBefore = this.elapsedMs; this.state = 'paused';
  }

  resume() {
    if (this.state !== 'paused') return;
    this.mr.resume(); this.startedAt = performance.now(); this.state = 'recording';
  }

  async stop() {
    if (this.state === 'idle' || this.state === 'stopped') return this.elapsedMs;
    const ms = this.elapsedMs;
    this.state = 'stopped';
    clearInterval(this._timer);
    document.removeEventListener('visibilitychange', this._vis);
    await new Promise((res) => { this.mr.onstop = res; try { this.mr.stop(); } catch { res(); } });
    await this.writes;
    this.stream.getTracks().forEach((t) => t.stop());
    cancelAnimationFrame(this._raf);
    this.ctx?.close().catch(() => {});
    this.wake?.release().catch(() => {});
    return ms;
  }

  async _lock() {
    try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* niet ondersteund: niet erg */ }
  }

  _meter() {
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      const an = this.ctx.createAnalyser(); an.fftSize = 1024;
      this.ctx.createMediaStreamSource(this.stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const loop = () => {
        an.getByteTimeDomainData(buf);
        let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        this.onLevel?.(Math.min(1, peak / 90));
        this._raf = requestAnimationFrame(loop);
      };
      loop();
    } catch { /* meter is optioneel */ }
  }
}
