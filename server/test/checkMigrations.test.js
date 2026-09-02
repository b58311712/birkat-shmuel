import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMigration, parseSeedInserts, replay } from '../src/scripts/checkMigrations.mjs';

/**
 * הטסטים האלה שומרים על שני הבאגים שהתגלו כשהכלי נבנה, ושגרמו לו לדווח
 * שלוש מיגרציות כחסרות בזמן שהן הוחלו:
 *   1. מיגרציה שמוחקת עמודה ומיד מוסיפה אותה מחדש (43) נספרה פעמיים ובסתירה.
 *   2. אובייקט שמיגרציה מאוחרת מחקה (29 מול 31) נחשב חסר אצל מי שיצר אותו.
 */

function mig(number, sql) {
  const parsed = parseMigration(sql);
  return { number, ...parsed };
}

test('טבלה שנוצרה ונמחקה במיגרציה מאוחרת מיוחסת למוחקת, ואינה נחשבת חסרה אצל היוצרת', () => {
  const state = replay([
    mig(29, 'create table shabbat_volunteer_tasks (id uuid primary key);'),
    mig(31, 'drop table if exists shabbat_volunteer_tasks;'),
  ]);
  const entry = state.get('shabbat_volunteer_tasks');
  assert.equal(entry.present, false);
  assert.equal(entry.src, 31, 'הבעלות עוברת למיגרציה שקבעה אחרונה');
});

test('עמודות של טבלה שנמחקה יורדות מהבדיקה ואינן מייצרות ממצאים נגררים', () => {
  const state = replay([
    mig(29, 'create table volunteer_tasks (id uuid primary key);'),
    mig(29, 'alter table volunteer_tasks add column category_id uuid;'),
    mig(31, 'drop table volunteer_tasks;'),
  ]);
  assert.equal(state.has('volunteer_tasks.category_id'), false);
  assert.equal(state.get('volunteer_tasks').present, false);
});

test('מחיקה והוספה מחדש של אותה עמודה באותה מיגרציה נגמרת ב"קיימת"', () => {
  const state = replay([
    mig(43, `
      alter table customers drop column full_name;
      alter table customers add column full_name text generated always as (first_name) stored;
    `),
  ]);
  assert.equal(state.get('customers.full_name').present, true, 'ההצהרה האחרונה בקובץ קובעת');
});

test('שינוי שם עמודה מסמן את הישנה כלא קיימת ואת החדשה כקיימת', () => {
  const state = replay([
    mig(10, 'alter table orders add column old_name text;'),
    mig(11, 'alter table orders rename column old_name to new_name;'),
  ]);
  assert.equal(state.get('orders.old_name').present, false);
  assert.equal(state.get('orders.new_name').present, true);
  assert.equal(state.get('orders.new_name').src, 11);
});

test('ערך enum שנוסף נבדק, וערך של טיפוס שנבנה מחדש יורד מהבדיקה', () => {
  const added = replay([mig(59, "alter type user_role add value 'viewer';")]);
  assert.equal(added.get('enum:user_role:viewer').present, true);

  const rebuilt = replay([
    mig(20, "alter type payment_status add value 'payment_override';"),
    mig(62, 'alter type payment_status rename to payment_status_old;'),
  ]);
  assert.equal(
    rebuilt.has('enum:payment_status:payment_override'), false,
    'טיפוס שעבר rename נבנה מחדש, ולכן הערכים הישנים אינם טענה תקפה',
  );
});

test('פונקציית טריגר אינה נבדקת, פונקציית RPC כן', () => {
  const trig = parseMigration('create function set_updated_at() returns trigger as $$ begin end $$;');
  assert.equal(trig.ops.filter((o) => o.op === 'create_function').length, 0);

  const rpc = parseMigration('create or replace function deduct_shabbat_inventory(p_id uuid) returns json as $$ begin end $$;');
  const fns = rpc.ops.filter((o) => o.op === 'create_function');
  assert.equal(fns.length, 1);
  assert.equal(fns[0].fn, 'deduct_shabbat_inventory');
});

test('הערות SQL אינן נחשבות לקוד', () => {
  const parsed = parseMigration(`
    -- create table fake_table (id uuid);
    /* alter table orders add column fake_col text; */
    create table real_table (id uuid);
  `);
  const tables = parsed.ops.filter((o) => o.op === 'create_table').map((o) => o.table);
  assert.deepEqual(tables, ['real_table']);
});

test('נתוני זרע נקראים רק כשעמודת המפתח היא הראשונה', () => {
  const readable = parseSeedInserts(`
    insert into email_templates (code, subject, body)
    values ('registration_approved', 'a', 'b'), ('registration_rejected', 'c', 'd')
    on conflict (code) do nothing;
  `);
  assert.deepEqual(readable.map((s) => s.value).sort(), ['registration_approved', 'registration_rejected']);
  assert.equal(readable[0].table, 'email_templates');
  assert.equal(readable[0].column, 'code');

  const unreadable = parseSeedInserts(`
    insert into email_templates (subject, code, body)
    values ('a', 'some_code', 'b')
    on conflict (code) do nothing;
  `);
  assert.equal(unreadable.length, 0, 'כשהמפתח אינו ראשון עדיף לא לנחש');
});

test('עמודה בטבלה קיימת נשארת לבדיקה עם הבעלות הנכונה', () => {
  const state = replay([
    mig(1, 'create table purchase_orders (id uuid primary key);'),
    mig(63, 'alter table purchase_orders add column order_id uuid references orders(id);'),
  ]);
  const col = state.get('purchase_orders.order_id');
  assert.equal(col.present, true);
  assert.equal(col.src, 63);
  assert.equal(col.kind, 'column');
});
