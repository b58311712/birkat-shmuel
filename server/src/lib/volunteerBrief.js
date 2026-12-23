import { HDate } from '@hebcal/core';
// מייל שיבוץ שבועי למתנדבים - לוגיקה טהורה (ללא DB), נבדקת ב-test/volunteerBrief.test.js:
//   - חלון השליחה: יום ג' מ-10:00 עד סוף יום ה' (שעון ישראל). ההשלמה עד יום ה'
//     מאפשרת לשרת חינמי שנרדם לשלוח כשהוא מתעורר. מיום ו' כבר מאוחר מדי.
//   - שבת היעד: השבת הקרובה.
//   - איסוף השיבוצים לפי מתנדב מתוך buildVolunteerReport, ועיצוב הבלוקים לנוסח.

const TZ = 'Asia/Jerusalem';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const DAY_HE = {
  tuesday: 'יום ג׳', wednesday: 'יום ד׳', thursday: 'יום ה׳',
  friday: 'יום ו׳', shabbat: 'שבת', motzei_shabbat: 'מוצ״ש',
};
const SHIFT_HE = { morning: 'בוקר', noon: 'צהריים', evening: 'ערב', night: 'לילה' };

function jerusalemParts(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return {
    year: Number(value('year')),
    month: Number(value('month')),
    day: Number(value('day')),
    weekdayIndex: WEEKDAYS.indexOf(value('weekday')),
    hour: Number(value('hour')),
  };
}

// השבת הקרובה (YYYY-MM-DD). ביום שבת עצמו - השבת שאחריה.
export function briefTargetDate(now = new Date()) {
  const p = jerusalemParts(now);
  const daysAhead = p.weekdayIndex === 6 ? 7 : 6 - p.weekdayIndex;
  const target = new Date(Date.UTC(p.year, p.month - 1, p.day, 12));
  target.setUTCDate(target.getUTCDate() + daysAhead);
  return target.toISOString().slice(0, 10);
}

// האם עכשיו בתוך חלון השליחה: ג' מ-10:00, ד', ה'.
export function isBriefRunDue(now = new Date()) {
  const p = jerusalemParts(now);
  if (p.weekdayIndex === 2) return p.hour >= 10;
  return p.weekdayIndex === 3 || p.weekdayIndex === 4;
}

// מאגד את דוח המתנדבים לרשומה אחת לכל מתנדב: המאכלים שהוא מבשל + המשימות שהוא אחראי עליהן.
export function collectVolunteerBriefs(report) {
  const byVolunteer = new Map();
  const entry = (v) => {
    if (!byVolunteer.has(v.volunteer_id)) {
      byVolunteer.set(v.volunteer_id, {
        volunteer_id: v.volunteer_id,
        volunteer_name: v.volunteer_name || '',
        meals: [],
        tasks: [],
      });
    }
    return byVolunteer.get(v.volunteer_id);
  };

  for (const meal of report?.cooking_meals || []) {
    for (const cook of meal.cooks || []) {
      entry(cook).meals.push({ meal_name: meal.meal_name, portions: meal.portions });
    }
  }
  for (const task of report?.tasks || []) {
    if (!task.lead) continue;
    entry(task.lead).tasks.push({
      task_id: task.task_id || null,
      name: task.name,
      execution_day: task.execution_day,
      shift: task.shift,
      timing_note: task.timing_note || null,
      linked_meal_name: task.linked_meal_name || null,
    });
  }
  return [...byVolunteer.values()];
}

export function formatMealsBlock(meals) {
  if (!meals?.length) return '';
  const lines = ['🍲 מאכלים לבישול'];
  for (const m of meals) {
    lines.push(`• ${m.meal_name} – ${m.portions} מנות`);
  }
  return lines.join('\n');
}

const extraLine = (e) => `${e.name}: ${e.quantity}${e.unit ? ` (${e.unit})` : ''}`;

function venueLines(v) {
  const head = [v.venue_name, v.venue_address].filter(Boolean).join(', ') || 'אולם ללא כתובת';
  const contact = [v.contact_name, v.contact_phone].filter(Boolean).join(' ');
  const lines = [`  🏛 ${head}`];
  if (contact) lines.push(`     איש קשר: ${contact}`);
  for (const e of v.extras || []) lines.push(`     להחזיר: ${extraLine(e)}`);
  if (v.transport_notes) lines.push(`     הערה: ${v.transport_notes}`);
  return lines;
}

