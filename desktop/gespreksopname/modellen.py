"""Ophalen van de spraakmodellen. Alleen de modellen komen van internet; er gaat nooit audio weg."""
import os
import shutil
import threading
import time
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

# Vaste versies: een wijziging bij de maker verandert de app niet ongemerkt.
BRONNEN = {
    "nl": {"label": "Nederlands", "repo": "deepdml/faster-whisper-large-v3-turbo-ct2",
           "bestanden": ["config.json", "model.bin", "preprocessor_config.json", "tokenizer.json", "vocabulary.json"],
           "mb": 1622},
    "fy": {"label": "Fries", "repo": "nielsjaspers/whisper-large-v3-turbo-fy",
           "bestanden": ["config.json", "generation_config.json", "model.safetensors", "preprocessor_config.json", "tokenizer.json"],
           "mb": 1622, "omzetten": True},
    "seg": {"label": "Sprekers", "repo": "csukuangfj/sherpa-onnx-pyannote-segmentation-3-0", "bestanden": ["model.onnx"], "mb": 6},
    "stem": {"label": "Sprekers", "repo": "csukuangfj/speaker-embedding-models",
             "bestanden": ["3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"], "mb": 28},
}
REVISIES = {}  # wordt gevuld uit revisies.json


def _revisie(naam):
    import json
    if not REVISIES:
        REVISIES.update(json.loads((Path(__file__).parent / "revisies.json").read_text()))
    return REVISIES[naam]


class Modellen:
    def __init__(self, map_):
        self.map = Path(map_)
        self.map.mkdir(parents=True, exist_ok=True)
        self.bezig = None  # {"label", "mb", "totaal"}
        self._slot = threading.Lock()

    def aanwezig(self, naam):
        return (self.map / naam / "klaar").exists()

    def pad(self, naam):
        """Geeft de map van een model en haalt het zo nodig eerst op."""
        with self._slot:
            doel = self.map / naam
            if not self.aanwezig(naam):
                self._haal(naam, doel)
            return doel

    def _haal(self, naam, doel):
        from huggingface_hub import hf_hub_download

        b = BRONNEN[naam]
        werk = self.map / (naam + "-download")
        nodig = b["mb"] * (2 if b.get("omzetten") else 1) * 1_000_000
        al = sum(f.stat().st_size for f in werk.rglob("*") if f.is_file()) if werk.exists() else 0
        if shutil.disk_usage(self.map).free < nodig - al + 500_000_000:
            raise RuntimeError(f"Te weinig schijfruimte voor het model {b['label']}.")
        self.bezig = {"label": b["label"], "mb": 0, "totaal": b["mb"]}
        stop = threading.Event()

        def meet():
            while not stop.wait(0.5):
                try:
                    mb = sum(f.stat().st_size for f in werk.rglob("*") if f.is_file()) // 1_000_000
                    self.bezig = {**self.bezig, "mb": min(mb, b["mb"])}
                except (OSError, TypeError):
                    pass

        threading.Thread(target=meet, daemon=True).start()
        try:
            for bestand in b["bestanden"]:
                for poging in range(4):
                    try:
                        hf_hub_download(b["repo"], bestand, revision=_revisie(naam), local_dir=werk)
                        break
                    except Exception as e:
                        if poging == 3:
                            raise RuntimeError(
                                f"Het model {b['label']} ophalen lukt niet. Controleer de internetverbinding; "
                                f"misschien blokkeert het kantoornetwerk huggingface.co. ({type(e).__name__})") from e
                        time.sleep(2 * (poging + 1))
            shutil.rmtree(doel, ignore_errors=True)
            if b.get("omzetten"):
                from .omzetten import zet_om
                zet_om(werk, doel)
                shutil.rmtree(werk, ignore_errors=True)
            else:
                werk.rename(doel)
            (doel / "klaar").write_text("ok")
        finally:
            stop.set()
            self.bezig = None
