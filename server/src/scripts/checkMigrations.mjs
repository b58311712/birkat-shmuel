/**
 * בדיקת סחף סכימה: אילו מיגרציות באמת קיימות ב-DB החי.
 *
 * הבעיה שהסקריפט פותר: המיגרציות מורצות ידנית ב-SQL Editor של Supabase, ואין שום
 * רישום של מה הורץ. התוצאה היא ניחוש מתמיד ("מיגרציה 57 טרם ב-DB?"), ובפועל גם
 * קביעות שגויות בקבצי הזיכרון - לשני הכיוונים.
 *
 * איך זה עובד בלי להוסיף כלום ל-DB:
 *   1. קוראים את כל המיגרציות לפי הסדר ומשחזרים מהן ציר זמן של פעולות סכימה
 *      (יצירת/מחיקת טבלה, הוספת/מחיקת/שינוי-שם עמודה, יצירת enum והוספת ערך).
 *   2. מריצים את ציר הזמן כדי לחשב את המצב הסופי הצפוי, ואת המיגרציה האחרונה
 *      שקבעה כל אובייקט. זה קריטי: מיגרציה 29 יוצרת טבלה ומיגרציה 31 מוחקת אותה,
 *      ולכן היעדר הטבלה היום אינו אומר ש-29 לא הורצה.
 *   3. מושכים בבקשה אחת את מפרט ה-OpenAPI של PostgREST (GET /rest/v1/), שמכיל את
 *      כל הטבלאות, כל העמודות וכל ערכי ה-enum בפועל, ומשווים אליו.
 *
 * מה לא ניתן לאמת כך: פונקציות, טריגרים, פוליסות RLS, אינדקסים והזנת נתונים.
 * אלה מסומנים במפורש כ"לא ניתן לאמת" ולא כ"חסרה", כדי שהדוח לא ישקר לכיוון ההפוך.
 *
 * הרצה:  npm run db:check          (מהתיקייה server)
 * פלט:   טבלה לקונסולה + .claude/db-state.json בשורש הריפו (נצרך ע"י הוק ההקשר)
 * יציאה: 0 הכל תואם, 1 יש פערים, 2 הבדיקה עצמה נכשלה
 */

import 'dotenv/config';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const MIGRATIONS_DIR = join(REPO, 'supabase', 'migrations');
const STATE_FILE = join(REPO, '.claude', 'db-state.json');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// ---------------------------------------------------------------------------
// חילוץ פעולות סכימה מתוך SQL
// ---------------------------------------------------------------------------

/** מנקה הערות SQL כדי שדוגמאות בתוך הערה לא ייחשבו לקוד אמיתי. */
function stripComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

