// Admin catalog management: food categories and meals.
import { Router } from 'express';
import { supabase } from '../lib/supabase.js';
import { asyncHandler, fail } from '../lib/helpers.js';
import { requireRole } from '../lib/auth.js';
import { fetchSlotSplitsByCategory, replaceSlotSplits } from '../services/categorySplits.js';
import {
  fetchExtraRecipeLines,
  isMissingExtraLinkColumn,
  MISSING_EXTRA_LINK_MESSAGE,
} from '../services/extraInventoryLines.js';

const router = Router();

const CATEGORY_SELECT = 'id, name, internal_description, display_order, recommended_min, max_allowed, requires_portion_split, split_mode, primary_percent, secondary_percent, inherit_from_slot_id, extra_allowed, round_prep_by_slot, is_active, created_at, updated_at';
const MEAL_SELECT = 'id, name, category_id, included_in_base, requires_extra_charge, extra_charge_amount, is_secondary, has_recipe, has_quantity, has_packaging, kitchen_prep_notes, kitchen_report_notes, preparation_instructions, display_order, is_active, created_at, updated_at, category:category_id (id, name)';

const SPLIT_MODES = ['none', 'equal', 'additive'];
const EXTRA_SELECT = 'id, name, unit_price, billing_unit, suggestion_ratio, suggestion_basis, customer_note, max_per_order, display_order, is_active, created_at, updated_at';
const PRICE_TRACK_SELECT = 'id, name, condition_note, meals_count, price_per_portion, effective_from, is_active, created_at, updated_at';
const SUGGESTION_BASES = ['per_portion', 'per_portion_per_slot', 'fixed_per_order'];

async function auditDelete(req, entityType, entityId, details = null) {
  const { error } = await supabase.from('audit_log').insert({
    entity_type: entityType,
    entity_id: entityId,
    action: 'delete',
    actor_id: req.appUser?.sub || null,
    details,
  });
  if (error) throw error;
}

function num(v, fallback = null) {
  if (v === '' || v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function intOrNull(v) {
  const n = num(v);
  return n === null ? null : Math.trunc(n);
}

// מפתח נורמלי (ממוין, ייחודי) לצירוף מזהי-סעודות - להשוואת ייחודיות מסלולים.
function slotComboKey(ids) {
  return [...new Set((ids || []).filter(Boolean).map(String))].sort().join('|');
}

function normalizeCategory(body, { partial = false } = {}) {
  const patch = {};

  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'נא להזין שם קטגוריה.' };
    patch.name = name;
  }
  if (!partial || body.internal_description !== undefined) {
    patch.internal_description = body.internal_description ? String(body.internal_description).trim() : null;
  }
  if (!partial || body.display_order !== undefined) patch.display_order = intOrNull(body.display_order) ?? 0;
  if (!partial || body.recommended_min !== undefined) patch.recommended_min = intOrNull(body.recommended_min);
  if (!partial || body.max_allowed !== undefined) patch.max_allowed = intOrNull(body.max_allowed);

  // מצב חלוקת מנות: none / equal / additive. שומר את הדגל הישן requires_portion_split
  // מסונכרן (true כשיש חלוקה כלשהי) לתאימות-לאחור.
  if (!partial || body.split_mode !== undefined) {
    const mode = body.split_mode ? String(body.split_mode).trim() : 'none';
    if (!SPLIT_MODES.includes(mode)) return { error: 'מצב חלוקת מנות לא תקין.' };
    patch.split_mode = mode;
    patch.requires_portion_split = mode !== 'none';
  } else if (body.requires_portion_split !== undefined) {
    // תאימות-לאחור: אם נשלח רק הדגל הישן - equal כשדולק, none כשכבוי.
    patch.requires_portion_split = Boolean(body.requires_portion_split);
    patch.split_mode = patch.requires_portion_split ? 'equal' : 'none';
  }
  if (!partial || body.primary_percent !== undefined) patch.primary_percent = intOrNull(body.primary_percent) ?? 80;
  if (!partial || body.secondary_percent !== undefined) patch.secondary_percent = intOrNull(body.secondary_percent) ?? 50;
  // ירושת מאכלים מסעודת-אב (סלטים בבוקר): הסעודה שיורשים ממנה + כמה מותר להוסיף.
  if (!partial || body.inherit_from_slot_id !== undefined) {
    patch.inherit_from_slot_id = body.inherit_from_slot_id ? String(body.inherit_from_slot_id) : null;
  }
  if (!partial || body.extra_allowed !== undefined) patch.extra_allowed = intOrNull(body.extra_allowed);
  // עיגול כמות הכנה בנפרד לכל סעודה (סעיף 21, למשל סלטים): ברירת מחדל כבוי.
  if (!partial || body.round_prep_by_slot !== undefined) {
    patch.round_prep_by_slot = Boolean(body.round_prep_by_slot);
  }
  if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

  if (patch.recommended_min != null && patch.recommended_min < 0) return { error: 'מינימום מומלץ לא יכול להיות שלילי.' };
  if (patch.max_allowed != null && patch.max_allowed < 0) return { error: 'מקסימום מותר לא יכול להיות שלילי.' };
  if (patch.recommended_min != null && patch.max_allowed != null && patch.recommended_min > patch.max_allowed) {
    return { error: 'המינימום המומלץ לא יכול להיות גדול מהמקסימום המותר.' };
  }
  for (const [field, label] of [['primary_percent', 'אחוז המאכל העיקרי'], ['secondary_percent', 'אחוז המאכל המשני']]) {
    if (patch[field] != null && (patch[field] < 1 || patch[field] > 100)) {
      return { error: `${label} חייב להיות בין 1 ל-100.` };
    }
  }
  if (patch.extra_allowed != null && patch.extra_allowed < 0) return { error: 'מספר התוספת המותרת לא יכול להיות שלילי.' };
  // אין טעם בירושה בלי מספר תוספת, ולהיפך - אם אחד מוגדר, מיישרים את השני.
  if (patch.inherit_from_slot_id && patch.extra_allowed == null && !partial) patch.extra_allowed = 0;

  return { patch };
}

