import test from 'node:test';
import assert from 'node:assert/strict';
import {
  briefTargetDate,
  isBriefRunDue,
  collectVolunteerBriefs,
  formatMealsBlock,
  formatTasksBlock,
} from '../src/lib/volunteerBrief.js';

test('Tuesday before 10:00 Israel time is not due', () => {
  const now = new Date('2026-12-01T07:59:00.000Z'); // Tue 09:59 IST
  assert.equal(isBriefRunDue(now), false);
});

test('Tuesday at 10:00 is due and targets that week\'s Saturday', () => {
  const now = new Date('2026-12-01T08:00:00.000Z'); // Tue 10:00 IST
  assert.equal(isBriefRunDue(now), true);
  assert.equal(briefTargetDate(now), '2026-12-05');
});

test('Thursday night still catches up', () => {
  const now = new Date('2026-12-03T21:00:00.000Z'); // Thu 23:00 IST
  assert.equal(isBriefRunDue(now), true);
  assert.equal(briefTargetDate(now), '2026-12-05');
});

test('Friday, Saturday, Sunday and Monday are not due', () => {
  for (const iso of ['2026-12-04T10:00:00Z', '2026-12-05T10:00:00Z', '2026-12-06T10:00:00Z', '2026-12-07T10:00:00Z']) {
    assert.equal(isBriefRunDue(new Date(iso)), false, iso);
  }
});

test('Saturday targets the following Saturday', () => {
  assert.equal(briefTargetDate(new Date('2026-12-05T10:00:00Z')), '2026-12-12');
});

test('summer time: Tuesday 10:00 IDT is due', () => {
  assert.equal(isBriefRunDue(new Date('2026-07-28T06:59:00Z')), false);
  assert.equal(isBriefRunDue(new Date('2026-07-28T07:00:00Z')), true);
});

const report = {
  tasks: [
    { task_id: 't1', name: 'אריזה', execution_day: 'thursday', shift: 'evening', timing_note: 'להגיע עד 19:00', linked_meal_name: null,
      lead: { volunteer_id: 'v1', volunteer_name: 'משה' } },
    { task_id: 't2', name: 'חלוקה', execution_day: 'friday', shift: 'morning', timing_note: null, linked_meal_name: null,
      lead: { volunteer_id: 'v2', volunteer_name: 'דוד' } },
    { task_id: 't3', name: 'ללא אחראי', execution_day: 'general', shift: null, lead: null },
  ],
  cooking_meals: [
    { meal_id: 'm1', meal_name: 'קוגל', portions: 40, cooks: [{ volunteer_id: 'v1', volunteer_name: 'משה' }] },
    { meal_id: 'm2', meal_name: 'עוף', portions: 65, cooks: [{ volunteer_id: 'v1', volunteer_name: 'משה' }, { volunteer_id: 'v3', volunteer_name: 'יוסי' }] },
    { meal_id: 'm3', meal_name: 'סלט', portions: 10, cooks: [] },
  ],
};

test('collects one brief per volunteer, merging meals and tasks', () => {
  const briefs = collectVolunteerBriefs(report);
  assert.equal(briefs.length, 3);
  const moshe = briefs.find((b) => b.volunteer_id === 'v1');
  assert.deepEqual(moshe.meals.map((m) => m.meal_name), ['קוגל', 'עוף']);
  assert.deepEqual(moshe.tasks.map((t) => t.name), ['אריזה']);
  const yossi = briefs.find((b) => b.volunteer_id === 'v3');
  assert.equal(yossi.tasks.length, 0);
  assert.equal(yossi.meals[0].portions, 65);
});

test('formats meals block, empty when no meals', () => {
  assert.equal(formatMealsBlock([]), '');
  assert.equal(
    formatMealsBlock([{ meal_name: 'קוגל', portions: 40 }]),
    '🍲 מאכלים לבישול\n• קוגל – 40 מנות',
  );
});

