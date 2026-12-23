# EVE Assist API v1

Basis-URL: HTTP(S)-Adresse der separat laufenden EVE-Instanz. Alle Endpunkte unter
/api/assist/ benötigen `Authorization: Bearer <Assist-Token>`.

| Methode / Pfad | Eingabe | Antwort |
| --- | --- | --- |
| GET /info | — | api_version=1, conversation=true, stt/tts siehe unten |
| POST /conversations | {} | {"conversation_id":"…"} |
| POST /conversation | {"text":"…","images":[],"conversation_id":"…"} | {"answer":"…","conversation_id":"…","turn_id":"…"} |
| POST /stt?language=de | application/octet-stream: PCM 16 kHz, 16 Bit, mono, little endian | {"text":"…"} |
| POST /events | JSON-Ereignis, siehe unten | HTTP 202: Empfangsbestätigung |
| GET /events?after=0&limit=100 | Cursor und Seitengröße | Gespeicherte Ereignisse und next_cursor |
| POST /tts | {"text":"…","language":"de"} | audio/wav, RIFF/WAVE |

/info beschreibt stt als {"languages":["de"],"sample_rate":16000,
"sample_bytes":2,"channels":1} und tts als {"languages":["de"],"format":"wav"}.
Die tatsächlichen Sprachen stammen aus EVE; Deutsch ist hier ein Beispiel.

Conversation erzeugt kein Audio. STT startet kein Gespräch. TTS spielt am Server
kein Audio ab. Texte werden unverändert transportiert. Die Integration legt pro
HA-Gespräch eine EVE-ID an und speichert sie vor dem ersten Turn dauerhaft.
Die optionale fixed-Strategie verwendet eine bereits vorhandene EVE-ID.

401/403 werden als Authentifizierungsfehler behandelt, sonstige HTTP-Fehler,
Timeouts und ungültige Antworten als sichtbare Fehler. Kein automatischer
Wiederholungsversuch eines Gesprächs. Kein Streaming in API v1.

## Home-Assistant-Aktion `tts.eve_say`

Die Integration registriert zusätzlich die Aktion `tts.eve_say`. Ihr Aufruf
verlangt `entity_id` (eine Mediaplayer-ID oder eine Liste davon) und `message`.
Optional sind `tts_entity_id`, `language`, `cache` (Standard `false`) und
`options`. Ohne `tts_entity_id` muss genau eine EVE-TTS-Entität geladen sein;
bei mehreren ist eine ausdrückliche Auswahl erforderlich. Die gewählte Entität
muss geladen, verfügbar und eine EVE-TTS-Entität sein. Es gibt keinen Fallback
auf andere Sprachanbieter.

Die Aktion leitet mit dem ursprünglichen Aufrufkontext an `tts.speak` weiter:
Die EVE-TTS-Entität wird dessen Ziel, die Mediaplayer werden als
`media_player_entity_id` übergeben. Home Assistant verwaltet Wiedergabe, Cache
und optionale Formatkonvertierung. Bei einer Synthese wird ausschließlich der
bestehende Endpunkt `POST /tts` mit unverändertem Text verwendet. Conversation
und STT werden nicht aufgerufen; Fehler werden ohne eigenen Wiederholungsversuch
weitergegeben. Der Serververtrag bleibt unverändert.

## Ereigniskanal (optionale Erweiterung von API v1)

Ein unterstützender Server meldet zusätzlich `"events": true` in `/info`.
Fehlt das Feld oder ist es nicht `true`, bleibt Conversation/STT/TTS verfügbar;
`eve_agent.send_event` bricht vor dem Senden mit einem sichtbaren Fehler ab.
Nach einem Server-Update muss die Integration neu geladen werden.

`POST /events` erwartet `application/json` mit genau diesen Feldern:

```json
{"event_id":"sensor-123","event_type":"motion_detected","data":{"area":"Flur"}}
```

- `event_id` und `event_type`: nicht leere Zeichenketten mit höchstens 128 Zeichen.
- `data`: JSON-Objekt; verschachtelte JSON-Werte sind erlaubt, NaN/Infinity nicht.
- Maximale Größe des vollständigen UTF-8-JSON-Requests: 65.536 Bytes.
- Die HA-Aktion verlangt eine explizite `config_entry_id` für die Zielinstallation.
  Sie erzeugt eine UUID, wenn der Aufrufer keine `event_id` angibt.
- Der Server bestätigt erst nach dauerhafter Speicherung mit HTTP 202:
  `{"accepted":true,"event_id":"sensor-123","duplicate":false}`.
- Dieselbe ID mit gleichem Typ und gleichen Daten liefert `duplicate:true`.
  Die Reihenfolge von JSON-Objektschlüsseln ist dabei unerheblich.
  Dieselbe ID mit abweichendem Inhalt wird mit HTTP 400 abgewiesen.
