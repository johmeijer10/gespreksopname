"""Nagemaakte microfoon, zodat opnemen zonder geluidskaart te testen is."""
import sys
import threading
import time
import types
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class Stroom:
    def __init__(self, samplerate, blocksize, callback, **_):
        self.sr, self.n, self.cb, self.active = samplerate, blocksize, callback, False

    def start(self):
        self.active = True
        threading.Thread(target=self._loop, daemon=True).start()

    def _loop(self):
        i = 0
        while self.active:
            t = (np.arange(self.n) + i) / self.sr
            self.cb((np.sin(t * 1400) * 4000).astype("int16")[:, None], self.n, None, None)
            i += self.n
            time.sleep(self.n / self.sr)

    def stop(self):
        self.active = False

    close = stop


nep = types.ModuleType("sounddevice")
nep.InputStream = Stroom
nep.query_devices = lambda *a: {"default_samplerate": 16000} if a else [{"name": "Testmicrofoon", "max_input_channels": 1, "hostapi": 0}]
nep.query_hostapis = lambda *_: {"name": "MME"}
nep.default = types.SimpleNamespace(hostapi=0)


@pytest.fixture(autouse=True)
def microfoon(monkeypatch):
    monkeypatch.setitem(sys.modules, "sounddevice", nep)


class NepHerkenner:
    """Levert vaste tekst, zodat de rest zonder spraakmodel te testen is."""

    def _laad(self, _taal): ...

    def schrijf_uit(self, mono, taal, vanaf=0, woorden=()):
        for i in range(4):
            yield [{"s": i * 1.0, "e": i + 0.9, "t": f" Zin {i}.", "p": 0.9}], None, i + 1.0

    def sprekers(self, mono, aantal):
        return [(0, 2, 5), (2, 4, 1)]


@pytest.fixture
def kern(tmp_path, monkeypatch):
    from gespreksopname import kern as k
    monkeypatch.setattr(k, "Herkenner", lambda _: NepHerkenner())
    x = k.Kern(tmp_path)
    yield x
    x.sluit()


def wacht_op(kern, id_, status="klaar"):
    for _ in range(100):
        m = kern.opslag.lees(id_)
        if m["status"] == status:
            return m
        time.sleep(0.1)
    raise AssertionError(m)
