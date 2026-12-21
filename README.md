# MAILbutSMART

Webmail im ITbutSMART-Design, aufgebaut wie Outlook: Ordner, Nachrichtenliste, Lesebereich, Kalender.
Selbst gehostet als Docker-Container.

Zwei Designs: dunkles ITbutSMART-Navy oder helles Blau/Weiß im Outlook-Stil – umschaltbar per Sonne/Mond-Knopf oben rechts (auch auf der Anmeldeseite). Die Wahl merkt sich der Browser.

## Funktionen

**E-Mail (IMAP/SMTP)**
- mehrere Postfächer pro Benutzer, Hetzner-Voreinstellung (`mail.your-server.de`, IMAP 993 / SMTP 587)
- neue Mails erscheinen sofort (IMAP IDLE), optional Desktop-Benachrichtigung
- Ordner anlegen, umbenennen, löschen und leeren; Nachrichten per Drag & Drop verschieben
- Suche über Betreff, Absender und Text; Filter für Ungelesen, Gekennzeichnet und Mit Anhang
- Mehrfachauswahl (Strg/Umschalt), Rechtsklick-Menüs, Archivieren, Junk, Drucken, .eml herunterladen
- Verfassen mit Formatierung, Bildern, Anhängen (auch per Drag & Drop), Cc/Bcc, Adressvorschlägen,
  Wichtigkeit und Lesebestätigung; Antworten mit „AW:“ und Weiterleiten mit „WG:“ wie in Outlook
- Maximale Größe und Anzahl der Anhänge stellt der Admin unter **Einstellungen → Anhänge** ein (gilt sofort für alle); zu große Dateien werden schon beim Anhängen abgewiesen
- Entwürfe werden alle 90 Sekunden automatisch gesichert; Hinweis, wenn im Text ein Anhang erwähnt wird, aber keiner dabei ist
- externe Bilder werden blockiert (Schutz vor Tracking), Mails laufen in einem abgeschotteten Rahmen

**Signaturen**
- beliebig viele Signaturen mit Logo, Tabellen und Farben; Vorlage im ITbutSMART-Design
- pro Postfach eine Standard-Signatur für neue Mails und eine für Antworten

**Abwesenheitsnotiz**
- pro Postfach, optional mit Zeitraum
- läuft im Container und funktioniert deshalb auch mit Hetzner
- jeder Absender bekommt höchstens alle 4 Tage eine Antwort; Newsletter, Listen und noreply-Adressen werden übersprungen
- keine Antwort auf Unzustellbarkeitsmeldungen und auf Mails, die der Mailserver als Spam markiert hat
- höchstens 50 Antworten pro Postfach und Tag (`AUTOREPLY_MAX_PER_DAY`) – schützt die Absenderadresse vor Sperrlisten

**Kalender (CalDAV)**
- Ansichten Tag, Arbeitswoche, Woche und Monat; Mini-Kalender; Kalender ein- und ausblenden
- iCloud, Nextcloud, Mailcow und jeder andere CalDAV-Server, zusätzlich ein lokaler Kalender
- Serientermine, ganztägige Termine, Erinnerungen
- Serientermine wie in Outlook: „Nur diesen Termin“ oder „Die ganze Serie“ ändern bzw. löschen.
  Beim Bearbeiten bleiben Teilnehmer, Organisator, Ausnahmen und die Wiederholungsregel (z. B. Enddatum, Wochentage) erhalten
- Einladungen (.ics) aus Mails mit einem Klick übernehmen

**Benutzer & Sicherheit**
- mehrere Benutzer mit eigenem Login; Admin legt Benutzer an
- Zwei-Faktor-Anmeldung (TOTP, z. B. Bitwarden oder Microsoft Authenticator):
  **Pflicht für Administratoren**, für Benutzer freiwillig. Der Admin kann sie pro Benutzer verpflichtend machen.
  Wer verpflichtet ist und noch keine 2FA hat, muss sie direkt bei der Anmeldung einrichten.
- **LDAP / Active Directory**: Anmeldung mit dem Windows-Konto (sAMAccountName oder UPN), Benutzer werden automatisch angelegt,
  Zugriffsgruppe und Admin-Gruppe (auch verschachtelt), deaktivierte AD-Konten werden abgewiesen. Lokale Konten funktionieren weiterhin
