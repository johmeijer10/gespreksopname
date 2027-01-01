"""De bewaakte map. De controles worden met de hand gezet (ronde), zodat de tests snel en voorspelbaar zijn."""
import errno
import os
import re
import shutil
import sys
import time
from pathlib import Path

import pytest
from conftest import wacht_op
from test_app import TOON

from gespreksopname import bewaker, geluid
from gespreksopname import kern as kernmodule
from gespreksopname.kern import Kern
from gespreksopname.server import maak_app


class Proef:
    """App met een bewaakte map en een nagemaakt mapvenster."""

    def __init__(self, tmp_path, monkeypatch):
        from conftest import NepHerkenner
        monkeypatch.setattr(kernmodule, "Herkenner", lambda _: NepHerkenner())
        self.data, self.map = tmp_path / "data", tmp_path / "Opnames"
        self.map.mkdir()
        self.keuze = self.map
        self.open()

    def open(self, peil=3600):
        self.kern = Kern(self.data, peil=peil)
        self.c = maak_app(self.kern, "s", lambda naam: str(self.map / naam), lambda: [str(self.map / "zelf.wav")],
                          lambda: self.keuze and str(self.keuze)).test_client()
        self.c.environ_base.update({"HTTP_X_SLEUTEL": "s", "HTTP_HOST": "127.0.0.1"})

    def herstart(self):
        self.kern.sluit()
        self.open()

    def zet(self, aan=True, bevestigd=True, kies=True):
        k = self.c.post("/api/bewaken/kies", json={}).json["keuze"] if kies else None
        return self.c.post("/api/bewaken", json={"aan": aan, "keuze": k, "bevestigd": bevestigd})

    def maak(self, naam, n=4, map_=None):
        pad = (map_ or self.map) / naam
        geluid.schrijf_wav(pad, TOON[:16000 * n])
        return pad

    def rondes(self, n=bewaker.STABIEL + 1):
        for _ in range(n):
            self.kern.bewaker.ronde()

    @property
    def titels(self):
        return sorted(m["title"] for m in self.kern.opslag.alle())

    @property
    def status(self):
        return self.c.get("/api/status").json["bewaken"]

    def klaar(self, titel):
        return wacht_op(self.kern, next(m["id"] for m in self.kern.opslag.alle() if m["title"] == titel))


@pytest.fixture
def p(tmp_path, monkeypatch):
    x = Proef(tmp_path, monkeypatch)
    yield x
    x.kern.sluit()


def test_alleen_nieuwe_bestanden_met_tekst_ernaast(p):
    p.maak("oud.wav")
    (p.map / "sub").mkdir()
    assert p.zet().status_code == 200
    nieuw = p.maak("nieuw.WAV")
    p.maak("diep.wav", map_=p.map / "sub")
    for naam in ("x.wav.crdownload", "x.wav.part", "x.tmp", "x.pdf"):
        shutil.copy(nieuw, p.map / naam)
    os.utime(nieuw, (1_700_000_000, 1_700_000_000))
    voor = nieuw.read_bytes()
    p.c.post("/api/instellingen", json={"taal": "fy", "hotwords": ["Testwoord"]})
    p.rondes()
    assert p.titels == ["nieuw"]
    m = p.klaar("nieuw")
    assert m["createdAt"] == 1_700_000_000_000 and m["taal"] == "fy" and m["hotwords"] == ["Testwoord"] and m["aantal"] == 2
    assert abs(m["consentAt"] - time.time() * 1000) < 60_000
    assert Path(m["tekstpad"]).parent == p.map and Path(m["tekstpad"]).name.endswith(" nieuw.txt")
    assert Path(m["tekstpad"]).exists() and nieuw.read_bytes() == voor


def test_vanzelf_zonder_handmatige_controle(p):
    p.kern.sluit()
    p.open(peil=0.02)
    p.zet()
    p.maak("nieuw.wav")
    for _ in range(200):
        if p.titels:
            break
        time.sleep(0.02)
    p.klaar("nieuw")


def test_zonder_bevestiging_niet_aan(p):
    for v in (False, None, "ja"):
        assert p.zet(bevestigd=v).status_code == 400
    assert not p.status["aan"]
    assert p.c.post("/api/bewaken", json={"aan": True, "bevestigd": True}).status_code == 400  # nog geen map
    assert p.zet().status_code == 200
    assert p.zet(bevestigd=False).status_code == 200  # zelfde map, staat al aan
    p.keuze = p.map.parent / "Andere"
    p.keuze.mkdir()
    assert p.zet(bevestigd=False).status_code == 400  # andere opnames: opnieuw bevestigen
    assert p.status["map"] == str(p.map)