function normalizeMeal(body, { partial = false } = {}) {
  const patch = {};

  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'נא להזין שם מאכל.' };
    patch.name = name;
  }
  if (!partial || body.category_id !== undefined) {
    if (!body.category_id) return { error: 'נא לבחור קטגוריה למאכל.' };
    patch.category_id = body.category_id;
  }
  if (!partial || body.included_in_base !== undefined) patch.included_in_base = body.included_in_base !== false;
  if (!partial || body.is_secondary !== undefined) patch.is_secondary = Boolean(body.is_secondary);
  if (!partial || body.requires_extra_charge !== undefined) patch.requires_extra_charge = Boolean(body.requires_extra_charge);
  // סימוני כרטיס המאכל: מתכון / כמות / אריזה
  if (!partial || body.has_recipe !== undefined) patch.has_recipe = Boolean(body.has_recipe);
  if (!partial || body.has_quantity !== undefined) patch.has_quantity = Boolean(body.has_quantity);
  if (!partial || body.has_packaging !== undefined) patch.has_packaging = Boolean(body.has_packaging);
  if (!partial || body.extra_charge_amount !== undefined) patch.extra_charge_amount = num(body.extra_charge_amount);
  if (!partial || body.kitchen_prep_notes !== undefined) {
    patch.kitchen_prep_notes = body.kitchen_prep_notes ? String(body.kitchen_prep_notes).trim() : null;
  }
  if (!partial || body.kitchen_report_notes !== undefined) {
    patch.kitchen_report_notes = body.kitchen_report_notes ? String(body.kitchen_report_notes).trim() : null;
  }
  if (!partial || body.preparation_instructions !== undefined) {
    patch.preparation_instructions = body.preparation_instructions ? String(body.preparation_instructions).trim() : null;
  }
  if (!partial || body.display_order !== undefined) patch.display_order = intOrNull(body.display_order) ?? 0;
  if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

  const extraRequired = patch.requires_extra_charge ?? Boolean(body.requires_extra_charge);
  if (extraRequired && patch.extra_charge_amount == null) return { error: 'מאכל עם תוספת מחיר חייב לכלול סכום.' };
  if (patch.extra_charge_amount != null && patch.extra_charge_amount < 0) return { error: 'מחיר תוספת לא יכול להיות שלילי.' };
  if (patch.requires_extra_charge === false) patch.extra_charge_amount = null;

  return { patch };
}

function normalizeExtra(body, { partial = false } = {}) {
  const patch = {};

  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'נא להזין שם תוספת.' };
    patch.name = name;
  }
  if (!partial || body.unit_price !== undefined) {
    const price = num(body.unit_price);
    if (price === null) return { error: 'נא להזין מחיר ליחידה.' };
    if (price < 0) return { error: 'מחיר ליחידה לא יכול להיות שלילי.' };
    patch.unit_price = price;
  }
  if (!partial || body.billing_unit !== undefined) {
    const unit = String(body.billing_unit || '').trim();
    if (!unit) return { error: 'נא להזין יחידת חיוב (בקבוק, יחידה וכו׳).' };
    patch.billing_unit = unit;
  }
  if (!partial || body.suggestion_basis !== undefined) {
    const basis = body.suggestion_basis ? String(body.suggestion_basis).trim() : null;
    if (basis && !SUGGESTION_BASES.includes(basis)) return { error: 'בסיס נוסחת כמות מוצעת לא תקין.' };
    patch.suggestion_basis = basis;
  }
  if (!partial || body.suggestion_ratio !== undefined) {
    const ratio = num(body.suggestion_ratio);
    if (ratio != null && ratio < 0) return { error: 'יחס הכמות המוצעת לא יכול להיות שלילי.' };
    patch.suggestion_ratio = ratio;
  }
  if (!partial || body.customer_note !== undefined) {
    patch.customer_note = body.customer_note ? String(body.customer_note).trim() : null;
  }
  if (!partial || body.max_per_order !== undefined) {
    const max = intOrNull(body.max_per_order);
    if (max != null && max <= 0) return { error: 'הגבלת הכמות להזמנה חייבת להיות גדולה מאפס (או ריקה ללא הגבלה).' };
    patch.max_per_order = max;
  }
  if (!partial || body.display_order !== undefined) patch.display_order = intOrNull(body.display_order) ?? 0;
  if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

  // נוסחת כמות מוצעת: בסיס ויחס הולכים יחד - אם יש אחד חייב את השני.
  const basis = patch.suggestion_basis ?? (partial ? undefined : null);
  const ratio = patch.suggestion_ratio ?? (partial ? undefined : null);
  if (basis && (ratio == null || ratio <= 0)) {
    return { error: 'כשמוגדר בסיס לכמות מוצעת יש להזין יחס גדול מאפס.' };
  }
  if (ratio != null && ratio > 0 && basis === null) {
    return { error: 'כשמוגדר יחס לכמות מוצעת יש לבחור בסיס חישוב.' };
  }

  return { patch };
}

function normalizePriceTrack(body, { partial = false } = {}) {
  const patch = {};

  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'נא להזין שם מסלול מחיר.' };
    patch.name = name;
  }
  if (!partial || body.price_per_portion !== undefined) {
    const price = num(body.price_per_portion);
    if (price === null) return { error: 'נא להזין מחיר למנה.' };
    if (price < 0) return { error: 'מחיר למנה לא יכול להיות שלילי.' };
    patch.price_per_portion = price;
  }
  if (!partial || body.condition_note !== undefined) {
    patch.condition_note = body.condition_note ? String(body.condition_note).trim() : null;
  }
  if (!partial || body.effective_from !== undefined) {
    patch.effective_from = body.effective_from ? String(body.effective_from).trim() : null;
  }
  if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

  // meals_count נגזר אוטומטית ממספר הסעודות בצירוף - נשמר לתאימות בלבד.
  if (Array.isArray(body.meal_slot_ids)) {
    patch.meals_count = [...new Set(body.meal_slot_ids.filter(Boolean))].length || null;
  }

  return { patch };
}

