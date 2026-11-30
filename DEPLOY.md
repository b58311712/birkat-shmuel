# העלאת מטבח החסד לשרת (VPS)

הארכיטקטורה: **https://birkatshmuel.nachlatyaakov.org** (הדומיין הראשי ו-www מפנים אליה) · פרונט ושרת על ה-VPS · מסד ב-Supabase.

```
דפדפן ─► nginx (aaPanel, 443) ─┬─ /api/*  ─► Docker: matbach-server (127.0.0.1:3005)
                               └─ כל השאר ─► /www/wwwroot/nachlatyaakov.org/dist (build של client)
```

- אותו דומיין לפרונט ולשרת → אין CORS, `VITE_API_URL` ריק.
- השרת לא נרדם → המתזמן הפנימי (`scheduler.js`) רץ באמינות (`ENABLE_SCHEDULER=true`): שבתות, משובים, מייל שיבוץ למתנדבים והוצאות קבועות (כל יום 06:00). אין צורך ב-n8n.
- DNS: Cloudflare (רשומות A ל-`@`, `www` ו-`birkatshmuel` → IP השרת).

## קבצים
| קובץ | תפקיד |
|---|---|
| `docker-compose.yml` | קונטיינר השרת, פורט מקומי בלבד |
| `server/Dockerfile` | Node 22 alpine, אזור זמן ירושלים |
| `server/.env.production` | סודות הייצור (לא ב-git, הרשאות 600) |
| `deploy/nginx/nachlatyaakov.org.conf` | מותקן אל `/www/server/panel/vhost/nginx/` |
| `deploy/deploy.sh` | עדכון גרסה |

## עדכון גרסה
```bash
cd "/home/projects/birkat shmuel" && git pull && ./deploy/deploy.sh
```

## פקודות שימושיות
```bash
docker compose logs -f server       # לוגים
docker compose restart server       # הפעלה מחדש (אחרי שינוי .env.production)
nginx -t && nginx -s reload         # אחרי שינוי קובץ nginx
certbot renew --dry-run             # בדיקת חידוש תעודה (מתחדשת אוטומטית)
```

## תעודת HTTPS (חד-פעמי)
```bash
certbot certonly --webroot -w /www/wwwroot/nachlatyaakov.org \
  -d nachlatyaakov.org -d www.nachlatyaakov.org -d birkatshmuel.nachlatyaakov.org
cp deploy/nginx/nachlatyaakov.org.conf /www/server/panel/vhost/nginx/
nginx -t && nginx -s reload
```
החידוש אוטומטי (`certbot.timer`), ו-hook ב-`/etc/letsencrypt/renewal-hooks/deploy/` טוען מחדש את nginx.

## הערות
- כניסה לניהול (דמו): `manager@demo.local` / `Demo1234!`. כניסת לקוח (דמו): `050-123-4567`.
- Render נשאר כגיבוי כמה שבועות; ה-Blueprint הישן ב-`render.yaml`.