def test_map_komt_alleen_uit_het_mapvenster(p):
    for v in ({"map": str(p.map)}, {"keuze": str(p.map)}):
        assert p.c.post("/api/bewaken", json={"aan": True, "bevestigd": True, **v}).status_code == 400
    p.c.post("/api/instellingen", json={"map": str(p.map), "bewaken": {"aan": True}})
    assert p.status == {"aan": False, "map": None, "probleem": None, "onleesbaar": []}
    assert p.c.post("/api/bewaken", json={"aan": False}, headers={"X-Sleutel": "fout"}).status_code == 403
    assert p.c.post("/api/bewaken/kies", json={}, headers={"X-Sleutel": "fout"}).status_code == 403
    p.keuze = p.data
    assert p.zet().status_code == 400  # eigen gegevens van de app
    p.keuze = None  # geannuleerd
    assert p.c.post("/api/bewaken/kies", json={}).json == {"keuze": None}


def test_groeiend_bestand_wacht(p):
    p.zet()
    pad = p.maak("groeit.wav")
    heel = pad.read_bytes()
    for deel in range(1, 6):
        pad.write_bytes(heel[:len(heel) * deel // 5])
        p.rondes(bewaker.STABIEL - 1)
        assert p.titels == []
    (p.map / "leeg.wav").touch()
    p.rondes()
    assert p.titels == ["groeit"] and p.klaar("groeit")["durationMs"] == 4000


@pytest.mark.skipif(sys.platform != "win32", reason="delen van bestanden werkt zo alleen op Windows")
def test_bestand_dat_nog_open_staat_wacht(p):
    p.zet()
    pad = p.maak("open.wav")
    with open(pad, "ab"):
        p.rondes(bewaker.GEDULD + 1)
        assert p.titels == [] and "open.wav" in p.status["probleem"]
    p.rondes()
    assert p.titels == ["open"] and p.status["probleem"] is None


def test_niets_dubbel_na_herstart_en_verwijderen(p):
    p.zet()
    p.maak("een.wav")
    p.rondes()
    id_ = p.klaar("een")["id"]
    p.herstart()
    p.rondes()
    assert p.titels == ["een"]
    p.c.delete(f"/api/gesprek/{id_}")
    p.rondes()
    p.maak("twee.wav")
    p.rondes()
    p.kern.opslag.wijzig(p.klaar("twee")["id"], toegevoegd=0)
    assert p.kern.opslag.ruim_op() == 1
    p.herstart()
    p.rondes()
    assert p.titels == []


def test_hernoemd_of_alleen_andere_tijd_is_niet_nieuw(p):
    oud, tijd = p.maak("oud.wav"), p.maak("tijd.wav", 3)
    p.zet()
    oud.rename(p.map / "hernoemd.wav")
    os.utime(tijd, (1_700_000_000, 1_700_000_000))
    p.rondes()
    assert p.titels == []
    p.maak("oud.wav", 2)
    p.maak("tijd.wav", 1)  # overschreven door een andere opname
    p.rondes()
    assert p.titels == ["oud", "tijd"]


def test_bestand_dat_binnenkomt_terwijl_de_app_dicht_is(p):
    p.maak("oud.wav")
    p.zet()
    p.kern.sluit()
    p.maak("gemist.wav")
    p.open()
    p.rondes()
    assert p.titels == ["gemist"]


@pytest.mark.parametrize("moment", ["ervoor", "halverwege", "erna"])
def test_uitval_bij_toevoegen_geeft_geen_verlies_en_niets_dubbel(p, monkeypatch, moment):
    class Uitval(BaseException):
        pass

    def val_uit(*_, **__):
        raise Uitval

    p.zet()
    p.maak("een.wav")
    echt = p.kern.voeg_toe
    with monkeypatch.context() as mp:
        if moment == "ervoor":
            mp.setattr(p.kern, "voeg_toe", val_uit)
        elif moment == "halverwege":
            mp.setattr(geluid, "schrijf_wav", val_uit)
        else:
            mp.setattr(p.kern, "voeg_toe", lambda *a, **k: (echt(*a, **k), val_uit()))
        with pytest.raises(Uitval):
            p.rondes()
    p.herstart()
    p.rondes()
    assert p.titels == ["een"]
    p.klaar("een")


def test_onleesbaar_bestand_wordt_een_keer_gemeld(p):
    p.zet()
    kapot = p.map / "kapot.mp3"
    kapot.write_bytes(b"geen audio" * 50)
    os.utime(kapot, (1_700_000_000, 1_700_000_000))  # komt als eerste aan de beurt
    p.maak("goed.wav")
    p.rondes()
    assert p.titels == ["goed"] and p.status["onleesbaar"] == ["kapot.mp3"]
    p.herstart()
    p.rondes()
    assert p.status["onleesbaar"] == ["kapot.mp3"]
    assert p.c.post("/api/bewaken/gelezen", json={}).json["onleesbaar"] == []
    p.herstart()
    p.rondes()
    assert p.status["onleesbaar"] == [] and kapot.exists()


def test_volle_schijf_is_geen_onleesbaar_bestand(p, monkeypatch):
    def vol(*_):
        raise OSError(errno.ENOSPC, "schijf vol")

    p.zet()
    p.maak("een.wav")
    with monkeypatch.context() as mp:
        mp.setattr(geluid, "schrijf_wav", vol)
        p.rondes()
    assert p.titels == [] and "schijf vol" in p.status["probleem"] and not p.status["onleesbaar"]
    p.rondes(1)
    assert p.titels == ["een"] and p.status["probleem"] is None


def test_verdwenen_map_herstelt_zich(p):
    p.maak("oud.wav")
    p.zet()
    weg = p.map.with_name("weg")
    p.map.rename(weg)
    p.rondes()
    assert "niet bereikbaar" in p.status["probleem"] and p.status["aan"]
    p.maak("nieuw.wav", map_=weg)
    weg.rename(p.map)
    p.rondes()
    assert p.status["probleem"] is None and p.titels == ["nieuw"]


def test_tekstbestand_komt_alsnog_als_de_map_terug_is(p):
    p.zet()
    p.maak("een.wav")
    weg, echt = p.map.with_name("weg"), p.kern._schrijf_uit

    def map_valt_weg(m):
        p.map.rename(weg)
        echt(m)

    p.kern._schrijf_uit = map_valt_weg
    p.rondes(bewaker.STABIEL)
    assert p.klaar("een")["tekststaat"] == "fout"
    p.rondes(1)
    weg.rename(p.map)
    p.rondes(1)
    m = p.klaar("een")
    assert m["tekststaat"] == "goed" and Path(m["tekstpad"]).exists()


def test_uitzetten_stopt_en_opnieuw_aanzetten_slaat_over(p):
    p.zet()
    assert p.zet(aan=False, kies=False).status_code == 200
    p.maak("tussendoor.wav")
    p.rondes()
    assert p.titels == [] and not p.status["aan"] and p.status["map"] == str(p.map)
    assert p.zet(kies=False, bevestigd=False).status_code == 400
    assert p.zet(kies=False).status_code == 200
    p.rondes()
    assert p.titels == []


def test_andere_map_slaat_over_wat_daar_al_staat(p):
    p.zet()
    p.keuze = p.map.parent / "Andere"
    p.keuze.mkdir()
    p.maak("muziek.wav", map_=p.keuze)
    assert p.zet().status_code == 200
    p.maak("oude map.wav")
    p.maak("nieuw.wav", map_=p.keuze)
    p.rondes()
    assert p.titels == ["nieuw"]


def test_microfoon_gaat_voor(p):
    p.zet()
    id_ = p.c.post("/api/opname/start", json={"title": "gesprek", "consentAt": 1}).json["id"]
    p.maak("een.wav")
    p.rondes()
    assert p.titels == ["gesprek"]
    time.sleep(0.3)
    p.c.post("/api/opname/stop", json={})
    wacht_op(p.kern, id_)
    p.rondes()
    assert p.titels == ["een", "gesprek"]


def test_zelf_gekozen_of_uit_de_app_opgeslagen_gaat_niet_dubbel(p):
    p.zet()
    p.maak("zelf.wav")
    k = p.c.post("/api/kies", json={}).json[0]["keuze"]
    r = p.c.post("/api/bestand", data={"keuze": k, "velden": '{"title":"zelf","consentAt":1}'})
    p.klaar("zelf")
    assert Path(p.c.post(f"/api/gesprek/{r.json['id']}/bewaar/audio", json={}).json["pad"]).parent == p.map
    p.rondes()
    assert p.titels == ["zelf"]


def test_dezelfde_soorten_als_het_venster_om_te_kiezen():
    bron = (Path(__file__).parents[1] / "gespreksopname" / "__main__.py").read_text(encoding="utf-8")
    assert {f".{s}" for s in re.findall(r"\*\.(\w+)", re.search(r"Geluidsopnames \(([^)]+)\)", bron)[1])} == geluid.SOORTEN