// פותר unit_id: מעדיף id מפורש; אחרת פותר משם-יחידה (טקסט) - מוצא קיים
// (case-insensitive) או יוצר יחידה. תאימות-לאחור לשורות ששולחות רק unit טקסט.
async function resolveUnitId(unitId, unitText) {
  if (unitId) return unitId;
  const name = String(unitText || '').trim();
  if (!name) return null;
  const { data: existing } = await supabase
    .from('units').select('id').ilike('name', name).maybeSingle();
  if (existing) return existing.id;
  const { data: created, error } = await supabase
    .from('units').insert({ name, kind: 'other' }).select('id').single();
  if (error) throw error;
  return created.id;
}

async function normalizeRecipeLines(body) {
  const portions = num(body.recipe_portions, 1);
  if (portions === null || portions <= 0) return { error: 'מספר המנות במתכון חייב להיות גדול מאפס.' };

  if (!Array.isArray(body.lines)) return { error: 'יש לשלוח רשימת רכיבי מתכון.' };

  const rows = [];
  for (const raw of body.lines) {
    const ingredientName = String(raw.ingredient_name || '').trim();
    const unit = String(raw.unit || '').trim();
    const quantityForRecipe = num(raw.quantity_for_recipe ?? raw.quantity);

    if (!ingredientName && raw.inventory_item_id) return { error: 'יש להזין שם רכיב לכל שורת מתכון.' };
    if (!ingredientName && quantityForRecipe == null && !unit && !raw.unit_id) continue;
    if (!ingredientName) return { error: 'יש להזין שם רכיב לכל שורת מתכון.' };
    if (quantityForRecipe === null || quantityForRecipe <= 0) return { error: `הכמות עבור ${ingredientName} חייבת להיות גדולה מאפס.` };

    // יחידת המתכון: unit_id מפורש או פתרון משם-יחידה (תאימות). הטריגר ב-DB
    // ממלא את עמודת unit הטקסטואלית מ-unit_id, אז שולחים רק unit_id.
    const unitId = await resolveUnitId(raw.unit_id, unit);
    if (!unitId) return { error: `יש להזין יחידת מידה עבור ${ingredientName}.` };

    rows.push({
      inventory_item_id: raw.inventory_item_id || null,
      ingredient_name: ingredientName,
      quantity_per_portion: Number((quantityForRecipe / portions).toFixed(4)),
      unit_id: unitId,
      notes: raw.notes ? String(raw.notes).trim() : null,
    });
  }

  return { portions, rows };
}

// כללי אריזה למאכל (סעיף 22): לכל שורה - אריזה (מפריטי המלאי) וכמה מנות נכנסות באריזה אחת.
function normalizePackingRules(body) {
  if (!Array.isArray(body.rules)) return { error: 'יש לשלוח רשימת כללי אריזה.' };

  const rows = [];
  for (const raw of body.rules) {
    const label = String(raw.packaging_label || '').trim();
    const perPackage = num(raw.portions_per_package);
    const packagingItemId = raw.packaging_item_id || null;

    // שורה ריקה לגמרי - מדלגים.
    if (!label && perPackage == null && !packagingItemId) continue;
    if (!label) return { error: 'יש להזין תיאור אריזה לכל שורה (למשל: קופסה 4 ליטר).' };
    if (perPackage === null || perPackage <= 0) {
      return { error: `מספר המנות באריזה "${label}" חייב להיות גדול מאפס.` };
    }

    rows.push({
      packaging_item_id: packagingItemId,
      packaging_label: label,
      portions_per_package: perPackage,
      notes: raw.notes ? String(raw.notes).trim() : null,
    });
  }

  return { rows };
}

async function categoriesWithSlots(data) {
  const ids = (data || []).map((c) => c.id);
  if (ids.length === 0) return data || [];

  const [{ data: links, error }, splitsByCategory] = await Promise.all([
    supabase
      .from('category_meal_slots')
      .select('category_id, meal_slot_id')
      .in('category_id', ids),
    fetchSlotSplitsByCategory(ids), // דריסות אחוזי החלוקה האוטומטית פר-סעודה
  ]);
  if (error) throw error;

  const byCategory = {};
  for (const row of links || []) (byCategory[row.category_id] ||= []).push(row.meal_slot_id);
  return data.map((c) => ({
    ...c,
    meal_slot_ids: byCategory[c.id] || [],
    slot_splits: splitsByCategory[c.id] || {},
  }));
}

async function mealsWithSlots(data) {
  const ids = (data || []).map((m) => m.id);
  if (ids.length === 0) return data || [];

  const { data: links, error } = await supabase
    .from('meal_available_slots')
    .select('meal_id, meal_slot_id')
    .in('meal_id', ids);
  if (error) throw error;

  const byMeal = {};
  for (const row of links || []) (byMeal[row.meal_id] ||= []).push(row.meal_slot_id);
  return data.map((m) => ({ ...m, available_slot_ids: byMeal[m.id] || [] }));
}

async function replaceCategorySlots(categoryId, slotIds) {
  const del = await supabase.from('category_meal_slots').delete().eq('category_id', categoryId);
  if (del.error) throw del.error;
  const clean = [...new Set(Array.isArray(slotIds) ? slotIds.filter(Boolean) : [])];
  if (!clean.length) return;
  const { error } = await supabase
    .from('category_meal_slots')
    .insert(clean.map((meal_slot_id) => ({ category_id: categoryId, meal_slot_id })));
  if (error) throw error;
}

// דריסות אחוזי חלוקה פר-סעודה. הקלט: { [slotId]: { primary_percent, secondary_percent } }
// ערך ריק/NULL בשדה = "לפי ברירת המחדל של הקטגוריה"; שורה שכל שדותיה ריקים לא נשמרת.
// מחזיר { error } כשאחוז מחוץ ל-1..100.
function normalizeSlotSplits(raw) {
  const rows = [];
  for (const [slotId, value] of Object.entries(raw || {})) {
    if (!slotId || !value) continue;
    const primary = intOrNull(value.primary_percent);
    const secondary = intOrNull(value.secondary_percent);
    for (const [pct, label] of [[primary, 'אחוז המאכל העיקרי'], [secondary, 'אחוז המאכל המשני']]) {
      if (pct != null && (pct < 1 || pct > 100)) {
        return { error: `${label} בחלוקה פר-סעודה חייב להיות בין 1 ל-100.` };
      }
    }
    if (primary == null && secondary == null) continue;
    rows.push({ meal_slot_id: slotId, primary_percent: primary, secondary_percent: secondary });
  }
  return { rows };
}

