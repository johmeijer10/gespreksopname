# Gespreksopname voor Windows

Neemt gesprekken op met de laptop en schrijft ze uit in het Nederlands of Fries. Audio en tekst blijven op de laptop. Gratis, zonder account.

## Installeren
1. Open bij [Actions → Windows-app](https://github.com/johmeijer10/gespreksopname/actions/workflows/windows-app.yml) de bovenste groene regel, en download onderaan **Gespreksopname-installatie** (je moet ingelogd zijn bij GitHub).
2. Pak het zipbestand uit en start `Gespreksopname-installatie.exe`. Beheerdersrechten zijn niet nodig.
3. Windows kan waarschuwen voor een onbekende uitgever, omdat het programma niet is ondertekend. Blokkeert de laptop het helemaal, vraag dan de beheerder van kantoor om toestemming.

Bij het eerste gesprek haalt de app eenmalig het spraakmodel op: ongeveer 1,6 GB per taal. Daarna werkt alles zonder internet.

## Van opname naar Claude
1. Klik op **kies een bestand** en kies de opname. Zodra het uitschrijven klaar is, staat er een tekstbestand naast, bijvoorbeeld `2026-12-28 dijkstra.txt`. Sleep je een bestand in het venster, dan weet de app de map niet; klik dan op **Opslaan**.
2. Verbeter je iets in de app, dan wordt het tekstbestand bijgewerkt. Verplaats je het bestand of pas je het zelf aan, dan blijft de app ervan af.
3. **Kopieer voor Claude** zet titel, datum, soort, duur en de hele tekst op het klembord.

## Hoe het werkt
| Onderdeel | Keuze |
|---|---|
| Nederlands | [Whisper large-v3-turbo](https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2) (MIT), via [faster-whisper](https://github.com/SYSTRAN/faster-whisper) |
| Fries | [whisper-large-v3-turbo-fy](https://huggingface.co/nielsjaspers/whisper-large-v3-turbo-fy) van Niels Jaspers (CC BY-SA 4.0). De app zet het op de laptop zelf om (`omzetten.py`). |
| Sprekers | [pyannote-segmentation-3.0](https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0) (MIT) en CAM++ van 3D-Speaker (Apache-2.0), via [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) |
| Venster | [pywebview](https://pywebview.flowrl.com/) met WebView2 van Windows 11; lettertype Figtree (OFL) |

De naleescontrole en woordenlijst (`js/review.js`, `js/export.js`) worden gedeeld met de webversie.

## Gemeten
Woordfouten zonder leestekens, december 2026, op kleine proeven:

| Proef | Oud: whisper-small | Nieuw |
|---|---|---|
| Voorgelezen Nederlands met ruis (FLEURS, 107 s) | 23% | 11% |
| Spontaan Fries, twee sprekers (FRIS, 119 s) | niet gemeten | 33% (Nederlands model: 83%) |

Bij Fries zit een groot deel van de fouten in weggelaten "ja" en "oh ja". Het Friese model is op opnames uit dezelfde verzameling getraind; op eigen gesprekken kan het minder goed gaan. De maker meldt 19 tot 35% op spontaan Fries.

## Privacy
- Gesprekken staan **onversleuteld** in `%LOCALAPPDATA%\Gespreksopname\gesprekken`. Laat BitLocker aanstaan.
- Ze worden standaard na 30 dagen verwijderd (*Instellingen*).
- Alleen de modellen komen van internet (huggingface.co).
- Het tekstbestand staat in de map van de opname. Synchroniseert die map met OneDrive, dan gaat de tekst daarin mee. Het wordt niet automatisch verwijderd.
- Wat je in Claude plakt, verlaat de laptop. Gebruik daarvoor een account dat kantoor heeft goedgekeurd.
- Verwijder je de app, dan blijven de gesprekken staan. Verwijder die eerst in de app.

## Ontwikkelen
```
pip install -r requirements.txt -r requirements-bouw.txt
python -m pytest tests
python gespreksopname/__main__.py --zonder-venster
```
`tests/voorbeeld-nl.flac` is een fragment uit [FLEURS](https://huggingface.co/datasets/google/fleurs) van Google (CC BY 4.0), met toegevoegde ruis.
