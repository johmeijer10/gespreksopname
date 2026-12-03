# Gespreksopname

Opnemen en lokaal laten uitschrijven van klantgesprekken (Nederlands en Fries), op laptop en telefoon.
Alles gebeurt in de browser: audio en tekst verlaten het apparaat niet. Geen account, geen abonnement, geen kosten.

## Gebruiken

1. Open het webadres in Chrome of Edge (laptop/Android) of Safari (iPhone) en kies *Toevoegen aan startscherm* / *Installeren*.
2. Stel onder **Instellingen** eenmalig je naam en een bewaartermijn in.
3. **Nieuw gesprek opnemen**: kies de soort (Algemeen, Schade of Hypotheek), vink aan dat de gesprekspartner toestemming heeft gegeven en start. Onder de soort staat een geheugensteun, bijvoorbeeld bij Schade: noem aan het begin hardop met wie je spreekt, de klantnaam en het schadenummer.
4. **Audiobestanden importeren** (bijvoorbeeld opgenomen telefoongesprekken): kies één of meer bestanden, de soort, en of ze meteen uitgeschreven moeten worden. Ze worden dan één voor één verwerkt. De gespreksdatum wordt van het bestand overgenomen.
5. Lees de tekst na en corrigeer waar nodig. Klik op een tijdstempel om naar die plek in de opname te springen.
6. **Kopieer voor samenvatting** zet de opdracht voor die soort gesprek, de gegevens (soort, titel, datum, duur, jouw naam) en het transcript op het klembord. Plak dat in Claude of Copilot. Claude haalt er zelf schadenummer, polis, afspraken, actiepunten, een dossiernotitie en een voorgestelde bestandsnaam uit. De opdrachten per soort zijn aan te passen onder *Instellingen*.
7. Exporteer naar Word (.docx) of tekst (.txt), of sla de audio op. Bestandsnamen volgen de dossiernaamgeving: `2026-12-02 TEM Expertise Dekra en herstelafspraak`, dus de gespreksdatum plus de titel.

### Sprekers scheiden (telefoongesprekken)
Veel telefooncentrales nemen stereo op: de medewerker op het ene kanaal, de beller op het andere. De app herkent dat en zet dan "Medewerker" en "Gesprekspartner" bij de tekst (met de knop *Wissel sprekers* als het andersom is). Bij mono-opnames kan dat niet; dan staat de tekst zonder sprekers.

### Bewaartermijn
Kies onder *Instellingen* hoe lang gesprekken bewaard blijven (14 tot 90 dagen, of nooit). De termijn telt vanaf het moment van toevoegen aan de app. Vink bij een gesprek *Niet automatisch verwijderen* aan om het langer te houden. Gesprekken die binnen 3 dagen verlopen krijgen een waarschuwing.

### Opname van telefoon naar laptop
Er is bewust geen server, dus opnames gaan niet vanzelf van het ene apparaat naar het andere. Op de telefoon: *Audio opslaan* of *Delen…*. Op de laptop: *Audiobestanden importeren*. Bestanden in .wma of .amr kan de browser niet lezen; zet die eerst om naar mp3 of wav.

## Fries
Het model staat vast op Nederlands. Friese zinnen worden daardoor meestal fonetisch als Nederlandse woorden uitgeschreven: leesbaar als globaal verslag, maar niet foutloos. Controleer altijd bedragen, namen en data.

## Modellen
| Keuze | Download (eenmalig) | Nodig |
|---|---|---|
| Nauwkeurig: whisper-large-v3-turbo | ± 1,6 GB | WebGPU (Chrome/Edge op laptop met videokaart of recente geïntegreerde GPU) |
| Standaard: whisper-small | ± 350 MB | werkt overal, trager zonder WebGPU |
| Snel: whisper-base | ± 150 MB | werkt overal, minder nauwkeurig |

Het uitschrijven gebeurt in stukken van ca. 5 minuten en wordt na elk stuk bewaard. Pauzeren en later hervatten kan dus.

## Privacy en bewaren
- Opnames staan in de opslag van de browser op dat ene apparaat. Jij en collega's zien elkaars gesprekken niet.
- Browsers kunnen opslag wissen als de ruimte krap wordt of bij "browsegegevens wissen". Exporteer belangrijke gesprekken dus naar het klantdossier en verwijder ze daarna uit de app.
- Zet een schermvergrendeling op telefoon en laptop. Stem bewaartermijn en toestemming voor opnames af met Boonstra Assurantiën (AVG).
- Bij "Kopieer voor samenvatting" verlaat de tekst de app wel, namelijk naar de dienst waar jij hem plakt.

## Publiceren op GitHub Pages
1. Maak een repository (bijv. `gespreksopname`) en push deze map.
2. *Settings → Pages → Build and deployment → Deploy from a branch → `main` / root*.
3. Het adres wordt `https://<gebruikersnaam>.github.io/gespreksopname/`.

Let op: GitHub Pages is gratis alleen voor openbare repositories. Dat is veilig, want de repository bevat alleen de app-code, nooit opnames of transcripten.

## Techniek
Statische site zonder build-stap. Spraakherkenning: Whisper via [Transformers.js](https://github.com/huggingface/transformers.js) 3.8.1 (Apache-2.0, meegeleverd in `vendor/`); Word-export met [docx](https://github.com/dolanmiu/docx). Het model zelf wordt van Hugging Face gedownload en in de browser bewaard. Lokaal proberen: `python3 -m http.server 8080` in deze map en open `http://localhost:8080`.
