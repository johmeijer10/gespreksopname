# Gespreksopname

Opnemen en lokaal laten uitschrijven van klantgesprekken (Nederlands en Fries), op laptop en telefoon.
Alles gebeurt in de browser: audio en tekst verlaten het apparaat niet. Geen account, geen abonnement, geen kosten.

## Gebruiken

1. Open het webadres in Chrome of Edge (laptop/Android) of Safari (iPhone) en kies *Toevoegen aan startscherm* / *Installeren*.
2. **Nieuw gesprek opnemen**: vink aan dat de klant toestemming heeft gegeven, start, stop daarna met *Stoppen en bewaren*. Laat het scherm aan tijdens de opname.
3. **Uitschrijven starten** (bij voorkeur op de laptop). De eerste keer wordt het spraakmodel gedownload; daarna werkt het ook offline.
4. Lees de tekst na en corrigeer waar nodig (klik in de tekst). Klik op een tijdstempel om naar die plek in de opname te springen.
5. **Kopieer voor samenvatting** zet een vaste opdracht plus het transcript op het klembord. Plak dat in Claude of Copilot. De opdracht is aan te passen onder *Instellingen*.
6. Exporteer naar Word (.docx) of tekst (.txt), of sla de audio op.

### Opname van telefoon naar laptop
Er is bewust geen server, dus opnames gaan niet vanzelf van het ene apparaat naar het andere. Op de telefoon: *Audio opslaan* of *Delen…* (bijvoorbeeld naar OneDrive of AirDrop). Op de laptop: *Audiobestand importeren*.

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
