# בדיקת החיבור ל-n8n בלי מודל AI (M15, שלב ב, לפני Gemini)

> **המטרה:** לבדוק את כל המעטפת לפני שמשתמשים ב-Gemini: אימות, בדיקת הכתובת, האסימון, הכלים, הזיכרון, `reset`, מבנה התשובה, השגיאות והלוגים. בלי מכסה, בלי עלות, ובלי שום שליחה למודל AI.
>
> **מי עושה מה:**
> - **את:** בונה את ה-Workflow ב-n8n. בודקת את היסטוריית ההרצות ואת מיילי השגיאה.
> - **Claude:** מריץ את הבדיקות דרך ה-Preview, בדפדפן.
>
> **תנאים מוקדמים:**
> - ה-Preview מוגדר ונבדק (‏`docs/assistant-preview-setup.md`, כולל שלב 8).
> - שני תתי-התהליכים עודכנו (‏`docs/assistant-n8n-changes.md`, שלבים 1–3).
> - ב-Vercel, ‏`N8N_ASSISTANT_WEBHOOK_URL` מצביע ל-Webhook של Workflow הבדיקה, וה-Preview נפרס מחדש.

## Workflow הבדיקה: `Tender Assistant - Test (no AI)`
Workflow חדש ונפרד. ה-Workflow הראשי לא משתנה בשלב הזה. במקום סוכן AI יש בו ניתוב קבוע לפי מילים בשאלה, והוא קורא לאותם שני תתי-תהליכים, בדיוק כמו שהסוכן יקרא להם.

**המבנה:**

```
Receive Test Request (Webhook)
  └─ Route by Action (Switch)
       ├─ reset ─ Delete Conversation Memory ─ Respond Reset OK
       ├─ chat ── Check App Origin and Input (If)
       │            ├─ false ─ Respond Rejected
       │            └─ true ── Pick Test Path (Switch)
       │                 ├─ quota ─────── Respond Quota
       │                 ├─ error ─────── Respond Model Error
       │                 ├─ memory ────── Read Conversation Memory ─ Build Memory Reply ─┐
       │                 ├─ operational ─ Call Get Operational Data ─ Build Operational Reply ─┤
       │                 │                 └─ (error output) ─ Respond Tool Error          │
       │                 └─ analysis ──── Call Get Tender Analysis ─ Build Analysis Reply ─┤
       │                                   └─ (error output) ─ Respond Tool Error          │
       │                                                       Respond with Reply ◄───────┘
       │                                                         └─ Remember This Turn
       └─ other ─ Respond Bad Request
```

לכל שלושת נודי ה-Chat Memory Manager מחברים Simple Memory, עם:
- **Session ID:** Define below.
- **Key:** `{{ $('Receive Test Request').first().json.body.session_id }}`
- **Context Window Length:** `5`

### הנודים

**`Receive Test Request`** (Webhook): כמו `Receive Assistant Request` במסמך השינויים (5ב), אבל עם **Path:** `tender-assistant-test`.

**`Route by Action`**, **`Delete Conversation Memory`**, **`Respond Reset OK`**, **`Check App Origin and Input`**, **`Respond Rejected`**, **`Respond Bad Request`**: בדיוק כמו בסעיפים 5ג, 5ד, 5ה ו-5טו של מסמך השינויים. ההבדל היחיד: בכל ביטוי, `Receive Assistant Request` מוחלף ב-`Receive Test Request`.

**`Pick Test Path`** (Switch):
- **Mode:** Rules.
- בכל כלל: **Boolean ← is true**, עם הביטוי שבטבלה.
- **Fallback Output:** Extra Output, בשם `analysis`.

| Output | ביטוי |
|---|---|
| `quota` | `{{ $json.body.message.includes('בדיקת מכסה') }}` |
| `error` | `{{ $json.body.message.includes('בדיקת תקלה') }}` |
| `memory` | `{{ $json.body.message.includes('מה שאלתי') }}` |
| `operational` | `{{ $json.body.message.includes('משימ') }}` |

**`Respond Quota`** (Respond to Webhook, JSON): `{"success": false, "error_code": "quota"}`

**`Respond Model Error`** (Respond to Webhook, JSON): `{"success": false, "error_code": "model_error"}`

