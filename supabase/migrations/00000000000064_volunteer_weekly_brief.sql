-- =============================================================================
-- מטבח החסד - מיגרציה 64: מייל שיבוץ שבועי למתנדבים
-- =============================================================================
-- בכל יום ג' (עם השלמה עד סוף יום ה') כל מתנדב שמשובץ לשבת הקרובה מקבל מייל
-- עם פרטי השבת, המאכלים ומספר המנות שעליו לבשל, והמשימות שלו.
--
-- 1. volunteer_brief_sends - שורה אחת ל-(שבת, מתנדב). מונעת שליחה כפולה כשהשליחה
--    רצה כמה פעמים (עליית שרת + טיימר שבועי). 'sending' משמש כנעילה, כמו במשוב.
-- 2. נוסח volunteer_weekly_brief - ניתן לעריכה במסך המיילים. לשון זכר
--    (כל המתנדבים גברים).
-- =============================================================================

create table volunteer_brief_sends (
  id            uuid primary key default gen_random_uuid(),
  shabbat_id    uuid not null references shabbatot(id) on delete cascade,
  volunteer_id  uuid not null references volunteers(id) on delete cascade,
  status        text not null default 'pending'
                  check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts      integer not null default 0,
  last_error    text,
  sent_at       timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (shabbat_id, volunteer_id)
);

create index idx_volunteer_brief_sends_status on volunteer_brief_sends(status);

create trigger trg_volunteer_brief_sends_updated_at
  before update on volunteer_brief_sends for each row execute function set_updated_at();

comment on table volunteer_brief_sends is
  'מעקב שליחת מייל השיבוץ השבועי - שורה אחת לכל (שבת, מתנדב), מונעת שליחה כפולה.';

insert into email_templates (code, subject, body, is_active)
values (
  'volunteer_weekly_brief',
  'השיבוץ שלך לשבת פרשת {parasha} – מטבח החסד',
  $body$שלום {volunteer_name},

תודה שאתה איתנו גם השבוע! 💛
לפניך פירוט ההכנות לשבת פרשת {parasha}, {hebrew_date} ({gregorian_date}).

{volunteer_meals}

{volunteer_tasks}

אם משהו לא מסתדר לך, נא לעדכן אותנו בהקדם כדי שנספיק למצוא מחליף:
{office_email}

שבת שלום ותודה רבה,
מטבח החסד$body$,
  true
)
on conflict (code) do nothing;