- Postfach-Passwörter verschlüsselt mit AES-256-GCM, Schlüssel in `data/secret.key` oder als Docker-Secret
- Passwörter: mindestens 10 Zeichen und Abgleich mit bekannten Datenlecks (Have I Been Pwned; übertragen werden nur
  die ersten 5 Zeichen des Hashs, nie das Passwort). Ist der Dienst nicht erreichbar, wird das Passwort trotzdem angenommen
- Ersteinrichtung nur mit Einrichtungscode aus dem Container-Log
- Zugriffsmodus `local`/`proxy`/`open` (`ACCESS_MODE`); im LAN verschlüsselt über einen eigenen HTTPS-Port mit selbst signiertem Zertifikat
- Schutz vor Verbindungen ins interne Netz: Postfach- und CalDAV-Server im Container selbst (localhost), auf Link-Local-Adressen
  (z. B. 169.254.169.254) und – für normale Benutzer – in privaten Netzen werden abgewiesen. Admins dürfen interne Server eintragen,
  für alle freigeben lassen sie sich mit `ALLOWED_INTERNAL_HOSTS`
- Sicherheits-Header (CSP, Permissions-Policy, Cross-Origin-Schutz, HSTS bei HTTPS); Anmelde-Cookie mit `SameSite=Strict`
- Schutz vor Brute-Force (Zähler bleiben auch nach einem Neustart erhalten, Grenze je IP, je Benutzername und je Kombination) und CSRF
- Abmeldung nach Inaktivität (Standard 12 Stunden); LDAP-Konten werden stündlich gegen das AD geprüft:
  deaktiviert, gelöscht oder aus der Zugriffsgruppe entfernt → Sitzung endet sofort. Ist der DC nicht erreichbar, bleibt die Sitzung bestehen
- **Angemeldete Geräte** unter Einstellungen → Sicherheit: Browser, IP, Anmeldezeit und letzte Aktivität je Sitzung,
  einzelne Geräte abmelden oder „Auf allen anderen Geräten abmelden“. Admins können einen Benutzer überall abmelden.
  Mit der Sitzung endet auch die Live-Verbindung für neue Mails. Sitzungs-Tokens liegen nur als Hash in der Datenbank
- **Protokoll** (Audit-Log, Einstellungen → Protokoll, nur Admins): Anmeldungen (auch fehlgeschlagene, mit Grund und IP),
  Abmeldungen, Passwort- und 2FA-Änderungen, beendete Sitzungen, Postfach-/CalDAV-Verbindungen und alle Änderungen durch Admins.
  Passwörter stehen nie im Protokoll; Einträge werden nach 365 Tagen gelöscht (`AUDIT_DAYS`)
- Container gehärtet: schreibgeschütztes Dateisystem, keine Linux-Capabilities, `no-new-privileges`, Speicher- und Prozessgrenze,
  begrenzte Log-Größe. `docker stop` beendet sauber: laufende Sendungen werden abgeschlossen, Verbindungen und Datenbank geschlossen

## Installation (Dockhand / docker compose)

1. Den Ordner auf den Docker-Host kopieren, z. B. nach `/volume1/docker/mailbutsmart`.
2. In Dockhand einen neuen Stack aus `compose.yaml` anlegen, oder im Ordner ausführen:
   ```bash
   docker compose up -d --build
   ```
3. MAILbutSMART im LAN über `http://192.168.111.48:8080` aufrufen (leitet auf `https://192.168.111.48:8443` um, siehe
   „Zugriff“ unten) oder über Node64. Beim ersten Start legst du den Administrator an. Dafür fragt die Seite nach dem **Einrichtungscode** – er steht im Container-Log
   (`docker logs mailbutsmart` oder in Dockhand unter Logs) und gilt bis zum nächsten Neustart. So kann niemand anderes
   den Admin anlegen, der die Seite zufällig vor dir öffnet.
4. Unter **Einstellungen → Postfächer** das Hetzner-Postfach hinzufügen:
   E-Mail-Adresse und Passwort genügen, die Server sind schon voreingestellt.

