# Gespreksopname

> **Er is een nieuwe Windows-app** met nauwkeurigere spraakherkenning en een rustiger scherm: zie [desktop](desktop/README.md). Hieronder staat de oudere webversie.

Opnemen en lokaal laten uitschrijven van klantgesprekken (Nederlands en Fries), op laptop en telefoon.
Alles gebeurt in de browser: audio en tekst verlaten het apparaat niet. Geen account, geen abonnement, geen kosten.

## Gebruiken

1. Open het webadres in Chrome of Edge (laptop/Android) of Safari (iPhone) en kies *Toevoegen aan startscherm* / *Installeren*.
2. Stel onder **Instellingen** eenmalig je naam en een bewaartermijn in.
3. **Nieuw gesprek opnemen**: kies de soort (Algemeen, Schade of Hypotheek), vul de **deelnemers** in (naam – rol) en eventueel extra woorden voor dit gesprek (werkgever, straat), vink aan dat de gesprekspartner toestemming heeft gegeven en start. Onder de soort staat een geheugensteun, bijvoorbeeld bij Schade: noem aan het begin hardop met wie je spreekt, de klantnaam en het schadenummer.
4. **Audiobestanden importeren** (bijvoorbeeld opgenomen telefoongesprekken): kies één of meer bestanden, de soort, en of ze meteen uitgeschreven moeten worden. Ze worden dan één voor één verwerkt. De gespreksdatum wordt van het bestand overgenomen.
5. **Knip privépraat weg** (*Begin en einde wegknippen*): zet begin en einde op de juiste plek. Wat erbuiten valt, wordt definitief verwijderd uit audio en tekst. Doe dit bij voorkeur vóór het uitschrijven.
6. Lees de tekst na. Het paneel **Te controleren** toont alle bedragen, percentages, data, mogelijk verkeerd verstane namen en plekken waar de spraakherkenning bleef hangen, elk met een aanklikbaar tijdstip. Klik op een tijdstempel om naar die plek in de opname te springen; klik in de tekst om te corrigeren.
7. **Maak samenvatting** kopieert de opdracht met het transcript (met tijdstippen en sprekers) en opent Claude of Copilot in een nieuw tabblad. Plak met Ctrl+V en druk op Enter. De AI stelt eerst vragen over onduidelijkheden en maakt daarna het verslag. Welke dienst opent, kies je onder *Instellingen*. De opdrachten per soort zijn aan te passen; de **vaste regels** (niets verzinnen, niet gokken wie iets zei, twijfel onder "Controleren" met tijdstip, bedragen narekenen bij hypotheek, gezondheid/derden/privé weglaten, eerst vragen stellen) komen er altijd onder.
8. Exporteer naar Word (.docx) of tekst (.txt), of sla de audio op. Bestandsnamen volgen de dossiernaamgeving: `2026-12-02 TEM Expertise Dekra en herstelafspraak`, dus de gespreksdatum plus de titel.

### Sprekers herkennen (tafelgesprek met één microfoon)
De app herkent stemmen en zet "Spreker 1", "Spreker 2" enz. bij de tekst. Het aantal deelnemers helpt daarbij. Koppel daarna in het paneel *Uitgeschreven* elke spreker aan een naam; klik op het label bij een alinea om één alinea aan te passen. Weet de app het niet zeker, dan staat er "Spreker ?": er wordt nooit gegokt. Dit kost op een laptop een paar minuten extra (eenmalig ± 32 MB aan modellen).

### Herhalingen ("ja ja ja", dezelfde zin tientallen keren)
De app schrijft alleen stukken met spraak uit (stiltes veroorzaken de meeste herhalingen). Blijft de spraakherkenning toch hangen, dan wordt dat stuk opnieuw gedaan in kleinere delen met een rem op herhaling. Lukt dat niet, dan staat de tekst er één keer, met een gele markering "⚠ Herhaling: audio 00:31:10–00:31:40 nalezen".

### Woordenlijst
Onder *Instellingen* staat een woordenlijst met banken, vaktermen, Friese plaatsnamen en instellingen; vul werkgevers zelf aan. Een bekende verkeerde herkenning leer je de app met `Tresoar = het resort`. De lijst gaat mee in de samenvattingsopdracht en de app markeert woorden die erop lijken. "Vervang overal" in het paneel *Te controleren* kan zo'n verbetering meteen onthouden. Let op: de spraakherkenning zelf kan de lijst (nog) niet gebruiken; het herstel gebeurt achteraf.

### Sprekers scheiden (telefoongesprekken)
Veel telefooncentrales nemen stereo op: de medewerker op het ene kanaal, de beller op het andere. De app herkent dat en zet dan "Medewerker" en "Gesprekspartner" bij de tekst (met de knop *Wissel sprekers* als het andersom is). Bij mono-opnames kan dat niet; dan staat de tekst zonder sprekers.

### Bewaartermijn
Kies onder *Instellingen* hoe lang gesprekken bewaard blijven (14 tot 90 dagen, of nooit). De termijn telt vanaf het moment van toevoegen aan de app. Vink bij een gesprek *Niet automatisch verwijderen* aan om het langer te houden. Gesprekken die binnen 3 dagen verlopen krijgen een waarschuwing.

