# מתנדבים ושיבוצים

> הועבר מקובץ זיכרון ל-docs ב-02.09.2026. הזיכרון נשאר כמצביע קצר.

מודול מתנדבים ושיבוצים ל[[matbach-hachesed-overview]] (סעיף 24 + לשונית 9.8).

**✅ אופיין מחדש ופושט בשני שלבים (2026-07-16)**: המבנה היה מורכב מדי - snapshot פר-שבת `shabbat_volunteer_tasks` + 3 תפקידים + קוד מת + כפילות "תחום"/"קטגוריה". פושט מקצה-לקצה. **שתי מיגרציות הורצו ב-DB ואומתו end-to-end מול ה-DB האמיתי (מיגרציה 31: 22 assertions; מיגרציה 32: 12 סכימה + 8 זרימה).** באג שנתפס ותוקן במיגרציה 31: `overrideTaskLead` השתמש ב-`upsert onConflict` שלא עובד מול אינדקס חלקי - הוחלף ל-delete-then-insert.

**מיגרציה 32 - איחוד תחום/קטגוריה**: היו גם `area` (enum קבוע cooking/packing/...) וגם `volunteer_task_categories` (טבלה ששכפלה אותם) - כפילות. אוחדו: **הקטגוריות נמחקו לגמרי**, וה-enum הפך לטבלה **`volunteer_areas`** (id, name, **is_cooking**, display_order, is_active) הניתנת לניהול מהממשק. שלוש עמודות עברו enum→FK: `volunteers.area_id`, `volunteer_tasks.area_id`, `volunteer_area_links.area_id`. **דגל `is_cooking`** על תחום מחליף את ההסתמכות על המחרוזת `'cooking'` - מפעיל קישור מאכלים ושיבוץ בישול. (ה-enum `volunteer_area` נשאר קיים אך ללא שימוש.)

**המבנה החדש (מפושט)** - תבנית גלובלית אחת, בלי snapshot:
- **תחומים** `volunteer_areas` - טבלה ניתנת-לניהול (CRUD מהממשק), `is_cooking` מפעיל בישול. **מחליפה את הקטגוריות שנמחקו**.
- **משימות** `volunteer_tasks` → `area_id` (FK), `linked_meal_id`, `execution_day`/`shift`/`timing_note`.
- **צוות משימה** `volunteer_task_links` - **רק 2 תפקידים**: `primary` (קבוע) + `backup` (מחליפים מסודרים לפי `priority`). **`candidate` בוטל**.
- **מאכל←מתנדב** `volunteer_meal_links` + **תחום←מתנדב** `volunteer_area_links` (עכשיו `area_id`).
- **דריסה פר-שבת** `volunteer_assignments` - `shabbat_id, task_id, volunteer_id, is_override, notes`. שורה אחת ל-(שבת,משימה) עם `is_override=true` = החלפת הקבוע לשבת בודדת.

**לוגיקת השיבוץ - חישוב חי** (`buildVolunteerReport` ב-`services/shabbatFile.js`): שולף משימות + primary/backup + מאכלים שהוזמנו + דריסות + תחומים. האחראי בפועל לפי עדיפות: **דריסה (`is_override`) > קבוע (`primary`) > (תחום `is_cooking`) מתנדב מקושר למאכל**. משימת בישול שהמאכל שלה לא הוזמן - מסוננת. מחזיר `area_id/area_name/area_is_cooking`, `lead` (source: override/primary/meal), `backups`, `is_override`. הקיבוץ בפרונט לפי `area_id`.

**פירוט בישול פר-מאכל (נוסף 2026-07-22)**: הדוח מחזיר גם `cooking_meals` + `cooking_unassigned_count` - נגזר ישירות מ**כל המאכלים שהוזמנו בשבת** (תפעוליים, `computePortionsByMeal`) מוצלב עם `volunteer_meal_links`. לכל מאכל: `meal_name`, `portions`, `cooks[]` (כל המתנדבים המשובצים, לא רק הראשון), `is_unassigned`. פותר את הפער שבו כדי לראות מי מבשל כל מאכל היה צריך משימה נפרדת פר-מאכל. מוצג בלשונית המתנדבים ככרטיס "בישול - פירוט מאכלים" בראש הלשונית + בתיק ההדפסה כטבלה "פירוט בישול - מי מכין כל מאכל". תוספת בלבד - המשימות (`tasks`) נשארות. אין שינוי DB (נגזר מטבלאות קיימות).