async function replaceMealSlots(mealId, slotIds) {
  const del = await supabase.from('meal_available_slots').delete().eq('meal_id', mealId);
  if (del.error) throw del.error;
  const clean = [...new Set(Array.isArray(slotIds) ? slotIds.filter(Boolean) : [])];
  if (!clean.length) return;
  const { error } = await supabase
    .from('meal_available_slots')
    .insert(clean.map((meal_slot_id) => ({ meal_id: mealId, meal_slot_id })));
  if (error) throw error;
}

// מעשיר תוספות בשני הקישורים שלהן:
//   required_meal_ids   - התניית תוספת במאכלים (סעיף 14): רשימה ריקה = מוצגת תמיד.
//   inventory_lines_count - כמה מרכיבי מלאי מוגדרים לה (סעיף 14.6). 0 = התוספת
//                           נמכרת בלי לצרוך מלאי, ולכן לא תיכנס לחישובי תיק השבת.
async function decorateExtras(data) {
  const ids = (data || []).map((e) => e.id);
  if (ids.length === 0) return data || [];

  const [{ data: links, error }, lines] = await Promise.all([
    supabase
      .from('extra_meal_requirements')
      .select('extra_id, meal_id')
      .in('extra_id', ids),
    fetchExtraRecipeLines(ids, 'extra_id'),
  ]);
  if (error) throw error;

  const byExtra = {};
  for (const row of links || []) (byExtra[row.extra_id] ||= []).push(row.meal_id);
  const lineCount = {};
  for (const row of lines) lineCount[row.extra_id] = (lineCount[row.extra_id] || 0) + 1;
  return data.map((e) => ({
    ...e,
    required_meal_ids: byExtra[e.id] || [],
    inventory_lines_count: lineCount[e.id] || 0,
  }));
}

async function replaceExtraMeals(extraId, mealIds) {
  const del = await supabase.from('extra_meal_requirements').delete().eq('extra_id', extraId);
  if (del.error) throw del.error;
  const clean = [...new Set(Array.isArray(mealIds) ? mealIds.filter(Boolean) : [])];
  if (!clean.length) return;
  const { error } = await supabase
    .from('extra_meal_requirements')
    .insert(clean.map((meal_id) => ({ extra_id: extraId, meal_id })));
  if (error) throw error;
}

async function priceTracksWithSlots(data) {
  const ids = (data || []).map((t) => t.id);
  if (ids.length === 0) return data || [];

  const { data: links, error } = await supabase
    .from('price_track_meal_slots')
    .select('price_track_id, meal_slot_id')
    .in('price_track_id', ids);
  if (error) throw error;

  const byTrack = {};
  for (const row of links || []) (byTrack[row.price_track_id] ||= []).push(row.meal_slot_id);
  return data.map((t) => ({ ...t, meal_slot_ids: byTrack[t.id] || [] }));
}

async function replacePriceTrackSlots(trackId, slotIds) {
  const del = await supabase.from('price_track_meal_slots').delete().eq('price_track_id', trackId);
  if (del.error) throw del.error;
  const clean = [...new Set(Array.isArray(slotIds) ? slotIds.filter(Boolean) : [])];
  if (!clean.length) return;
  const { error } = await supabase
    .from('price_track_meal_slots')
    .insert(clean.map((meal_slot_id) => ({ price_track_id: trackId, meal_slot_id })));
  if (error) throw error;
}

async function deleteMeal(mealId) {
  const cleanup = await Promise.all([
    supabase.from('volunteers').update({ linked_meal_id: null }).eq('linked_meal_id', mealId),
    supabase.from('volunteer_tasks').update({ linked_meal_id: null }).eq('linked_meal_id', mealId),
    supabase.from('order_meals').delete().eq('meal_id', mealId),
  ]);
  const cleanupErr = cleanup.find((r) => r.error)?.error;
  if (cleanupErr) throw cleanupErr;
  return supabase.from('meals').delete().eq('id', mealId).select('id').maybeSingle();
}

// סוגי הסעודות מנוהלים מהקטלוג (סעיף 12.3): שם, סדר תצוגה, האם ניתן לבחור את
// הסעודה לבד, והאם היא מוצגת ללקוח בממשק ההזמנות.
function normalizeMealSlot(body, { partial = false } = {}) {
  const patch = {};

  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'נא להזין שם סעודה.' };
    patch.name = name;
  }
  if (!partial || body.display_order !== undefined) patch.display_order = intOrNull(body.display_order) ?? 0;
  if (!partial || body.requires_companion !== undefined) patch.requires_companion = Boolean(body.requires_companion);
  // ברירת המחדל: סעודה חדשה מוצגת ללקוח, אלא אם המנהל סימן אחרת.
  if (!partial || body.show_in_order_form !== undefined) patch.show_in_order_form = body.show_in_order_form !== false;
  if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

  return { patch };
}

// שם הסעודה מזהה אותה בהזמנה, בתיק השבת ובהדפסות - שני שמות זהים רק יבלבלו.
// הטבלה קטנה (שלוש סעודות), ולכן ההשוואה נעשית בזיכרון ולא ב-ilike (בטוח מ-% ו-_).
async function findDuplicateSlotName(name, excludeId = null) {
  const { data, error } = await supabase.from('meal_slots').select('id, name');
  if (error) throw error;
  const key = String(name).trim().toLowerCase();
  return (data || []).find(
    (slot) => slot.id !== excludeId && String(slot.name || '').trim().toLowerCase() === key
  ) || null;
}

// עמידות למיגרציה 46 שטרם הורצה: PostgREST מחזיר PGRST204 (ו-Postgres 42703) על
// עמודה חסרה. במקום שגיאה גנרית מחזירים למנהל הנחיה ברורה מה חסר.
const MISSING_COLUMN_CODES = ['PGRST204', '42703'];
function slotVisibilityMigrationMessage(error) {
  if (!error || !MISSING_COLUMN_CODES.includes(error.code)) return null;
  if (!String(error.message || '').includes('show_in_order_form')) return null;
  return 'שדה "תצוגה בממשק ההזמנות" טרם נוצר במסד הנתונים. יש להריץ את מיגרציה 46 ואז לנסות שוב.';
}

