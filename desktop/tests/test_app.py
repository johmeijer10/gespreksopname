import io
import json
import time

import numpy as np
import pytest
from conftest import wacht_op

from gespreksopname import geluid
from gespreksopname.herkennen import hernummer, maak_alineas, ontdubbel, sprekers_uit_kanalen
from gespreksopname.kern import Kern
from gespreksopname.server import maak_app

TOON = (np.sin(np.arange(16000 * 4) / 20) * 0.3).astype("float32")


@pytest.fixture
def client(kern):
    c = maak_app(kern, "s", None).test_client()
    c.environ_base.update({"HTTP_X_SLEUTEL": "s", "HTTP_HOST": "127.0.0.1"})
    return c


def voeg_toe(client, tmp_path, **v):
    geluid.schrijf_wav(tmp_path / "in.wav", TOON)
    r = client.post("/api/bestand", data={"velden": json.dumps({"title": "Proef", "consentAt": 1, **v}),
                                          "bestand": (io.BytesIO((tmp_path / "in.wav").read_bytes()), "in.wav")})
    assert r.status_code == 200, r.json
    return r.json["id"]


def test_opnemen_pauzeren_markeren_en_uitschrijven(client, kern):
    assert client.post("/api/opname/start", json={"title": "x"}).status_code == 400  # zonder toestemming
    id_ = client.post("/api/opname/start", json={"title": "x", "consentAt": 1}).json["id"]
    assert client.post("/api/opname/start", json={"title": "y", "consentAt": 1}).status_code == 400
    time.sleep(0.8)
    client.post("/api/opname/markeer", json={})
    client.post("/api/opname/pauze", json={})
    time.sleep(0.2)
    a = kern.opname.seconden
    time.sleep(0.4)
    assert kern.opname.seconden == a
    client.post("/api/opname/stop", json={})
    m = wacht_op(kern, id_)
    assert 500 < m["durationMs"] < 1500 and len(m["markeringen"]) == 1
    assert [p["speaker"] for p in m["transcript"]["paragraphs"]] == [0, 1]


def test_uitval_tijdens_opname_bewaart_het_geluid(tmp_path, monkeypatch, kern):
    m = kern.opslag.nieuw(status="opname")
    with open(kern.opslag.audio(m["id"]), "wb") as f:  # kop loopt achter, zoals na een plotselinge uitval
        f.write(geluid._kop(16000, 0) + (TOON * 32767).astype("<i2").tobytes())
    kern._rond_af(m["id"])
    assert wacht_op(kern, m["id"])["durationMs"] == 4000


def test_onderbroken_uitschrijven_gaat_na_herstart_verder(tmp_path, kern, client):
    id_ = voeg_toe(client, tmp_path)
    wacht_op(kern, id_)
    kern.sluit()
    kern.opslag.wijzig(id_, status="bezig")
    k2 = Kern(tmp_path)
    try:
        wacht_op(k2, id_)
    finally:
        k2.sluit()


def test_knippen_verwijdert_audio_en_tekst(client, kern, tmp_path):
    id_ = voeg_toe(client, tmp_path)
    wacht_op(kern, id_)
    m = client.post(f"/api/gesprek/{id_}/knip", json={"van": 1.95, "tot": 9}).json
    assert [p["text"] for p in m["transcript"]["paragraphs"]] == ["Zin 2. Zin 3."]
    assert abs(len(geluid.lees(kern.opslag.audio(id_))[0]) / 16000 - 2.05) < 0.05


def test_bewaartermijn(client, kern, tmp_path):
    oud, vast, nieuw = (voeg_toe(client, tmp_path) for _ in range(3))
    for i in (oud, vast, nieuw):
        wacht_op(kern, i)
    kern.opslag.wijzig(oud, toegevoegd=0)
    kern.opslag.wijzig(vast, toegevoegd=0, bewaren=True)
    assert kern.opslag.ruim_op() == 1
    assert {m["id"] for m in kern.opslag.alle()} == {vast, nieuw}


def test_opruimen_gaat_door_als_de_app_open_blijft(client, kern, tmp_path):
    oud, nieuw = voeg_toe(client, tmp_path), voeg_toe(client, tmp_path)
    for i in (oud, nieuw):
        wacht_op(kern, i)
    assert kern.opslag.instellingen()["bewaardagen"] == 7
    dag = 86400_000
    kern.opslag.wijzig(oud, toegevoegd=int(time.time() * 1000) - 8 * dag)
    kern.opslag.wijzig(nieuw, toegevoegd=int(time.time() * 1000) - 6 * dag)
    kern._opgeruimd = 0
    kern._wek.set()
    for _ in range(60):
        if len(kern.opslag.alle()) == 1:
            break
        time.sleep(0.05)
    assert [m["id"] for m in kern.opslag.alle()] == [nieuw]


def test_alleen_met_sleutel_en_eigen_adres(client):
    assert client.get("/api/status").status_code == 200
    assert client.get("/api/status", headers={"X-Sleutel": "fout"}).status_code == 403
    assert client.get("/", headers={"Host": "kwaad.nl"}).status_code == 403
    assert client.get("/api/gesprek/..%2f..").status_code == 404
    assert client.get("/js/export.js").status_code == 200
    assert client.get("/bestaatniet.png").status_code == 404


def test_onleesbaar_bestand_geeft_nette_fout(client, kern):
    r = client.post("/api/bestand", data={"velden": '{"consentAt":1}', "bestand": (io.BytesIO(b"geen audio"), "x.wma")})
    assert r.status_code == 400 and "niet te lezen" in r.json["fout"]
    assert kern.opslag.alle() == [] and not list(kern.opslag.basis.glob("*.wma"))