**שרת**:
- `services/volunteerScheduling.js` - קוצץ ל-3 פונקציות: `orderedMealIds`, `overrideTaskLead(shabbatId,taskId,volId)` (upsert על `shabbat_id,task_id`), `clearOverride`. **נמחקו** `reconcileShabbatVolunteerTasks/setWeeklyLead/addWeeklySupport` + כל הקריאות אליהן ב-`admin.js`/`orders.js` (היו לסנכרון snapshot, מיותר עכשיו).
- `routes/shabbatFile.js`: `POST /:id/volunteers/assign` = דריסה (task_id+volunteer_id), `POST /:id/volunteers/tasks/:taskId/reset` = הסרת דריסה, `auto-assign` = פשוט מחזיר את הדוח. ה-DELETE assign בוטל.
- `routes/volunteers.js`: CRUD מלא ל-`/areas` (GET/POST/PATCH/DELETE - מחיקה חסומה אם התחום בשימוש). כל הלוגיקה עברה ל-`area_id`/`area_ids` (במקום enum). endpoints הישנים של `/categories` הוסרו. `staffingPayload/syncTaskStaffing/withStaffing` - רק primary+backups.
- **RPC** `replace_volunteer_task_staffing(p_task_id, p_primary_id, p_backup_ids)` - הורד `p_candidate_ids`.
- `seedDemo.js`: ממפה שמות תחום (עברית) ל-`area_id` מהטבלה.

**פרונט**:
- `AdminVolunteers.jsx`: 3 לשוניות - מתנדבים / משימות קבועות / **תחומי התנדבות** (במקום קטגוריות). לשונית התחומים = CRUD מלא + דגל "תחום בישול 🍲". הטפסים משתמשים ב-`area_id`/`area_ids`; בורר המאכלים מופיע רק אם נבחר תחום `is_cooking`.
- `ShabbatFile.jsx` `VolunteersTab`: קיבוץ לפי `area_id`, כותרת = `area_name`. אחראי בפועל + "החלפה לשבת זו" (דריסה) + "החזרת האחראי הקבוע". `overrideSuggestions` לפי `area_ids` של המתנדב. workfile משתמש ב-`t.lead`/`t.area_name`.
- `api.js`: `volunteerAreas/createVolunteerArea/updateVolunteerArea/deleteVolunteerArea` (במקום ה-category endpoints).

**לשונית מתנדבים בתיק שבת - פורמט טבלאי (נוסף 2026-07-22)**: `VolunteersTab` ב-`ShabbatFile.jsx` הומרה משתי סקציות כרטיסים ל**שתי טבלאות `DataTable`** (עקבי עם שאר המערכת): (1) טבלת "בישול - פירוט מאכלים" (מאכל/מנות/מבשלים/משובץ), (2) טבלת "משימות מתנדבים" (תחום/משימה/עיתוי/אחראי בפועל/מחליפים/משובץ). לכל טבלה **עמודת boolean "משובץ"** לסינון לפי יש/אין מתנדב. הקיבוץ לפי תחום הוחלף בעמודת enum "תחום". דריסה/החלפה עוברת דרך `actions`+`renderExpanded` של DataTable. רכיבי עזר חדשים בקובץ: `timingLabel`, `AssignedBadge`, `VolunteerChip`, `MealCookPicker`, `TaskOverridePicker`. הבישול כבר לא מוסתר כשאין משימות.

**שיבוץ מבשל מחליף פר-שבת למאכל (נוסף 2026-07-22)**: בטבלת הבישול אפשר לשבץ **מחליף לשבת בודדת** מתוך **כל רשימת המתנדבים הפעילים** (לא רק המקושרים למאכל). נשמר ב-`volunteer_assignments` באמצעות **עמודת `meal_id` חדשה** (task_id ריק, is_override=true) - **מיגרציה 42** (`00000000000042_volunteer_meal_override.sql`, אינדקס חלקי ייחודי `(shabbat_id, meal_id)`). **טרם הורצה ב-DB** - חובה להריץ, כי `buildVolunteerReport` כבר שולף `meal_id` והלשונית תישבר בלעדיה. שרת: `overrideMealCook`/`clearMealOverride` ב-`volunteerScheduling.js`, נתיבים `POST /:id/volunteers/meals/:mealId/assign|reset`. `buildVolunteerReport` מפצל דריסות ל-`overrideByTask`/`overrideByMeal`; מחליף מחליף את `cooks` ומחזיר `permanent_cooks`/`override_cook`/`is_override` פר מאכל. api.js: `shabbatVolunteerMealAssign`/`shabbatVolunteerMealReset`. build עבר, לא נבדק end-to-end בדפדפן.