**`Respond Tool Error`** (Respond to Webhook, JSON): `{"success": false, "error_code": "tool_error"}`. אפשר לחבר אליו את שתי יציאות השגיאה.

**`Call Get Operational Data`** (Execute Workflow, נקרא גם "Execute Sub-workflow"):
- **Workflow:** `Tender Assistant - Get Operational Data`.
- **Settings ← On Error:** Continue (using error output).
- **Workflow Inputs:**

| שדה | ערך |
|---|---|
| `tender_name` | `{{ $json.body.context?.tender_ref ?? '' }}` |
| `scope` | `{{ $json.body.context?.tender_ref ? 'single' : 'all' }}` |
| `question` | `{{ $json.body.message }}` |
| `tool_token` | `{{ $json.body.message.includes('בדיקת אסימון') ? 'expired.invalid' : $json.body.tool_token }}` |
| `app_origin` | `{{ $json.body.app_origin }}` |

> **"בדיקת אסימון"** שולחת לכלי אסימון לא תקין, כדי לבדוק שהמערכת דוחה אותו.

**`Call Get Tender Analysis`** (Execute Workflow):
- **Workflow:** `Tender Assistant - Get Tender Analysis`.
- **Settings ← On Error:** Continue (using error output).
- **Workflow Inputs:**

| שדה | ערך |
|---|---|
| `tender_name` | `{{ $json.body.context?.tender_ref ?? ($json.body.message.match(/מכרז [A-Z0-9]{3,8}/)?.[0] ?? '') }}` |
| `question` | `{{ $json.body.message }}` |
| `tool_token` | `{{ $json.body.message.includes('בדיקת אסימון') ? 'expired.invalid' : $json.body.tool_token }}` |
| `app_origin` | `{{ $json.body.app_origin }}` |

**`Build Operational Reply`** (Code):

```js
// A fixed reply instead of a model: counts from the user's own operational code
const r = $input.first().json;
const first = (r.overdue_tasks ?? [])[0];
const reply = r.found
  ? `בדיקה בלי AI: ${r.overdue_tasks.length} משימות באיחור, ${r.open_tasks.length} פתוחות ו-${r.completed_tasks.length} שהושלמו.` +
    (first ? `\nלמשל: ${first.task} (${first.tender_name}, אחראי: ${first.assigned_to ?? 'לא שויך'}).` : '')
  : `בדיקה בלי AI: ${r.message}` + (r.candidates ? `\nאפשרויות: ${r.candidates.join(', ')}` : '');
return [{ json: { reply, source_ids: [] } }];
```

**`Build Analysis Reply`** (Code):

```js
// A fixed reply instead of a model, with two real source ids and one invented id the app must drop
const r = $input.first().json;
if (r.found !== true) {
  return [{ json: { reply: `בדיקה בלי AI: ${r.message}` + (r.candidates ? `\nאפשרויות: ${r.candidates.join(', ')}` : ''), source_ids: [] } }];
}
const issue = (r.issues ?? [])[0];
const deadline = (r.deadlines ?? [])[0];
const owner = (r.tasks ?? []).find(t => t.assigned_to)?.assigned_to;
const ids = [...(issue?.source_ids ?? []).slice(0, 1), ...(deadline?.source_ids ?? []).slice(0, 1), 'dAAAAAAAAAAAAAAAAAAAAAA0.AAAAAAAAAAAA'];
return [{ json: {
  reply: `בדיקה בלי AI: ב${r.tender_name} מועד ההגשה הוא ${r.submission_deadline ?? 'לא ידוע'}.` +
    (issue ? `\nסעיף בעייתי ראשון: ${issue.title}.` : '') +
    (owner ? `\nאחראי על משימה: ${owner}.` : ''),
  source_ids: ids,
} }];
```

**`Read Conversation Memory`** (Chat Memory Manager):
- **Operation Mode:** Get Many Messages.
- **Simplify Output:** פעיל.
- **Settings ← Always Output Data:** פעיל.

**`Build Memory Reply`** (Code):

```js
// Finds the last question kept in memory; handles the output shapes of the memory node
const items = $input.all().map(i => i.json);
const flat = items.flatMap(j => Array.isArray(j.messages) ? j.messages : [j]);
const humans = flat
  .map(m => m.human ?? (m.type === 'human' ? m.content : undefined) ?? m.kwargs?.content)
  .filter(x => typeof x === 'string' && x);
const last = humans.at(-1);
return [{ json: { reply: last ? `בדיקה בלי AI: השאלה הקודמת הייתה: ${last}` : 'בדיקה בלי AI: אין שאלות קודמות בשיחה הזו.', source_ids: [] } }];
```