Der Container hängt im macvlan-Netz `homelab` mit der IP **192.168.111.48**.
Für den Zugriff in Node64 einen Proxy-Host auf `192.168.111.48:8080` anlegen.

Der Health-Check (`/api/health`) prüft, ob die Datenbank antwortet und `/data` beschreibbar ist – Dockhand zeigt den
Container sonst als „unhealthy“. Die Antwort enthält keine Version und keine Interna.

## Updates und Versionen

Jede Version bekommt ein Git-Tag (z. B. `v1.2.0`). Daraus baut GitHub nach bestandenen Tests das Image für amd64 und arm64,
legt es unter `ghcr.io/skydog288/mailbutsmart` ab und erstellt ein Release mit der Liste der Änderungen.
Image-Tags:

| Tag | bekommt |
|---|---|
| `1` | alle Updates der Version 1 (empfohlen) |
| `1.2` | nur Fehlerbehebungen von 1.2 |
| `1.2.0` | genau diese Version – für Updates von Hand |
| `latest` | immer das neueste Release, auch eine künftige Version 2 mit größeren Änderungen |

Umstellen vom selbst gebauten Image: in `compose.yaml` die Zeilen `build: .` und `image: mailbutsmart:latest` durch
`image: ghcr.io/skydog288/mailbutsmart:1` ersetzen, dann `docker compose pull && docker compose up -d`. Das Volume bleibt,
die Daten auch. Die laufende Version steht im Container-Log und für Admins unten in den Einstellungen.
Zurück auf eine ältere Version: das Tag auf z. B. `1.1.0` setzen – vorher mit `docker exec mailbutsmart node src/backup.js` sichern.

Neue Version veröffentlichen: in `package.json` die Version erhöhen (der Release-Workflow bricht ab, wenn Tag und
`package.json` nicht zusammenpassen), mergen und das Tag setzen:
```bash
git tag v1.2.0 && git push origin v1.2.0
```
Beim allerersten Release ist das Paket auf GitHub privat: einmal unter *Packages → mailbutsmart → Package settings*
die Sichtbarkeit auf „Public“ stellen, sonst braucht der Docker-Host ein `docker login ghcr.io`.
### Zugriff: über Node64 oder direkt im LAN

`ACCESS_MODE` legt fest, wer den Container direkt erreichen darf:

| Modus | Wer darf zugreifen |
|---|---|
| `local` (in der `compose.yaml`) | Node64 (`TRUST_PROXY`) **und** Geräte aus dem lokalen Netz direkt – Standard: alle privaten Netze, einschränkbar mit `LOCAL_NETWORKS` |
| `proxy` | nur Node64 – direkte Aufrufe werden mit einem Hinweis abgewiesen |
| `open` | jeder (Standard ohne Angabe, wie in früheren Versionen) |

Damit Passwörter auch im LAN nicht unverschlüsselt übertragen werden, startet `HTTPS_PORT: 8443` einen zweiten, verschlüsselten Port.
Direkte Aufrufe per `http://192.168.111.48:8080` werden dorthin umgeleitet; Anfragen von Node64 laufen unverändert über 8080.
Der Container erzeugt dafür ein selbst signiertes Zertifikat (unter `/data/tls`, für seine IPs, den Rechnernamen und `LOCAL_HOSTNAMES`).
Der Browser warnt beim ersten Aufruf – den **Fingerabdruck** im Container-Log vergleichen und die Ausnahme bestätigen.
Ein eigenes Zertifikat (z. B. von der Domänen-CA) geht mit `TLS_CERT_FILE` und `TLS_KEY_FILE`. Ohne `HTTPS_PORT` ist der direkte Zugriff unverschlüsselt per HTTP möglich.

`proxy` und `local` brauchen `TRUST_PROXY`, sonst startet der Container nicht.
Server-Sent Events (Live-Aktualisierung) brauchen keine besondere Proxy-Einstellung.
HSTS am besten in Node64 aktivieren (dort endet HTTPS). Erscheint nach dem Speichern „Ungültige Anfrage (fremde Herkunft)“,
reicht der Proxy die Adresse nicht weiter – dann in der `compose.yaml` `ALLOWED_ORIGINS` mit der externen Adresse setzen.

## LDAP / Active Directory einrichten

