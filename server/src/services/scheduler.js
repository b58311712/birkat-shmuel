// מתזמן פנימי של השרת (in-process). מפעיל משימות מחזוריות ישירות מתוך התהליך,
// בלי תלות בשירות תזמון חיצוני - כך שבשרת תמיד-פעיל (בתשלום / שרת אחר) הכל
// רץ לבד. בשרת חינמי שנרדם הטיימר לא יורה בזמן שהוא ישן, ולכן יש גם השלמה
// בכל עליית שרת (startup) שממלאת את הלוח ברגע שהשרת מתעורר.
import cron from 'node-cron';
import { ensureUpcomingShabbatot } from './shabbatGenerator.js';
import { sendDueFeedbackRequests } from './feedback.js';
import { sendVolunteerBriefs } from './volunteerBriefs.js';
import { generateDueToday } from './recurringExpenses.js';

const TZ = 'Asia/Jerusalem';
// משובים ומייל שיבוץ: בדיקה כל שעה. כל משימה בודקת בעצמה אם היא בחלון השליחה שלה
// (משוב: א' מ-10:00 עד ו'; שיבוץ: ג' מ-10:00 עד סוף ה'), ושולחת רק למי שעוד לא קיבל.
// כך הזמנה שאושרה באמצע החלון עדיין נקלטת - בשרת תמיד-פעיל אין עליות שרת שישלימו.
const HOURLY_FEEDBACK = '5 * * * *';
const HOURLY_VOLUNTEER_BRIEF = '0 * * * 2-4'; // ג'-ה', כל שעה עגולה (מ-10:00 ביום ג')
const DAILY_RECURRING_EXPENSES = '0 6 * * *'; // כל יום 06:00 - הפקת הוצאות קבועות של היום
const WEEKLY_SHABBAT = '0 22 * * 6'; // מוצ״ש (יום 6) בשעה 22:00 שעון ישראל
const SHABBAT_WINDOW = 8;            // כמה שבתות פעילות לשמור קדימה

// עוטף הרצה בטוחה: לוג ברור + בליעת שגיאות, כדי ששגיאת רשת/DB לא תפיל את השרת.
async function runEnsureShabbatot(trigger) {
  try {
    const result = await ensureUpcomingShabbatot({ count: SHABBAT_WINDOW });
    const created = result.created.map((s) => `${s.gregorian_date} ${s.parasha}`).join(', ');
    console.log(
      `🗓️  [${trigger}] שבתות: נוצרו ${result.created_count}` +
      (result.created_count ? ` (${created})` : '') +
      `, בלוח ${result.existing}/${result.requested}`,
    );
    return result;
  } catch (err) {
    console.error(`⚠️  [${trigger}] יצירת שבתות נכשלה: ${err.message}`);
    return null;
  }
}

async function runFeedback(trigger) {
  try {
    const result = await sendDueFeedbackRequests();
    console.log(`[${trigger}] משובי לקוחות:`, result);
    return result;
  } catch (err) {
    console.error(`[${trigger}] שליחת בקשות משוב נכשלה: ${err.message}`);
    return null;
  }
}

async function runVolunteerBriefs(trigger) {
  try {
    const result = await sendVolunteerBriefs();
    console.log(`[${trigger}] מייל שיבוץ למתנדבים:`, result);
    return result;
  } catch (err) {
    console.error(`[${trigger}] מייל שיבוץ למתנדבים נכשל: ${err.message}`);
    return null;
  }
}

async function runRecurringExpenses(trigger) {
  try {
    const result = await generateDueToday();
    console.log(`[${trigger}] הוצאות קבועות (יום ${result.day}, ${result.month}): נוצרו ${result.created_count}, דולגו ${result.skipped_count}`);
    return result;
  } catch (err) {
    console.error(`[${trigger}] הפקת הוצאות קבועות נכשלה: ${err.message}`);
    return null;
  }
}

let started = false;

// מפעיל את המתזמן הפנימי. בטוח לקריאה חוזרת (מריץ פעם אחת בלבד).
export function startScheduler() {
  if (started) return;
  started = true;

  // 1) השלמה בעליית השרת - ממלא מיד את חלון 8 השבתות. קריטי לשרת חינמי שנרדם:
  //    בכל התעוררות (בקשה ראשונה אחרי שינה) הלוח מתעדכן. fire-and-forget כדי
  //    לא לחסום את עליית השרת.
  runEnsureShabbatot('startup');
  runFeedback('startup');
  runVolunteerBriefs('startup'); // משלים שליחה שהוחמצה בזמן שהשרת ישן (עד סוף יום ה')
  runRecurringExpenses('startup'); // משלים את הוצאות היום אם השרת עלה אחרי 06:00 (idempotent)

  // 2) טיימר שבועי פנימי - מוצ״ש 22:00 שעון ישראל. עובד לבד בשרת תמיד-פעיל.
  //    node-cron מטפל ב-DST של Asia/Jerusalem; noOverlap מונע הצטברות ריצות.
  cron.schedule(WEEKLY_SHABBAT, () => runEnsureShabbatot('weekly'), {
    timezone: TZ,
    noOverlap: true,
  });

  cron.schedule(HOURLY_FEEDBACK, () => runFeedback('hourly-feedback'), {
    timezone: TZ,
    noOverlap: true,
  });

  cron.schedule(HOURLY_VOLUNTEER_BRIEF, () => runVolunteerBriefs('hourly-volunteer-brief'), {
    timezone: TZ,
    noOverlap: true,
  });

  cron.schedule(DAILY_RECURRING_EXPENSES, () => runRecurringExpenses('daily-recurring-expenses'), {
    timezone: TZ,
    noOverlap: true,
  });

  console.log(`⏰ מתזמן פנימי פעיל: יצירת שבתות במוצ״ש 22:00 (${TZ}), שמירת ${SHABBAT_WINDOW} שבתות קדימה, הוצאות קבועות כל יום 06:00, משובים ומייל שיבוץ - בדיקה כל שעה בחלון שלהם.`);
}
