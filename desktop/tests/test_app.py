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
