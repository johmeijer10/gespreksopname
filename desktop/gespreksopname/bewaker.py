"""Houdt een map in de gaten en schrijft nieuwe geluidsopnames daarin vanzelf uit."""
import hashlib
import json
import os
import sys
import threading
import time
import traceback
from pathlib import Path

from . import geluid
from .opslag import _schrijf

PEIL = 3  # seconden tussen twee controles
STABIEL = 3  # zoveel controles achter elkaar moet een bestand gelijk blijven
GEDULD = 20  # na zoveel controles melden dat een bestand niet te openen is
LEEG = {"aan": False, "map": None, "consentAt": None, "gezien": {}, "bezig": None, "onleesbaar": []}

SCHIJF = "Opslaan lukt niet. Controleer of de schijf vol is."


class Opslagfout(RuntimeError):
    """De app kan zelf niet opslaan (bijvoorbeeld schijf vol); aan de opname ligt het niet."""


def _sleutel(naam):
    """Bestandsnamen bevatten vaak klantnamen; die hoeven niet jaren in de datamap te blijven staan."""
    return hashlib.sha256(naam.encode("utf-8", "surrogatepass")).hexdigest()[:24]


def _opnames(map_):
    """Geeft {naam: (grootte, wijzigingstijd)} van de geluidsbestanden in de map zelf, zonder submappen."""
    uit = {}
    with os.scandir(map_) as inhoud:
        for b in inhoud:
            if b.name.startswith(".") or Path(b.name).suffix.lower() not in geluid.SOORTEN:
                continue  # ook .crdownload, .part en .tmp vallen hier af
            try:
                if b.is_file():
                    s = b.stat()
                    uit[b.name] = (s.st_size, s.st_mtime_ns)
            except OSError:
                continue
    return uit


def _proef(pad):
    """Geeft OSError zolang een ander programma nog schrijft of het bestand niet helemaal te lezen is."""
    if sys.platform == "win32":
        import _winapi
        # Delen voor lezen en verwijderen, niet voor schrijven: mislukt als een opnameprogramma het nog open heeft.
        _winapi.CloseHandle(_winapi.CreateFile(str(pad), _winapi.GENERIC_READ, 1 | 4, 0, _winapi.OPEN_EXISTING, 0, 0))
    with open(pad, "rb") as f:  # helemaal lezen: OneDrive haalt het bestand dan eerst op
        while f.read(1 << 20):
            pass