- Die Inbox gehört zur EVE-Serverinstallation, nicht zu einem Chat. IDs sind
  innerhalb dieser Inbox eindeutig. Sie liegt in `runtime/assist-events.sqlite3`
  bzw. im entsprechend konfigurierten Runtime-Verzeichnis und bleibt bei
  Neustarts erhalten. Automatisches Löschen ist nicht implementiert.

`GET /events` liest gespeicherte Ereignisse in Empfangsreihenfolge, ohne sie
zu löschen oder als verarbeitet zu markieren. `after` ist eine nicht negative
Sequenznummer (Standard 0), `limit` liegt zwischen 1 und 100 (Standard 100).
Die Antwort enthält `events` mit `sequence`, `event_id`, `event_type`, `data`,
`received_at` (UTC) sowie `next_cursor`. Auf der nächsten Seite wird dieser
Cursor als `after` übergeben. Ein leerer Abruf behält den Cursor bei.
Beide Endpunkte benötigen denselben Assist-Bearer-Token wie die übrige API.

Der Kanal transportiert und speichert Daten ohne Bedeutungszuordnung,
Default-Prompt, Prompt-Vorlage, LLM-Aufruf oder automatische Reaktion.
Ein paralleler Chat wird nicht unterbrochen oder um Ereignisse ergänzt.
Ereignisse erzeugen weder Gesprächs-IDs noch Audio. Es gibt keine automatische
Wiederholung. Bei einem Timeout ist der Speicherstatus unbekannt; eine
bewusste Wiederholung mit identischer `event_id` und identischen Daten ist
idempotent. Die Empfangsbestätigung bedeutet Speicherung, nicht Verarbeitung.

## Brainwatch und nativer Inbox-Zugriff auf dem EVE-Server

`GET /api/brainwatch/assist-events?offset=0&limit=50` liest die offenen Gruppen
über den bestehenden Browser-Zugang (`X-EVE-Token`, falls konfiguriert), nicht
über den Assist-Token. `offset` ist nicht negativ, `limit` liegt zwischen 1 und
100. Die Antwort enthält `groups`, `pending_count`, `pending_groups`,
`total_count` und `next_offset` (oder `null`). Eine Gruppe enthält `group_id`,
`event_type`, unveränderte `data`, `count`, `first_received_at`,
`last_received_at` und `through_sequence`.

Gruppierung erfolgt nur nach exakt gleichem Ereignistyp und kanonischen
JSON-Daten (sortierte Objektschlüssel). IDs und Empfangszeiten sind kein Teil
des Gruppenschlüssels. Es gibt weder Ähnlichkeitssuche noch Bedeutungszuordnung.
Eine erneute Übermittlung derselben Ereignis-ID erhöht den Zähler nicht.
Verschiedene IDs mit demselben Inhalt sind separate Eingänge derselben Gruppe.

EVE erhält die native Capability `assist_events` mit den Operationen `list`
und `acknowledge`. `list` liest dieselben offenen Gruppen. `acknowledge`
verlangt die veröffentlichte `group_id` und deren `through_sequence`.
Es quittiert nur diese Gruppe bis zum gelesenen Stand; spätere Eingänge
bleiben offen. Quittierungen sind persistent. Rohereignisse bleiben über
`GET /api/assist/events` verfügbar. Quittiert ist kein Nachweis einer Reaktion.
Brainwatch kann nur lesen und quittiert nicht selbst.

Die Capability wird bei aktivierter Assist-API veröffentlicht. Der Eingang
startet keinen LLM-Turn und unterbricht keinen laufenden Turn. EVE kann die
Werkzeuge innerhalb eines regulären Turns selbst auswählen. Ein automatischer
Hintergrundaufruf oder ein Ereignis-Default-Prompt ist nicht implementiert.
Die Seitennummerierung der Gruppen ist eine aktuelle Ansicht, kein Snapshot;
bei gleichzeitigen neuen Eingängen oder Quittierungen erneut ab Offset 0 lesen.

## Persönlicher Chat im HA-Panel (optionale Erweiterung von API v1)

`GET /info` meldet `"chat_panel": true`, wenn der EVE-Agent die Erweiterung
anbietet. Die Integration zeigt dann **EVE** in der Home-Assistant-Seitenleiste.
Nach dem Agent-Update die bestehende Integration neu laden. Ohne Unterstützung
bleiben die vorhandenen Conversation-, STT-, TTS- und Ereignisfunktionen nutzbar.

Die Oberfläche ruft ausschließlich die authentifizierte Home-Assistant-Route
`POST /api/eve_agent/chat` auf. Die Integration entnimmt die Konto-ID und den
Anzeigenamen der **serverseitig geprüften HA-Sitzung**. Sie leitet sie mit der
Konfigurationseintrags-ID an `POST /api/assist/chat` und dem bereits vorhandenen
Assist-Token weiter. Konto-ID, Anzeigename und Assist-Token sind keine
Eingabefelder des Browsers. Den Assist-Token nur in der HA-Integration hinterlegen
und nicht an andere Clients verteilen: Er berechtigt den HA-Server zum Weiterleiten
der bestätigten Identität.

