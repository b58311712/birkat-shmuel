# מייל שיבוץ שבועי למתנדבים - תוכנית מימוש

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** בכל יום ג' לשלוח לכל מתנדב משובץ מייל עם פרטי השבת הקרובה, מאכלים+מנות ומשימות.
**Architecture:** לוגיקה טהורה (חלון זמן, איסוף שיבוצים לפי מתנדב, עיצוב בלוקים) ב-lib עם בדיקות; שירות שליחה
שמשתמש ב-buildVolunteerReport וב-sendTemplateEmail עם טבלת מעקב נגד כפילות; הפעלה מהמתזמן הפנימי + endpoint ב-cron.
**Tech Stack:** Node/Express, Supabase, node-cron, node:test, React.
**Spec:** docs/superpowers/specs/2026-11-30-volunteer-weekly-brief-design.md

## Global Constraints
- קוד הנוסח: `volunteer_weekly_brief`. לשון זכר בלבד. בלי אופן הכנה.
- חלון: יום ג' 10:00 עד סוף יום ה', Asia/Jerusalem. שבת היעד = השבת הקרובה.
- שולחים רק אם יש לשבת היעד הזמנה עם order_status='approved'.

## Review Focus
- מתנדב שהוא גם מבשל וגם אחראי משימה → מייל אחד בלבד (בדיקה ב-Task 1).
- מתנדב שמבשל שני מאכלים / אותו מתנדב בשתי משימות → כולם באותו מייל (Task 1).
- הרצה חוזרת (עליית שרת + cron באותו יום) → אין שליחה כפולה (unique + claim, Task 3).
- מצב יבש (אין Gmail) → לא מסומן כנשלח, יורץ שוב (Task 3).
- יום ו'/שבת/ראשון/שני → לא שולחים (Task 1).

---

### Task 1: לוגיקה טהורה - `server/src/lib/volunteerBrief.js`
**Test:** `server/test/volunteerBrief.test.js`
**Produces:**
- `briefTargetDate(now: Date) -> 'YYYY-MM-DD'` - השבת הקרובה (ביום שבת: השבת הבאה).
- `isBriefRunDue(now: Date) -> boolean` - ג' משעה 10, ד', ה'.
- `collectVolunteerBriefs(report) -> Array<{volunteer_id, volunteer_name, meals:[{meal_name, portions}], tasks:[{name, execution_day, shift, timing_note, linked_meal_name}]}>`
  מתוך `report.tasks[].lead` ו-`report.cooking_meals[].cooks`.
- `formatMealsBlock(meals) -> string` - "🍲 מאכלים לבישול\n• קוגל – 40 מנות", ריק אם אין.
- `formatTasksBlock(tasks) -> string` - "📋 משימות\n• שם (מאכל) – יום ה׳, ערב\n  הערה: ...", ריק אם אין.
- [ ] בדיקות: ג' 09:59 לא, ג' 10:00 כן ויעד = שבת של אותו שבוע; ה' 23:00 כן; ו' לא; מתנדב מבשל+משימה = רשומה אחת; בלוקים ריקים.
- [ ] מימוש, `npm test` עובר, commit.

### Task 2: מיגרציה 64 - `supabase/migrations/00000000000064_volunteer_weekly_brief.sql`
- טבלה `volunteer_brief_sends(id, shabbat_id fk cascade, volunteer_id fk cascade, status check in ('pending','sending','sent','failed','skipped_no_email'), attempts int, last_error, sent_at, created_at, updated_at)`, unique(shabbat_id, volunteer_id).
- טבלה מטופלת ע"י auto RLS קיים. insert לנוסח `volunteer_weekly_brief` (on conflict do nothing).
- `office_summary_sent_at` - לא; סיכום משרד נמנע מכפילות ע"י בדיקת email_log (template_code='volunteer_brief_office_summary' + subject עם תאריך).

### Task 3: שירות + הפעלה
**Files:** Create `server/src/services/volunteerBriefs.js`; Modify `server/src/routes/cron.js`, `server/src/services/scheduler.js`.
- `sendVolunteerBriefs({ now = new Date(), force = false, shabbatId = null }) -> {skipped, reason?, shabbat_date, total, sent, dry_run, failed, no_email, already_sent}`.
- זרימה: חלון → שבת לפי gregorian_date → בדיקת הזמנה מאושרת → buildVolunteerReport → collectVolunteerBriefs → שליפת email מ-volunteers → לכל מתנדב claim (upsert + update status in pending/failed → sending) → sendTemplateEmail → עדכון סטטוס. בסוף, אם יש no_email/failed - מייל סיכום למשרד (sendCustomEmail, פעם אחת).
- cron: `POST /api/cron/volunteer-briefs` (body: force, shabbat_id). scheduler: startup + `'0 10 * * 2'`.

### Task 4: מסך המיילים - `client/src/pages/AdminEmail.jsx`
- TEMPLATE_LABELS: `volunteer_weekly_brief: 'שיבוץ שבועי למתנדבים (נשלח ביום ג׳)'`.
- PLACEHOLDERS: volunteer_name, hebrew_date, gregorian_date, volunteer_meals, volunteer_tasks, office_email.
- build עובר, commit.
