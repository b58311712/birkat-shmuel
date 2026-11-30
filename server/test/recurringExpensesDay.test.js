import { test } from 'node:test';
import assert from 'node:assert/strict';

import { jerusalemToday } from '../src/lib/jerusalemToday.js';

test('jerusalemToday: אחרי חצות בישראל זה כבר היום הבא (גם כש-UTC עדיין ביום הקודם)', () => {
  // 23:30 UTC ב-30/11 = 01:30 ב-1/12 בישראל (חורף, UTC+2)
  assert.deepEqual(jerusalemToday(new Date('2026-11-30T23:30:00Z')), { day: 1, month: '2026-12' });
});

test('jerusalemToday: באמצע היום - אותו תאריך', () => {
  assert.deepEqual(jerusalemToday(new Date('2026-07-15T09:00:00Z')), { day: 15, month: '2026-07' });
});
