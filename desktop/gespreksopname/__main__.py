"""Start Gespreksopname in een eigen venster."""
import argparse
import json
import logging
import os
import socket
import sys
import threading
import time
from pathlib import Path

if __package__ in (None, ""):  # gestart als los programma
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "gespreksopname"

POORT = 47813  # vast, zodat een tweede venster merkt dat de app al open is


def datamap():
    basis = os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share"
    return Path(basis) / "Gespreksopname"


def melding(tekst):
    if sys.platform == "win32":
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, tekst, "Gespreksopname", 0x40)
    else:
        print(tekst)


def zelftest(kern, bestand, uitvoer, taal):
    """Schrijft één bestand uit en legt tekst en rekentijd vast. Wordt gebruikt bij het bouwen."""
    m = kern.voeg_toe(bestand, title="Zelftest", aantal=2, taal=taal)
    while kern.opslag.lees(m["id"])["status"] in ("wacht", "bezig", "nieuw"):
        time.sleep(0.5)
    m = kern.opslag.lees(m["id"])
    Path(uitvoer).write_text(json.dumps(m, ensure_ascii=False, indent=1), encoding="utf-8")
    kern.sluit()
    return 0 if m["status"] == "klaar" and m["transcript"]["paragraphs"] else 1


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--data", default=str(datamap()))
    a.add_argument("--modellen")
    a.add_argument("--zonder-venster", action="store_true", help="alleen de lokale server, voor ontwikkelen en testen")
    a.add_argument("--sleutel")
    a.add_argument("--poort", type=int, default=POORT)
    a.add_argument("--zelftest", nargs=3, metavar=("AUDIO", "UITVOER", "TAAL"))
    a = a.parse_args()

    Path(a.data).mkdir(parents=True, exist_ok=True)
    if sys.stdout is None or getattr(sys, "frozen", False):  # zonder console: fouten naar een logboek (geen gesprekstekst)
        sys.stdout = sys.stderr = open(Path(a.data) / "logboek.txt", "w", encoding="utf-8", buffering=1)
    logging.basicConfig(level=logging.WARNING)
    if sys.platform == "win32":
        try:
            import truststore  # gebruikt de certificaten van Windows, nodig op veel kantoornetwerken
            truststore.inject_into_ssl()
        except ImportError:
            pass

    slot = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        slot.bind(("127.0.0.1", a.poort))
    except OSError:
        melding("Gespreksopname is al geopend.")
        return 1
    slot.listen(64)

    from .kern import Kern
    from .server import maak_app

    kern = Kern(a.data, a.modellen)
    if a.zelftest:
        return zelftest(kern, *a.zelftest)

    import waitress
    venster = {}

    def bewaar_als(naam):
        import webview
        soort = "Tekstbestand (*.txt)" if naam.endswith(".txt") else "Geluidsbestand (*.wav)"
        r = venster["w"].create_file_dialog(webview.FileDialog.SAVE, save_filename=naam, file_types=(soort,))
        return (r if isinstance(r, str) else r[0]) if r else None

    def kies_audio():
        import webview
        return venster["w"].create_file_dialog(webview.FileDialog.OPEN, allow_multiple=True, file_types=(
            "Geluidsopnames (*.mp3;*.wav;*.m4a;*.wma;*.amr;*.ogg;*.opus;*.flac;*.aac;*.webm;*.mp4;*.3gp)", "Alle bestanden (*.*)"))

    def kies_map():
        import webview
        r = venster["w"].create_file_dialog(webview.FileDialog.FOLDER)
        return (r if isinstance(r, str) else r[0]) if r else None

    app = maak_app(kern, a.sleutel, *(() if a.zonder_venster else (bewaar_als, kies_audio, kies_map)))
    server = waitress.create_server(app, sockets=[slot], threads=8, max_request_body_size=4 * 1024**3)
    adres = f"http://127.0.0.1:{a.poort}/#sleutel={app.config['SLEUTEL']}"
    if a.zonder_venster:
        print(adres, flush=True)
        try:
            server.run()
        finally:
            kern.sluit()
        return 0

    import webview
    threading.Thread(target=server.run, daemon=True).start()
    venster["w"] = webview.create_window("Gespreksopname", adres, width=1280, height=860, min_size=(760, 560),
                                         text_select=True)
    webview.start(private_mode=True)
    kern.sluit()  # rondt een lopende opname netjes af
    return 0


if __name__ == "__main__":
    code = main()
    sys.stdout and sys.stdout.flush()
    os._exit(code)