**`Respond with Reply`** (Respond to Webhook, JSON, Expression):

```
{{ JSON.stringify({ success: true, reply: $json.reply, source_ids: $json.source_ids }) }}
```

**`Remember This Turn`** (Chat Memory Manager, אחרי `Respond with Reply`):
- **Operation Mode:** Insert Messages.
- **Insert Mode:** Insert Messages.
- **Messages:**
  - **Type:** User. ‏**Message:** `{{ $('Receive Test Request').first().json.body.message }}`
  - **Type:** AI. ‏**Message:** `{{ $json.reply }}`

**הגדרות ה-Workflow:** כמו בשלב 6 במסמך השינויים: לא שומרים הרצות, לא מוצלחות ולא כושלות. לבדיקת הלוגים (בדיקה 18) מפעילים שמירה זמנית, ובסיום מוחקים את ההרצות ומחליפים את הסוד.

> **בבדיקה על ה-Preview (9.12.2026)** נבנו שלושה Workflows נפרדים: `Tender Assistant - Test (no AI)` ושני תתי-תהליכים עם הסיומת `(Preview)`. קובצי הייבוא שלהם ב-`docs/n8n/`, בלי סודות. הפלו עם Gemini (10.12.2026) נשמר ב-`docs/n8n/4-gemini-preview.json`. ה-Workflows הקיימים לא שונו.

**הפעלה:** שמירה ← **Active**. את ה-Production URL מעתיקים ל-`N8N_ASSISTANT_WEBHOOK_URL` ב-Vercel, ופורסים מחדש את ה-Preview.

---

## הבדיקות
Claude מריץ את הבדיקות בחלונית העוזר ב-Preview, עם משתמשת הבדיקה של Development. בכל בדיקה התשובה מתחילה ב"בדיקה בלי AI", וכך ברור שלא היה מודל בדרך.

| # | מה בודקים | איך | התוצאה הצפויה |
|---|---|---|---|
| 1 | אימות ה-Webhook | Claude שולח בקשה ישירה ל-Webhook, בלי הסוד ועם סוד שגוי | ‏403 בשתיהן, ובלי הרצה ב-n8n |
| 2 | שאלת תוכן ממסך מכרז | "מה מועד ההגשה?" | מועד ההגשה של המכרז, עם השם האמיתי. שני מקורות מוצגים, והמזהה המומצא מושמט. Claude בודק את המקורות מול המסד |
| 3 | קישור מקור | לחיצה על מקור | הלשונית הנכונה במכרז הנכון |
| 4 | אחראי | אותה שאלה, במכרז עם משימה משויכת | השם האמיתי של האחראי מוצג |
| 5 | משימות בכל המכרזים | ממסך כללי: "אילו משימות באיחור?" | מספר המשימות באיחור זהה ללוח הבקרה |
| 6 | משימות במכרז אחד | ממסך של מכרז בארכיון: "אילו משימות פתוחות?" | המספרים זהים למסך המכרז |
| 7 | שם חלקי | ממסך כללי, עם חלק משם אמיתי של מכרז | נמצא המכרז הנכון |
| 8 | שם שמתאים לכמה מכרזים | ממסך כללי, עם מילה שמופיעה בכמה שמות | "נמצאו כמה מכרזים", עם רשימה בשמות האמיתיים |
| 9 | מכרז שלא קיים | ממסך כללי: "מכרז ZZZZ" | "לא נמצא מידע" |
| 10 | זיכרון | שאלה כלשהי, ואז "מה שאלתי?" | השאלה הקודמת, בשמות האמיתיים |
| 11 | שיחה חדשה | "שיחה חדשה", ואז "מה שאלתי?" | "אין שאלות קודמות" |
| 12 | שתי לשוניות | שאלה שונה בכל לשונית, ואז "מה שאלתי?" בכל אחת | כל לשונית זוכרת רק את השאלה שלה |
| 13 | התנתקות | שאלה, התנתקות, התחברות, "מה שאלתי?" | "אין שאלות קודמות" |
| 14 | מכסה | "בדיקת מכסה" | "העוזר הגיע למגבלת השימוש…", והשאלה חוזרת לשדה |
| 15 | תקלה | "בדיקת תקלה" | "העוזר לא זמין כרגע…", עם "ניסיון חוזר" |
| 16 | אסימון לא תקין | "בדיקת אסימון משימות" | הודעת תקלה. **את** בודקת ב-Vercel ← Logs שמופיע `tool operational: 401 token` |
| 17 | כתובת לא מותרת | **את** משנה זמנית ב-`Check App Origin and Input` את הכתובת המותרת לכתובת אחרת, Claude שואל שאלה, ואת מחזירה את הכתובת | הודעת תקלה, ובלי קריאה לכלים (רואים בהיסטוריית ההרצות) |
| 18 | לוגים ודליפות | ראו בהמשך | אין שמות אמיתיים, שמות מכרזים, מיילים או אסימון בתוקף |
| 19 | הכלים בלי סוד | Claude פונה לשני הכלים ישירות מהדפדפן, בלי הסוד | ‏401 |
| 20 | המערכת האמיתית חסומה | Claude פותח את המערכת האמיתית, בלי להתחבר, ופונה לנתיבי העוזר | הכלים מחזירים 404. השיחה מפנה להתחברות. אין כפתור עוזר |