router.get('/meal-slots', asyncHandler(async (req, res) => {
  let q = supabase.from('meal_slots').select('*').order('display_order').order('name');
  if (req.query.active === 'true') q = q.eq('is_active', true);
  if (req.query.active === 'false') q = q.eq('is_active', false);
  const { data, error } = await q;
  if (error) throw error;
  res.json(data || []);
}));

router.post('/meal-slots', asyncHandler(async (req, res) => {
  const cleaned = normalizeMealSlot(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);
  if (await findDuplicateSlotName(cleaned.patch.name)) return fail(res, 400, 'כבר קיימת סעודה בשם הזה.');

  const { data, error } = await supabase
    .from('meal_slots')
    .insert(cleaned.patch)
    .select('*')
    .single();
  if (error) {
    const message = slotVisibilityMigrationMessage(error);
    if (message) return fail(res, 400, message);
    throw error;
  }
  res.json({ ok: true, meal_slot: data });
}));

router.patch('/meal-slots/:id', asyncHandler(async (req, res) => {
  const cleaned = normalizeMealSlot(req.body || {}, { partial: true });
  if (cleaned.error) return fail(res, 400, cleaned.error);
  if (Object.keys(cleaned.patch).length === 0) return fail(res, 400, 'לא נשלחו שדות לעדכון.');
  if (cleaned.patch.name && await findDuplicateSlotName(cleaned.patch.name, req.params.id)) {
    return fail(res, 400, 'כבר קיימת סעודה בשם הזה.');
  }

  const { data, error } = await supabase
    .from('meal_slots')
    .update(cleaned.patch)
    .eq('id', req.params.id)
    .select('*')
    .maybeSingle();
  if (error) {
    const message = slotVisibilityMigrationMessage(error);
    if (message) return fail(res, 400, message);
    throw error;
  }
  if (!data) return fail(res, 404, 'סעודה לא נמצאה.');
  res.json({ ok: true, meal_slot: data });
}));

router.delete('/meal-slots/:id', requireRole('developer'), asyncHandler(async (req, res) => {
  const slotId = req.params.id;
  const cleanup = await Promise.all([
    supabase.from('order_meal_slots').delete().eq('meal_slot_id', slotId),
    supabase.from('order_meals').delete().eq('meal_slot_id', slotId),
  ]);
  const cleanupErr = cleanup.find((r) => r.error)?.error;
  if (cleanupErr) throw cleanupErr;

  const { data, error } = await supabase
    .from('meal_slots')
    .delete()
    .eq('id', slotId)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) return fail(res, 404, 'סעודה לא נמצאה.');
  await auditDelete(req, 'meal_slot', slotId);
  res.json({ ok: true });
}));

router.get('/categories', asyncHandler(async (req, res) => {
  let q = supabase.from('categories').select(CATEGORY_SELECT).order('display_order').order('name');
  if (req.query.active === 'true') q = q.eq('is_active', true);
  if (req.query.active === 'false') q = q.eq('is_active', false);
  if (req.query.search) {
    const s = String(req.query.search).trim();
    if (s) q = q.or(`name.ilike.%${s}%,internal_description.ilike.%${s}%`);
  }

  const { data, error } = await q;
  if (error) throw error;
  res.json(await categoriesWithSlots(data));
}));

router.post('/categories', asyncHandler(async (req, res) => {
  const cleaned = normalizeCategory(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);
  const splits = normalizeSlotSplits(req.body?.slot_splits);
  if (splits.error) return fail(res, 400, splits.error);

  const { data, error } = await supabase
    .from('categories')
    .insert(cleaned.patch)
    .select(CATEGORY_SELECT)
    .single();
  if (error) throw error;

  await replaceCategorySlots(data.id, req.body.meal_slot_ids);
  try {
    await replaceSlotSplits(data.id, splits.rows);
  } catch (e) {
    // מיגרציה 39 טרם הורצה - הקטגוריה נשמרה, רק הדריסות פר-סעודה לא.
    if (e.userMessage) return fail(res, 400, e.userMessage);
    throw e;
  }
  const [category] = await categoriesWithSlots([data]);
  res.json({ ok: true, category });
}));

router.patch('/categories/:id', asyncHandler(async (req, res) => {
  const cleaned = normalizeCategory(req.body || {}, { partial: true });
  if (cleaned.error) return fail(res, 400, cleaned.error);
  const splits = req.body?.slot_splits !== undefined ? normalizeSlotSplits(req.body.slot_splits) : null;
  if (splits?.error) return fail(res, 400, splits.error);

  let category;
  if (Object.keys(cleaned.patch).length > 0) {
    const { data, error } = await supabase
      .from('categories')
      .update(cleaned.patch)
      .eq('id', req.params.id)
      .select(CATEGORY_SELECT)
      .maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'קטגוריה לא נמצאה.');
    category = data;
  } else {
    const { data, error } = await supabase.from('categories').select(CATEGORY_SELECT).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'קטגוריה לא נמצאה.');
    category = data;
  }

  if (req.body.meal_slot_ids !== undefined) await replaceCategorySlots(req.params.id, req.body.meal_slot_ids);
  if (splits) {
    try {
      await replaceSlotSplits(req.params.id, splits.rows);
    } catch (e) {
      // מיגרציה 39 טרם הורצה - שאר שדות הקטגוריה כבר נשמרו.
      if (e.userMessage) return fail(res, 400, e.userMessage);
      throw e;
    }
  }
  const [withSlots] = await categoriesWithSlots([category]);
  res.json({ ok: true, category: withSlots });
}));

router.delete('/categories/:id', requireRole('developer'), asyncHandler(async (req, res) => {
  const categoryId = req.params.id;
  const { data: meals, error: mealsErr } = await supabase
    .from('meals')
    .select('id')
    .eq('category_id', categoryId);
  if (mealsErr) throw mealsErr;

  for (const meal of meals || []) {
    const del = await deleteMeal(meal.id);
    if (del.error) throw del.error;
  }

  const { data, error } = await supabase
    .from('categories')
    .delete()
    .eq('id', categoryId)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) return fail(res, 404, 'קטגוריה לא נמצאה.');
  await auditDelete(req, 'category', categoryId, { deleted_meals: (meals || []).length });
  res.json({ ok: true });
}));

