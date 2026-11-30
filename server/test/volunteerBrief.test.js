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