Unter **Einstellungen → LDAP / AD** (nur für Admins):
1. „Vorlage Active Directory“ anklicken.
2. Server eintragen, empfohlen `ldaps://dc01.domäne.local:636`. Bei einer eigenen Domänen-CA deren Stammzertifikat (PEM) einfügen.
3. Ein Dienstkonto mit reinen Leserechten (Bind-DN + Passwort) und den Basis-DN eintragen.
4. Optional eine Zugriffsgruppe (nur deren Mitglieder dürfen sich anmelden) und eine Admin-Gruppe angeben.
5. Mit einem Benutzernamen „Testen“, dann aktivieren und speichern.

Der lokale Admin aus der Ersteinrichtung bleibt immer nutzbar, auch wenn der Domänencontroller einmal nicht erreichbar ist.

## Notfall: 2FA zurücksetzen

Hat ein anderer Admin Zugriff, setzt er die 2FA in der Benutzerverwaltung zurück. Ist das Handy des einzigen Admins weg:
```bash
docker exec -it mailbutsmart node src/reset-2fa.js <benutzername>
```
Bei der nächsten Anmeldung wird die 2FA neu eingerichtet.

## Sicherung

Alles liegt im Docker-Volume `mailbutsmart-data` (im Container unter `/data`):
- `mailbutsmart.db`: Benutzer, Postfach-Verbindungen, Signaturen, lokaler Kalender
- `backup/mailbutsmart-JJJJMMTT-HHMMSS.db`: automatische, geprüfte Sicherungen der Datenbank (siehe unten)
- `secret.key`: Schlüssel für die Passwörter. **Ohne diese Datei lassen sich die gespeicherten
  Postfach-Passwörter nicht mehr entschlüsseln.** Sie gehört deshalb unbedingt mit ins Backup (BACKUPbutSMART).

Die Mails selbst bleiben auf dem Mailserver (IMAP).

### Datenbank richtig sichern

Die Datenbank wird im laufenden Betrieb ständig geschrieben (SQLite im WAL-Modus). Eine einfache Kopie von
`mailbutsmart.db` kann deshalb unvollständig sein. Der Container legt darum selbst einmal täglich eine konsistente,
auf Fehler geprüfte Kopie unter `/data/backup/` an und hebt die letzten 7 auf (`BACKUP_KEEP`, `BACKUP_INTERVAL_HOURS`).

**In BACKUPbutSMART den Ordner `backup/` sichern** – `mailbutsmart.db`, `mailbutsmart.db-wal` und `mailbutsmart.db-shm` am besten ausschließen.
Eine Sicherung von Hand, z. B. vor einem Update oder als Pre-Hook direkt vor dem Backup-Lauf:
```bash
docker exec mailbutsmart node src/backup.js
```

### Rücksicherung

1. Container stoppen: `docker stop mailbutsmart`
2. Gewünschte Sicherung zurückkopieren (Dateiname anpassen, `ls` zeigt die vorhandenen; mit dem fertigen Image
   statt `mailbutsmart:latest` z. B. `ghcr.io/skydog288/mailbutsmart:1`):
   ```bash
   docker run --rm --user node -v mailbutsmart-data:/data --entrypoint sh mailbutsmart:latest -c \
     'ls /data/backup && cp /data/backup/mailbutsmart-20261221-031500.db /data/mailbutsmart.db && rm -f /data/mailbutsmart.db-wal /data/mailbutsmart.db-shm'
   ```
3. Container starten: `docker start mailbutsmart`

Wichtig: Zur Datenbank gehört der passende Schlüssel (`secret.key` bzw. `SECRET_KEY_FILE`) – ohne ihn
müssen alle Postfach-, CalDAV- und LDAP-Passwörter neu eingegeben werden, und die 2FA muss neu eingerichtet werden.

### Schlüssel auslagern (empfohlen)

Liegt `secret.key` im selben Volume wie die Datenbank, reicht ein gestohlenes Backup, um alle Postfach-Passwörter
und das LDAP-Dienstkonto zu entschlüsseln. Besser den Schlüssel getrennt ablegen:

1. Den vorhandenen Schlüssel aus dem Container kopieren (sonst sind die gespeicherten Passwörter weg):
   ```bash
   mkdir -p /volume1/docker/secrets
   docker cp mailbutsmart:/data/secret.key /volume1/docker/secrets/mailbutsmart.key
   chmod 600 /volume1/docker/secrets/mailbutsmart.key
   ```
2. In `compose.yaml` die Zeilen zu `SECRET_KEY_FILE` und `secrets` einkommentieren und den Stack neu starten.
3. Danach `secret.key` aus dem Volume löschen: `docker exec mailbutsmart rm /data/secret.key`
4. Die Schlüsseldatei **getrennt** von den Daten sichern (z. B. im Bitwarden-Tresor).

Ein selbst gewählter Schlüssel (`SECRET_KEY` oder `SECRET_KEY_FILE`) muss mindestens 32 Zeichen haben, sonst startet der Container nicht.
Neu erzeugen mit `openssl rand -hex 32`.

### Schlüssel wechseln

Zum Beispiel, wenn ein Backup mit `secret.key` in falsche Hände geraten sein könnte. Die gespeicherten Passwörter und
2FA-Geheimnisse werden beim nächsten Start mit dem neuen Schlüssel verschlüsselt – niemand muss etwas neu eingeben.

Mit dem automatisch erzeugten Schlüssel (`data/secret.key`):
```bash
docker exec mailbutsmart node src/backup.js
docker exec mailbutsmart node src/rotate-key.js
docker restart mailbutsmart
```
Der alte Schlüssel liegt danach in `data/secret.key.previous`. Im Log steht, wie viele Werte neu verschlüsselt wurden.
Den alten Schlüssel aufheben, solange es ältere Sicherungen gibt, die damit verschlüsselt sind – danach löschen.

Mit `SECRET_KEY_FILE` (Docker-Secret): neuen Schlüssel erzeugen (`openssl rand -hex 32`), den bisherigen als
`SECRET_KEY_PREVIOUS_FILE` und den neuen als `SECRET_KEY_FILE` eintragen, Stack neu starten.
`SECRET_KEY_PREVIOUS_FILE` später wieder entfernen.

## Einstellungen (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | 8080 | Port im Container |
| `TZ` | Europe/Berlin | Zeitzone für Kalender |
| `SECRET_KEY` | – | eigener Schlüssel statt `data/secret.key` (mind. 32 Zeichen) |
| `SECRET_KEY_FILE` | – | Datei mit dem Schlüssel, z. B. ein Docker-Secret (hat Vorrang) |
| `SECRET_KEY_PREVIOUS` / `SECRET_KEY_PREVIOUS_FILE` | – | bisheriger Schlüssel beim Schlüsselwechsel (siehe „Schlüssel wechseln“) |
| `TRUST_PROXY` | private Netze | IP des Reverse Proxys (Node64); ohne Angabe kann ein Gerät im LAN seine IP vortäuschen |
| `ACCESS_MODE` | open | `local`: Reverse Proxy und direkt aus dem LAN · `proxy`: nur Reverse Proxy · `open`: alle (siehe „Zugriff“) |
| `LOCAL_NETWORKS` | private Netze | Netze, die im Modus `local` direkt zugreifen dürfen, z. B. `192.168.111.0/24, 192.168.1.0/24` |
| `HTTPS_PORT` | – | zusätzlicher HTTPS-Port (z. B. 8443); direkte HTTP-Aufrufe werden dorthin umgeleitet |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | – | eigenes Zertifikat (PEM) für den HTTPS-Port statt des selbst signierten |
| `LOCAL_HOSTNAMES` | – | weitere Namen für das selbst signierte Zertifikat, z. B. `mailbutsmart.lan` |
| `SETUP_TOKEN` | – | fester Einrichtungscode für die Ersteinrichtung (mind. 12 Zeichen); ohne Angabe wird beim Start einer ins Log geschrieben |
| `ALLOWED_INTERNAL_HOSTS` | – | interne Server, die alle Benutzer als Postfach/CalDAV eintragen dürfen, z. B. `192.168.111.0/24,mail.intern` |
| `SESSION_IDLE_HOURS` | 12 | Abmeldung nach so vielen Stunden ohne Aktivität |
| `LDAP_RECHECK_MINUTES` | 60 | wie oft LDAP-Konten während einer Sitzung geprüft werden |
| `ALLOWED_ORIGINS` | – | weitere erlaubte Adressen, z. B. `https://mail.itbutsmart.de` – nur nötig, falls ändernde Aktionen mit „fremde Herkunft“ abgewiesen werden |
| `HIBP_CHECK` | an | `0` schaltet den Abgleich mit Have I Been Pwned ab |
| `AUTOREPLY_MAX_PER_DAY` | 50 | maximale Anzahl Abwesenheitsantworten pro Postfach und Tag |
| `TLS_INSECURE` | – | `1` schaltet die Zertifikatsprüfung für IMAP/SMTP ab – **nur zum Testen**, erzeugt eine Warnung im Log |
| `MAX_ATTACHMENT_MB` | 25 | Standard für die maximale Größe der Anhänge einer Mail (dazu bis zu 10 MB für den Text mit eingebetteten Bildern). Admins können den Wert unter **Einstellungen → Anhänge** ändern, das hat Vorrang |
| `MAX_ATTACHMENT_FILES` | 20 | Standard für die maximale Anzahl Anhänge pro Mail, ebenfalls unter **Einstellungen → Anhänge** änderbar |
| `BACKUP_KEEP` | 7 | so viele automatische Datenbank-Sicherungen aufheben; `0` schaltet sie ab |
| `BACKUP_INTERVAL_HOURS` | 24 | Abstand der automatischen Datenbank-Sicherungen |
| `SESSION_DAYS` | 14 | feste Obergrenze einer Anmeldung, auch bei Aktivität |
| `AUTOREPLY_INTERVAL` | 120 | Prüfintervall der Abwesenheitsnotiz in Sekunden |
| `AUDIT_DAYS` | 365 | so viele Tage bleiben Einträge im Protokoll (Audit-Log); `0` = nie löschen |
| `SHUTDOWN_TIMEOUT_MS` | 8000 | so lange wartet `docker stop` auf laufende Anfragen, danach wird hart beendet (unter `stop_grace_period` bleiben) |