**הוספת מתנדב חדש מתוך בורר המחליף (נוסף 2026-07-22)**: ב-`MealCookPicker` יש מצב "מתנדב חדש" (כפתור "+ מתנדב חדש") עם טופס אינליין - שם מלא (חובה), טלפון, תחום (select, ברירת מחדל תחום בישול ראשון, **חובה כי `volunteers.area_id` NOT NULL**), יש-רכב. `createAndAssignMeal` קורא ל-`api.createVolunteer` ואז מיד `shabbatVolunteerMealAssign` עם ה-id החדש. `VolunteersTab` טוען כעת גם `api.volunteerAreas()` (state `areas`). המתנדב מתווסף לרשימה הכללית ומשובץ כמחליף לשבת זו בלבד (בלי שיוך קבוע). ללא שינוי DB/שרת נוסף.
נוסף גם **קישור ללקוח קיים** בטופס (כמו בטופס המתנדב המלא ב-AdminVolunteers): חיפוש+select לקוחות, בחירה משלימה שם/טלפון (readOnly) ושולחת `customer_id`; אז שם אינו חובה. `VolunteersTab` טוען גם `api.adminCustomers()` (state `customers`). הכרת edge: השרת מחזיר 409 "לקוח זה כבר מקושר למתנדב".

**גם בבורר המשימות (נוסף 2026-07-22)**: `TaskOverridePicker` הורחב מהצעות-תחום-בלבד לשלושה מסלולים - (1) הצעות מהירות (מחליפים+מתנדבי התחום, כפתורים), (2) **select מכל רשימת המתנדבים הכללית** + כפתור "שיבוץ", (3) **"+ מתנדב חדש"**. הטופס חולץ לרכיב **משותף `NewVolunteerForm`** (שם/טלפון/תחום/רכב/קישור-ללקוח) בו משתמשים גם `MealCookPicker` וגם `TaskOverridePicker` - `defaultAreaId` = תחום בישול ראשון (בישול) או `task.area_id` (משימה). מטפל חדש `createAndAssignTask` (createVolunteer→shabbatVolunteerAssign כדריסה). ללא שינוי DB/שרת.

**כמה מאכלים למשימת בישול אחת (נוסף 2026-07-24)**: `volunteer_tasks.linked_meal_id` הבודד הוחלף בטבלת קישור **`volunteer_task_meal_links (task_id, meal_id)`** בסמנטיקת "או" (זהה ל-`volunteer_meal_links` ול-`extra_meal_requirements`): אין שורות = המשימה מוצגת בכל שבת; יש שורות = המשימה מוצגת רק אם הוזמן לפחות אחד מהמאכלים. **מיגרציה 44** (`00000000000044_volunteer_task_meal_links.sql`) כוללת backfill מ-`linked_meal_id`; **טרם הורצה ב-DB** - חובה להריץ, כי `buildVolunteerReport` כבר שולף את הטבלה ולשונית המתנדבים תישבר בלעדיה. `linked_meal_id` נשמר לתאימות ומסונכרן עם המאכל הראשון (כמו אצל המתנדבים). שרת: `TASK_SELECT` + `syncTaskMeals` + `meal_ids` ב-POST/PATCH ב-`routes/volunteers.js`; `taskMeals()` + סינון `some(ordered)` + נפילת lead על פני כל המאכלים ב-`shabbatFile.js`, שמחזיר גם `linked_meal_ids` ו-`linked_meal_name` כשמות המאכלים שהוזמנו (מופרדים בפסיק). פרונט: `TaskForm` עם רשימת צ'קבוקסים + חיפוש (במקום select בודד), עמודת "מאכלים" בטבלת המשימות.

**מבשל מחליף קבוע למאכל (נוסף 2026-07-24)**: ל-`volunteer_meal_links` נוספה עמודת **`role`** (`primary`/`backup`, ברירת מחדל primary) - **מיגרציה 45** (`00000000000045_volunteer_meal_link_role.sql`), **טרם הורצה ב-DB**. `primary` = המבשל המשובץ בפועל (וגם נפילת ה-lead למשימת בישול); `backup` = מחליף קבוע שאינו משובץ אוטומטית ומוצג כ**הצעה מהירה** בבורר המחליף + שורת גיבוי. שיבוצו בפועל נשאר דריסה פר-שבת (מיגרציה 42). נבחר במפורש **לא** ליפול אוטומטית למחליף. עריכה: **בטופס המתנדב** - ליד כל מאכל שסומן יש רדיו קבוע/מחליף. API: `backup_meal_ids` (תת-קבוצה של `meal_ids`) ב-POST/PATCH; `withLinks` מחזיר `backup_meal_ids` ו-`linked_meals[].role`; `linked_meal_id` הבודד מסונכרן עם המאכל ה**קבוע** הראשון. `buildVolunteerReport` מחזיר `backup_cooks[]` פר מאכל.

**מה לעשות הלאה**: הקוד + ה-DB מוכנים ואומתו (מיגרציות 31+32 הורצו). **מיגרציות 42, 44 ו-45 טרם הורצו** (ראה לעיל). נותר: אימות ידני ב-UI (תחומים → משימות → תיק שבת → דריסה), ולפני push לפרודקשן לעדכן `LAST_UPDATED` ([[update-last-updated-before-push]]) ולדחוף רק באישור מפורש ([[git-push-only-on-explicit-request]]). ראה גם [[matbach-hachesed-todo]].