### Opname van telefoon naar laptop
Er is bewust geen server, dus opnames gaan niet vanzelf van het ene apparaat naar het andere. Op de telefoon: *Audio opslaan* of *Delen…*. Op de laptop: *Audiobestanden importeren*. Bestanden in .wma of .amr kan de browser niet lezen; zet die eerst om naar mp3 of wav.

## Fries
De standaardmodellen kennen geen Fries en schrijven het als Nederlands uit. Op voorgelezen Fries gaf dat ruim 90% woordfouten. Er is een **Fries model (experimenteel)** dat op hetzelfde testmateriaal 36% haalde; het staat op [Hugging Face](https://huggingface.co/johmeijer10/whisper-small-fy-NL-onnx) en is direct te kiezen; zie ook [tools/fries-model](tools/fries-model/README.md). De keuze voor het Friese model geldt alleen voor dat ene gesprek: het volgende gesprek staat weer op *Automatisch*, dat is de goede keuze voor Nederlandse gesprekken. Het is getraind op voorgelezen zinnen: hoe goed het spontane spraak en Nederlandse stukken aankan, laat de **testbank** zien (*Instellingen → Modellen vergelijken*, of `#/test`). Gebruik daarvoor een nagespeeld gesprek met verzonnen gegevens en de juiste uitgeschreven tekst, nooit een klantopname.

Onderzoek naar alternatieven (december 2026): Google, Microsoft Azure en Soniox ondersteunen geen Fries; ElevenLabs en kleinere aanbieders niet aantoonbaar. Het enige systeem dat voor Fries-Nederlands gemengd is gemaakt (Fryske Akademy, raadsvergaderingen) is niet openbaar beschikbaar.

## Modellen
| Keuze | Download (eenmalig) | Nodig |
|---|---|---|
| Nauwkeurig: whisper-large-v3-turbo | ± 1,6 GB | WebGPU (Chrome/Edge op laptop met videokaart of recente geïntegreerde GPU) |
| Standaard: whisper-small | ± 350 MB | werkt overal, trager zonder WebGPU |
| Snel: whisper-base | ± 150 MB | werkt overal, minder nauwkeurig |
| Fries (experimenteel): whisper-small-fy-NL | ± 330 MB (processor) | werkt overal; experimenteel |

Het uitschrijven gebeurt per spraakstuk en wordt steeds bewaard. Pauzeren en later hervatten kan dus.

## Privacy en bewaren
- Opnames staan in de opslag van de browser op dat ene apparaat. Jij en collega's zien elkaars gesprekken niet.
- Browsers kunnen opslag wissen als de ruimte krap wordt of bij "browsegegevens wissen". Exporteer belangrijke gesprekken dus naar het klantdossier en verwijder ze daarna uit de app.
- Opnames en tekst staan **onversleuteld** in de browser. Zet schijfversleuteling aan (Windows: BitLocker) en een schermvergrendeling op telefoon en laptop. Stem bewaartermijn en toestemming voor opnames af met Boonstra Assurantiën (AVG).
- Bewaartermijn: bij een nieuwe installatie standaard 30 dagen. Staat er geen termijn ingesteld, dan toont de lijst een waarschuwing.
- Toestemming: verplicht vinkje bij opnemen én importeren; het moment staat in de export. Vraag het bij voorkeur ook hardop aan het begin van de opname.
- Na een export stelt de app voor het gesprek te verwijderen. Ruim ook de map *Downloads* op.
- Bij "Maak samenvatting" verlaat de tekst de app wel, namelijk naar de AI-dienst waar jij hem plakt. Gebruik alleen een zakelijk account waarvoor kantoor heeft vastgelegd dat gegevens niet voor training worden gebruikt.
- De modellen (spraak en sprekers) worden van Hugging Face gedownload; de audio zelf gaat nergens heen.

## Publiceren op GitHub Pages
1. Maak een repository (bijv. `gespreksopname`) en push deze map.
2. *Settings → Pages → Build and deployment → Deploy from a branch → `main` / root*.
3. Het adres wordt `https://<gebruikersnaam>.github.io/gespreksopname/`.

Let op: GitHub Pages is gratis alleen voor openbare repositories. Dat is veilig, want de repository bevat alleen de app-code, nooit opnames of transcripten.

## Techniek
Statische site zonder build-stap. Spraakherkenning: Whisper via [Transformers.js](https://github.com/huggingface/transformers.js) 3.8.1 (Apache-2.0, meegeleverd in `vendor/`); Word-export met [docx](https://github.com/dolanmiu/docx). Het model zelf wordt van Hugging Face gedownload en in de browser bewaard. Sprekerherkenning: [pyannote-segmentation-3.0](https://huggingface.co/onnx-community/pyannote-segmentation-3.0) en [WeSpeaker ResNet34](https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM). Lokaal proberen: `python3 -m http.server 8080` in deze map en open `http://localhost:8080`. Tests: `npm test` (Node 20+, geen extra pakketten).