## Tastenkürzel

Strg+N Neue E-Mail · Strg+R Antworten · Strg+Umschalt+R Allen antworten · Strg+F Weiterleiten ·
Entf Löschen · Strg+Q gelesen · Strg+U ungelesen · ↑/↓ blättern · Strg+Enter Senden · Strg+S Entwurf ·
im Kalender: ←/→ blättern, T heute

## Tests

Bei jedem Push und Pull Request laufen auf GitHub automatisch zwei Prüfungen (`.github/workflows/ci.yml`):

- **Tests:** Ersteinrichtung, Anmeldung, 2FA, LDAP, Zugriffsmodus und HTTPS, Größen-Grenzen, Schutz vor internen Zielen
  (auch über CalDAV-Weiterleitungen), Sitzungen und Abmelden auf allen Geräten, Protokoll, Schlüsselwechsel, sauberes Beenden,
  Serientermine im Kalender, Sicherung und Rücksicherung sowie der echte Mailfluss (Senden, Empfangen, Anhänge, Bcc, Ordner,
  Entwürfe) gegen einen Test-Mailserver (GreenMail). Dazu `npm audit` auf bekannte Lücken in den Abhängigkeiten.
- **Docker-Image:** baut das Image und startet es gehärtet wie in `compose.yaml` – mit Health-Check, HTTPS-Umleitung,
  Ersteinrichtung, Sicherung, der Rücksicherung genau wie oben beschrieben und `docker stop`.

Ein Release (Git-Tag `v…`) führt dieselben Tests aus, bevor das Image veröffentlicht wird (`.github/workflows/release.yml`).

Lokal (Node 22):

```bash
npm ci && npm test
```

Der Mailfluss-Test wird übersprungen, wenn kein Test-Mailserver läuft. GreenMail starten (Java nötig):

```bash
java -Dgreenmail.setup.test.all -Dgreenmail.auth.disabled -Dgreenmail.hostname=127.0.0.1 -Dgreenmail.api.port=8099 -jar greenmail-standalone-2.1.3.jar
```

Rauchtest für ein gebautes Image: `docker build -t mailbutsmart:test . && bash test/docker-smoke.sh`