function clean(ident) {
  return String(ident).replace(/"/g, '').replace(/^public\./i, '').trim().toLowerCase();
}

function parseEnumValues(body) {
  return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

const OP_PATTERNS = [
  [/create\s+(?:or\s+replace\s+)?(?:materialized\s+)?(?:table|view)\s+(?:if\s+not\s+exists\s+)?([a-zA-Z0-9_."]+)/gi,
    (m) => ({ op: 'create_table', table: clean(m[1]) })],
  [/drop\s+(?:materialized\s+)?(?:table|view)\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)/gi,
    (m) => ({ op: 'drop_table', table: clean(m[1]) })],
  [/alter\s+table\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)\s+add\s+column\s+(?:if\s+not\s+exists\s+)?([a-zA-Z0-9_"]+)/gi,
    (m) => ({ op: 'add_column', table: clean(m[1]), column: clean(m[2]) })],
  [/alter\s+table\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)\s+drop\s+column\s+(?:if\s+exists\s+)?([a-zA-Z0-9_"]+)/gi,
    (m) => ({ op: 'drop_column', table: clean(m[1]), column: clean(m[2]) })],
  [/alter\s+table\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)\s+rename\s+(?:column\s+)?([a-zA-Z0-9_"]+)\s+to\s+([a-zA-Z0-9_"]+)/gi,
    (m) => ({ op: 'rename_column', table: clean(m[1]), column: clean(m[2]), to: clean(m[3]) })],
  [/create\s+type\s+([a-zA-Z0-9_."]+)\s+as\s+enum\s*\(([^)]*)\)/gi,
    (m) => ({ op: 'create_enum', type: clean(m[1]), values: parseEnumValues(m[2]) })],
  [/alter\s+type\s+([a-zA-Z0-9_."]+)\s+add\s+value\s+(?:if\s+not\s+exists\s+)?'([^']+)'/gi,
    (m) => ({ op: 'add_enum_value', type: clean(m[1]), value: m[2] })],
  [/alter\s+type\s+([a-zA-Z0-9_."]+)\s+rename\s+to\s+([a-zA-Z0-9_."]+)/gi,
    (m) => ({ op: 'rename_enum', type: clean(m[1]), to: clean(m[2]) })],
  [/drop\s+type\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)/gi,
    (m) => ({ op: 'drop_enum', type: clean(m[1]) })],
  // רק פונקציות שניתן לקרוא להן כ-RPC נבדקות. פונקציית טריגר (returns trigger) אינה
  // מופיעה במפרט של PostgREST כלל, ולכן היעדרה משם אינו אומר דבר.
  [/create\s+(?:or\s+replace\s+)?function\s+([a-zA-Z0-9_."]+)\s*\([^;]{0,400}?\)\s*returns\s+(?:setof\s+)?([a-zA-Z0-9_."]+)/gi,
    (m) => (/^trigger$/i.test(m[2]) ? null : { op: 'create_function', fn: clean(m[1]) })],
  [/drop\s+function\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)/gi,
    (m) => ({ op: 'drop_function', fn: clean(m[1]) })],
];

/**
 * הזנת נתוני זרע. ניתנת לבדיקה רק כשעמודת המפתח של on conflict היא העמודה הראשונה
 * ברשימת העמודות, ואז הערך הראשון בכל שורת values הוא המפתח עצמו.
 * כל צורה אחרת מסומנת כלא-ניתנת-לאימות במקום לנחש.
 */
function parseSeedInserts(sql) {
  const out = [];
  const re = /insert\s+into\s+([a-zA-Z0-9_."]+)\s*\(([^)]*)\)([\s\S]*?)on\s+conflict\s*\(\s*([a-zA-Z0-9_"]+)\s*\)/gi;
  for (const m of sql.matchAll(re)) {
    const table = clean(m[1]);
    const columns = m[2].split(',').map((c) => clean(c));
    const body = m[3];
    const key = clean(m[4]);
    if (columns[0] !== key) continue; // רק כשהמפתח ראשון אפשר לקרוא אותו בביטחון
    const values = [...body.matchAll(/\(\s*'([^']{1,80})'/g)].map((v) => v[1]);
    for (const value of new Set(values)) out.push({ table, column: key, value });
  }
  return out;
}

const UNVERIFIABLE_PATTERNS = [
  [/create\s+(?:or\s+replace\s+)?trigger/i, 'טריגר'],
  [/create\s+policy/i, 'פוליסת RLS'],
  [/create\s+(?:unique\s+)?index/i, 'אינדקס'],
  [/insert\s+into/i, 'הזנת נתונים'],
  [/alter\s+table[^;]{0,160}alter\s+column/i, 'שינוי הגדרת עמודה'],
];

/** פעולות הסכימה של קובץ אחד, לפי סדר הופעתן בקובץ. */
function parseMigration(sqlRaw) {
  const sql = stripComments(sqlRaw);
  const ops = [];
  for (const [re, build] of OP_PATTERNS) {
    for (const m of sql.matchAll(re)) {
      const op = build(m);
      if (op) ops.push({ index: m.index, ...op });
    }
  }
  ops.sort((a, b) => a.index - b.index);
  const notes = UNVERIFIABLE_PATTERNS.filter(([re]) => re.test(sql)).map(([, label]) => label);
  return { ops, notes, seeds: parseSeedInserts(sql) };
}

// ---------------------------------------------------------------------------
// שחזור המצב הצפוי מציר הזמן
// ---------------------------------------------------------------------------

function replay(migrations) {
  /** key -> { kind:'table'|'column'|'enum_value', ..., present, src } */
  const state = new Map();
  const tableColumns = new Map();
  /** שם טיפוס -> ערכים צפויים, כדי לדעת אילו ערכים אמורים להיות קיימים היום */
  const enumTypes = new Map();

  for (const mig of migrations) {
    for (const op of mig.ops) {
      switch (op.op) {
        case 'create_table':
          state.set(op.table, { kind: 'table', table: op.table, present: true, src: mig.number });
          if (!tableColumns.has(op.table)) tableColumns.set(op.table, new Set());
          break;

        case 'drop_table':
          state.set(op.table, { kind: 'table', table: op.table, present: false, src: mig.number });
          for (const col of tableColumns.get(op.table) ?? []) state.delete(`${op.table}.${col}`);
          tableColumns.set(op.table, new Set());
          break;

        case 'add_column':
          state.set(`${op.table}.${op.column}`, {
            kind: 'column', table: op.table, column: op.column, present: true, src: mig.number,
          });
          if (!tableColumns.has(op.table)) tableColumns.set(op.table, new Set());
          tableColumns.get(op.table).add(op.column);
          break;

        case 'drop_column':
          state.set(`${op.table}.${op.column}`, {
            kind: 'column', table: op.table, column: op.column, present: false, src: mig.number,
          });
          tableColumns.get(op.table)?.delete(op.column);
          break;

        case 'rename_column':
          state.set(`${op.table}.${op.column}`, {
            kind: 'column', table: op.table, column: op.column, present: false, src: mig.number,
          });
          state.set(`${op.table}.${op.to}`, {
            kind: 'column', table: op.table, column: op.to, present: true, src: mig.number,
          });
          if (!tableColumns.has(op.table)) tableColumns.set(op.table, new Set());
          tableColumns.get(op.table).delete(op.column);
          tableColumns.get(op.table).add(op.to);
          break;

        case 'create_enum':
          enumTypes.set(op.type, new Set(op.values));
          // ערכים של enum שנוצר מחדש נבדקים רק דרך add_value, כדי לא להציף בטענות.
          break;

        case 'add_enum_value':
          if (!enumTypes.has(op.type)) enumTypes.set(op.type, new Set());
          enumTypes.get(op.type).add(op.value);
          state.set(`enum:${op.type}:${op.value}`, {
            kind: 'enum_value', type: op.type, value: op.value, present: true, src: mig.number,
          });
          break;

        case 'rename_enum': {
          // דפוס "יצירה מחדש": T -> T_old, ואז create type T חדש. הערכים הישנים
          // שכבר לא נמצאים בטיפוס החדש אמורים להיעלם.
          const old = enumTypes.get(op.type);
          if (old) { enumTypes.set(op.to, old); enumTypes.delete(op.type); }
          for (const [key, entry] of [...state]) {
            if (entry.kind === 'enum_value' && entry.type === op.type) state.delete(key);
          }
          break;
        }

        case 'drop_enum':
          enumTypes.delete(op.type);
          break;

        case 'create_function':
          state.set(`fn:${op.fn}`, { kind: 'function', fn: op.fn, present: true, src: mig.number });
          break;

        case 'drop_function':
          state.set(`fn:${op.fn}`, { kind: 'function', fn: op.fn, present: false, src: mig.number });
          break;
      }
    }

    // נתוני זרע: המיגרציה שמזינה שורה היא הבעלים שלה, אלא אם מיגרציה מאוחרת מזינה אותה שוב.
    for (const seed of mig.seeds ?? []) {
      state.set(`seed:${seed.table}:${seed.column}:${seed.value}`, {
        kind: 'seed_row', table: seed.table, column: seed.column, value: seed.value,
        present: true, src: mig.number,
      });
    }
  }

  // אין טעם לבדוק עמודה בטבלה שאמורה לא להתקיים בכלל.
  for (const [key, entry] of [...state]) {
    if (entry.kind !== 'column') continue;
    const table = state.get(entry.table);
    if (table && table.present === false) state.delete(key);
  }

  return state;
}

// ---------------------------------------------------------------------------
// המצב בפועל, מתוך מפרט ה-OpenAPI של PostgREST
// ---------------------------------------------------------------------------

async function fetchLiveSchema() {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`PostgREST החזיר ${res.status} עבור מפרט הסכימה`);
  const spec = await res.json();
  const defs = spec.definitions ?? spec.components?.schemas ?? {};

  const tables = new Map();      // table -> Set(columns)
  const enumValues = new Set();  // כל ערך enum שקיים אי-שם בסכימה
  for (const [table, def] of Object.entries(defs)) {
    const cols = new Set(Object.keys(def.properties ?? {}));
    tables.set(table.toLowerCase(), cols);
    for (const prop of Object.values(def.properties ?? {})) {
      if (Array.isArray(prop.enum)) for (const v of prop.enum) enumValues.add(v);
    }
  }

  // הפונקציות מופיעות במפרט כנתיבי /rpc/<name>. קריאה ישירה ל-RPC אינה מבחינה בין
  // פונקציה חסרה לפונקציה שנקראה בלי הארגומנטים שלה (שתיהן PGRST202), ולכן זו הדרך.
  const functions = new Set(
    Object.keys(spec.paths ?? {})
      .filter((p) => p.startsWith('/rpc/'))
      .map((p) => p.slice(5).toLowerCase()),
  );

  return { tables, enumValues, functions };
}

/** מריץ משימות במקביליות מוגבלת, כדי לא להציף את Supabase. */
async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}

/** האם שורת זרע קיימת בפועל. בקשה אחת לכל שורה ייחודית. */
async function seedRowExists(table, column, value) {
  const url = `${SUPABASE_URL}/rest/v1/${encodeURIComponent(table)}`
    + `?select=${encodeURIComponent(column)}&${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}&limit=1`;
  try {
    const res = await fetch(url, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } });
    if (!res.ok) return null; // הטבלה או העמודה חסרות: הממצא שייך לסכימה, לא לנתונים
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// ראשי
// ---------------------------------------------------------------------------

async function main() {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error('חסרים SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY בקובץ server/.env');
    process.exitCode = 2;
    return;
  }

  const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
  const migrations = files.map((file) => {
    const parsed = parseMigration(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
    return {
      file,
      number: parseInt(file.slice(0, 14), 10),
      name: file.slice(15, -4),
      ops: parsed.ops,
      notes: parsed.notes,
      seeds: parsed.seeds,
    };
  });

  console.log(`בודקת ${migrations.length} מיגרציות מול ${SUPABASE_URL}\n`);

  const live = await fetchLiveSchema();
  const expected = replay(migrations);

  const byMigration = new Map(migrations.map((m) => [m.number, { owned: 0, failures: [] }]));

  // שורות הזרע דורשות בקשה לכל אחת, ולכן נבדקות מראש ובמקביל מוגבל.
  const seedEntries = [...expected.values()].filter((e) => e.kind === 'seed_row');
  await mapLimit(seedEntries, 6, async (e) => {
    e.actual = await seedRowExists(e.table, e.column, e.value);
  });

  for (const e of expected.values()) {
    const bucket = byMigration.get(e.src);
    if (!bucket) continue;

    let actual;
    let label;
    if (e.kind === 'seed_row') {
      if (e.actual === null) continue; // לא ניתן להכריע: לא נספר לכאן ולא לשם
      actual = e.actual;
      label = `${e.table}.${e.column} = '${e.value}'`;
    } else if (e.kind === 'function') {
      actual = live.functions.has(e.fn);
      label = `פונקציה ${e.fn}`;
    } else if (e.kind === 'table') {
      actual = live.tables.has(e.table);
      label = e.table;
    } else if (e.kind === 'column') {
      // עמודה בטבלה שכולה חסרה: הממצא שייך לטבלה, לא לעמודה.
      if (!live.tables.has(e.table)) continue;
      actual = live.tables.get(e.table).has(e.column);
      label = `${e.table}.${e.column}`;
    } else {
      // ערך enum. הבדיקה היא "הערך קיים אי-שם בסכימה" ולכן היא הֶיוריסטית:
      // ערך בשם נפוץ (למשל cancelled) עלול להיות מסופק ע"י enum אחר.
      actual = live.enumValues.has(e.value);
      label = `enum ${e.type} = '${e.value}'`;
    }

    bucket.owned++;
    if (actual !== e.present) {
      bucket.failures.push(e.present ? `${label} חסר` : `${label} עדיין קיים`);
    }
  }

  const report = { checkedAt: new Date().toISOString(), migrations: [] };
  for (const mig of migrations) {
    const b = byMigration.get(mig.number);
    let status;
    let reason = '';
    if (b.failures.length > 0) status = 'missing';
    else if (b.owned > 0) status = 'applied';
    else {
      status = 'unverifiable';
      // מה שיש לומר עליה, לפי סדר השימושיות למי שקורא את הדוח.
      if (mig.notes.length > 0) reason = mig.notes.join(', ');
      else if (mig.ops.length > 0) reason = 'כל השינויים שלה נדרסו במיגרציה מאוחרת יותר';
      else reason = 'אין שינויי סכימה שניתן לבדוק מרחוק';
    }

    report.migrations.push({
      number: mig.number, file: mig.file, name: mig.name,
      status, failures: b.failures, checks: b.owned, reason,
    });
  }

  const missing = report.migrations.filter((m) => m.status === 'missing');
  const unverifiable = report.migrations.filter((m) => m.status === 'unverifiable');
  const applied = report.migrations.filter((m) => m.status === 'applied');

  for (const m of report.migrations) {
    if (m.status === 'applied') continue;
    const mark = m.status === 'missing' ? 'X' : '?';
    console.log(`${mark} ${String(m.number).padStart(3)}  ${m.name.padEnd(40)} ${m.status === 'missing' ? m.failures.join(', ') : m.reason}`);
  }

  console.log('');
  console.log(`הורצו ואומתו: ${applied.length}`);
  console.log(`חסרות ב-DB:   ${missing.length}${missing.length ? '  ->  ' + missing.map((m) => m.number).join(', ') : ''}`);
  console.log(`לא ניתן לאמת: ${unverifiable.length}  (טריגר / RLS / אינדקס / הזנה בלי on conflict / שינוי הגדרת עמודה)`);

  report.summary = {
    total: report.migrations.length,
    applied: applied.length,
    missing: missing.map((m) => ({ number: m.number, name: m.name, failures: m.failures })),
    unverifiable: unverifiable.map((m) => m.number),
  };

  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(report, null, 2), 'utf8');
  console.log('\nהדוח נשמר ב-.claude/db-state.json');

  // exitCode ולא process.exit: קריאה ל-exit באמצע כתיבה לצינור מפילה את node ב-Windows.
  process.exitCode = missing.length > 0 ? 1 : 0;
}

// רץ רק כשמריצים את הקובץ ישירות, כדי שהטסטים יוכלו לייבא את הפונקציות הטהורות.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error('הבדיקה נכשלה:', err.message ?? err);
    process.exitCode = 2;
  });
}

export { parseMigration, parseSeedInserts, replay };