export function formatTasksBlock(tasks) {
  if (!tasks?.length) return '';
  const lines = ['📋 משימות'];
  for (const t of tasks) {
    const title = t.linked_meal_name ? `${t.name} (${t.linked_meal_name})` : t.name;
    const when = [DAY_HE[t.execution_day], SHIFT_HE[t.shift]].filter(Boolean).join(', ');
    lines.push(when ? `• ${title} – ${when}` : `• ${title}`);
    if (t.timing_note) lines.push(`  הערה: ${t.timing_note}`);
    if (t.extras?.length) {
      lines.push('  לרכישה / להכנה:');
      for (const e of t.extras) lines.push(`  – ${extraLine(e)}`);
    }
    for (const v of t.venues || []) lines.push(...venueLines(v));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// פירוט משימה (מיגרציה 66): תוספות מקושרות ואולמות.
//   taskConfig: { show_venues, extras: [{ extra_id, name, unit }] }
//   orders: הזמנות מאושרות של השבת, עם order_extras ופרטי אולם.
// משימה עם show_venues מקבלת פירוט לפי אולם (הזמנות עם שינוע), ומתחת לכל אולם
// את התוספות המקושרות שהוזמנו בו. אחרת - סך כל תוספת מקושרת בכל ההזמנות.
// תוספת שלא הוזמנה לא מוצגת.
// ---------------------------------------------------------------------------
export function taskDetails(taskConfig, orders) {
  const linked = taskConfig?.extras || [];
  const extrasOf = (orderList) => linked
    .map((e) => ({
      name: e.name,
      unit: e.unit || null,
      quantity: orderList.reduce((sum, o) => sum + (o.order_extras || [])
        .filter((oe) => oe.extra_id === e.extra_id)
        .reduce((s, oe) => s + Number(oe.actual_quantity || 0), 0), 0),
    }))
    .filter((e) => e.quantity > 0);

  if (taskConfig?.show_venues) {
    const venues = (orders || [])
      .filter((o) => o.delivery_method !== 'self_pickup')
      .map((o) => ({
        venue_name: o.venue_name || null,
        venue_address: o.venue_address || null,
        contact_name: o.contact_name || o.customers?.full_name || null,
        contact_phone: o.contact_phone || o.customers?.phone || null,
        transport_notes: o.transport_notes || null,
        extras: extrasOf([o]),
      }));
    return { extras: [], venues };
  }
  return { extras: extrasOf(orders || []), venues: [] };
}

// ---------------------------------------------------------------------------
// קישור "הוספה ליומן Google" - אירוע של יום שלם עם כל הפרטים.
// ---------------------------------------------------------------------------
const DAY_OFFSET = { tuesday: -4, wednesday: -3, thursday: -2, friday: -1, shabbat: 0, motzei_shabbat: 0 };

function shiftIso(isoDate, days) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}
const compact = (iso) => iso.replace(/-/g, '');

// טווח האירוע (תאריך סיום בלעדי, כנדרש ב-Google): יום הביצוע. משימה כללית
// (בלי יום) מכסה את כל שבוע ההכנות, מיום ג' ועד השבת.
export function taskDateRange(shabbatDate, executionDay) {
  if (!shabbatDate) return null;
  if (executionDay in DAY_OFFSET) {
    const day = shiftIso(shabbatDate, DAY_OFFSET[executionDay]);
    return { start: day, end: shiftIso(day, 1) };
  }
  return { start: shiftIso(shabbatDate, -4), end: shiftIso(shabbatDate, 1) };
}

export function googleCalendarUrl({ title, range, details = '', location = '' }) {
  if (!range) return null;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${compact(range.start)}/${compact(range.end)}`,
    details,
    ctz: TZ,
  });
  if (location) params.set('location', location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function calendarLink(url) {
  return `📅 [להוספה ליומן Google](${url})`;
}

// קישור יומן אחד לכל השיבוץ של המתנדב: כל המאכלים והמשימות באירוע אחד של יום
// שלם, בתאריך המוקדם מביניהם (בישול נחשב ליום ה', משימה כללית ליום ג').
// shabbat: { parasha, gregorian_date }.
export function withCalendarLinks(brief, shabbat, { officeEmail = '' } = {}) {
  const starts = [
    ...brief.tasks.map((t) => taskDateRange(shabbat.gregorian_date, t.execution_day)?.start),
    ...(brief.meals.length ? [taskDateRange(shabbat.gregorian_date, 'thursday')?.start] : []),
  ].filter(Boolean).sort();
  if (!starts.length) return { ...brief, calendar_url: null };

  const stripLinks = (block) => block.split('\n').map((line) => line.replace(/^\s+/, '')).filter(Boolean);
  const blocks = [formatMealsBlock(brief.meals), formatTasksBlock(brief.tasks)].filter(Boolean);
  const details = [
    ...blocks.flatMap((b, i) => (i ? ['', ...stripLinks(b)] : stripLinks(b))),
    '',
    `מטבח החסד - שבת פרשת ${shabbat.parasha}`,
    ...(officeEmail ? [`לעדכונים: ${officeEmail}`] : []),
  ].join('\n');
  const addresses = [...new Set(brief.tasks.flatMap((t) => (t.venues || []).map((v) => v.venue_address)).filter(Boolean))];

  return {
    ...brief,
    calendar_url: googleCalendarUrl({
      title: `השיבוץ שלי לשבת פרשת ${shabbat.parasha} - מטבח החסד`,
      range: { start: starts[0], end: shiftIso(starts[0], 1) },
      details,
      location: addresses.length === 1 ? addresses[0] : '',
    }),
  };
}

// הבלוקים לנוסח המייל. קישור היומן (אחד) נכנס בסוף הבלוק האחרון שאינו ריק.
export function formatBriefBlocks(brief) {
  const meals = formatMealsBlock(brief.meals);
  const tasks = formatTasksBlock(brief.tasks);
  if (!brief.calendar_url) return { meals, tasks };
  const link = calendarLink(brief.calendar_url);
  return tasks ? { meals, tasks: `${tasks}\n\n${link}` } : { meals: meals ? `${meals}\n\n${link}` : meals, tasks };
}

// תאריך לועזי לתצוגה: 2026-12-05 → 05.12.2026
export function formatGregorian(isoDate) {
  const [y, m, d] = String(isoDate || '').slice(0, 10).split('-');
  return y && m && d ? `${d}.${m}.${y}` : '';
}

// תאריך עברי לתצוגה (בלי ניקוד): 2026-12-05 → י״ד כסלו תשפ״ז.
// לא משתמשים ב-shabbatot.hebrew_date כי הוא תווית ("שבת פרשת וישב") ולא תאריך.
export function formatHebrewDate(isoDate) {
  const [y, m, d] = String(isoDate || '').slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return '';
  return new HDate(new Date(y, m - 1, d)).renderGematriya(true);
}

// מצמצם שורות ריקות כפולות (כשבלוק מאכלים/משימות ריק). מנרמל קודם \r\n,
// כי נוסחים שנשמרו מהדפדפן מגיעים עם שורות בסגנון Windows.
export function tidyBriefText(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