router.get('/meals', asyncHandler(async (req, res) => {
  let q = supabase.from('meals').select(MEAL_SELECT).order('display_order').order('name');
  if (req.query.active === 'true') q = q.eq('is_active', true);
  if (req.query.active === 'false') q = q.eq('is_active', false);
  if (req.query.category_id) q = q.eq('category_id', req.query.category_id);
  if (req.query.search) {
    const s = String(req.query.search).trim();
    if (s) q = q.or(`name.ilike.%${s}%,kitchen_prep_notes.ilike.%${s}%,kitchen_report_notes.ilike.%${s}%`);
  }

  const { data, error } = await q;
  if (error) throw error;
  res.json(await mealsWithSlots(data));
}));

router.post('/meals', asyncHandler(async (req, res) => {
  const cleaned = normalizeMeal(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);

  const { data, error } = await supabase
    .from('meals')
    .insert(cleaned.patch)
    .select(MEAL_SELECT)
    .single();
  if (error) throw error;

  await replaceMealSlots(data.id, req.body.available_slot_ids);
  const [meal] = await mealsWithSlots([data]);
  res.json({ ok: true, meal });
}));

router.patch('/meals/:id', asyncHandler(async (req, res) => {
  const cleaned = normalizeMeal(req.body || {}, { partial: true });
  if (cleaned.error) return fail(res, 400, cleaned.error);

  let meal;
  if (Object.keys(cleaned.patch).length > 0) {
    const { data, error } = await supabase
      .from('meals')
      .update(cleaned.patch)
      .eq('id', req.params.id)
      .select(MEAL_SELECT)
      .maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'מאכל לא נמצא.');
    meal = data;
  } else {
    const { data, error } = await supabase.from('meals').select(MEAL_SELECT).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'מאכל לא נמצא.');
    meal = data;
  }

  if (req.body.available_slot_ids !== undefined) await replaceMealSlots(req.params.id, req.body.available_slot_ids);
  const [withSlots] = await mealsWithSlots([meal]);
  res.json({ ok: true, meal: withSlots });
}));

router.delete('/meals/:id', requireRole('developer'), asyncHandler(async (req, res) => {
  const { data, error } = await deleteMeal(req.params.id);
  if (error) throw error;
  if (!data) return fail(res, 404, 'מאכל לא נמצא.');
  await auditDelete(req, 'meal', req.params.id);
  res.json({ ok: true });
}));

router.get('/meals/:id/recipe', asyncHandler(async (req, res) => {
  const { data: meal, error: mealErr } = await supabase
    .from('meals')
    .select('id, recipe_portions')
    .eq('id', req.params.id)
    .maybeSingle();
  if (mealErr) throw mealErr;
  if (!meal) return fail(res, 404, 'מאכל לא נמצא.');

  const { data, error } = await supabase
    .from('recipe_lines')
    .select('id, meal_id, inventory_item_id, ingredient_name, quantity_per_portion, unit, unit_id, notes, unit_ref:unit_id (id, name), inventory_item:inventory_item_id (id, name, unit, unit_id)')
    .eq('meal_id', req.params.id)
    .order('ingredient_name');
  if (error) throw error;

  // מספר המנות שהמתכון המקורי נכתב עבורו. משחזרים את הכמות למתכון השלם
  // (quantity_per_portion × recipe_portions) כדי שהעורך יציג שוב את הכמות
  // המקורית המדויקת ולא את הכמות למנה בודדת. הכמות למנה נשמרת מעוגלת ל-4
  // ספרות, ולכן המכפלה עלולה לצאת כמעט-שלמה (למשל 9.9999 במקום 10);
  // מעגלים ל-3 ספרות משמעותיות כדי לשחזר את הערך שהוזן במקור.
  const recipePortions = meal.recipe_portions || 1;
  const lines = (data || []).map((line) => ({
    ...line,
    quantity_for_recipe: Number((Number(line.quantity_per_portion) * recipePortions).toFixed(3)),
  }));

  res.json({ recipe_portions: recipePortions, lines });
}));

