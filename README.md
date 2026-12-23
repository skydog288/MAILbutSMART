<p align="center">
  <img src="public/favicon.svg" width="72" alt="">
</p>

<h1 align="center">MAILbutSMART</h1>

<p align="center">
  Selbst gehostete Webmail im ITbutSMART-Design – aufgebaut wie Outlook, mit Kalender, Signaturen und Abwesenheitsnotiz.
</p>

<p align="center">
  <a href="https://github.com/skydog288/MAILbutSMART/actions/workflows/ci.yml"><img src="https://github.com/skydog288/MAILbutSMART/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/skydog288/MAILbutSMART/releases/latest"><img src="https://img.shields.io/github/v/release/skydog288/MAILbutSMART?label=Version" alt="Version"></a>
  <a href="https://github.com/skydog288/MAILbutSMART/pkgs/container/mailbutsmart"><img src="https://img.shields.io/badge/Image-ghcr.io-blue?logo=docker&logoColor=white" alt="Docker-Image"></a>
  <img src="https://img.shields.io/badge/Plattform-amd64%20%7C%20arm64-lightgrey" alt="amd64 | arm64">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Lizenz-MIT-green" alt="Lizenz: MIT"></a>
</p>

![Posteingang im ITbutSMART-Design](docs/mail-navy.png)

<table>
  <tr>
    <td width="50%"><img src="docs/mail-outlook.png" alt="Helles Design im Outlook-Stil"></td>
    <td width="50%"><img src="docs/kalender.png" alt="Kalender in der Wochenansicht"></td>
  </tr>
  <tr>
    <td align="center"><sub>Helles Design im Outlook-Stil (Sonne/Mond-Knopf oben rechts)</sub></td>
    <td align="center"><sub>Kalender mit CalDAV und lokalem Kalender</sub></td>
  </tr>
</table>

## Inhalt

