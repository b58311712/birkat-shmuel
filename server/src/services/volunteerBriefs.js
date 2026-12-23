// מייל שיבוץ שבועי למתנדבים: ביום ג' (עם השלמה עד סוף יום ה') כל מתנדב שמשובץ
// לשבת הקרובה מקבל מייל עם המאכלים ומספר המנות שעליו לבשל ועם המשימות שלו.
// מופעל מהמתזמן הפנימי (scheduler.js) ומ-POST /api/cron/volunteer-briefs.
// טבלת volunteer_brief_sends מונעת שליחה כפולה. 'sending' משמש כנעילה, כמו במשוב.
import { supabase } from '../lib/supabase.js';
import {
  briefTargetDate,
  isBriefRunDue,
  collectVolunteerBriefs,
  formatMealsBlock,
  formatTasksBlock,
  formatGregorian,
  formatHebrewDate,
  tidyBriefText,
  taskDetails,
  withCalendarLinks,
} from '../lib/volunteerBrief.js';
import { buildVolunteerReport } from './shabbatFile.js';
import { fillTemplate, loadTemplate, officeEmail, sendCustomEmail } from './email.js';

const TEMPLATE_CODE = 'volunteer_weekly_brief';
const OFFICE_SUMMARY_CODE = 'volunteer_brief_office_summary';
// המתזמן רץ כל שעה בחלון; כתובת שנכשלת שוב ושוב לא תנוסה יותר מזה.
export const MAX_BRIEF_ATTEMPTS = 5;

const tidy = tidyBriefText;