router.put('/meals/:id/recipe', asyncHandler(async (req, res) => {
  const { data: meal, error: mealErr } = await supabase
    .from('meals')
    .select('id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (mealErr) throw mealErr;
  if (!meal) return fail(res, 404, 'מאכל לא נמצא.');

  const cleaned = await normalizeRecipeLines(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);

  // שומרים את מספר המנות המקורי על המאכל כדי שנוכל לשחזר את המתכון השלם בקריאה.
  const updMeal = await supabase
    .from('meals')
    .update({ recipe_portions: cleaned.portions })
    .eq('id', req.params.id);
  if (updMeal.error) throw updMeal.error;

  const del = await supabase.from('recipe_lines').delete().eq('meal_id', req.params.id);
  if (del.error) throw del.error;

  if (cleaned.rows.length) {
    const { error } = await supabase
      .from('recipe_lines')
      .insert(cleaned.rows.map((row) => ({ ...row, meal_id: req.params.id })));
    if (error) throw error;
  }

  res.json({ ok: true, recipe_portions: cleaned.portions, lines_count: cleaned.rows.length });
}));

// ---------------------------------------------------------------------------
// packing_rules - כללי אריזה למאכל (סעיף 22)
// לכל מאכל: אילו אריזות ומכמה מנות (portions_per_package). האריזות נבחרות מפריטי
// המלאי המסומנים is_packaging. תיק השבת גוזר מזה כמה אריזות צריך (ceil(מנות/perPkg)).
// ---------------------------------------------------------------------------
router.get('/meals/:id/packing', asyncHandler(async (req, res) => {
  const { data: meal, error: mealErr } = await supabase
    .from('meals')
    .select('id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (mealErr) throw mealErr;
  if (!meal) return fail(res, 404, 'מאכל לא נמצא.');

  const { data, error } = await supabase
    .from('packing_rules')
    .select('id, meal_id, packaging_item_id, packaging_label, portions_per_package, notes, packaging_item:packaging_item_id (id, name, unit)')
    .eq('meal_id', req.params.id)
    .order('packaging_label');
  if (error) throw error;

  res.json({ rules: data || [] });
}));

router.put('/meals/:id/packing', asyncHandler(async (req, res) => {
  const { data: meal, error: mealErr } = await supabase
    .from('meals')
    .select('id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (mealErr) throw mealErr;
  if (!meal) return fail(res, 404, 'מאכל לא נמצא.');

  const cleaned = normalizePackingRules(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);

  const del = await supabase.from('packing_rules').delete().eq('meal_id', req.params.id);
  if (del.error) throw del.error;

  if (cleaned.rows.length) {
    const { error } = await supabase
      .from('packing_rules')
      .insert(cleaned.rows.map((row) => ({ ...row, meal_id: req.params.id })));
    if (error) throw error;
  }

  res.json({ ok: true, rules_count: cleaned.rows.length });
}));

// ---------------------------------------------------------------------------
// extras - תוספות בתשלום (סעיף 14)
// ---------------------------------------------------------------------------
router.get('/extras', asyncHandler(async (req, res) => {
  let q = supabase.from('extras').select(EXTRA_SELECT).order('display_order').order('name');
  if (req.query.active === 'true') q = q.eq('is_active', true);
  if (req.query.active === 'false') q = q.eq('is_active', false);
  if (req.query.search) {
    const s = String(req.query.search).trim();
    if (s) q = q.or(`name.ilike.%${s}%,billing_unit.ilike.%${s}%,customer_note.ilike.%${s}%`);
  }

  const { data, error } = await q;
  if (error) throw error;
  res.json(await decorateExtras(data));
}));

router.post('/extras', asyncHandler(async (req, res) => {
  const cleaned = normalizeExtra(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);

  const { data, error } = await supabase
    .from('extras')
    .insert(cleaned.patch)
    .select(EXTRA_SELECT)
    .single();
  if (error) throw error;
  await replaceExtraMeals(data.id, req.body.required_meal_ids);
  const [extra] = await decorateExtras([data]);
  res.json({ ok: true, extra });
}));

router.patch('/extras/:id', asyncHandler(async (req, res) => {
  const cleaned = normalizeExtra(req.body || {}, { partial: true });
  if (cleaned.error) return fail(res, 400, cleaned.error);

  if (Object.keys(cleaned.patch).length === 0) {
    const { data, error } = await supabase.from('extras').select(EXTRA_SELECT).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'תוספת לא נמצאה.');
    if (req.body.required_meal_ids !== undefined) await replaceExtraMeals(req.params.id, req.body.required_meal_ids);
    const [extra] = await decorateExtras([data]);
    return res.json({ ok: true, extra });
  }

  const { data, error } = await supabase
    .from('extras')
    .update(cleaned.patch)
    .eq('id', req.params.id)
    .select(EXTRA_SELECT)
    .maybeSingle();
  if (error) throw error;
  if (!data) return fail(res, 404, 'תוספת לא נמצאה.');
  if (req.body.required_meal_ids !== undefined) await replaceExtraMeals(req.params.id, req.body.required_meal_ids);
  const [extra] = await decorateExtras([data]);
  res.json({ ok: true, extra });
}));

router.delete('/extras/:id', requireRole('developer'), asyncHandler(async (req, res) => {
  // order_extras.extra_id מפנה לכאן ללא cascade - אם התוספת שימשה בהזמנה,
  // מחיקה קשיחה תיכשל על מגבלת המפתח הזר. עדיף להשבית מאשר למחוק היסטוריה.
  const { count, error: usedErr } = await supabase
    .from('order_extras')
    .select('id', { count: 'exact', head: true })
    .eq('extra_id', req.params.id);
  if (usedErr) throw usedErr;
  if (count && count > 0) {
    return fail(res, 409, 'לא ניתן למחוק תוספת שכבר שימשה בהזמנות. ניתן להשבית אותה במקום.');
  }

  const { data, error } = await supabase
    .from('extras')
    .delete()
    .eq('id', req.params.id)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) return fail(res, 404, 'תוספת לא נמצאה.');
  await auditDelete(req, 'extra', req.params.id);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// מרכיבי מלאי לתוספת (סעיף 14.6)
// אותה טבלה של מתכוני המאכלים (recipe_lines) עם extra_id במקום meal_id, ולכן כל
// חישובי הכמויות, המרת היחידות והניכוי האוטומטי חלים גם על תוספות. ההבדל היחיד:
// הכמות היא ליחידת חיוב אחת של התוספת (בקבוק/יחידה) ולא למנה.
// ---------------------------------------------------------------------------
router.get('/extras/:id/recipe', asyncHandler(async (req, res) => {
  const { data: extra, error: extraErr } = await supabase
    .from('extras')
    .select('id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (extraErr) throw extraErr;
  if (!extra) return fail(res, 404, 'תוספת לא נמצאה.');

  const { data, error } = await supabase
    .from('recipe_lines')
    .select('id, extra_id, inventory_item_id, ingredient_name, quantity_per_portion, unit, unit_id, notes, unit_ref:unit_id (id, name), inventory_item:inventory_item_id (id, name, unit, unit_id)')
    .eq('extra_id', req.params.id)
    .order('ingredient_name');
  // מיגרציה 51 טרם הורצה - אין עדיין מרכיבים, והטופס נפתח ריק במקום להיכשל.
  if (error && isMissingExtraLinkColumn(error)) return res.json({ lines: [] });
  if (error) throw error;

  const lines = (data || []).map((line) => ({
    ...line,
    quantity_per_unit: Number(line.quantity_per_portion),
  }));
  res.json({ lines });
}));

router.put('/extras/:id/recipe', asyncHandler(async (req, res) => {
  const { data: extra, error: extraErr } = await supabase
    .from('extras')
    .select('id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (extraErr) throw extraErr;
  if (!extra) return fail(res, 404, 'תוספת לא נמצאה.');

  if (!Array.isArray(req.body?.lines)) return fail(res, 400, 'יש לשלוח רשימת מרכיבי מלאי.');

  // מנרמלים באותה פונקציה של המאכלים, עם "מנה אחת" = יחידת חיוב אחת.
  const cleaned = await normalizeRecipeLines({
    recipe_portions: 1,
    lines: req.body.lines.map((line) => ({
      ...line,
      quantity_for_recipe: line.quantity_per_unit ?? line.quantity_for_recipe ?? line.quantity,
    })),
  });
  if (cleaned.error) return fail(res, 400, cleaned.error);

  const del = await supabase.from('recipe_lines').delete().eq('extra_id', req.params.id);
  if (del.error) {
    // מיגרציה 51 טרם הורצה: אין מרכיבים במסד וגם אין לאן לכתוב. שמירת תוספת בלי
    // מרכיבים עוברת כרגיל; ניסיון לשמור מרכיבים מקבל הסבר במקום שגיאה סתומה.
    if (isMissingExtraLinkColumn(del.error)) {
      if (cleaned.rows.length === 0) return res.json({ ok: true, lines_count: 0 });
      return fail(res, 409, MISSING_EXTRA_LINK_MESSAGE);
    }
    throw del.error;
  }

  if (cleaned.rows.length) {
    const { error } = await supabase
      .from('recipe_lines')
      .insert(cleaned.rows.map((row) => ({ ...row, extra_id: req.params.id })));
    if (error) throw error;
  }

  res.json({ ok: true, lines_count: cleaned.rows.length });
}));

// ---------------------------------------------------------------------------
// price_tracks - מסלולי מחיר / מחיר הבסיס לפי מספר סעודות (סעיף 15)
// ---------------------------------------------------------------------------
router.get('/price-tracks', asyncHandler(async (req, res) => {
  let q = supabase.from('price_tracks').select(PRICE_TRACK_SELECT).order('meals_count', { nullsFirst: true }).order('name');
  if (req.query.active === 'true') q = q.eq('is_active', true);
  if (req.query.active === 'false') q = q.eq('is_active', false);
  if (req.query.search) {
    const s = String(req.query.search).trim();
    if (s) q = q.or(`name.ilike.%${s}%,condition_note.ilike.%${s}%`);
  }

  const { data, error } = await q;
  if (error) throw error;
  res.json(await priceTracksWithSlots(data));
}));

// בודק שאין מסלול פעיל אחר עם אותו צירוף סעודות בדיוק (כדי שהבחירה תהיה חד-משמעית).
async function findDuplicateCombo(slotIds, excludeId = null) {
  const key = slotComboKey(slotIds);
  if (!key) return null; // צירוף ריק - נבדק בנפרד
  const { data: tracks, error } = await supabase.from('price_tracks').select('id').eq('is_active', true);
  if (error) throw error;
  const others = (tracks || []).filter((t) => t.id !== excludeId);
  if (others.length === 0) return null;
  const withSlots = await priceTracksWithSlots(others.map((t) => ({ id: t.id })));
  return withSlots.find((t) => slotComboKey(t.meal_slot_ids) === key) || null;
}

router.post('/price-tracks', asyncHandler(async (req, res) => {
  const cleaned = normalizePriceTrack(req.body || {});
  if (cleaned.error) return fail(res, 400, cleaned.error);

  const slotIds = Array.isArray(req.body.meal_slot_ids) ? req.body.meal_slot_ids.filter(Boolean) : [];
  if (slotIds.length === 0) return fail(res, 400, 'יש לבחור לפחות סעודה אחת לצירוף המסלול.');
  const active = req.body.is_active !== false;
  if (active && (await findDuplicateCombo(slotIds))) {
    return fail(res, 409, 'כבר קיים מסלול פעיל לצירוף הסעודות הזה. אין שני מסלולים לאותו צירוף.');
  }

  const { data, error } = await supabase
    .from('price_tracks')
    .insert(cleaned.patch)
    .select(PRICE_TRACK_SELECT)
    .single();
  if (error) throw error;

  await replacePriceTrackSlots(data.id, slotIds);
  const [price_track] = await priceTracksWithSlots([data]);
  res.json({ ok: true, price_track });
}));

router.patch('/price-tracks/:id', asyncHandler(async (req, res) => {
  const cleaned = normalizePriceTrack(req.body || {}, { partial: true });
  if (cleaned.error) return fail(res, 400, cleaned.error);

  const changingSlots = Array.isArray(req.body.meal_slot_ids);
  if (changingSlots) {
    const slotIds = req.body.meal_slot_ids.filter(Boolean);
    if (slotIds.length === 0) return fail(res, 400, 'יש לבחור לפחות סעודה אחת לצירוף המסלול.');
    // אם המסלול נשאר/הופך לפעיל, ודא שאין מסלול אחר עם אותו צירוף.
    const willBeActive = req.body.is_active !== false;
    if (willBeActive && (await findDuplicateCombo(slotIds, req.params.id))) {
      return fail(res, 409, 'כבר קיים מסלול פעיל לצירוף הסעודות הזה. אין שני מסלולים לאותו צירוף.');
    }
  }

  let track;
  if (Object.keys(cleaned.patch).length > 0) {
    const { data, error } = await supabase
      .from('price_tracks')
      .update(cleaned.patch)
      .eq('id', req.params.id)
      .select(PRICE_TRACK_SELECT)
      .maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'מסלול מחיר לא נמצא.');
    track = data;
  } else {
    const { data, error } = await supabase.from('price_tracks').select(PRICE_TRACK_SELECT).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 404, 'מסלול מחיר לא נמצא.');
    track = data;
  }

  if (changingSlots) await replacePriceTrackSlots(req.params.id, req.body.meal_slot_ids);
  const [price_track] = await priceTracksWithSlots([track]);
  res.json({ ok: true, price_track });
}));

router.delete('/price-tracks/:id', requireRole('developer'), asyncHandler(async (req, res) => {
  const { data, error } = await supabase
    .from('price_tracks')
    .delete()
    .eq('id', req.params.id)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) return fail(res, 404, 'מסלול מחיר לא נמצא.');
  await auditDelete(req, 'price_track', req.params.id);
  res.json({ ok: true });
}));

export default router;