test('formats tasks block with day, shift and note', () => {
  assert.equal(formatTasksBlock([]), '');
  assert.equal(
    formatTasksBlock([
      { name: 'אריזה', execution_day: 'thursday', shift: 'evening', timing_note: 'להגיע עד 19:00', linked_meal_name: null },
      { name: 'כללי', execution_day: 'general', shift: null, timing_note: null, linked_meal_name: 'קוגל' },
    ]),
    '📋 משימות\n• אריזה – יום ה׳, ערב\n  הערה: להגיע עד 19:00\n• כללי (קוגל)',
  );
});

test('formatHebrewDate returns a real Hebrew date without nikud', async () => {
  const { formatHebrewDate } = await import('../src/lib/volunteerBrief.js');
  assert.equal(formatHebrewDate('2026-12-05'), 'כ״ה כסלו תשפ״ז'); // נר ראשון של חנוכה
  assert.equal(formatHebrewDate(''), '');
});

test('tidyBriefText collapses blank lines even with Windows line endings', async () => {
  const { tidyBriefText } = await import('../src/lib/volunteerBrief.js');
  const text = 'שלום,\r\n\r\nפירוט:\r\n\r\n\r\n\r\n📋 משימות\r\n• א\r\n';
  assert.equal(tidyBriefText(text), 'שלום,\n\nפירוט:\n\n📋 משימות\n• א');
});

// --- מיגרציה 66: פירוט תוספות ואולמות, וקישורי יומן ---
const { taskDetails, taskDateRange, googleCalendarUrl, withCalendarLinks } = await import('../src/lib/volunteerBrief.js');
const { linksToPlainText } = await import('../src/services/emailTemplate.js');

const detailOrders = [
  { delivery_method: 'delivery', venue_name: 'אולם אור', venue_address: 'הרב קוק 5, בני ברק', contact_name: 'יעקב', contact_phone: '050-1111111',
    order_extras: [{ extra_id: 'juice', actual_quantity: 12 }, { extra_id: 'dish', actual_quantity: 3 }] },
  { delivery_method: 'self_pickup', venue_name: 'בית', venue_address: null, customers: { full_name: 'שרה', phone: '052-2' },
    order_extras: [{ extra_id: 'juice', actual_quantity: 4 }, { extra_id: 'pepsi', actual_quantity: 2 }] },
];

test('taskDetails sums linked extras across orders and drops extras not ordered', () => {
  const cfg = { show_venues: false, extras: [
    { extra_id: 'juice', name: 'מיץ ענבים', unit: 'בקבוק' },
    { extra_id: 'pepsi', name: 'שישיית פפסי', unit: 'מארז' },
    { extra_id: 'water', name: 'שישיית מים', unit: 'מארז' },
  ] };
  assert.deepEqual(taskDetails(cfg, detailOrders), {
    extras: [{ name: 'מיץ ענבים', unit: 'בקבוק', quantity: 16 }, { name: 'שישיית פפסי', unit: 'מארז', quantity: 2 }],
    venues: [],
  });
});

test('taskDetails with show_venues lists delivery venues with their own extras', () => {
  const cfg = { show_venues: true, extras: [{ extra_id: 'dish', name: 'כלי הגשה', unit: 'יחידה' }] };
  const { extras, venues } = taskDetails(cfg, detailOrders);
  assert.deepEqual(extras, []);
  assert.equal(venues.length, 1);
  assert.equal(venues[0].venue_address, 'הרב קוק 5, בני ברק');
  assert.deepEqual(venues[0].extras, [{ name: 'כלי הגשה', unit: 'יחידה', quantity: 3 }]);
});

test('taskDetails without config adds nothing', () => {
  assert.deepEqual(taskDetails(undefined, detailOrders), { extras: [], venues: [] });
});

test('taskDateRange maps execution day to an all-day range (end exclusive)', () => {
  assert.deepEqual(taskDateRange('2026-12-26', 'thursday'), { start: '2026-12-24', end: '2026-12-25' });
  assert.deepEqual(taskDateRange('2026-12-26', 'motzei_shabbat'), { start: '2026-12-26', end: '2026-12-27' });
  assert.deepEqual(taskDateRange('2026-12-26', 'general'), { start: '2026-12-22', end: '2026-12-27' });
});