async function findShabbat({ shabbatId, date }) {
  let query = supabase.from('shabbatot').select('id, parasha, hebrew_date, gregorian_date');
  query = shabbatId ? query.eq('id', shabbatId) : query.eq('gregorian_date', date);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

async function hasApprovedOrders(shabbatId) {
  const { count, error } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('shabbat_id', shabbatId)
    .eq('order_status', 'approved');
  if (error) throw error;
  return (count || 0) > 0;
}

// נעילת שורת השליחה למתנדב. מחזיר את השורה אם ננעלה, או null אם כבר נשלח/בטיפול.
async function claim(shabbatId, volunteerId) {
  const up = await supabase
    .from('volunteer_brief_sends')
    .upsert({ shabbat_id: shabbatId, volunteer_id: volunteerId },
      { onConflict: 'shabbat_id,volunteer_id', ignoreDuplicates: true });
  if (up.error) throw up.error;

  const { data, error } = await supabase
    .from('volunteer_brief_sends')
    .update({ status: 'sending', last_error: null })
    .eq('shabbat_id', shabbatId)
    .eq('volunteer_id', volunteerId)
    .in('status', ['pending', 'failed'])
    .lt('attempts', MAX_BRIEF_ATTEMPTS)
    .select('id, attempts')
    .maybeSingle();
  if (error) throw error;
  return data;
}

// הגדרות הפירוט של המשימות (מיגרציה 66): תוספות מקושרות ו-show_venues, יחד עם
// ההזמנות המאושרות של השבת. כשל כאן (למשל מיגרציה שעוד לא רצה) לא עוצר את
// המייל - נשלח בלי הפירוט, כמו קודם.
async function loadTaskDetailContext(shabbatId, taskIds) {
  if (!taskIds.length) return { configById: {}, orders: [] };
  try {
    const [tasksRes, ordersRes] = await Promise.all([
      supabase.from('volunteer_tasks')
        .select('id, show_venues, volunteer_task_extras (extra_id, extras:extra_id (name, billing_unit))')
        .in('id', taskIds),
      supabase.from('orders')
        .select('delivery_method, venue_name, venue_address, contact_name, contact_phone, transport_notes, customers (full_name, phone), order_extras (extra_id, actual_quantity)')
        .eq('shabbat_id', shabbatId)
        .eq('order_status', 'approved')
        .order('order_number'),
    ]);
    if (tasksRes.error) throw tasksRes.error;
    if (ordersRes.error) throw ordersRes.error;
    const configById = Object.fromEntries((tasksRes.data || []).map((t) => [t.id, {
      show_venues: !!t.show_venues,
      extras: (t.volunteer_task_extras || []).map((l) => ({
        extra_id: l.extra_id, name: l.extras?.name || 'תוספת', unit: l.extras?.billing_unit || null,
      })),
    }]));
    return { configById, orders: ordersRes.data || [] };
  } catch (err) {
    console.warn('volunteer brief task details unavailable:', err.message);
    return { configById: {}, orders: [] };
  }
}

// מעשיר את שיבוץ המתנדב בפירוט המשימות ובקישורי יומן.
export function enrichBrief(brief, { configById, orders }, shabbat) {
  const tasks = brief.tasks.map((t) => ({ ...t, ...taskDetails(configById[t.task_id], orders) }));
  return withCalendarLinks({ ...brief, tasks }, shabbat, { officeEmail: officeEmail() });
}

async function sendOfficeSummary({ shabbat, noEmail, failed }) {
  if (!noEmail.length && !failed.length) return;
  const dateLabel = formatGregorian(shabbat.gregorian_date);
  const subject = `מייל השיבוץ למתנדבים לשבת פרשת ${shabbat.parasha} (${dateLabel}) - לא נשלח לכולם`;

  // פעם אחת לשבת: אם כבר נשלח סיכום לשבת הזו - לא שולחים שוב.
  const prior = await supabase
    .from('email_log')
    .select('id')
    .eq('template_code', OFFICE_SUMMARY_CODE)
    .eq('subject', subject)
    .limit(1);
  if (prior.error) throw prior.error;
  if (prior.data?.length) return;

  const lines = ['מייל השיבוץ השבועי לא נשלח למתנדבים הבאים. כדאי לעדכן אותם בטלפון:', ''];
  if (noEmail.length) {
    lines.push('אין כתובת מייל במערכת:', ...noEmail.map((v) => `• ${v.name}${v.phone ? ` – ${v.phone}` : ''}`), '');
  }
  if (failed.length) {
    lines.push('השליחה נכשלה (תנוסה שוב אוטומטית עד סוף יום ה׳):', ...failed.map((v) => `• ${v.name}${v.phone ? ` – ${v.phone}` : ''}`), '');
  }
  await sendCustomEmail({ code: OFFICE_SUMMARY_CODE, to: officeEmail(), subject, body: lines.join('\n').trim() });
}

export async function sendVolunteerBriefs({ now = new Date(), force = false, shabbatId = null } = {}) {
  if (!force && !isBriefRunDue(now)) return { skipped: true, reason: 'not_due' };

  const shabbat = await findShabbat({ shabbatId, date: briefTargetDate(now) });
  if (!shabbat) return { skipped: true, reason: 'no_shabbat' };
  if (!(await hasApprovedOrders(shabbat.id))) {
    return { skipped: true, reason: 'no_active_orders', shabbat_date: shabbat.gregorian_date };
  }

  const template = await loadTemplate(TEMPLATE_CODE);
  if (!template?.is_active) return { skipped: true, reason: 'template_inactive', shabbat_date: shabbat.gregorian_date };

  // שליחה שנתקעה ב-'sending' יותר מ-15 דק' (קריסה באמצע) - משחררים לניסיון חוזר.
  const staleBefore = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const stale = await supabase
    .from('volunteer_brief_sends')
    .update({ status: 'failed', last_error: 'stale_sending_recovered' })
    .eq('shabbat_id', shabbat.id)
    .eq('status', 'sending')
    .lt('updated_at', staleBefore);
  if (stale.error) throw stale.error;

  const report = await buildVolunteerReport(shabbat.id);
  const rawBriefs = collectVolunteerBriefs(report);
  const detailContext = await loadTaskDetailContext(
    shabbat.id, [...new Set(rawBriefs.flatMap((b) => b.tasks.map((t) => t.task_id)).filter(Boolean))],
  );
  const briefs = rawBriefs.map((b) => enrichBrief(b, detailContext, shabbat));

  const ids = briefs.map((b) => b.volunteer_id);
  const { data: volunteers, error: vErr } = ids.length
    ? await supabase.from('volunteers').select('id, full_name, email, phone').in('id', ids)
    : { data: [], error: null };
  if (vErr) throw vErr;
  const volunteerById = Object.fromEntries((volunteers || []).map((v) => [v.id, v]));

  const result = {
    skipped: false,
    shabbat_date: shabbat.gregorian_date,
    total: briefs.length,
    sent: 0, dry_run: 0, failed: 0, no_email: 0, already_sent: 0,
  };
  const noEmail = [];
  const failed = [];

  for (const brief of briefs) {
    const volunteer = volunteerById[brief.volunteer_id] || {};
    const name = volunteer.full_name || brief.volunteer_name;
    const email = String(volunteer.email || '').trim();
    if (!email) {
      result.no_email++;
      noEmail.push({ name, phone: volunteer.phone });
      continue;
    }

    const row = await claim(shabbat.id, brief.volunteer_id);
    if (!row) { result.already_sent++; continue; }

    const vars = {
      volunteer_name: name,
      parasha: shabbat.parasha,
      hebrew_date: formatHebrewDate(shabbat.gregorian_date),
      gregorian_date: formatGregorian(shabbat.gregorian_date),
      volunteer_meals: formatMealsBlock(brief.meals),
      volunteer_tasks: formatTasksBlock(brief.tasks),
      office_email: officeEmail(),
    };
    let status = 'failed';
    let sendError = null;
    try {
      ({ status, error: sendError } = await sendCustomEmail({
        code: TEMPLATE_CODE,
        to: email,
        subject: tidy(fillTemplate(template.subject, vars)),
        body: tidy(fillTemplate(template.body, vars)),
      }));
    } catch (err) {
      sendError = err.message;
    }

    const sent = status === 'sent';
    const done = await supabase
      .from('volunteer_brief_sends')
      .update({
        status: sent ? 'sent' : 'failed',
        sent_at: sent ? new Date().toISOString() : null,
        last_error: sent ? null : (status === 'dry_run' ? 'dry_run' : sendError || 'email_send_failed'),
        attempts: (row.attempts || 0) + 1,
      })
      .eq('id', row.id);
    if (done.error) throw done.error;

    if (sent) result.sent++;
    else if (status === 'dry_run') result.dry_run++;
    else { result.failed++; failed.push({ name, phone: volunteer.phone }); }
  }

  try {
    await sendOfficeSummary({ shabbat, noEmail, failed });
  } catch (err) {
    console.warn('volunteer brief office summary failed:', err.message);
  }

  return result;
}
