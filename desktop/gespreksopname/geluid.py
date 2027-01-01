"""Geluid opnemen, inlezen, knippen en samenvatten tot een golfvorm."""
import queue
import struct
import sys
import threading
import time

import numpy as np

SR = 16000
# Dezelfde soorten als in het venster om een bestand te kiezen (__main__.py).
SOORTEN = {".mp3", ".wav", ".m4a", ".wma", ".amr", ".ogg", ".opus", ".flac", ".aac", ".webm", ".mp4", ".3gp"}


def lees(pad):
    """Leest elk audioformaat. Geeft (mono 16 kHz, stereo of None).

    Stereo komt alleen terug als de kanalen echt verschillen, zoals bij een telefooncentrale
    die de medewerker links en de beller rechts opneemt.
    """
    import av

    delen = []
    with av.open(str(pad)) as c:
        if not c.streams.audio:
            raise ValueError("In dit bestand zit geen geluid.")
        kanalen = 2 if c.streams.audio[0].channels == 2 else 1
        om = av.AudioResampler("fltp", "stereo" if kanalen == 2 else "mono", SR)
        beelden = c.decode(audio=0)
        while True:
            try:
                beeld = next(beelden)
            except StopIteration:
                break
            except av.error.InvalidDataError:
                continue  # beschadigd stukje overslaan
            beeld.pts = None
            delen += [b.to_ndarray() for b in om.resample(beeld)]
        delen += [b.to_ndarray() for b in om.resample(None)]
    if not delen:
        raise ValueError("Dit bestand bevat geen leesbaar geluid.")
    x = np.concatenate(delen, axis=1).astype(np.float32)
    mono = x.mean(axis=0)
    if kanalen == 1:
        return mono, None
    links, rechts = (float(np.sqrt(np.mean(k**2))) for k in x)
    if min(links, rechts) < 1e-4:
        return mono, None
    gelijk = float(np.corrcoef(x[0][::4], x[1][::4])[0, 1])
    return mono, (x if gelijk < 0.6 else None)


def _kop(rate, n_bytes):
    return struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + n_bytes, b"WAVE", b"fmt ", 16,
                       1, 1, rate, rate * 2, 2, 16, b"data", n_bytes)


def schrijf_wav(pad, mono, rate=SR):
    data = (np.clip(mono, -1, 1) * 32767).astype("<i2").tobytes()
    with open(pad, "wb") as f:
        f.write(_kop(rate, len(data)) + data)


def golfvorm(mono, n=160):
    if len(mono) < n:
        return [0.0] * n
    stap = len(mono) // n
    v = np.sqrt((mono[: stap * n].reshape(n, stap) ** 2).mean(axis=1))
    return [round(float(a), 3) for a in v / max(float(np.percentile(v, 98)), 1e-6)]


def houd_wakker(aan):
    """Voorkomt dat Windows in slaapstand gaat. Geldt voor de thread die dit aanroept."""
    if sys.platform == "win32":
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001 if aan else 0x80000000)


def microfoons():
    try:
        import sounddevice as sd
        standaard = sd.query_hostapis(sd.default.hostapi)["name"] if sd.default.hostapi >= 0 else None
        uit = []
        for d in sd.query_devices():
            api = sd.query_hostapis(d["hostapi"])["name"]
            if d["max_input_channels"] > 0 and (standaard is None or api == standaard):
                uit.append(d["name"])
        return list(dict.fromkeys(uit))
    except Exception:
        return []


class Opname:
    """Schrijft de microfoon doorlopend naar schijf, zodat er bij een storing bijna niets verloren gaat."""

    def __init__(self, pad, microfoon=None):
        import sounddevice as sd

        self.niveau = 0.0
        self.gepauzeerd = False
        self.fout = None
        self.frames = 0
        self.stil_sinds = time.time()
        self._q = queue.Queue()
        self._klaar = threading.Event()

        def terug(data, _n, _t, status):
            blok = data[:, 0].copy()
            self.niveau = float(np.sqrt(np.mean((blok.astype(np.float32) / 32768) ** 2)))
            if self.niveau > 0.002:
                self.stil_sinds = time.time()
            if not self.gepauzeerd:
                self._q.put(blok)

        for rate in (SR, None):
            try:
                self.rate = int(rate or sd.query_devices(microfoon, "input")["default_samplerate"])
                self._stroom = sd.InputStream(samplerate=self.rate, channels=1, dtype="int16",
                                              device=microfoon, blocksize=self.rate // 10, callback=terug)
                break
            except Exception:
                if rate is None:
                    raise
        self._f = open(pad, "wb")
        self._f.write(_kop(self.rate, 0))
        self._draad = threading.Thread(target=self._schrijf, daemon=True)
        self._draad.start()
        try:
            self._stroom.start()
        except Exception:
            self._klaar.set()
            self._draad.join()
            raise

    def _schrijf(self):
        houd_wakker(True)
        laatst = time.time()
        try:
            while not (self._klaar.is_set() and self._q.empty()):
                try:
                    blok = self._q.get(timeout=0.2)
                    self._f.write(blok.astype("<i2").tobytes())
                    self.frames += len(blok)
                except queue.Empty:
                    pass
                if time.time() - laatst > 2:
                    self._werk_kop_bij()
                    laatst = time.time()
            self._werk_kop_bij()
        except OSError as e:
            self.fout = f"Opslaan lukt niet: {e}"
        finally:
            self._f.close()
            houd_wakker(False)

    def _werk_kop_bij(self):
        self._f.seek(0)
        self._f.write(_kop(self.rate, self.frames * 2))
        self._f.seek(0, 2)
        self._f.flush()

    @property
    def seconden(self):
        return self.frames / self.rate

    def leeft(self):
        return self._stroom.active and self._draad.is_alive()

    def stop(self):
        try:
            self._stroom.stop()
            self._stroom.close()
        finally:
            self._klaar.set()
            self._draad.join(timeout=10)
        return self.seconden
