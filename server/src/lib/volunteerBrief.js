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
  return ['🍲 מאכלים לבישול', ...meals.map((m) => `• ${m.meal_name} – ${m.portions} מנות`)].join('\n');
}

export function formatTasksBlock(tasks) {
  if (!tasks?.length) return '';
  const lines = ['📋 משימות'];
  for (const t of tasks) {
    const title = t.linked_meal_name ? `${t.name} (${t.linked_meal_name})` : t.name;
    const when = [DAY_HE[t.execution_day], SHIFT_HE[t.shift]].filter(Boolean).join(', ');
    lines.push(when ? `• ${title} – ${when}` : `• ${title}`);
    if (t.timing_note) lines.push(`  הערה: ${t.timing_note}`);
  }
  return lines.join('\n');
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