def test_verwijderen(client, kern, tmp_path):
    id_ = voeg_toe(client, tmp_path)
    assert client.delete(f"/api/gesprek/{id_}").status_code == 200
    assert client.get(f"/api/gesprek/{id_}").status_code == 404


def test_lussen_worden_ingekort():
    assert ontdubbel("nou ja ja ja ja ja ja goed") == ("nou ja goed", True)
    assert ontdubbel("ja ja, dat is goed") == ("ja ja, dat is goed", False)
    assert ontdubbel("dat is zo " * 6) == ("dat is zo", True)


def test_alineas_volgen_de_sprekers():
    ws = [{"s": i, "e": i + 0.5, "t": f" w{i}.", "p": 1} for i in range(4)]
    al = hernummer(maak_alineas([(ws, None)], [(0, 2, 7), (2, 9, 3)]))
    assert [(p["speaker"], p["text"]) for p in al] == [(0, "w0. w1."), (1, "w2. w3.")]


def test_stereo_telefoonopname():
    st = np.zeros((2, 16000 * 4), "float32")
    st[0, :32000], st[1, 32000:] = TOON[:32000], TOON[32000:]
    assert [k for *_, k in sprekers_uit_kanalen(st)] == [0, 1]


@pytest.fixture
def venster(kern, tmp_path):
    """App met nagemaakte Windows-vensters. Geeft (client, map met dijkstra.mp3)."""
    m = tmp_path / "Inbox schade"
    m.mkdir()
    geluid.schrijf_wav(m / "dijkstra.wav", TOON)
    c = maak_app(kern, "s", lambda naam: str(m / naam)[:-4], lambda: [str(m / "dijkstra.wav")]).test_client()
    c.environ_base.update({"HTTP_X_SLEUTEL": "s", "HTTP_HOST": "127.0.0.1"})
    return c, m


def kies(c, kern, **v):
    k = c.post("/api/kies", json={}).json[0]
    r = c.post("/api/bestand", data={"keuze": k["keuze"], "velden": json.dumps({"title": "dijkstra", "consentAt": 1, **v})})
    assert r.status_code == 200, r.json
    assert c.post("/api/bestand", data={"keuze": k["keuze"], "velden": '{"consentAt":1}'}).status_code == 400  # nummer werkt één keer
    wacht_op(kern, r.json["id"])
    for _ in range(50):
        m = kern.opslag.lees(r.json["id"])
        if m.get("tekststaat"):
            return m
        time.sleep(0.05)
    raise AssertionError(m)


def test_tekstbestand_komt_naast_de_opname_en_blijft_actueel(venster, kern):
    c, m = venster
    g = kies(c, kern)
    pad = m / (g["tekstpad"].replace("\\", "/").rsplit("/", 1)[1])
    assert pad.exists() and pad.name.endswith(" dijkstra.txt")
    t = pad.read_text(encoding="utf-8-sig")
    assert t.startswith("dijkstra\nDatum: ") and "Soort gesprek" not in t and "[00:00:02] Spreker 2: Zin 2. Zin 3." in t
    c.post(f"/api/gesprek/{g['id']}", json={"speakerNames": ["Johannes", "Klant"]})
    assert "Klant: Zin 2." in pad.read_text(encoding="utf-8-sig")
    assert c.get(f"/api/gesprek/{g['id']}/tekst").json["tekst"] == pad.read_text(encoding="utf-8-sig")


def test_bestaand_aangepast_of_verplaatst_bestand_blijft_ongemoeid(venster, kern):
    c, m = venster
    een, twee = kies(c, kern), kies(c, kern)
    assert twee["tekstpad"].endswith(" dijkstra (2).txt")
    from pathlib import Path
    a, b = Path(een["tekstpad"]), Path(twee["tekstpad"])
    a.write_text("eigen notitie")
    b.rename(m / "klant.txt")
    assert c.post(f"/api/gesprek/{een['id']}", json={"title": "x"}).json["tekststaat"] == "aangepast"
    assert a.read_text() == "eigen notitie"
    assert c.post(f"/api/gesprek/{twee['id']}", json={"title": "x"}).json["tekststaat"] == "weg"
    assert not b.exists()


def test_opslaan_vult_txt_aan_en_koppelt_het_bestand(venster, kern, tmp_path):
    c, m = venster
    id_ = voeg_toe(c, tmp_path)
    wacht_op(kern, id_)
    pad = c.post(f"/api/gesprek/{id_}/bewaar/tekst", json={}).json["pad"]
    assert pad.endswith(" Proef.txt")
    c.post(f"/api/gesprek/{id_}", json={"title": "Nieuwe titel"})
    assert open(pad, encoding="utf-8-sig").read().startswith("Nieuwe titel\n")
    assert c.post(f"/api/gesprek/{id_}/bewaar/audio", json={}).json["pad"].endswith(".wav")


def test_bestandstypen_zijn_geldig_voor_het_windows_venster():
    import re
    from pathlib import Path
    from webview.util import parse_file_type
    bron = (Path(__file__).parents[1] / "gespreksopname" / "__main__.py").read_text(encoding="utf-8")
    soorten = re.findall(r'"([^"]+ \(\*[^"]+\))"', bron)
    assert len(soorten) == 4
    for s in soorten:
        parse_file_type(s)
