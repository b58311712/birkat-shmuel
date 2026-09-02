---
name: smoke
description: העלאת השרת והלקוח של מטבח החסד ואימות שהשינוי באמת עובד, כולל שחרור פורטים תפוסים ובדיקות HTTP. Use when asked to run the app, start the server, test in the browser, verify a change works end to end, להריץ / להעלות / לבדוק שזה עובד.
---

# הרצה ואימות

## מגבלה שצריך להצהיר עליה

אין בסביבה הזו כלי אוטומציה לדפדפן. אני יכול להעלות את המערכת ולבדוק אותה ברמת HTTP, אבל **לא לראות את המסך**. לכן: אל תכתוב "אומת בדפדפן" אלא אם המשתמשת אמרה שהיא ראתה. הניסוח הנכון הוא "השרת עונה נכון, נותר אימות ויזואלי".

## 1. שחרור פורטים

השרת על 3005, הלקוח על 5173 עם `strictPort` (לא יקפוץ לפורט אחר). ריצה קודמת שנתקעה תמנע עלייה.

```powershell
Get-NetTCPConnection -LocalPort 3005,5173 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force }
```

## 2. העלאה

שני תהליכים ברקע, כל אחד עם לוג לקובץ:

```powershell
Start-Process -FilePath "node" -ArgumentList "src/index.js" `
  -WorkingDirectory "C:\Users\1\birkat shmuel\server" -NoNewWindow `
  -RedirectStandardOutput "$env:TEMP\bs-server.out" -RedirectStandardError "$env:TEMP\bs-server.err"

Start-Process -FilePath "cmd" -ArgumentList "/c npx vite" `
  -WorkingDirectory "C:\Users\1\birkat shmuel\client" -NoNewWindow `
  -RedirectStandardOutput "$env:TEMP\bs-client.out" -RedirectStandardError "$env:TEMP\bs-client.err"
```

שינוי ב-`server/.env` מחייב הפעלה מחדש. `--watch` לא טוען env מחדש.

## 3. בדיקת בריאות

```powershell
Invoke-WebRequest -Uri "http://localhost:3005/api/health" -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest -Uri "http://localhost:5173/" -UseBasicParsing | Select-Object StatusCode
```

אם משהו לא עונה, קרא את קובץ ה-err לפני שאתה מנחש.

## 4. אימות הזרימה שנגעת בה

בדוק בפועל את ה-endpoint שהשתנה, לא רק שהשרת חי. למשל:

```powershell
Invoke-WebRequest -Uri "http://localhost:3005/api/admin/orders" -UseBasicParsing
```

מסכי ניהול מוגנים ב-JWT, ולכן בקשה בלי טוקן תחזיר 401. **401 הוא תשובה תקינה** שמוכיחה שהראוט קיים ושההגנה עובדת. 404 אומר שהראוט לא נרשם.

## 5. מה למסור למשתמשת

תן לה נתיב לחיצות מדויק, לא "תבדקי שזה עובד":

- כתובת: `http://localhost:5173`
- כניסת מנהל: `manager@demo.local`
- כניסת לקוח דמו: טלפון `050-123-4567`
- המסך המדויק, הלשונית המדויקת, ומה אמור להיראות שם אחרי השינוי.

## 6. ניקוי

בסוף, לסגור את שני התהליכים באותה פקודה מסעיף 1. אל תשאיר תהליכים תלויים על הפורטים.
