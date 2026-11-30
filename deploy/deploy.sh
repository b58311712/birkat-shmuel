#!/usr/bin/env bash
# עדכון גרסה בשרת: ./deploy/deploy.sh   (מתוך תיקיית הפרויקט)
# בונה את השרת מחדש בקונטיינר ואת הפרונט ומעתיק אותו לתיקייה ש-nginx מגיש.
set -euo pipefail
cd "$(dirname "$0")/.."

WEBROOT=/www/wwwroot/nachlatyaakov.org

echo "== שרת (Docker) =="
docker compose up -d --build
docker image prune -f >/dev/null

echo "== פרונט (build) =="
(cd client && npm ci && VITE_API_URL= npm run build)
mkdir -p "$WEBROOT"
rm -rf "$WEBROOT/dist.new"
cp -r client/dist "$WEBROOT/dist.new"
rm -rf "$WEBROOT/dist.old"
[ -d "$WEBROOT/dist" ] && mv "$WEBROOT/dist" "$WEBROOT/dist.old"
mv "$WEBROOT/dist.new" "$WEBROOT/dist"

echo "== בדיקת בריאות =="
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3005/api/health >/dev/null; then echo "השרת תקין ✓"; exit 0; fi
  sleep 1
done
echo "השרת לא עונה - בדקי: docker compose logs server" >&2
exit 1
