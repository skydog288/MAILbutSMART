#!/usr/bin/env bash
# Rauchtest für das Docker-Image: startet den Container wie in compose.yaml (lokaler Modus + HTTPS-Port) und prüft
# Health-Check, Umleitung auf HTTPS, Ersteinrichtung mit Einrichtungscode, Sicherung, die Rücksicherung aus dem README
# und sauberes Beenden. Gehärtet wie in compose.yaml: schreibgeschützt, ohne Capabilities, mit Speicher- und Prozessgrenze.
#   bash test/docker-smoke.sh [image]     (Standard: mailbutsmart:test)
set -euo pipefail
IMAGE=${1:-mailbutsmart:test}
NAME=mbs-smoke-$$
VOL=mbs-smoke-data-$$
HTTP=18080 HTTPS=18443

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail() { echo "FEHLER: $*" >&2; docker logs "$NAME" 2>&1 | tail -40 >&2 || true; exit 1; }
ok() { echo "ok - $*"; }

start() {
  docker run -d --name "$NAME" -v "$VOL:/data" -p "127.0.0.1:$HTTP:8080" -p "127.0.0.1:$HTTPS:8443" \
    --read-only --tmpfs /tmp:size=64m --cap-drop ALL --security-opt no-new-privileges:true --memory 1g --pids-limit 200 \
    -e ACCESS_MODE=local -e TRUST_PROXY=192.0.2.15 -e HTTPS_PORT=8443 -e HIBP_CHECK=0 "$IMAGE" >/dev/null
  # Der Docker-Health-Check läuft erst nach 30 s – vorher reicht es, dass die App antwortet
  for _ in $(seq 60); do
    [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || fail "Container läuft nicht"
    curl -sfk -o /dev/null "https://127.0.0.1:$HTTPS/api/health" && return 0
    sleep 1
  done
  fail "App antwortet nicht"
}

start
logs=$(docker logs "$NAME" 2>&1)
grep -q 'Zugriffsmodus: lokal' <<<"$logs" || fail "Zugriffsmodus fehlt im Log"
grep -q 'Fingerabdruck (SHA-256)' <<<"$logs" || fail "Zertifikats-Fingerabdruck fehlt im Log"
token=$(grep -o 'Einrichtungscode: [A-Z0-9-]*' <<<"$logs" | cut -d' ' -f2)
[ -n "$token" ] || fail "Einrichtungscode fehlt im Log"
ok "Start, Log mit Zugriffsmodus, Fingerabdruck und Einrichtungscode"

[ "$(docker exec "$NAME" id -u)" != 0 ] || fail "Container läuft als root"
ok "läuft nicht als root"
health=$(curl -sk "https://127.0.0.1:$HTTPS/api/health")
[[ "$health" == '{"ok":true,"db":"ok","data":"ok"}' ]] || fail "Health: $health"
ok "Health-Check mit Datenbank und Datenverzeichnis"

code=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "http://127.0.0.1:$HTTP/")
[[ "$code" == "308 https://127.0.0.1:8443/" ]] || fail "HTTP leitet nicht auf HTTPS um: $code"
ok "HTTP leitet auf HTTPS um"

status=$(curl -sk "https://127.0.0.1:$HTTPS/api/setup-status")
[[ "$status" == *'"needsSetup":true'* ]] || fail "setup-status: $status"
hdr=$(curl -sk -D - -o /dev/null "https://127.0.0.1:$HTTPS/")
grep -qi '^content-security-policy:' <<<"$hdr" || fail "CSP fehlt"
! grep -qi '^strict-transport-security:' <<<"$hdr" || fail "HSTS beim selbst signierten Zertifikat"
ok "HTTPS mit Sicherheits-Headern, ohne HSTS"

r=$(curl -sk -w ' %{http_code}' -H 'x-mbs: 1' -H 'content-type: application/json' \
  -d "{\"setupToken\":\"$token\",\"username\":\"admin\",\"password\":\"Rauchtest-Passwort-2026\"}" "https://127.0.0.1:$HTTPS/api/setup")
[[ "$r" == *' 200' ]] || fail "Ersteinrichtung: $r"
ok "Ersteinrichtung mit Einrichtungscode"

out=$(docker exec "$NAME" node src/backup.js) || fail "Sicherung: $out"
backup=$(docker exec "$NAME" sh -c 'ls /data/backup')
[[ "$backup" == mailbutsmart-*.db ]] || fail "Sicherungsdatei: $backup"
ok "Sicherung per docker exec ($backup)"

# Rücksicherung genau wie im README (Image-Name angepasst)
docker stop "$NAME" >/dev/null
docker run --rm --user node -v "$VOL:/data" --entrypoint sh "$IMAGE" -c \
  "ls /data/backup && cp /data/backup/$backup /data/mailbutsmart.db && rm -f /data/mailbutsmart.db-wal /data/mailbutsmart.db-shm" >/dev/null \
  || fail "Rücksicherung"
docker start "$NAME" >/dev/null
for _ in $(seq 30); do curl -sfk -o /dev/null "https://127.0.0.1:$HTTPS/api/health" && break; sleep 1; done
status=$(curl -sk "https://127.0.0.1:$HTTPS/api/setup-status")
[[ "$status" == *'"needsSetup":false'* ]] || fail "nach Rücksicherung: $status"
n=$(docker logs "$NAME" 2>&1 | grep -c 'Zertifikat erzeugt' || true)
[ "$n" -le 1 ] || fail "Zertifikat wurde beim Neustart neu erzeugt"
ok "Rücksicherung, Zertifikat bleibt erhalten"

# Docker-Health-Check (Intervall 30 s)
for _ in $(seq 50); do
  h=$(docker inspect -f '{{.State.Health.Status}}' "$NAME")
  [ "$h" = healthy ] && break
  sleep 2
done
[ "$h" = healthy ] || fail "Health-Status: $h"
ok "Docker meldet healthy"

# Sauberes Beenden: docker stop schickt SIGTERM, der Container muss vor Ablauf der Frist mit Code 0 enden
t0=$(date +%s)
docker stop -t 15 "$NAME" >/dev/null
dt=$(( $(date +%s) - t0 ))
code=$(docker inspect -f '{{.State.ExitCode}}' "$NAME")
[ "$code" = 0 ] || fail "Exit-Code nach docker stop: $code"
[ "$dt" -lt 10 ] || fail "docker stop dauerte $dt s"
docker logs "$NAME" 2>&1 | grep -q 'Beendet\.' || fail "kein sauberes Beenden im Log"
ok "docker stop beendet sauber in $dt s"
echo "Rauchtest bestanden"