Aktionen: `list`, `create`, `read` (mit `conversation_id`), `send` (Chat-ID,
`text`, `request_id`, optional `turn_id` für einen Nachtrag), `status` (Chat-ID,
Turn-ID, letzte `version`) und `cancel` (Chat- und Turn-ID). Ein Sendebefehl wird
sofort als eigener Turn angenommen oder als Nachtrag bestätigt. Wenn EVE schon
arbeitet, bleibt der neue Turn auf seinem Chat vorgemerkt. Der Statusabruf hält
bis zu acht Sekunden auf eine Änderung und wiederholt keinen Sendebefehl.
Nachträge, die der laufende Turn nicht mehr aufnehmen kann, werden stattdessen
für denselben Chat eingeplant. Eine identische Sendekennung dedupliziert bewusste
Wiederholungen im laufenden Server.

Die getrennten Chatlisten betreffen die Anzeige für HA-Konten. EVEs allgemeine
Werkzeuge und gemeinsames Lernen werden dadurch nicht eingeschränkt. Das Panel
braucht weder eine separate EVE-Anmeldung noch eine direkt vom iPhone erreichbare
EVE-Adresse; HA muss den vorhandenen EVE-Agent erreichen. Für Fernzugriff bleibt
ausschließlich die vorhandene HA-Anbindung zuständig. Die bestehende Assist-
Sprachpipeline bleibt unverändert. Fotos werden angeboten, wenn der Agent zusätzlich `chat_panel_images: true`
meldet. `send` nimmt dann bis zu vier validierte Bilder mit oder ohne Text an.
Ein Bild wird mit dem Text im gleichen Chat angenommen bzw. vorgemerkt;
direkte Nachträge während der Ausführung bleiben Text. `read` liefert
Bildkennungen. `asset` liefert eine Bild-Data-URL für die autorisierte Unterhaltung
(gespeicherte `asset_id` oder wartende `turn_id` mit Bild-`index`). Der Agent
prüft die Chatzugehörigkeit, bevor er ein Bild ausliefert.

### Optionaler Brain-Avatar im HA-Chat

`GET /info` meldet `chat_panel_avatar: true`, wenn der EVE-Agent die
Darstellung unterstützt. Dann kann das HA-Panel über den vorhandenen,
authentifizierten Chat-Relay die Operation `avatar` abrufen. Sie liefert
nur pseudonyme Knoten und Kanten, ohne Claim-Texte, Chatverläufe, Quellen
oder Original-IDs. Der Avatar ist standardmäßig aus und lädt nur, wenn er
eingeschaltet und die Ansicht aktiv ist.

Die gemeinsame Web-Szene wird mit `chat_panel_avatar_scene: true`
angezeigt. Der authentifizierte Relay-Aufruf `avatar_scene` liefert
`eve-avatar-scene-v1`: numerische Geometriepuffer und Puls-Offsets aus dem
Web-Renderer. Der EVE-Agent benötigt dafür ein vorhandenes Node.js im PATH
oder einen absoluten Pfad über `EVE_AVATAR_NODE` in seiner Prozessumgebung.
Es wird kein zusätzlicher Server benötigt. Ohne diese Fähigkeit bleibt die
bisherige Avatar-Ansicht als Kompatibilitätsmodus verfügbar.

### Diktat im HA-Chat

Wenn die Assist-API eine STT-Sprache meldet, liefert der HA-Chat bei
`list` zusätzlich `dictation_supported: true`. Das Panel nimmt nach
Mikrofonfreigabe bis zu 60 Sekunden auf (HTTPS oder anderer sicherer
Browser-Kontext). Es wandelt die Aufnahme im Browser in Mono-PCM mit 16 kHz,
16 Bit Little Endian. Der authentifizierte HA-Relay nimmt das Base64-kodierte
PCM in `dictate` als `audio` entgegen und ruft die bestehende EVE-STT-API
mit der konfigurierten Sprache auf. Das Ergebnis `text` ergänzt nur den
Entwurf; es startet keinen Turn, keine Sprachausgabe und keinen neuen Dienst.

### Dateianhänge im Chatpanel
`chat_panel_files: true` in `GET /info` aktiviert Dateiauswahl separat von Fotos.
`send` kann zusätzlich `files: [{"filename":"Rechnung.pdf","content":"data:application/octet-stream;base64,…"}]` enthalten.
Gemeinsam höchstens vier Anhänge, 5 MiB pro Datei, 17 MiB insgesamt (Fotos
werden weiterhin vor dem Upload reduziert). Ein laufender Turn bekommt nur
Textnachträge; Datei-Nachrichten gehen separat in die Warteschlange.
`read` enthält `files` mit `asset_id`, Dateinamen, Typ und Größe; ein laufender
Turn enthält `file_count`. Die Aktion `file` mit `conversation_id` und
`asset_id` oder `turn_id` plus `index` liefert die Originaldaten als
`{filename,content,media_type}`. Das HA-Konto bleibt alleinige
Identitätsquelle. Der Browser lädt Binärdaten herunter statt sie auszuführen.
