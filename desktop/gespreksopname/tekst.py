"""Het gesprek als platte tekst: voor het klembord en voor het tekstbestand naast de opname."""
import hashlib
import re
from datetime import datetime
from pathlib import Path

SOORTEN = {"schade": "Schade", "hypotheek": "Hypotheek", "algemeen": "Algemeen"}
MAANDEN = "januari februari maart april mei juni juli augustus september oktober november december".split()


def _tijd(sec):
    s = max(0, round(sec or 0))
    return f"{s // 3600:02}:{s % 3600 // 60:02}:{s % 60:02}"


def spreker(m, k):
    if k < 0:
        return "Spreker ?"
    namen = m.get("speakerNames") or ([] if m["transcript"].get("diarized") else ["Medewerker", "Gesprekspartner"])
    return (namen[k] if k < len(namen) else None) or f"Spreker {k + 1}"


def maak_tekst(m):
    d = datetime.fromtimestamp(m["createdAt"] / 1000)
    minuten = max(1, round(m["durationMs"] / 60000))
    regels = [m["title"], f"Datum: {d.day} {MAANDEN[d.month - 1]} {d.year}, {d:%H:%M}",
              f"Soort gesprek: {SOORTEN.get(m['type'], 'Algemeen')}", f"Duur: {minuten} {'minuut' if minuten == 1 else 'minuten'}", ""]
    for p in m["transcript"]["paragraphs"]:
        wie = f"{spreker(m, p['speaker'])}: " if p.get("speaker") is not None else ""
        vlag = f" [Onduidelijk: audio {_tijd(p['start'])} tot {_tijd(p['end'])} nalezen]" if p.get("flag") else ""
        regels += [f"[{_tijd(p['start'])}] {wie}{p['text']}{vlag}", ""]
    return "\n".join(regels).rstrip() + "\n"


def bestandsnaam(m):
    dag = f"{datetime.fromtimestamp(m['createdAt'] / 1000):%Y-%m-%d}"
    titel = re.sub(r"\s+", " ", re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", m["title"])).strip(" .")
    if titel.startswith(dag):
        titel = titel[len(dag):].strip()
    return f"{dag} {titel[:120] or 'gesprek'}.txt"


def _merk(data):
    return hashlib.sha256(data).hexdigest()


def werk_bestand_bij(m):
    """Schrijft of ververst het tekstbestand. Geeft de velden die in het gesprek bewaard moeten worden.

    Er wordt nooit een bestand overschreven dat niet van de app is of dat iemand zelf heeft aangepast.
    """
    data = maak_tekst(m).replace("\n", "\r\n").encode("utf-8-sig")
    try:
        if m.get("tekstpad"):
            pad = Path(m["tekstpad"])
            if not pad.exists():
                return {"tekststaat": "weg"}
            huidig = _merk(pad.read_bytes())
            if huidig == _merk(data):
                return {"tekststaat": "goed", "tekstmerk": huidig}
            if huidig != m.get("tekstmerk"):
                return {"tekststaat": "aangepast"}
            pad.write_bytes(data)
        elif m.get("bronmap"):
            basis = Path(m["bronmap"]) / bestandsnaam(m)
            for n in range(1, 100):
                pad = basis if n == 1 else basis.with_stem(f"{basis.stem} ({n})")
                try:
                    with open(pad, "xb") as f:  # x: nooit een bestaand bestand overschrijven
                        f.write(data)
                    break
                except FileExistsError:
                    continue
            else:
                return {"tekststaat": "fout"}
        else:
            return {}
    except OSError:
        return {"tekststaat": "fout"}
    return {"tekstpad": str(pad), "tekstmerk": _merk(data), "tekststaat": "goed"}


def bewaar_als(m, pad):
    """Zelf gekozen plek (het Windows-venster vroeg al of overschrijven mag). Daarna houdt de app dit bestand bij."""
    data = maak_tekst(m).replace("\n", "\r\n").encode("utf-8-sig")
    Path(pad).write_bytes(data)
    return {"tekstpad": str(pad), "tekstmerk": _merk(data), "tekststaat": "goed"}