- [Funktionen](#funktionen)
- [Schnellstart](#schnellstart)
- [Zugriff: über Node64 oder direkt im LAN](#zugriff-über-node64-oder-direkt-im-lan)
- [Updates und Versionen](#updates-und-versionen)
- [Sicherheit](#sicherheit)
- [LDAP / Active Directory](#ldap--active-directory)
- [Sicherung und Rücksicherung](#sicherung-und-rücksicherung)
- [Schlüssel für die Passwörter](#schlüssel-für-die-passwörter)
- [Notfall: 2FA zurücksetzen](#notfall-2fa-zurücksetzen)
- [Einstellungen (Umgebungsvariablen)](#einstellungen-umgebungsvariablen)
- [Tastenkürzel](#tastenkürzel)
- [Entwicklung und Tests](#entwicklung-und-tests)
- [Lizenz](#lizenz)

## Funktionen

| | |
|---|---|
| 📬 **E-Mail** | mehrere Postfächer je Benutzer (IMAP/SMTP), neue Mails sofort per IMAP IDLE, Desktop-Benachrichtigung, Ordner, Drag & Drop, Suche und Filter |
| ✍️ **Verfassen** | Formatierung, Bilder, Anhänge, Cc/Bcc, Adressvorschläge, Wichtigkeit, Lesebestätigung, „AW:“/„WG:“ wie in Outlook, automatische Entwürfe |
| 🖋️ **Signaturen** | beliebig viele mit Logo und Tabellen, Vorlage im ITbutSMART-Design, je Postfach eine für neue Mails und eine für Antworten |
| 🏖️ **Abwesenheit** | Abwesenheitsnotiz je Postfach mit Zeitraum – läuft im Container, funktioniert also auch mit Hetzner |
| 📅 **Kalender** | Tag, Arbeitswoche, Woche, Monat; iCloud, Nextcloud, Mailcow oder jeder CalDAV-Server plus lokaler Kalender; Serientermine wie in Outlook |
| 👥 **Benutzer** | eigene Logins, Zwei-Faktor-Anmeldung, LDAP/Active Directory, Übersicht der angemeldeten Geräte, Protokoll für Admins |
| 🛡️ **Betrieb** | gehärteter Container, automatische geprüfte Datenbank-Sicherung, Health-Check, sauberes Beenden, fertige Images für amd64 und arm64 |

<details>
<summary><b>Alle Funktionen im Detail</b></summary>

**E-Mail**
- Hetzner ist voreingestellt (`mail.your-server.de`, IMAP 993 / SMTP 587) – E-Mail-Adresse und Passwort genügen
- Ordner anlegen, umbenennen, löschen und leeren; Nachrichten per Drag & Drop verschieben
- Suche über Betreff, Absender, Empfänger und Text – im geöffneten Ordner oder über alle Ordner des Postfachs; Filter für Ungelesen, Gekennzeichnet und Mit Anhang
- Mehrfachauswahl (Strg/Umschalt), Rechtsklick-Menüs, Archivieren, Junk, Drucken, .eml herunterladen
- Entwürfe werden alle 90 Sekunden gesichert; Hinweis, wenn im Text ein Anhang erwähnt wird, aber keiner dabei ist
- Maximale Größe und Anzahl der Anhänge stellt der Admin unter **Einstellungen → Anhänge** ein; zu große Dateien werden schon beim Anhängen abgewiesen
- externe Bilder werden blockiert (Schutz vor Tracking), Mails laufen in einem abgeschotteten Rahmen

**Abwesenheitsnotiz**
- jeder Absender bekommt höchstens alle 4 Tage eine Antwort
- keine Antwort an Newsletter, Mailinglisten, noreply-Adressen, Unzustellbarkeitsmeldungen und als Spam markierte Mails
- höchstens 50 Antworten pro Postfach und Tag (`AUTOREPLY_MAX_PER_DAY`) – schützt die Absenderadresse vor Sperrlisten

**Kalender**
- Mini-Kalender, Kalender ein- und ausblenden, ganztägige Termine
- Erinnerungen als Hinweis im Fenster und auf Wunsch als Desktop-Benachrichtigung, solange MAILbutSMART in einem Tab geöffnet ist
- Serientermine: „Nur diesen Termin“ oder „Die ganze Serie“ ändern bzw. löschen. Teilnehmer, Organisator, Ausnahmen
  und Wiederholungsregel bleiben beim Bearbeiten erhalten
- Einladungen (.ics) aus Mails mit einem Klick übernehmen

**Oberfläche**
- zwei Designs: dunkles ITbutSMART-Navy oder helles Blau/Weiß im Outlook-Stil, auch auf der Anmeldeseite; der Browser merkt sich die Wahl

</details>

## Schnellstart

Voraussetzung: Docker mit Compose (z. B. über Dockhand) und das macvlan-Netz `homelab`.

1. **Stack anlegen** – in Dockhand einen neuen Stack aus [`compose.yaml`](compose.yaml) anlegen oder auf dem Docker-Host:
   ```bash
   docker compose up -d
   ```
   Das Image kommt fertig von `ghcr.io/skydog288/mailbutsmart:1`, es muss nichts gebaut werden.
2. **Öffnen** – im LAN `http://192.168.111.48:8080` (leitet auf `https://192.168.111.48:8443` um) oder über Node64.
3. **Administrator anlegen** – die Seite fragt nach dem **Einrichtungscode**. Er steht im Container-Log
   (`docker logs mailbutsmart` oder in Dockhand unter Logs) und gilt bis zum nächsten Neustart. So kann niemand
   anderes den Admin anlegen, der die Seite zufällig vor dir öffnet. Danach richtest du die Zwei-Faktor-Anmeldung ein – für Admins ist sie Pflicht.
4. **Postfach hinzufügen** – unter **Einstellungen → Postfächer**. Für Hetzner genügen E-Mail-Adresse und Passwort.
5. **Node64** – einen Proxy-Host auf `192.168.111.48:8080` anlegen.

> [!NOTE]
> Die `compose.yaml` ist auf das Homelab zugeschnitten (macvlan-Netz `homelab`, feste IP, Node64 als Reverse Proxy).
> Ohne macvlan den Block `networks:` beim Dienst und am Ende der Datei entfernen und stattdessen Ports freigeben:
> ```yaml
>     ports:
>       - "8080:8080"
>       - "8443:8443"
> ```
> `TRUST_PROXY` auf die IP des eigenen Reverse Proxys setzen; ohne Reverse Proxy `ACCESS_MODE: local` lassen
> und `TRUST_PROXY: loopback` eintragen.

> [!TIP]
> In Dockhand zeigt der Health-Check (`/api/health`), ob die Datenbank antwortet und `/data` beschreibbar ist.
> Die Antwort enthält keine Version und keine Interna.

## Zugriff: über Node64 oder direkt im LAN

`ACCESS_MODE` legt fest, wer den Container direkt erreichen darf:

| Modus | Wer darf zugreifen |
|---|---|
| `local` *(in der `compose.yaml`)* | Node64 (`TRUST_PROXY`) **und** Geräte aus dem lokalen Netz direkt – Standard: alle privaten Netze, einschränkbar mit `LOCAL_NETWORKS` |
| `proxy` | nur Node64 – direkte Aufrufe werden mit einem Hinweis abgewiesen |
| `open` | jeder (Standard ohne Angabe) |

**Verschlüsselt im LAN:** `HTTPS_PORT: 8443` startet einen zweiten, verschlüsselten Port. Direkte Aufrufe per
`http://192.168.111.48:8080` werden dorthin umgeleitet, Anfragen von Node64 laufen unverändert über 8080.
Der Container erzeugt dafür ein selbst signiertes Zertifikat (unter `/data/tls`, für seine IPs, den Rechnernamen und `LOCAL_HOSTNAMES`).
Der Browser warnt beim ersten Aufruf – den **Fingerabdruck** im Container-Log vergleichen und die Ausnahme bestätigen.
Ein eigenes Zertifikat (z. B. von der Domänen-CA) geht mit `TLS_CERT_FILE` und `TLS_KEY_FILE`.

Gut zu wissen:
- `proxy` und `local` brauchen `TRUST_PROXY`, sonst startet der Container nicht.
- HSTS am besten in Node64 aktivieren (dort endet HTTPS). Die Live-Aktualisierung braucht keine besondere Proxy-Einstellung.
- Erscheint beim Speichern „Ungültige Anfrage (fremde Herkunft)“, reicht der Proxy die Adresse nicht weiter –
  dann `ALLOWED_ORIGINS` mit der externen Adresse setzen.

## Updates und Versionen

Jede Version bekommt ein Git-Tag (z. B. `v1.2.1`). GitHub führt dann alle Tests aus, baut das Image für amd64 und arm64,
legt es unter [`ghcr.io/skydog288/mailbutsmart`](https://github.com/skydog288/MAILbutSMART/pkgs/container/mailbutsmart)
ab und erstellt ein [Release](https://github.com/skydog288/MAILbutSMART/releases) mit der Liste der Änderungen.

| Image-Tag | bekommt |
|---|---|
| `1` | alle Updates der Version 1 – **empfohlen, steht in der `compose.yaml`** |
| `1.2` | nur Fehlerbehebungen von 1.2 |
| `1.2.1` | genau diese Version – Updates nur von Hand |
| `latest` | immer das neueste Release, auch eine künftige Version 2 mit größeren Änderungen |

**Update einspielen** (in Dockhand: Stack mit „Pull“ neu laden):
```bash
docker exec mailbutsmart node src/backup.js
docker compose pull && docker compose up -d
```
Volume und Daten bleiben erhalten. Die laufende Version steht im Container-Log und für Admins unten in den Einstellungen.
Zurück auf eine ältere Version: das Image-Tag z. B. auf `1.1.0` setzen.

**Neue Version veröffentlichen:** in `package.json` die Version erhöhen, mergen und das Tag setzen.
Passen Tag und `package.json` nicht zusammen, bricht der Release-Workflow ab.
```bash
git tag v1.2.1 && git push origin v1.2.1
```

Selbst bauen statt das fertige Image laden: in der `compose.yaml` die `image:`-Zeile durch `build: .` und
`image: mailbutsmart:latest` ersetzen und `docker compose up -d --build` ausführen.

## Sicherheit

**Anmeldung**
- **Zwei-Faktor-Anmeldung** (TOTP, z. B. Bitwarden oder Microsoft Authenticator): Pflicht für Administratoren, für Benutzer
  freiwillig – der Admin kann sie pro Benutzer verpflichtend machen. Wer verpflichtet ist, richtet sie direkt bei der Anmeldung ein
- Passwörter: mindestens 10 Zeichen und Abgleich mit bekannten Datenlecks (Have I Been Pwned – übertragen werden nur die
  ersten 5 Zeichen des Hashs, nie das Passwort). Ist der Dienst nicht erreichbar, wird das Passwort trotzdem angenommen
- Schutz vor Brute-Force (Grenze je IP, je Benutzername und je Kombination, übersteht einen Neustart) und vor CSRF
- Ersteinrichtung nur mit Einrichtungscode aus dem Container-Log
- 2FA-Einrichtung ist an die Sitzung gebunden und läuft nach 10 Minuten ab; Einrichtung und Abschaltung sind auf 10 Versuche in 15 Minuten begrenzt. Andere Sitzungen werden bei erfolgreicher Einrichtung beendet.

**Sitzungen**
- **Angemeldete Geräte** unter Einstellungen → Sicherheit: Browser, IP, Anmeldezeit und letzte Aktivität je Sitzung;
  einzelne Geräte abmelden oder „Auf allen anderen Geräten abmelden“. Admins können einen Benutzer überall abmelden
- Abmeldung nach 12 Stunden ohne Aktivität, spätestens nach 14 Tagen. Mit der Sitzung endet auch die Live-Verbindung für neue Mails
- Sitzungs-Tokens liegen nur als Hash in der Datenbank; Anmelde-Cookie mit `HttpOnly` und `SameSite=Strict`

**Protokoll** (Einstellungen → Protokoll, nur Admins)
- Anmeldungen – auch fehlgeschlagene, mit Grund und IP –, Abmeldungen, Passwort- und 2FA-Änderungen, beendete Sitzungen,
  Postfach- und CalDAV-Verbindungen sowie alle Änderungen durch Admins
- Suche und Filter „Nur fehlgeschlagene“; Passwörter stehen nie im Protokoll; Einträge werden nach 365 Tagen gelöscht (`AUDIT_DAYS`)

**Daten und Verbindungen**
- Postfach-, CalDAV- und LDAP-Passwörter sowie 2FA-Geheimnisse sind mit AES-256-GCM verschlüsselt, der Schlüssel lässt sich auslagern und wechseln
- Schutz vor Verbindungen ins interne Netz: Postfach- und CalDAV-Server im Container selbst (localhost), auf Link-Local-Adressen
  (z. B. 169.254.169.254) und – für normale Benutzer – in privaten Netzen werden abgewiesen, auch über CalDAV-Weiterleitungen.
  Admins dürfen interne Server eintragen, für alle freigeben lassen sie sich mit `ALLOWED_INTERNAL_HOSTS`. Explizite Ausnahmen nur für tatsächlich vertrauenswürdige Ziele setzen. Geprüfte DNS-Adressen werden direkt für IMAP/SMTP/CalDAV verwendet; nicht auflösbare Ziele werden vor dem Verbindungsaufbau abgelehnt.
- IMAP/SMTP erfordern TLS (auch STARTTLS), CalDAV erfordert HTTPS. Nur für lokale Testserver ist `ALLOW_INSECURE_TRANSPORT=1` verfügbar.
- Versand-Kennungen verhindern wiederholtes Absenden aus demselben Verfassen-Fenster auch nach Neustart (30 Tage); bei unklarem SMTP-Status erfolgt kein automatischer Neuversand.
- Anhangsgrenzen gelten serverseitig für die Summe aus hochgeladenen, weitergeleiteten und eingebetteten Dateien.
- Sicherheits-Header (CSP, Permissions-Policy, Cross-Origin-Schutz, HSTS bei HTTPS)

**Container**
- schreibgeschütztes Dateisystem (geschrieben wird nur in `/data` und `/tmp`), läuft nicht als root, keine Linux-Capabilities, `no-new-privileges`
- Grenzen für Speicher (1 GB) und Prozesse, Log-Rotation (5 × 10 MB)
- `docker stop` beendet sauber: laufende Sendungen werden abgeschlossen, Verbindungen und Datenbank geschlossen

## LDAP / Active Directory

Anmeldung mit dem Windows-Konto (sAMAccountName oder UPN). Benutzer werden bei der ersten Anmeldung automatisch angelegt,
Zugriffs- und Admin-Gruppe werden auch verschachtelt aufgelöst. Konten werden stündlich gegen das AD geprüft: deaktiviert,
gelöscht oder aus der Zugriffsgruppe entfernt → die Sitzung endet. Ist der Domänencontroller nicht erreichbar, bleibt sie bestehen.

Einrichten unter **Einstellungen → LDAP / AD** (nur für Admins):
1. „Vorlage Active Directory“ anklicken.
2. Server eintragen, empfohlen `ldaps://dc01.domäne.local:636`. Bei einer eigenen Domänen-CA deren Stammzertifikat (PEM) einfügen.
3. Ein Dienstkonto mit reinen Leserechten (Bind-DN + Passwort) und den Basis-DN eintragen.
4. Optional eine Zugriffsgruppe (nur deren Mitglieder dürfen sich anmelden) und eine Admin-Gruppe angeben.
5. Mit einem Benutzernamen „Testen“, dann aktivieren und speichern.

Der lokale Admin aus der Ersteinrichtung bleibt immer nutzbar, auch wenn der Domänencontroller einmal nicht erreichbar ist.

## Sicherung und Rücksicherung

Alles liegt im Docker-Volume `mailbutsmart-data` (im Container unter `/data`). Die Mails selbst bleiben auf dem Mailserver.

| Datei | Inhalt |
|---|---|
| `mailbutsmart.db` | Benutzer, Postfach-Verbindungen, Signaturen, lokaler Kalender, Protokoll |
| `backup/mailbutsmart-JJJJMMTT-HHMMSS.db` | automatische, geprüfte Sicherungen der Datenbank |
| `secret.key` | Schlüssel für die gespeicherten Passwörter – **ohne ihn lassen sie sich nicht mehr entschlüsseln** |
| `tls/` | selbst signiertes Zertifikat für den HTTPS-Port |

**Was BACKUPbutSMART sichern sollte:** den Ordner `backup/` und `secret.key` (oder die ausgelagerte Schlüsseldatei).
`mailbutsmart.db`, `-wal` und `-shm` am besten ausschließen: Die Datenbank wird im laufenden Betrieb ständig geschrieben
(SQLite im WAL-Modus), eine einfache Kopie kann unvollständig sein. Darum legt der Container selbst einmal täglich eine
konsistente, auf Fehler geprüfte Kopie an und hebt die letzten 7 auf (`BACKUP_KEEP`, `BACKUP_INTERVAL_HOURS`).

Sicherung von Hand, z. B. vor einem Update oder als Pre-Hook direkt vor dem Backup-Lauf:
```bash
docker exec mailbutsmart node src/backup.js
```

**Rücksicherung**
1. Container stoppen: `docker stop mailbutsmart`
2. Gewünschte Sicherung zurückkopieren (Dateiname anpassen, `ls` zeigt die vorhandenen):
   ```bash
   docker run --rm --user node -v mailbutsmart-data:/data --entrypoint sh ghcr.io/skydog288/mailbutsmart:1 -c \
     'ls /data/backup && cp /data/backup/mailbutsmart-20261221-031500.db /data/mailbutsmart.db && rm -f /data/mailbutsmart.db-wal /data/mailbutsmart.db-shm'
   ```
3. Container starten: `docker start mailbutsmart`

> [!IMPORTANT]
> Zur Datenbank gehört der passende Schlüssel (`secret.key` bzw. `SECRET_KEY_FILE`). Ohne ihn müssen alle Postfach-,
> CalDAV- und LDAP-Passwörter neu eingegeben und die 2FA neu eingerichtet werden.

## Schlüssel für die Passwörter

### Auslagern (empfohlen)

Liegt `secret.key` im selben Volume wie die Datenbank, reicht ein gestohlenes Backup, um alle gespeicherten Passwörter
zu entschlüsseln. Besser den Schlüssel getrennt ablegen:

1. Den vorhandenen Schlüssel aus dem Container kopieren (sonst sind die gespeicherten Passwörter weg):
   ```bash
   mkdir -p /volume1/docker/secrets
   docker cp mailbutsmart:/data/secret.key /volume1/docker/secrets/mailbutsmart.key
   chmod 600 /volume1/docker/secrets/mailbutsmart.key
   ```
2. In `compose.yaml` die Zeilen zu `SECRET_KEY_FILE` und `secrets` einkommentieren und den Stack neu starten.
3. Danach `secret.key` aus dem Volume löschen: `docker exec mailbutsmart rm /data/secret.key`
4. Die Schlüsseldatei **getrennt** von den Daten sichern (z. B. im Bitwarden-Tresor).

Ein selbst gewählter Schlüssel (`SECRET_KEY` oder `SECRET_KEY_FILE`) muss mindestens 32 Zeichen haben, sonst startet
der Container nicht. Erzeugen mit `openssl rand -hex 32`.

### Wechseln

Zum Beispiel, wenn ein Backup mit dem Schlüssel in falsche Hände geraten sein könnte. Beim nächsten Start werden alle
gespeicherten Passwörter und 2FA-Geheimnisse mit dem neuen Schlüssel verschlüsselt – niemand muss etwas neu eingeben.

Mit dem automatisch erzeugten Schlüssel (`data/secret.key`):
```bash
docker exec mailbutsmart node src/backup.js
docker exec mailbutsmart node src/rotate-key.js
docker restart mailbutsmart
```
Der alte Schlüssel liegt danach in `data/secret.key.previous`; im Log steht, wie viele Werte neu verschlüsselt wurden.
Den alten Schlüssel aufheben, solange es ältere Sicherungen gibt, die damit verschlüsselt sind – danach löschen.

Mit `SECRET_KEY_FILE` (Docker-Secret): neuen Schlüssel erzeugen, den bisherigen als `SECRET_KEY_PREVIOUS_FILE` und den
neuen als `SECRET_KEY_FILE` eintragen, Stack neu starten. `SECRET_KEY_PREVIOUS_FILE` später wieder entfernen.

## Notfall: 2FA zurücksetzen

Hat ein anderer Admin Zugriff, setzt er die 2FA in der Benutzerverwaltung zurück. Ist das Handy des einzigen Admins weg:
```bash
docker exec -it mailbutsmart node src/reset-2fa.js <benutzername>
```
Bei der nächsten Anmeldung wird die 2FA neu eingerichtet.

## Einstellungen (Umgebungsvariablen)

Alle Werte sind optional. Die wichtigsten stehen schon kommentiert in der [`compose.yaml`](compose.yaml).

**Zugriff und Netz**

| Variable | Standard | Bedeutung |
|---|---|---|
| `ACCESS_MODE` | `open` | `local`: Reverse Proxy und direkt aus dem LAN · `proxy`: nur Reverse Proxy · `open`: alle |
| `TRUST_PROXY` | private Netze | IP des Reverse Proxys (Node64); ohne Angabe kann ein Gerät im LAN seine IP vortäuschen |
| `LOCAL_NETWORKS` | private Netze | Netze, die im Modus `local` direkt zugreifen dürfen, z. B. `192.168.111.0/24, 192.168.1.0/24` |
| `HTTPS_PORT` | – | zusätzlicher HTTPS-Port (z. B. 8443); direkte HTTP-Aufrufe werden dorthin umgeleitet |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | – | eigenes Zertifikat (PEM) für den HTTPS-Port statt des selbst signierten |
| `LOCAL_HOSTNAMES` | – | weitere Namen für das selbst signierte Zertifikat, z. B. `mailbutsmart.lan` |
| `ALLOWED_ORIGINS` | – | weitere erlaubte Adressen, z. B. `https://mail.itbutsmart.de` – nur bei „fremde Herkunft“ nötig |
| `ALLOWED_INTERNAL_HOSTS` | – | interne Server, die alle Benutzer als Postfach/CalDAV eintragen dürfen, z. B. `192.168.111.0/24,mail.intern` |
| `PORT` | 8080 | HTTP-Port im Container |

**Anmeldung und Sitzungen**

| Variable | Standard | Bedeutung |
|---|---|---|
| `SESSION_IDLE_HOURS` | 12 | Abmeldung nach so vielen Stunden ohne Aktivität |
| `SESSION_DAYS` | 14 | feste Obergrenze einer Anmeldung, auch bei Aktivität |
| `LDAP_RECHECK_MINUTES` | 60 | wie oft LDAP-Konten während einer Sitzung geprüft werden |
| `SETUP_TOKEN` | – | fester Einrichtungscode (mind. 12 Zeichen); ohne Angabe wird beim Start einer ins Log geschrieben |
| `HIBP_CHECK` | an | `0` schaltet den Abgleich mit Have I Been Pwned ab |
| `AUDIT_DAYS` | 365 | so viele Tage bleiben Einträge im Protokoll; `0` = nie löschen |

**Schlüssel**

| Variable | Standard | Bedeutung |
|---|---|---|
| `SECRET_KEY` | – | eigener Schlüssel statt `data/secret.key` (mind. 32 Zeichen) |
| `SECRET_KEY_FILE` | – | Datei mit dem Schlüssel, z. B. ein Docker-Secret (hat Vorrang) |
| `SECRET_KEY_PREVIOUS` / `SECRET_KEY_PREVIOUS_FILE` | – | bisheriger Schlüssel beim [Schlüsselwechsel](#wechseln) |

**Mail und Kalender**

| Variable | Standard | Bedeutung |
|---|---|---|
| `MAX_ATTACHMENT_MB` | 25 | Standard für die Gesamtgröße der Anhänge einer Mail (plus bis zu 10 MB für eingebettete Bilder); unter **Einstellungen → Anhänge** änderbar, das hat Vorrang |
| `MAX_ATTACHMENT_FILES` | 20 | Standard für die Anzahl Anhänge pro Mail, ebenfalls unter **Einstellungen → Anhänge** änderbar |
| `AUTOREPLY_MAX_PER_DAY` | 50 | maximale Anzahl Abwesenheitsantworten pro Postfach und Tag |
| `AUTOREPLY_INTERVAL` | 120 | Prüfintervall der Abwesenheitsnotiz in Sekunden |
| `TZ` | Europe/Berlin | Zeitzone für den Kalender |
| `ALLOW_INSECURE_TRANSPORT` | – | `1` erlaubt unverschlüsseltes IMAP/SMTP und HTTP-CalDAV – **nur zum Testen**; sonst wird TLS/HTTPS erzwungen |
| `TLS_INSECURE` | – | `1` schaltet die Zertifikatsprüfung für IMAP/SMTP ab – **nur zum Testen**, erzeugt eine Warnung im Log |

**Betrieb**

| Variable | Standard | Bedeutung |
|---|---|---|
| `BACKUP_KEEP` | 7 | so viele automatische Datenbank-Sicherungen aufheben; `0` schaltet sie ab |
| `BACKUP_INTERVAL_HOURS` | 24 | Abstand der automatischen Sicherungen |
| `SHUTDOWN_TIMEOUT_MS` | 8000 | so lange wartet `docker stop` auf laufende Anfragen (unter `stop_grace_period` bleiben) |

## Tastenkürzel

| E-Mail | | Verfassen | | Kalender | |
|---|---|---|---|---|---|
| Strg+N | Neue E-Mail | Strg+Enter | Senden | ← / → | blättern |
| Strg+R | Antworten | Strg+S | Entwurf speichern | T | heute |
| Strg+Umschalt+R | Allen antworten | | | Strg+N | Neuer Termin |
| Strg+F | Weiterleiten | | | | |
| Entf | Löschen | | | | |
| Umschalt+Entf | endgültig löschen | | | | |
| Strg+Q / Strg+U | gelesen / ungelesen | | | | |
| ↑ / ↓ oder J / K | blättern | | | | |
| F5 | aktualisieren | | | | |

## Entwicklung und Tests

Node.js 22 mit Express, ImapFlow, Nodemailer, tsdav und SQLite (better-sqlite3); die Oberfläche ist reines JavaScript ohne Build-Schritt.

```bash
npm ci
npm start        # http://localhost:8080
npm test
```

Bei jedem Push und Pull Request prüft GitHub automatisch ([`ci.yml`](.github/workflows/ci.yml)):
- **Tests** – Ersteinrichtung, Anmeldung, 2FA, LDAP, Zugriffsmodus und HTTPS, Größen-Grenzen, Schutz vor internen Zielen,
  Sitzungen und Abmelden auf allen Geräten, Protokoll, Schlüsselwechsel, sauberes Beenden, Serientermine, Sicherung und
  Rücksicherung sowie der echte Mailfluss (Senden, Empfangen, Anhänge, Bcc, Ordner, Entwürfe) gegen einen Test-Mailserver
  und das Verfassen in einem echten Browser (Entwürfe, Postfach wechseln, Weiterleiten, Bildsperre).
  Dazu `npm audit` auf bekannte Lücken in den Abhängigkeiten
- **Docker-Image** – baut das Image und startet es gehärtet wie in der `compose.yaml`: Health-Check, HTTPS-Umleitung,
  Ersteinrichtung, Sicherung, Rücksicherung und `docker stop`

Ein Release ([`release.yml`](.github/workflows/release.yml)) führt dieselben Prüfungen aus, bevor das Image veröffentlicht wird.

Mailfluss- und Browser-Test werden lokal übersprungen, wenn kein Test-Mailserver läuft; der Browser-Test braucht außerdem
Chrome oder Chromium (anderer Pfad: `CHROME_PATH`). GreenMail starten (Java nötig):
```bash
java -Dgreenmail.setup.test.all -Dgreenmail.auth.disabled -Dgreenmail.hostname=127.0.0.1 -Dgreenmail.api.port=8099 -jar greenmail-standalone-2.1.3.jar
```

Rauchtest für ein selbst gebautes Image:
```bash
docker build -t mailbutsmart:test . && bash test/docker-smoke.sh
```

<details>
<summary><b>Aufbau des Projekts</b></summary>

| Pfad | Inhalt |
|---|---|
| `src/server.js` | Webserver und API: Anmeldung, Sitzungen, Benutzer, Postfächer, Protokoll, Health-Check |
| `src/imap.js` · `src/smtp.js` | Postfächer lesen (inkl. IDLE) und Mails senden |
| `src/calendar.js` | CalDAV und lokaler Kalender, Serientermine |
| `src/ldap.js` | Anmeldung über LDAP / Active Directory |
| `src/access.js` · `src/netguard.js` | Zugriffsmodus, HTTPS-Port, Schutz vor internen Zielen |
| `src/db.js` | Datenbank, Verschlüsselung, Audit-Log |
| `src/backup.js` · `src/rotate-key.js` · `src/reset-2fa.js` | Werkzeuge für Sicherung, Schlüsselwechsel und Notfall |
| `public/` | Oberfläche (HTML, CSS, JavaScript) |
| `test/` | automatische Tests und Docker-Rauchtest |

</details>

## Lizenz

Code: [MIT](LICENSE).
