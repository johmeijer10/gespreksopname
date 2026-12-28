"""Gesprekken op schijf: per gesprek een map met gesprek.json en audio.wav."""
import json
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

STANDAARD = {"naam": "", "bewaardagen": 30, "microfoon": "", "woordenlijst": None, "opdrachten": {},
             "ai": "https://claude.ai/new", "taal": "nl", "soort": "schade"}


def _schrijf(pad, data):
    tijdelijk = pad.with_suffix(".tmp")
    with open(tijdelijk, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    for poging in range(5):
        try:
            os.replace(tijdelijk, pad)
            return
        except PermissionError:  # virusscanner houdt het bestand even vast
            if poging == 4:
                raise
            time.sleep(0.1)


class Opslag:
    def __init__(self, basis):
        self.basis = Path(basis).resolve()
        self.map = self.basis / "gesprekken"
        self.map.mkdir(parents=True, exist_ok=True)
        self.slot = threading.RLock()

    def _pad(self, id_):
        if not re.fullmatch(r"[0-9a-f]{32}", id_):
            raise KeyError(id_)
        return self.map / id_

    def audio(self, id_):
        return self._pad(id_) / "audio.wav"

    def nieuw(self, **velden):
        id_ = uuid.uuid4().hex
        nu = int(time.time() * 1000)
        m = {"id": id_, "title": "", "type": "algemeen", "taal": "nl", "createdAt": nu, "toegevoegd": nu, "durationMs": 0,
             "status": "wacht", "aantal": 2, "participants": "", "vocab": "", "hotwords": [], "consentAt": None,
             "bewaren": False, "transcript": {"paragraphs": []}, "speakerNames": [], "markeringen": [], **velden}
        with self.slot:
            self._pad(id_).mkdir()
            _schrijf(self._pad(id_) / "gesprek.json", m)
        return m

    def lees(self, id_):
        with self.slot:
            try:
                return json.loads((self._pad(id_) / "gesprek.json").read_text(encoding="utf-8"))
            except FileNotFoundError:
                raise KeyError(id_) from None

    def wijzig(self, id_, **velden):
        with self.slot:
            m = self.lees(id_)
            m.update(velden)
            _schrijf(self._pad(id_) / "gesprek.json", m)
            return m

    def alle(self):
        uit = []
        with self.slot:
            for p in self.map.iterdir():
                try:
                    uit.append(self.lees(p.name))
                except (KeyError, ValueError, OSError):
                    continue
        return sorted(uit, key=lambda m: -m["createdAt"])

    def verwijder(self, id_):
        with self.slot:
            shutil.rmtree(self._pad(id_), ignore_errors=False)

    def instellingen(self):
        try:
            return {**STANDAARD, **json.loads((self.basis / "instellingen.json").read_text(encoding="utf-8"))}
        except (FileNotFoundError, ValueError):
            return dict(STANDAARD)

    def zet_instellingen(self, nieuw):
        with self.slot:
            s = {**self.instellingen(), **{k: v for k, v in nieuw.items() if k in STANDAARD}}
            _schrijf(self.basis / "instellingen.json", s)
            return s

    def ruim_op(self):
        """Verwijdert gesprekken waarvan de ingestelde bewaartermijn voorbij is."""
        dagen = int(self.instellingen()["bewaardagen"] or 0)
        if dagen <= 0:
            return 0
        grens = (time.time() - dagen * 86400) * 1000
        weg = [m["id"] for m in self.alle()
               if not m["bewaren"] and m["toegevoegd"] < grens and m["status"] not in ("opname", "bezig")]
        for id_ in weg:
            self.verwijder(id_)
        return len(weg)