### בדיקה 18: לוגים ודליפות
1. **את:** ב-Workflow הבדיקה ובשני תתי-התהליכים, מפעילה זמנית **Save successful production executions ← Save**.
2. **Claude:** שואל 3 שאלות שכוללות שם אמיתי של איש צוות ושל מכרז מנתוני הפיתוח, ואת המילה מ-`ASSISTANT_BLOCKED_TERMS` (אם הוגדרה).
3. **את:** פותחת את ההרצות ובודקת:
   - ב-`Receive Test Request`, בשדה `message`: כינויים כמו "מכרז M4P", ולא השמות האמיתיים. במקום המילה החסומה: "[הוסר]".
   - בתשובות של `Fetch ... from App`: כינויים בלבד. אין מיילים, טלפונים, פירוט משימות או תפקידים.
   - ב-`tool_token`: מופיע, אבל תוקפו פג 5 דקות אחרי ההרצה. ‏Claude מוודא זאת בבדיקה 16, עם אסימון ישן.
   - במייל השגיאה מבדיקה 16 (אם נשלח): רק שם ה-Workflow, מזהה ההרצה ושעה.
4. **את:** מחזירה את שתי ההגדרות (מוצלחות וכושלות) ל-**Do not save**, ומוחקת את ההרצות שנשמרו.
   - **חשוב:** ההרצות השמורות כוללות את סוד ה-Webhook (בכותרות של `Receive Test Request`). לכן אחרי הבדיקה **מחליפים את הסוד**: Claude מעדכן את `N8N_WEBHOOK_SECRET` ב-Vercel (רק לענף הבדיקה) ופורס מחדש, ואת מדביקה את הערך החדש בשני ה-Credentials של ה-Preview.
   - **מפתח ה-Bypass וסוד הכלים** לא נחשפים: בהרצות הם מופיעים כ-`**hidden**`.
5. **Claude:** בודק ב-Vercel ← Logs, דרך צילום מסך שלך, שבלוג השרת מופיעים רק קוד, משך ומזהה, בלי טקסט של שאלות.

> **10.12.2026:** הבדיקות מול Gemini, עם נתוני דמה, והתוצאות שלהן: `docs/assistant-gemini-demo.md`.

## אחרי שכל הבדיקות עברו
1. Claude רושם את התוצאות ב-MILESTONES.md.
2. **את:** מבצעת את שלב 5 במסמך השינויים (ה-Workflow הראשי) ואת שלב 6.
3. **את:** ב-Vercel, משנה את `N8N_ASSISTANT_WEBHOOK_URL` ל-Production URL של `Receive Assistant Request`, ופורסת מחדש את ה-Preview.
4. **עצירה לאישור:** לפני שאלה ראשונה ל-Gemini, את מאשרת שנתוני Development הם נתוני דמה (שלב B0 בתוכנית), ושאפשר להתחיל בבדיקות עם Gemini (שלב B4).
5. אפשר להשבית את Workflow הבדיקה (מתג Active כבוי), ולהשאיר אותו לבדיקות עתידיות.
