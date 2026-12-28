"""Uitschrijven en sprekers herkennen, volledig op dit apparaat."""
import os
import re

import numpy as np

from .geluid import SR

ZIN_EINDE = re.compile(r"[.?!…][\"'”’)]*$")
TE_HERHALEND = 2.4  # verhouding waarboven Whisper zelf uitgaat van een herhalingslus


def draden():
    n = os.cpu_count() or 4
    return max(2, min(8, n - 2 if n > 4 else n))


def ontdubbel(tekst):
    """Haalt een lus als 'ja ja ja ja ja' of een steeds herhaalde zin terug tot één keer."""
    w = tekst.split()
    uit, i, gevonden = [], 0, False
    while i < len(w):
        for n in range(1, min(30, (len(w) - i) // 4) + 1):
            k = 1
            while w[i + k * n: i + (k + 1) * n] == w[i: i + n]:
                k += 1
            if k >= 5 or (k >= 4 and n >= 3):
                uit += w[i: i + n]
                i += k * n
                gevonden = True
                break
        else:
            uit.append(w[i])
            i += 1
    return " ".join(uit), gevonden


class Herkenner:
    def __init__(self, modellen):
        self.modellen = modellen
        self._naam = None
        self._model = None

    def _laad(self, taal):
        from faster_whisper import BatchedInferencePipeline, WhisperModel

        if self._naam != taal:
            pad = self.modellen.pad(taal)
            self._model = self._batch = self._naam = None  # eerst geheugen vrijgeven
            self._model = WhisperModel(str(pad), device="cpu", compute_type="int8", cpu_threads=draden(),
                                       local_files_only=True)
            self._batch = BatchedInferencePipeline(self._model)
            self._naam = taal
        return self._model

    def schrijf_uit(self, mono, taal, vanaf=0.0, woorden=()):
        """Levert steeds (woorden, vlag, eindtijd) per stuk spraak van hooguit 30 seconden."""
        self._laad(taal)
        deel = mono[int(vanaf * SR):]
        if len(deel) < SR // 5:
            return
        opties = dict(language="nl", beam_size=5, word_timestamps=True, hotwords=", ".join(woorden) or None)
        stukken, _ = self._batch.transcribe(
            deel, batch_size=4, vad_filter=True,
            vad_parameters=dict(min_silence_duration_ms=400, speech_pad_ms=250), **opties)
        for s in stukken:
            vlag = None
            if s.compression_ratio > TE_HERHALEND or ontdubbel(s.text)[1]:
                s, vlag = self._opnieuw(deel, s, opties)
            ws = [{"s": w.start + vanaf, "e": w.end + vanaf, "t": w.word, "p": round(w.probability, 2)}
                  for w in s.words or []]
            if vlag:
                tekst = ontdubbel(s.text)[0]
                ws = [{"s": s.start + vanaf, "e": s.end + vanaf, "t": " " + tekst, "p": 1}]
            if ws:
                yield ws, vlag, s.end + vanaf

    def _opnieuw(self, deel, s, opties):
        """Bleef de herkenning hangen, dan dat stuk nog eens met een rem op herhaling."""
        a = int(s.start * SR)
        stuk = deel[a: int(s.end * SR)]
        opties = {**opties, "hotwords": None}
        res, _ = self._model.transcribe(stuk, condition_on_previous_text=False, repetition_penalty=1.15,
                                        no_repeat_ngram_size=5, **opties)
        res = list(res)
        tekst = "".join(r.text for r in res)
        if not res or ontdubbel(tekst)[1] or max(r.compression_ratio for r in res) > TE_HERHALEND:
            return s, "loop"
        ws = []
        for r in res:
            for w in r.words or []:
                w.start += s.start
                w.end += s.start
                ws.append(w)
        s.text, s.words = tekst, ws
        return s, None

    def sprekers(self, mono, aantal):
        """Geeft [(begin, eind, spreker)] op stem. aantal=0 betekent onbekend."""
        import sherpa_onnx as so

        seg = str(self.modellen.pad("seg") / "model.onnx")
        stem = str(next(self.modellen.pad("stem").glob("*.onnx")))
        n = max(1, draden() // 2)
        cfg = so.OfflineSpeakerDiarizationConfig(
            segmentation=so.OfflineSpeakerSegmentationModelConfig(
                pyannote=so.OfflineSpeakerSegmentationPyannoteModelConfig(model=seg), num_threads=n),
            embedding=so.SpeakerEmbeddingExtractorConfig(model=stem, num_threads=n),
            clustering=so.FastClusteringConfig(num_clusters=aantal or -1, threshold=0.8),
            min_duration_on=0.2, min_duration_off=0.3)
        r = so.OfflineSpeakerDiarization(cfg).process(mono).sort_by_start_time()
        return [(q.start, q.end, q.speaker) for q in r]


def sprekers_uit_kanalen(stereo):
    """Bij een stereo-telefoonopname: links = spreker 0, rechts = spreker 1."""
    stap = SR // 10
    n = stereo.shape[1] // stap
    e = np.sqrt((stereo[:, : n * stap].reshape(2, n, stap) ** 2).mean(axis=2))
    drempel = np.maximum(e.max(axis=1, keepdims=True) * 0.03, 1e-4)
    uit = []
    for i in range(n):
        if (e[:, i] < drempel[:, 0]).all():
            continue
        k = int(e[1, i] / drempel[1, 0] > e[0, i] / drempel[0, 0])
        if uit and uit[-1][2] == k and i * 0.1 - uit[-1][1] < 0.3:
            uit[-1] = (uit[-1][0], (i + 1) * 0.1, k)
        else:
            uit.append((i * 0.1, (i + 1) * 0.1, k))
    return uit


def _wie(a, b, beurten):
    tel = {}
    for s, e, k in beurten:
        o = min(b, e) - max(a, s)
        if o > 0:
            tel[k] = tel.get(k, 0) + o
    if tel:
        return max(tel, key=tel.get)
    dichtbij = [(max(s - b, a - e), k) for s, e, k in beurten]
    return min(dichtbij)[1] if dichtbij and min(dichtbij)[0] < 1 else -1


def maak_alineas(stukken, beurten=None):
    """Bouwt leesbare alinea's: nieuwe alinea bij een andere spreker, een pauze of een lange lap tekst."""
    zinnen = []
    for ws, vlag in stukken:
        nu = []
        for i, w in enumerate(ws):
            nu.append(w)
            volgende = ws[i + 1] if i + 1 < len(ws) else None
            if volgende is None or ZIN_EINDE.search(w["t"]) or volgende["s"] - w["e"] > 0.7:
                zinnen.append((nu, vlag))
                nu = []
    alineas = []
    for ws, vlag in zinnen:
        a, b = ws[0]["s"], ws[-1]["e"]
        tekst = "".join(w["t"] for w in ws).strip()
        if not tekst:
            continue
        k = _wie(a, b, beurten) if beurten is not None else None
        onzeker = [w["t"].strip(" .,?!") for w in ws if w["p"] < 0.35 and len(w["t"].strip(" .,?!")) > 3]
        vorige = alineas[-1] if alineas else None
        if (vorige and not vlag and not vorige.get("flag") and vorige.get("speaker") == k
                and a - vorige["end"] < 2 and len(vorige["text"]) < 420):
            vorige["text"] += " " + tekst
            vorige["end"] = round(b, 2)
            vorige["onzeker"] += onzeker
        else:
            al = {"start": round(a, 2), "end": round(b, 2), "text": tekst, "onzeker": onzeker}
            if k is not None:
                al["speaker"] = k
            if vlag:
                al["flag"] = vlag
            alineas.append(al)
    # Sprekers nummeren in volgorde van opkomst, behalve bij vaste kanalen.
    return alineas


def hernummer(alineas):
    volgorde = {}
    for p in alineas:
        k = p.get("speaker")
        if k is not None and k >= 0:
            p["speaker"] = volgorde.setdefault(k, len(volgorde))
    return alineas
