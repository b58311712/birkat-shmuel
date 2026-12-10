---
name: smoke
description: העלאת השרת והלקוח של מטבח החסד לבדיקה על ה-VPS ואימות שהשינוי באמת עובד, בלי לגעת בייצור שרץ על אותה מכונה. כולל שחרור פורטים, בדיקות HTTP ומנהרת SSH לצפייה בדפדפן. Use when asked to run the app, start the server, test in the browser, verify a change works end to end, להריץ / להעלות / לבדוק שזה עובד.
---

# הרצה ואימות

## לפני הכול: הייצור רץ על אותה מכונה

הפרודקשן רץ על ה-VPS הזה, בקונטיינר Docker שמאזין על **127.0.0.1:3005**. לכן:

- **שרת הבדיקה עולה על 3055, אף פעם לא על 3005.** פקודה שמשחררת את 3005 מפילה את האתר החי.
- הלקוח עולה על 5173, ומפנה את `/api` לשרת הבדיקה דרך `API_PORT=3055` (ב-`client/vite.config.js`). בלי המשתנה הזה הוא היה פונה לשרת הייצור.
- `server/.env` מחובר למסד הנתונים האמיתי. בדיקה שכותבת נתונים כותבת אותם באמת: לעבוד עם נתוני הדמו, ולא למחוק או לשנות נתונים אמיתיים.
- המתזמן (מיילים, יצירת שבתות) כבוי בשרת הבדיקה: `ENABLE_SCHEDULER=false` במפורש, כדי שלא ישלח מיילים במקביל לייצור.
- על המכונה מותקן Node 20, ו-`@supabase/supabase-js` דורש 22 (בלעדיו השרת קורס ב-`websocket-factory`). לכן שרת הבדיקה רץ בקונטיינר זמני `bs-smoke` מהאימג' של הייצור (`birkatshmuel-server`, Node 22), עם הקוד מהתיקייה מותקן בתוכו. לא מורידים כלום ולא נוגעים בקונטיינר החי `matbach-server`.

## מגבלה שצריך להצהיר עליה

אין כאן כלי אוטומציה לדפדפן. אפשר להעלות את המערכת ולבדוק אותה ברמת HTTP, אבל **לא לראות את המסך**. לכן לא כותבים "אומת בדפדפן" אלא אם המשתמשת אמרה שראתה. הניסוח הנכון: "השרת עונה נכון, נותר אימות ויזואלי".

## 1. שחרור פורטים

רק 3055 ו-5173, וקונטיינר בדיקה שנשאר מריצה קודמת. ריצה שנתקעה תמנע עלייה (`strictPort` בלקוח):

```bash
docker rm -f bs-smoke >/dev/null 2>&1; fuser -k 3055/tcp 5173/tcp 2>/dev/null; true
```

## 2. העלאה

מתוך תיקיית הפרויקט:

```bash
cd "/home/projects/birkat shmuel"
docker run -d --rm --name bs-smoke --network host -v "$PWD/server:/app" -w /app \
  -e PORT=3055 -e ENABLE_SCHEDULER=false -e NODE_ENV=development \
  birkatshmuel-server node src/index.js
(cd client && API_PORT=3055 nohup npx vite > /tmp/bs-client.log 2>&1 &)
```

שינוי בקוד השרת או ב-`server/.env` מחייב הפעלה מחדש של הקונטיינר (סעיף 1 ואז שוב סעיף 2). אחרי `npm install` חדש בשרת שמוסיף מודול native, הקונטיינר (alpine) עלול לא להתאים, ואז לבדוק לפני שמניחים שהקוד שבור.

## 3. בדיקת בריאות

Vite מאזין על `localhost` בלבד (IPv6, `::1`), ולכן הבדיקות פונות ל-`localhost` ולא ל-`127.0.0.1`:

```bash
for i in $(seq 1 30); do curl -fsS -o /dev/null http://localhost:3055/api/health 2>/dev/null && curl -fsS -o /dev/null http://localhost:5173/ 2>/dev/null && break; sleep 1; done
curl -s -o /dev/null -w 'server %{http_code}\n' http://localhost:3055/api/health
curl -s -o /dev/null -w 'client %{http_code}\n' http://localhost:5173/
curl -s -o /dev/null -w 'proxy  %{http_code}\n' http://localhost:5173/api/health
```

שלוש תשובות 200. אם משהו לא עונה, לקרוא את `docker logs bs-smoke` או `/tmp/bs-client.log` לפני שמנחשים.

## 4. אימות הזרימה שנגעת בה

לבדוק בפועל את ה-endpoint שהשתנה, לא רק שהשרת חי. למשל:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3055/api/admin/orders
```

מסכי ניהול מוגנים ב-JWT, ולכן בקשה בלי טוקן מחזירה 401. **401 היא תשובה תקינה**: היא מוכיחה שהראוט קיים ושההגנה עובדת. 404 אומר שהראוט לא נרשם.

## 5. מה למסור למשתמשת

הלקוח מאזין רק על המכונה עצמה. כדי לראות אותו בדפדפן, המשתמשת פותחת מנהרה מהמחשב שלה (PowerShell), ומשאירה את החלון פתוח:

```powershell
ssh -N -L 5173:localhost:5173 root@158.220.125.104
```

ואז נותנים לה נתיב לחיצות מדויק, לא "תבדקי שזה עובד":

- כתובת: `http://localhost:5173`
- כניסת מנהל: `manager@demo.local`
- כניסת לקוח דמו: טלפון `050-123-4567`
- המסך המדויק, הלשונית המדויקת, ומה אמור להיראות שם אחרי השינוי.

## 6. ניקוי

בסוף, אותה פקודה מסעיף 1: מסירה את `bs-smoke` ומשחררת את 5173. לא להשאיר תהליכים או קונטיינרים תלויים. לא לגעת בקונטיינר `matbach-server`, ולוודא שהייצור עדיין עונה:

```bash
curl -s -o /dev/null -w 'prod %{http_code}\n' http://127.0.0.1:3005/api/health
```
