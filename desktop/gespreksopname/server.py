"""Lokale webserver voor het venster. Luistert alleen op dit apparaat en vraagt bij elk verzoek een sleutel."""
import hmac
import os
import re
import secrets
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

from flask import Flask, Response, abort, jsonify, request, send_file, send_from_directory

from . import __version__, geluid, tekst

HIER = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
UI = HIER / "ui"
GEDEELD = HIER if hasattr(sys, "_MEIPASS") else HIER.parent.parent  # js/ en vendor/ van de webversie
VELDEN = {"title", "participants", "vocab", "speakerNames", "transcript", "bewaren", "gecontroleerd", "createdAt"}
START = {"title", "taal", "aantal", "participants", "vocab", "hotwords", "consentAt", "createdAt", "employee"}


def maak_app(kern, sleutel=None, bewaar_als=None, kies_audio=None, kies_map=None):
    gekozen = {}  # nummer -> pad; het venster krijgt alleen nummers, zodat het geen willekeurige bestanden kan opvragen
    mappen = {}  # hetzelfde voor de map om te bewaken
    app = Flask(__name__, static_folder=None)
    app.config["SLEUTEL"] = sleutel or secrets.token_urlsafe(24)

    @app.before_request
    def controle():
        if request.host.split(":")[0] not in ("127.0.0.1", "localhost"):
            abort(403)
        if request.path.startswith("/api/"):
            kreeg = request.headers.get("X-Sleutel") or request.args.get("sleutel", "")
            if not hmac.compare_digest(kreeg.encode(), app.config["SLEUTEL"].encode()):
                abort(403)

    @app.after_request
    def koppen(r):
        r.headers["Cache-Control"] = "no-store"
        r.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data:"
        return r

    @app.errorhandler(KeyError)
    def weg(_):
        return jsonify(fout="Dit gesprek bestaat niet meer."), 404

    @app.errorhandler(RuntimeError)
    @app.errorhandler(ValueError)
    def mis(e):
        return jsonify(fout=str(e)), 400

    @app.errorhandler(OSError)
    def schijf(e):
        app.logger.exception("Schijffout bij %s", request.path)
        return jsonify(fout=f"Lezen of schrijven lukt niet: {e}"), 500

    @app.get("/")
    def index():
        return send_from_directory(UI, "index.html")

    @app.get("/<path:pad>")
    def statisch(pad):
        if re.fullmatch(r"(js|vendor)/[\w.]+\.js", pad):
            return send_from_directory(GEDEELD, pad)
        return send_from_directory(UI, pad)

    @app.get("/api/status")
    def status():
        o = kern.opname
        return jsonify(
            versie=__version__, kiezer=kies_audio is not None, mapkiezer=kies_map is not None, bewaken=kern.bewaker.status(), bezig=kern.bezig, download=kern.modellen.bezig,
            modellen={n: kern.modellen.aanwezig(n) for n in ("nl", "fy")},
            opname=o and {"id": kern.opname_id, "sec": round(o.seconden, 1), "niveau": o.niveau, "pauze": o.gepauzeerd,
                          "stil": round(geluid.time.time() - o.stil_sinds), "fout": o.fout or (None if o.leeft() else "De microfoon is weggevallen. Stop de opname; wat er is, blijft bewaard.")},
            gesprekken=[{k: m.get(k) for k in ("id", "title", "taal", "createdAt", "toegevoegd", "durationMs", "status", "fout", "bewaren", "teControleren")}
                        for m in kern.opslag.alle()])

    @app.route("/api/instellingen", methods=["GET", "POST"])
    def instellingen():
        if request.method == "POST":
            kern.opslag.zet_instellingen(request.get_json())
        return jsonify({**kern.opslag.instellingen(), "microfoons": geluid.microfoons(), "map": str(kern.opslag.basis)})

    @app.post("/api/bewaken")
    def bewaken():
        v = request.get_json()
        nr = v.get("keuze")
        if nr and nr not in mappen:
            raise ValueError("Kies de map opnieuw.")
        kern.bewaker.zet(v.get("aan") is True, mappen[nr] if nr else None, v.get("bevestigd") is True)
        mappen.clear()
        return jsonify(kern.bewaker.status())

    @app.post("/api/bewaken/kies")
    def kies_bewaakte_map():
        if kies_map is None:
            raise RuntimeError("Een map kiezen kan alleen in het venster van de app.")
        pad = kies_map()
        if not pad:
            return jsonify(keuze=None)
        nr = secrets.token_hex(8)
        mappen[nr] = str(Path(pad))
        return jsonify(keuze=nr, map=mappen[nr])

    @app.post("/api/bewaken/gelezen")
    def melding_gelezen():
        kern.bewaker.gelezen()
        return jsonify(kern.bewaker.status())

    @app.post("/api/opname/<wat>")
    def opname(wat):
        if wat == "start":
            v = {k: x for k, x in request.get_json().items() if k in START}
            if not v.get("consentAt"):
                raise ValueError("Vraag eerst toestemming voor de opname.")
            return jsonify(kern.start_opname(**v))
        if wat == "stop":
            return jsonify(kern.stop_opname())
        if not kern.opname:
            raise RuntimeError("Er loopt geen opname.")
        if wat == "pauze":
            kern.opname.gepauzeerd = not kern.opname.gepauzeerd
        elif wat == "markeer":
            kern.markeer()
        else:
            abort(404)
        return jsonify(ok=True)

    @app.post("/api/kies")
    def kies():
        uit = []
        for pad in kies_audio() or []:
            nr = secrets.token_hex(8)
            gekozen[nr] = Path(pad)
            uit.append({"keuze": nr, "name": Path(pad).name, "lastModified": int(os.path.getmtime(pad) * 1000)})
        return jsonify(uit)

    def lees_in(pad, **v):
        try:
            return jsonify(kern.voeg_toe(pad, **v))
        except (ValueError, OSError) as e:
            raise ValueError(f"Dit bestand is niet te lezen als audio ({type(e).__name__}).") from e

    @app.post("/api/bestand")
    def bestand():
        import json
        v = {k: x for k, x in json.loads(request.form["velden"]).items() if k in START}
        if not v.get("consentAt"):
            raise ValueError("Bevestig eerst dat er toestemming is voor de opname.")
        if request.form.get("keuze"):
            pad = gekozen.pop(request.form["keuze"], None)
            if pad is None:
                raise ValueError("Kies het bestand opnieuw.")
            kern.bewaker.ken(pad)  # staat het in de bewaakte map, dan niet nog eens vanzelf
            return lees_in(pad, bronmap=str(pad.parent), **v)
        f = request.files["bestand"]
        fd, pad = tempfile.mkstemp(suffix=Path(f.filename or "").suffix[:8], dir=kern.opslag.basis)
        os.close(fd)
        try:
            f.save(pad)
            return lees_in(pad, **v)
        finally:
            os.unlink(pad)

    @app.route("/api/gesprek/<id_>", methods=["GET", "POST", "DELETE"])
    def gesprek(id_):
        if request.method == "DELETE":
            kern.verwijder(id_)
            return jsonify(ok=True)
        if request.method == "POST":
            v = {k: x for k, x in request.get_json().items() if k in VELDEN | {"teControleren"}}
            if "transcript" in v and kern.opslag.lees(id_)["status"] != "klaar":
                raise RuntimeError("De tekst is nog niet klaar.")
            kern.opslag.wijzig(id_, **v)
            if v.keys() & {"title", "transcript", "speakerNames"}:
                return jsonify(kern.ververs_tekst(id_))
        return jsonify(kern.opslag.lees(id_))

    @app.post("/api/gesprek/<id_>/opnieuw")
    def opnieuw(id_):
        v = {k: x for k, x in request.get_json().items() if k in ("taal", "aantal")}
        return jsonify(kern.opnieuw(id_, **v))

    @app.post("/api/gesprek/<id_>/knip")
    def knip(id_):
        v = request.get_json()
        return jsonify(kern.knip(id_, float(v["van"]), float(v["tot"])))

    @app.get("/api/gesprek/<id_>/audio")
    def audio(id_):
        return send_file(kern.opslag.audio(id_), mimetype="audio/wav", conditional=True)

    @app.get("/api/gesprek/<id_>/tekst")
    def als_tekst(id_):
        return jsonify(tekst=tekst.maak_tekst(kern.opslag.lees(id_)))

    @app.post("/api/gesprek/<id_>/bewaar/<wat>")
    def bewaar(id_, wat):
        """Slaat op via het gewone Windows-venster 'Opslaan als', met naam en bestandstype al ingevuld."""
        m = kern.opslag.lees(id_)
        ext = {"tekst": ".txt", "audio": ".wav"}[wat]
        naam = str(Path(tekst.bestandsnaam(m)).with_suffix("")) + ext
        if bewaar_als is None:  # zonder venster: gewone download
            data = tekst.maak_tekst(m).encode() if wat == "tekst" else kern.opslag.audio(id_).read_bytes()
            return Response(data, mimetype="application/octet-stream", headers={"X-Naam": quote(naam)})
        pad = bewaar_als(naam)
        if not pad:
            return jsonify(pad=None)
        pad = str(pad) if str(pad).lower().endswith(ext) else f"{pad}{ext}"
        if wat == "audio":
            Path(pad).write_bytes(kern.opslag.audio(id_).read_bytes())
            kern.bewaker.ken(pad)
        else:
            kern.opslag.wijzig(id_, **tekst.bewaar_als(m, pad))
        return jsonify(pad=pad)

    return app
