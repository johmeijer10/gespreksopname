"""Verbindt opnemen, de wachtrij en uitschrijven."""
import threading
import time
import traceback

from . import geluid
from .bewaker import Bewaker, Opslagfout
from .herkennen import Herkenner, hernummer, maak_alineas, sprekers_uit_kanalen
from .modellen import Modellen
from .opslag import Opslag
from .tekst import werk_bestand_bij


class Gestopt(Exception):
    pass


class Kern:
    def __init__(self, basis, modelmap=None, peil=None):
        self.opslag = Opslag(basis)
        self.modellen = Modellen(modelmap or self.opslag.basis / "modellen")
        self.herkenner = Herkenner(self.modellen)
        self.opname = None
        self.opname_id = None
        self.bezig = None  # {"id", "deel" 0..1, "stap", "rest" in seconden}
        self._wek = threading.Event()
        self._stop = threading.Event()
        self._annuleer = set()
        self._slot = threading.RLock()
        for m in self.opslag.alle():
            if m["status"] == "opname":  # app of laptop viel uit tijdens de opname
                self._rond_af(m["id"])
            elif m["status"] == "bezig":
                self.opslag.wijzig(m["id"], status="wacht")
            elif m["status"] == "nieuw" and m.get("bewaakt"):  # half toegevoegd; de bewaker pakt het bestand opnieuw op
                try:
                    self.opslag.verwijder(m["id"])
                except OSError:
                    traceback.print_exc()
        self._ruim_op()
        self.bewaker = Bewaker(self, peil)
        self._draad = threading.Thread(target=self._werk, daemon=True)
        self._draad.start()
        self._wek.set()

    # ---------- opnemen ----------
    def start_opname(self, **velden):
        with self._slot:
            if self.opname:
                raise RuntimeError("Er loopt al een opname.")
            m = self.opslag.nieuw(status="opname", **velden)
            try:
                self.opname = geluid.Opname(self.opslag.audio(m["id"]), self.opslag.instellingen()["microfoon"] or None)
            except Exception as e:
                self.opslag.verwijder(m["id"])
                raise RuntimeError("De microfoon start niet. Controleer of hij is aangesloten en of apps hem mogen gebruiken "
                                   "(Windows-instellingen, Privacy en beveiliging, Microfoon).") from e
            self.opname_id = m["id"]
            return m

    def markeer(self):
        with self._slot:
            m = self.opslag.lees(self.opname_id)
            return self.opslag.wijzig(m["id"], markeringen=[*m["markeringen"], round(self.opname.seconden, 1)])

    def stop_opname(self):
        with self._slot:
            if not self.opname:
                raise RuntimeError("Er loopt geen opname.")
            self.opname.stop()
            id_, self.opname, self.opname_id = self.opname_id, None, None
        return self._rond_af(id_)

    def _rond_af(self, id_):
        try:
            mono, _ = geluid.lees(self.opslag.audio(id_))
            m = self.opslag.wijzig(id_, status="wacht", durationMs=int(len(mono) / geluid.SR * 1000), golf=geluid.golfvorm(mono))
        except Exception:
            m = self.opslag.wijzig(id_, status="fout", fout="In deze opname zit geen geluid.")
        self._wek.set()
        return m

    # ---------- bestand toevoegen ----------
    def voeg_toe(self, pad, **velden):
        mono, stereo = geluid.lees(pad)
        extra = {"kanalen": sprekers_uit_kanalen(stereo)} if stereo is not None else {}
        m = None
        try:
            m = self.opslag.nieuw(status="nieuw", durationMs=int(len(mono) / geluid.SR * 1000), golf=geluid.golfvorm(mono), **extra, **velden)
            geluid.schrijf_wav(self.opslag.audio(m["id"]), mono)
            m = self.opslag.wijzig(m["id"], status="wacht")
        except OSError as e:
            if m:
                try:
                    self.opslag.verwijder(m["id"])
                except OSError:
                    traceback.print_exc()
            raise Opslagfout(f"Opslaan lukt niet: {e.strerror or e}") from e
        self._wek.set()
        return m

    # ---------- bewerken ----------
    def ververs_tekst(self, id_):
        """Houdt het tekstbestand naast de opname gelijk met de app."""
        with self.opslag.slot:
            m = self.opslag.lees(id_)
            nieuw = werk_bestand_bij(m) if m["status"] == "klaar" and m["transcript"]["paragraphs"] else {}
            return self.opslag.wijzig(id_, **nieuw) if any(m.get(k) != v for k, v in nieuw.items()) else m

    def opnieuw(self, id_, **velden):
        self._annuleer_en_wacht(id_)
        m = self.opslag.wijzig(id_, status="wacht", fout=None, transcript={"paragraphs": []}, speakerNames=[], gecontroleerd=[],
                               **velden)
        self._wek.set()
        return m

    def verwijder(self, id_):
        if id_ == self.opname_id:
            self.opname.stop()
            self.opname = self.opname_id = None
        self._annuleer_en_wacht(id_)
        self.opslag.verwijder(id_)

    def knip(self, id_, van, tot):
        """Verwijdert alles buiten van–tot uit audio en tekst, definitief."""
        m = self.opslag.lees(id_)
        if m["status"] != "klaar":
            raise RuntimeError("Knippen kan pas als het gesprek is uitgeschreven.")
        mono, _ = geluid.lees(self.opslag.audio(id_))
        duur = len(mono) / geluid.SR
        van, tot = max(0.0, van), min(duur, tot)
        if tot - van < 1:
            raise RuntimeError("Er blijft dan niets over.")
        rest = mono[int(van * geluid.SR): int(tot * geluid.SR)]
        al = [{**p, "start": round(max(0, p["start"] - van), 2), "end": round(p["end"] - van, 2)}
              for p in m["transcript"]["paragraphs"] if p["end"] > van and p["start"] < tot]
        kan = [[max(0, a - van), min(tot, b) - van, k] for a, b, k in m.get("kanalen") or [] if b > van and a < tot]
        geluid.schrijf_wav(self.opslag.audio(id_), rest)
        self.opslag.wijzig(
            id_, transcript={**m["transcript"], "paragraphs": al}, golf=geluid.golfvorm(rest),
            durationMs=int(len(rest) / geluid.SR * 1000), trimmed={"at": int(time.time() * 1000)},
            markeringen=[round(t - van, 1) for t in m["markeringen"] if van <= t <= tot],
            **({"kanalen": kan} if m.get("kanalen") else {}))
        return self.ververs_tekst(id_)

    # ---------- wachtrij ----------
    def _ruim_op(self):
        self._opgeruimd = time.time()
        try:
            self.opslag.ruim_op()
        except OSError:  # bestand nog in gebruik; volgend uur opnieuw
            traceback.print_exc()

    def _annuleer_en_wacht(self, id_):
        if self.bezig and self.bezig["id"] == id_:
            self._annuleer.add(id_)
            while self.bezig and self.bezig["id"] == id_:
                time.sleep(0.1)
            self._annuleer.discard(id_)

    def _werk(self):
        while not self._stop.is_set():
            if time.time() - self._opgeruimd > 3600:  # ook als de app dagen openstaat
                self._ruim_op()
            wacht = [m for m in self.opslag.alle() if m["status"] == "wacht"]
            if not wacht or self.opname:  # tijdens een opname krijgt de microfoon alle ruimte
                self._wek.wait(2)
                self._wek.clear()
                continue
            # Wat iemand zelf toevoegt of opneemt, gaat voor op de bewaakte map.
            m = ([x for x in wacht if not x.get("bewaakt")] or wacht)[-1]
            geluid.houd_wakker(True)
            self.bezig = {"id": m["id"], "deel": 0, "stap": "Voorbereiden", "rest": None}
            try:
                self._schrijf_uit(m)
            except Gestopt:
                pass
            except Exception as e:
                traceback.print_exc()
                try:
                    self.opslag.wijzig(m["id"], status="fout", fout=str(e) or type(e).__name__)
                except (KeyError, OSError):
                    pass
            finally:
                self.bezig = None
                geluid.houd_wakker(False)

    def _controleer(self, id_):
        if id_ in self._annuleer or self._stop.is_set():
            raise Gestopt

    def _schrijf_uit(self, m):
        id_, taal = m["id"], m["taal"]
        self.opslag.wijzig(id_, status="bezig", fout=None)
        mono, _ = geluid.lees(self.opslag.audio(id_))
        duur = len(mono) / geluid.SR
        self.bezig.update(stap="Model laden")
        # Het Friese model is zonder woordenlijst getraind; daar helpt hij niet.
        woorden = m["hotwords"] if taal == "nl" else []
        self.herkenner._laad(taal)
        t0, stukken = time.time(), []
        self.bezig.update(stap="Uitschrijven")
        for ws, vlag, tot in self.herkenner.schrijf_uit(mono, taal, 0, woorden):
            self._controleer(id_)
            stukken.append((ws, vlag))
            deel = min(1, tot / duur)
            verstreken = time.time() - t0
            self.bezig.update(deel=round(deel * 0.85, 3),
                              rest=round(verstreken / deel * (1 - deel) + duur * 0.1) if verstreken > 8 else None)
            self.opslag.wijzig(id_, transcript={"paragraphs": maak_alineas(stukken)})
        self._controleer(id_)
        info, beurten = {}, None
        if m.get("kanalen"):
            beurten, info = m["kanalen"], {"split": True}
        elif m["aantal"] != 1 and stukken:
            self.bezig.update(stap="Sprekers herkennen", deel=0.87, rest=None)
            try:
                beurten, info = self.herkenner.sprekers(mono, m["aantal"]), {"diarized": True}
            except Exception as e:
                traceback.print_exc()
                info = {"sprekersfout": str(e) or type(e).__name__}
        self._controleer(id_)
        al = maak_alineas(stukken, beurten)
        if info.get("diarized"):
            hernummer(al)
        with self.opslag.slot:  # samen, zodat het scherm nooit 'klaar' zonder tekstbestand ziet
            self.opslag.wijzig(id_, status="klaar", transcript={"paragraphs": al, **info}, rekentijd=round(time.time() - t0))
            self.ververs_tekst(id_)

    def sluit(self):
        if self.opname:
            self.stop_opname()
        self._stop.set()
        self._wek.set()
        self.bewaker.sluit()
        self._draad.join(timeout=3)