class Bewaker:
    def __init__(self, kern, peil=None):
        self.kern = kern
        self.peil = peil or PEIL
        self.probleem = None
        self._pad = kern.opslag.basis / "bewaking.json"
        self._slot = threading.RLock()
        self._stop = threading.Event()
        self._tel = {}  # naam -> ((grootte, tijd), aantal keer gelijk gezien)
        self._vuil = False  # onthouden is nog niet op schijf gelukt
        self._kwijt = True  # map was weg (of app net gestart): gemiste tekstbestanden alsnog schrijven
        self._rondes = 0
        self._tekstfout = False
        self._staat = self._lees()
        self._maak_af()
        self._draad = threading.Thread(target=self._lus, daemon=True)
        self._draad.start()

    # ---------- onthouden ----------
    def _lees(self):
        try:
            return {**LEEG, **json.loads(self._pad.read_text(encoding="utf-8"))}
        except FileNotFoundError:
            pass
        except (ValueError, OSError):
            traceback.print_exc()
            self.probleem = "De app weet niet meer welke map bewaakt werd. Zet het bewaken opnieuw aan bij Instellingen."
        return {**LEEG, "gezien": {}}

    def _bewaar(self):
        """Lukt opslaan niet, dan probeert de volgende controle het opnieuw."""
        self._vuil = True
        try:
            _schrijf(self._pad, self._staat)
            self._vuil = False
        except OSError:
            traceback.print_exc()
        return not self._vuil

    def _maak_af(self):
        """De app viel uit tussen toevoegen en onthouden: staat het gesprek er al, dan is het bestand gedaan."""
        b = self._staat["bezig"]
        if not b:
            return
        if any(m.get("bewaakt") == b and m["status"] != "nieuw" for m in self.kern.opslag.alle()):
            self._staat["gezien"][b[0]] = b[1:]
        self._staat["bezig"] = None
        self._bewaar()

    def ken(self, pad):
        """Dit bestand is al op een andere manier in de app gekomen, of komt er juist vandaan."""
        pad = Path(pad)
        with self._slot:
            if self._staat["aan"] and pad.parent == Path(self._staat["map"]):
                try:
                    s = os.stat(pad)
                except OSError:
                    return
                self._staat["gezien"][_sleutel(pad.name)] = [s.st_size, s.st_mtime_ns]
                self._bewaar()

    # ---------- instellen ----------
    def status(self):  # zonder slot, zodat het scherm nooit op een trage netwerkmap wacht
        s = self._staat
        probleem = self.probleem or (s["aan"] and self._tekstfout and
                                     "Het tekstbestand naast de opname zetten lukt niet. Mag de app in deze map schrijven?") or None
        return {"aan": s["aan"], "map": s["map"], "probleem": probleem, "onleesbaar": s["onleesbaar"]}

    def zet(self, aan, map_=None, bevestigd=False):
        with self._slot:
            oud = self._staat
            map_ = str(map_) if map_ else oud["map"]
            anders = map_ != oud["map"]
            s = {**oud, "aan": bool(aan), "map": map_, "gezien": {} if anders else dict(oud["gezien"])}
            if aan and not map_:
                raise ValueError("Kies eerst een map.")
            if anders and Path(map_).resolve().is_relative_to(self.kern.opslag.basis):
                raise ValueError("In deze map bewaart de app zijn eigen gegevens. Kies een andere map.")
            if aan and (anders or not oud["aan"]):
                if bevestigd is not True:
                    raise ValueError("Bevestig eerst dat iedereen in deze opnames weet dat er wordt opgenomen.")
                try:
                    nu = _opnames(map_)
                except OSError as e:
                    raise ValueError("Deze map is nu niet te openen. Controleer of hij bestaat en of je erbij mag.") from e
                # Wat er al staat, telt als gezien.
                s["gezien"].update({_sleutel(naam): list(merk) for naam, merk in nu.items()})
                s.update(consentAt=int(time.time() * 1000), bezig=None, onleesbaar=[])
            _schrijf(self._pad, s)
            self._staat, self._tel, self._vuil = s, {}, False
            self.probleem, self._tekstfout, self._kwijt = None, False, True

    def gelezen(self):
        with self._slot:
            self._staat["onleesbaar"] = []
            self._bewaar()

    # ---------- bewaken ----------
    def _lus(self):
        while not self._stop.wait(self.peil):
            try:
                self.ronde()
            except Exception:
                traceback.print_exc()
                self.probleem = "Het bewaken van de map ging mis. De app probeert het steeds opnieuw."

    def ronde(self):
        """Eén controle van de map."""
        with self._slot:
            s = self._staat
            if not s["aan"]:
                return
            if self._vuil and not self._bewaar():
                self.probleem = SCHIJF
                return
        try:
            nu = _opnames(s["map"])
        except OSError:
            with self._slot:
                if self._staat is s:
                    self._tel, self._kwijt = {}, True
                    self.probleem = "De map is niet bereikbaar. De app gaat vanzelf verder als hij terug is."
            return
        if self._kwijt:
            self.probleem = None
        self._rondes += 1
        if self._kwijt or self._rondes % GEDULD == 0:
            self._kwijt = False
            self._herstel_tekst(s["map"])
        nieuw = self._nieuwe(s, nu)
        tel, problemen = {}, []
        for naam in nieuw:
            pad = Path(s["map"]) / naam
            try:  # niet uit de maplijst: die loopt bij Windows achter zolang een bestand nog open is
                st = os.stat(pad)
            except OSError:
                continue
            merk = (st.st_size, st.st_mtime_ns)
            vorig, n = self._tel.get(naam, (None, 0))
            n = n + 1 if vorig == merk else 1
            tel[naam] = (merk, n)
            if n < STABIEL or not merk[0]:
                continue
            if self._stop.is_set() or self._staat is not s:
                return
            if self.kern.opname:  # tijdens een opname krijgt de microfoon alle ruimte
                continue
            if p := self._neem(s, pad, merk, n):
                problemen.append(p)
        with self._slot:
            if self._staat is s:
                self._tel, self.probleem = tel, problemen[0] if problemen else None

    def _nieuwe(self, s, nu):
        """Namen van bestanden die nog niet gezien zijn, oudste eerst."""
        uit, gewijzigd = [], False
        aanwezig = {_sleutel(naam) for naam in nu}
        with self._slot:
            gezien = s["gezien"]
            for naam, merk in sorted(nu.items(), key=lambda x: x[1][1]):
                k, merk = _sleutel(naam), list(merk)
                g = gezien.get(k)
                if g == merk:
                    continue
                # Alleen de tijd anders (synchroniseren, titel in mp3 aangepast) of hernoemd: zelfde opname.
                # Een andere grootte onder dezelfde naam is een nieuwe opname.
                if g[0] == merk[0] if g else any(v == merk and a not in aanwezig for a, v in gezien.items()):
                    gezien[k], gewijzigd = merk, True
                else:
                    uit.append(naam)
            if gewijzigd and self._staat is s:
                self._bewaar()
        return uit

    def _neem(self, s, pad, merk, n):
        """Voegt één bestand toe. Geeft een melding als dat nu niet lukt en later opnieuw moet."""
        try:
            _proef(pad)
        except OSError:
            return f"{pad.name} is nog in gebruik of niet te openen. De app blijft het proberen." if n >= GEDULD else None
        bewaakt = [_sleutel(pad.name), *merk]
        with self._slot:
            if self._staat is not s:
                return None
            s["bezig"] = bewaakt  # eerst opschrijven, zodat uitval hierna geen dubbel gesprek geeft
            if not self._bewaar():
                return SCHIJF
        inst, onleesbaar = self.kern.opslag.instellingen(), False
        try:
            self.kern.voeg_toe(pad, title=pad.stem, createdAt=merk[1] // 10**6, taal=inst["taal"], hotwords=inst["hotwords"],
                               consentAt=s["consentAt"], bronmap=s["map"], bewaakt=bewaakt)
        except Opslagfout as e:
            return str(e)
        except Exception:
            traceback.print_exc()
            try:
                _proef(pad)
                st = os.stat(pad)
            except OSError:  # map viel net weg
                return None
            if (st.st_size, st.st_mtime_ns) != merk:
                return None
            onleesbaar = True
        with self._slot:
            nu = self._staat  # kan intussen uit- en aangezet zijn
            if nu["map"] == s["map"]:
                nu["gezien"][bewaakt[0]] = bewaakt[1:]
                nu["bezig"] = None
                if onleesbaar:
                    nu["onleesbaar"] = [*nu["onleesbaar"], pad.name][-20:]
                self._bewaar()
        return None

    def _herstel_tekst(self, map_):
        """Was de map even weg toen een gesprek klaar was, dan komt het tekstbestand er alsnog."""
        fout = False
        for m in self.kern.opslag.alle():
            if m.get("bewaakt") and m["bronmap"] == map_ and m["status"] == "klaar" and m.get("tekststaat") == "fout":
                try:
                    fout |= self.kern.ververs_tekst(m["id"]).get("tekststaat") == "fout"
                except (KeyError, OSError):
                    continue
        self._tekstfout = fout

    def sluit(self):
        self._stop.set()
        self._draad.join(timeout=3)