test('googleCalendarUrl builds a template link with dates, details and location', () => {
  const url = new URL(googleCalendarUrl({
    title: 'הסעות - מטבח החסד', range: { start: '2026-12-26', end: '2026-12-27' }, details: 'שורה 1\nשורה 2', location: 'הרב קוק 5',
  }));
  assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/render');
  assert.equal(url.searchParams.get('action'), 'TEMPLATE');
  assert.equal(url.searchParams.get('dates'), '20261226/20261227');
  assert.equal(url.searchParams.get('details'), 'שורה 1\nשורה 2');
  assert.equal(url.searchParams.get('location'), 'הרב קוק 5');
});

test('tasks block shows extras and venues, without per-task links', () => {
  const text = formatTasksBlock([{ name: 'הסעות מוצ"ש', execution_day: 'motzei_shabbat', shift: null, timing_note: null, linked_meal_name: null,
    extras: [], venues: [{ venue_name: 'אולם אור', venue_address: 'הרב קוק 5', contact_name: 'יעקב', contact_phone: '050-1',
      extras: [{ name: 'כלי הגשה', unit: 'יחידה', quantity: 3 }] }] }]);
  assert.match(text, /🏛 אולם אור, הרב קוק 5/);
  assert.match(text, /איש קשר: יעקב 050-1/);
  assert.match(text, /להחזיר: כלי הגשה: 3 \(יחידה\)/);
  assert.doesNotMatch(text, /📅/);
});

test('one calendar link per volunteer, on the earliest date, with all meals and tasks', async () => {
  const { formatBriefBlocks } = await import('../src/lib/volunteerBrief.js');
  const brief = withCalendarLinks({
    meals: [{ meal_name: 'קוגל', portions: 40 }],
    tasks: [
      { name: 'הסעות מוצ"ש', execution_day: 'motzei_shabbat', venues: [{ venue_name: 'אולם אור', venue_address: 'הרב קוק 5', extras: [] }] },
      { name: 'שטיפת כלים', execution_day: 'wednesday' },
    ],
  }, { parasha: 'ויחי', gregorian_date: '2026-12-26' }, { officeEmail: 'office@x.test' });
  const url = new URL(brief.calendar_url);
  assert.equal(url.searchParams.get('dates'), '20261223/20261224'); // יום ד' - המוקדם
  const details = url.searchParams.get('details');
  for (const part of ['קוגל – 40 מנות', 'הסעות מוצ"ש', 'שטיפת כלים', 'אולם אור, הרב קוק 5', 'office@x.test']) {
    assert.ok(details.includes(part), part);
  }
  assert.equal(url.searchParams.get('location'), 'הרב קוק 5');
  const blocks = formatBriefBlocks(brief);
  assert.equal((blocks.meals + blocks.tasks).match(/📅/g).length, 1);
  assert.match(blocks.tasks, /\n\n📅 \[להוספה ליומן Google\]\(https:/);
  assert.doesNotMatch(blocks.meals, /📅/);
});

test('calendar link goes under meals when there are no tasks; general task counts as Tuesday', async () => {
  const { formatBriefBlocks } = await import('../src/lib/volunteerBrief.js');
  const onlyMeals = formatBriefBlocks(withCalendarLinks({ meals: [{ meal_name: 'עוף', portions: 10 }], tasks: [] },
    { parasha: 'ויחי', gregorian_date: '2026-12-26' }));
  assert.match(onlyMeals.meals, /📅/);
  assert.equal(onlyMeals.tasks, '');
  const general = withCalendarLinks({ meals: [{ meal_name: 'עוף', portions: 10 }], tasks: [{ name: 'קניות', execution_day: 'general' }] },
    { parasha: 'ויחי', gregorian_date: '2026-12-26' });
  assert.equal(new URL(general.calendar_url).searchParams.get('dates'), '20261222/20261223');
});

test('linksToPlainText turns markdown links into label: url', () => {
  assert.equal(linksToPlainText('📅 [להוספה ליומן](https://x.test/a?b=1)'), '📅 להוספה ליומן: https://x.test/a?b=1');
});
