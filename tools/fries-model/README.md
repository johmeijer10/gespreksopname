# Fries spraakmodel voor de app

De standaard Whisper-modellen kennen geen Fries. Dit model wel: *Rijgersberg/whisper-small-fy-NL*, omgezet voor de browser.
Op een nepgesprek van voorgelezen Friese zinnen (Common Voice, CC0) gaf het **36% woordfouten**, tegen 93 à 94% voor
whisper-small en whisper-base. Hoe het met Nederlandse stukken en spontane spraak omgaat, moet de testbank in de app laten zien.

## Waar het staat
Het model staat openbaar op https://huggingface.co/johmeijer10/whisper-small-fy-NL-onnx en is in de app de standaard voor de keuze "Fries (experimenteel)". Er staan alleen modelbestanden in, geen opnames.

## Opnieuw maken of verplaatsen
Het model is ± 680 MB. Dat is te groot voor GitHub Pages, dus het komt op een (gratis) Hugging Face-account.

1. Maak een account op huggingface.co en een nieuw model, bijvoorbeeld `whisper-small-fy-NL-onnx` (Public).
2. Maak de bestanden: `python convert.py uitvoer` (zie de uitleg bovenin `convert.py`).
3. Upload de inhoud van `uitvoer/web` (inclusief de map `onnx`) naar dat model, via de website (*Files → Add file → Upload*)
   of met `huggingface-cli upload <naam>/whisper-small-fy-NL-onnx uitvoer/web .`.
4. Staat het onder een andere naam, vul die dan in de app in onder *Instellingen → Fries model*.

Er gaat geen audio naar Hugging Face: de app downloadt alleen het model en rekent daarna op het eigen apparaat.
