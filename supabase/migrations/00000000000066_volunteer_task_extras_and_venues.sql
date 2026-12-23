-- =============================================================================
-- מטבח החסד - מיגרציה 66: תוספות ואולמות במשימת מתנדב (מייל השיבוץ השבועי)
-- =============================================================================
-- אחרי המייל הראשון ביקשו המתנדבים פירוט מעשי יותר:
--   - אחראי שתיה ומיץ ענבים צריך לדעת כמה בקבוקים ומארזים לקנות. השתיה נמכרת
--     כתוספות בתשלום, אבל למשימה לא היה שום קשר לתוספות.
--   - נהג הסעות מוצ"ש צריך את כתובות האולמות ואת כלי ההגשה שעליו להחזיר מכל אחד.
--
-- 1. volunteer_task_extras - קישור רב-רב בין משימה לתוספות בתשלום. במייל מוצג
--    הסך שהוזמן מכל תוספת מקושרת בהזמנות המאושרות של השבת. מודל זהה
--    ל-volunteer_task_meal_links, אבל בלי התניה: המשימה מוצגת כרגיל, הקישור רק
--    מוסיף פירוט.
-- 2. volunteer_tasks.show_venues - משימה שמציגה במייל את האולמות (הזמנות עם
--    שינוע): שם, כתובת, איש קשר וטלפון, ולכל אולם את התוספות המקושרות שהוזמנו בו.
-- =============================================================================

create table if not exists volunteer_task_extras (
  task_id    uuid not null references volunteer_tasks(id) on delete cascade,
  extra_id   uuid not null references extras(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, extra_id)
);

create index if not exists idx_volunteer_task_extras_extra on volunteer_task_extras(extra_id);

comment on table volunteer_task_extras is
  'תוספות בתשלום שמקושרות למשימת מתנדב: מייל השיבוץ מציג את הכמות שהוזמנה מכל אחת (למשל שתיה לרכישה, כלי הגשה להחזרה).';

alter table volunteer_tasks
  add column if not exists show_venues boolean not null default false;

comment on column volunteer_tasks.show_venues is
  'אם true, מייל השיבוץ של המשימה מפרט את האולמות של הזמנות השינוע (כתובת, איש קשר, טלפון).';
