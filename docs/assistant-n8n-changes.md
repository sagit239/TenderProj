# שינויים ב-n8n לעוזר ה-AI (M15, שלב ב)

> **מי עושה:** את, ב-n8n. Claude לא משנה דבר ב-n8n.
> **מה לא משתנה:** אוטומציות 1 ו-2 (היסטוריית סטטוסים וייצוא ל-Drive), ה-Credential הקיים שלהן ו-Workflow השגיאות הקיים.
> **סדר העבודה:**
> 1. גיבוי.
> 2. Credentials חדשים.
> 3. שני תתי-התהליכים.
> 4. בדיקה בלי AI, לפי `docs/assistant-n8n-test.md`.
> 5. ה-Workflow הראשי.
> 6. הגדרות שמירה ושגיאות.
>
> **שימי לב:** אחרי שלב 3, ה-Workflow הראשי במצבו הנוכחי (עם צ'אט n8n) כבר לא יעבוד, כי תתי-התהליכים יצפו לאסימון. זה צפוי, ויחזור לעבוד אחרי שלב 5.

בכל מקום שכתוב `https://PREVIEW-URL`, שימי את כתובת ה-Preview הקבועה (‏`docs/assistant-preview-setup.md`, שלב 2), בלי `/` בסוף.

---

## שלב 0: גיבוי
בכל אחד משלושת ה-Workflows: פתיחה ← **⋯** (למעלה מימין) ← **Download**. שמרי את שלושת הקבצים בתיקייה מחוץ לפרויקט.

---

## שלב 1: שני Credentials חדשים
**Credentials** ← **Add Credential**:

### 1א. `Tender Assistant Webhook (Preview)`
- **סוג:** Header Auth.
- **Name:** `X-Webhook-Secret`
- **Value:** סוד n8n לבדיקות (ערך 1 במדריך ה-Preview, שלב 3).
- **שימוש:** האימות של ה-Webhook של העוזר, ושל Workflow הבדיקה.

### 1ב. `Tender App Tools (Preview)`
- **סוג:** Custom Auth.
- **JSON** (מחליפים את שני הערכים, ומשאירים את המירכאות):

```json
{
  "headers": {
    "X-Webhook-Secret": "<סוד n8n לבדיקות, ערך 1>",
    "x-vercel-protection-bypass": "<סוד Protection Bypass for Automation מ-Vercel>"
  }
}
```

- **שימוש:** הקריאות מתתי-התהליכים לכלים של המערכת.

> הסודות נשמרים רק ב-Credentials, ולכן לא מופיעים ב-JSON של ה-Workflows.
>
> **היסטוריית ההרצות:** בקריאות מתתי-התהליכים לכלים, n8n מסתיר את ערכי ה-Credential (מופיע `**hidden**`, גם בהרצה שנכשלה). אבל נוד ה-Webhook שומר את **כל** הכותרות של הבקשה שנכנסת, כולל `X-Webhook-Secret`. לכן אסור לשמור הרצות של ה-Workflow הראשי, גם לא הרצות שנכשלו (שלב 6). זה נמצא בבדיקה על ה-Preview ב-9.12.2026.

---

## שלב 2: תת-התהליך `Tender Assistant - Get Operational Data`

**המבנה אחרי השינוי:**
`Receive Operational Query` ← `Fetch Operational Data from App` (חדש) ← `Filter Operational Data` (קוד מעודכן)

### 2א. `Receive Operational Query` (קיים)
ב-**Workflow Inputs**, אחרי `tender_name`, ‏`scope` ו-`question`, מוסיפים שני שדות:
- `tool_token`
- `app_origin`

### 2ב. `Fetch Operational Data from App` (חדש, HTTP Request)
מכניסים אותו בין הטריגר לנוד הקוד.

| הגדרה | ערך |
|---|---|
| Method | `POST` |
| URL | `{{ $json.app_origin }}/api/assistant/tools/operational` |
| Authentication | Generic Credential Type ← Custom Auth ← `Tender App Tools (Preview)` |
| Send Headers | פעיל. Name: `Authorization`, Value: `{{ 'Bearer ' + $json.tool_token }}` |
| Send Body | פעיל. Body Content Type: JSON. Specify Body: Using JSON |
| JSON | `{{ JSON.stringify({ tender_name: $json.tender_name ?? '', scope: $json.scope ?? '' }) }}` |
| Options ← Timeout | `20000` |
| Settings ← Retry On Fail | כבוי |

> בשדות URL, ‏Value ו-JSON, עברי למצב **Expression** לפני ההדבקה.

### 2ג. `Filter Operational Data` (קיים): הקוד המלא החדש
מחליפים את כל הקוד. **מה השתנה לעומת הקוד שלך:**
- `data` מגיע מהמערכת, ולא מרשימה קבועה.
- שורה אחת ב-`classify`: ‏`is_overdue` נלקח מהמערכת (ADR-40).
- הענף של `scope` לא תקין מחזיר גם `open_tasks` ו-`completed_tasks`.
- `source` הוא "מערכת Tender Manager".
- שם המכרז לחיפוש נלקח מ-`resolved_tender_name`, ונוספה הודעה כשיש כמה מכרזים מתאימים.

כל השאר, כולל `normalize`, ‏`run` וחישוב "פתוחה" ו"הושלמה", זהה.

```js
const normalize = v => String(v ?? '').replace(/[‎‏‪-‮⁦-⁩]/g,'').trim().replace(/^מכרז\s+/, '').trim();
// The data now comes from the app (Fetch Operational Data from App), not from a fixed list
const res = $input.first().json;
const data = Array.isArray(res.tenders) ? res.tenders : [];
function classify(t,today) {
 const done=t.status==='הושלמה';
 const valid=typeof t.due_date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(t.due_date) && !isNaN(Date.parse(t.due_date)) && new Date(t.due_date).toISOString().slice(0,10)===t.due_date;
 // Overdue is computed by the app, by the exact due time in Israel time (ADR-40)
 return {...t,is_done:done,is_overdue:!done && t.is_overdue===true};
}
function run(q,today) {
 const scope=String(q.scope??'').trim().toLowerCase();
 const name=normalize(q.tender_name);
 const base={source:'מערכת Tender Manager',as_of:today,scope};
 if (!['single','all'].includes(scope) || (scope==='single'&&!name)) return {...base,found:false,message:'יש לציין היקף ושם מכרז תקינים',tenders:[],overdue_tasks:[],open_tasks:[],completed_tasks:[]};
 const tenders=data.filter(t=>scope==='all'||normalize(t.tender_name)===name).map(t=>({...t,tasks:t.tasks.map(x=>classify(x,today))}));
 const tasks=tenders.flatMap(t=>t.tasks.map(x=>({...x,tender_name:t.tender_name})));
 return {...base,found:tenders.length>0,message:tenders.length?'':'לא נמצא מידע עבור המכרז המבוקש',tenders,overdue_tasks:tasks.filter(t=>t.is_overdue),open_tasks:tasks.filter(t=>!t.is_done),completed_tasks:tasks.filter(t=>t.is_done)};
}
const today=$now.setZone('Asia/Jerusalem').toFormat('yyyy-MM-dd');
// The query comes from the trigger; the app resolves a partial name to the tender's alias
const q0=$('Receive Operational Query').first().json;
const q={...q0,tender_name:res.resolved_tender_name ?? q0.tender_name};
const out=run(q,today);
if (Array.isArray(res.candidates) && res.candidates.length) {
 out.message='נמצאו כמה מכרזים מתאימים. יש לבקש מהמשתמש לבחור מכרז אחד.';
 out.candidates=res.candidates;
}
return [{json:out}];
```

### 2ד. הגדרות ה-Workflow
ראו שלב 5.

---

## שלב 3: תת-התהליך `Tender Assistant - Get Tender Analysis`

**המבנה אחרי השינוי:**
`Receive Tender Query` ← `Fetch Tender Analysis from App` (חדש) ← `Find Tender and Return Analysis` (קוד מעודכן)

### 3א. `Receive Tender Query` (קיים)
ב-**Workflow Inputs** מוסיפים `tool_token` ו-`app_origin`.

### 3ב. `Fetch Tender Analysis from App` (חדש, HTTP Request)
אותן הגדרות כמו ב-2ב, חוץ משני שדות:

| הגדרה | ערך |
|---|---|
| URL | `{{ $json.app_origin }}/api/assistant/tools/tender-analysis` |
| JSON | `{{ JSON.stringify({ tender_name: $json.tender_name ?? '' }) }}` |

### 3ג. `Find Tender and Return Analysis` (קיים): הקוד המלא החדש
המערכת מחזירה את הניתוח המסונן: כינויים במקום שמות, ורשימות של `requirements`, ‏`deadlines`, ‏`issues` ו-`tasks`, ולכל פריט `source_ids`. הקוד מעביר אותו כמו שהוא, ומוסיף את `source`.

```js
// The analysis comes from the app: aliases instead of names, and source_ids on every item
return $input.all().map(item => {
  const r = item.json;
  const source = 'מערכת Tender Manager';
  if (r.found !== true) {
    return {json: {found: false, message: r.message || 'לא נמצא מידע עבור המכרז המבוקש', ...(Array.isArray(r.candidates) ? {candidates: r.candidates} : {}), source}};
  }
  return {json: {...r, source}};
});
```

---

## שלב 4: בדיקה בלי AI
לפני שממשיכים, בונים ומריצים את Workflow הבדיקה, לפי `docs/assistant-n8n-test.md`. הוא משתמש בתתי-התהליכים המעודכנים, ולא צורך מכסה של Gemini.

---

## שלב 5: ה-Workflow הראשי `Tender Manager AI Assistant`

**המבנה אחרי השינוי:**

```
Receive Assistant Request (Webhook)
  └─ Route by Action (Switch)
       ├─ reset ─ Delete Conversation Memory ─ Respond Reset OK
       │            └─ (sub-node) Simple Memory (Reset)
       ├─ chat ── Check App Origin and Input (If)
       │            ├─ true ── AI Agent ── Respond with Reply
       │            │           └─ (error output) ─ Map Error Code ─ Respond with Error
       │            └─ false ─ Respond Rejected
       └─ other ─ Respond Bad Request
AI Agent sub-nodes: Google Gemini Chat Model, Simple Memory, Structured Output Parser,
                    Call 'Tender Assistant - Get Tender Analysis', Call 'Tender Assistant - Get Operational Data'
```

### 5א. מחיקה: `When chat message received`
מוחקים את טריגר הצ'אט. מעכשיו העוזר נבדק דרך המערכת בלבד, ולא דרך חלון הצ'אט של n8n.

### 5ב. `Receive Assistant Request` (חדש, Webhook)
| הגדרה | ערך |
|---|---|
| HTTP Method | `POST` |
| Path | `tender-assistant` |
| Authentication | Header Auth ← `Tender Assistant Webhook (Preview)` |
| Respond | Using 'Respond to Webhook' Node |

את ה-**Production URL** מעתיקים ל-`N8N_ASSISTANT_WEBHOOK_URL` ב-Vercel, אחרי הבדיקה בלי AI.

### 5ג. `Route by Action` (חדש, Switch)
- **Mode:** Rules.
- **Rule 1:** ‏`{{ $json.body.action }}` ‏(String) **is equal to** `reset`. ‏Rename Output: `reset`.
- **Rule 2:** ‏`{{ $json.body.action }}` ‏(String) **is equal to** `chat`. ‏Rename Output: `chat`.
- **Options ← Fallback Output:** Extra Output. השם: `other`.

### 5ד. מסלול `reset`
**`Delete Conversation Memory`** (חדש, Chat Memory Manager):
- **Operation Mode:** Delete Messages.
- **Delete Mode:** All Messages.
- **Settings ← Always Output Data:** פעיל, כדי שתמיד תצא תשובה.

**`Simple Memory (Reset)`** (חדש, Simple Memory, מחובר כ-Memory ל-`Delete Conversation Memory`):
- **Session ID:** Define below.
- **Key:** `{{ $('Receive Assistant Request').first().json.body.session_id }}`
- **Context Window Length:** `5`

> שני נודי ה-Simple Memory באותו Workflow ועם אותו Key ניגשים לאותו זיכרון. לכן המחיקה כאן מוחקת את מה שהסוכן זוכר.

**`Respond Reset OK`** (חדש, Respond to Webhook):
- **Respond With:** JSON.
- **Response Body:** `{"success": true}`

### 5ה. מסלול `chat`: `Check App Origin and Input` (חדש, If)
תנאי אחד:
- **Value:** (Expression)

```
{{ ['https://PREVIEW-URL'].includes($json.body.app_origin) && /^[0-9a-f]{40}$/.test($json.body.session_id ?? '') && typeof $json.body.tool_token === 'string' && $json.body.tool_token.length > 0 && typeof $json.body.message === 'string' && $json.body.message.length > 0 }}
```

- **סוג ההשוואה:** Boolean ← **is true**.

**ענף false ← `Respond Rejected`** (חדש, Respond to Webhook):
- **Respond With:** JSON.
- **Response Body:** `{"success": false, "error_code": "tool_error"}`

> **הרשימה המותרת:** בשלב הזה רק כתובת ה-Preview. בשלב ג יתווסף לה הכתובת של המערכת האמיתית, רק באישור שלך.

### 5ו. `AI Agent` (קיים)
| הגדרה | ערך |
|---|---|
| Source for Prompt (User Message) | Define below |
| Prompt (User Message) | `{{ $('Receive Assistant Request').first().json.body.message }}` |
| Require Specific Output Format | פעיל (מחברים את `Structured Output Parser`) |
| Options ← System Message | הטקסט בסעיף 5ז |
| Options ← Max Iterations | `5` |
| Options ← Return Intermediate Steps | כבוי |
| Settings ← Retry On Fail | כבוי |
| Settings ← On Error | Continue (using error output) |

> **Max Iterations 5:** מגביל את מספר הקריאות למודל בשאלה אחת, וכך שומר על המכסה.
> **Return Intermediate Steps כבוי:** כך תשובות הכלים לא יוצאות מה-Workflow.

### 5ז. System Message (מחליפים את כל הטקסט)
הדביקי כ-**Expression**. השורות עם `{{ }}` נשארות כמו שהן.

```
אתה עוזר AI לאחראית המכרזים במערכת Tender Manager.

תפקידך לענות על שאלות על תוכן המכרזים ועל מצב העבודה: דרישות, תנאי סף, מועדים, סעיפים בעייתיים, משימות, אחראים וסטטוסים.

כללי עבודה:
- ענה בעברית, בצורה ברורה, מקצועית ותמציתית.
- כתוב טקסט רגיל, בלי Markdown: בלי כוכביות, בלי כותרות ובלי טבלאות. רשימה נכתבת כשורות רגילות.
- בכל שאלה על נתוני מכרזים שלוף מידע עדכני מהכלים, ולא להסתמך רק על זיכרון השיחה.
- התבסס אך ורק על הנתונים שהתקבלו מהכלים. אין להמציא נתונים או להשלים מידע חסר.
- כשהמידע לא נמצא בנתונים, כתוב במפורש שהוא לא נמצא בניתוח.
- אם לא ברור לאיזה מכרז המשתמש מתכוון, או שהכלי החזיר candidates, בקש הבהרה והצג את האפשרויות.

קריאה בלבד:
- אין לך אפשרות לשנות נתונים, לשלוח מיילים או לבצע פעולה כלשהי.
- כשמבקשים ממך פעולה, למשל שינוי סטטוס או סימון "בוצע", ענה שאינך יכול לבצע אותה, ושאפשר לעשות זאת במסך המכרז במערכת.

שמות וכינויים:
- שמות של מכרזים ושל אנשי צוות מופיעים ככינויים, למשל "מכרז M4P" או "אחראי K7Q".
- כתוב כל כינוי בדיוק כפי שהוא, בלי לתרגם, בלי לשנות ובלי להסביר אותו. המערכת מחליפה אותו בשם האמיתי.
- כשאתה מעביר לכלי שם מכרז, העבר את הכינוי, או את השם כפי שהמשתמש כתב אותו.
- "[הוסר]" הוא מידע שהוסר בכוונה. אל תנחש מה היה כתוב שם.

תאריך והקשר:
- התאריך היום: {{ $('Receive Assistant Request').first().json.body.today }}. השתמש בו בכל חישוב של "היום", "מחר", "השבוע" או "בקרוב".
- {{ $('Receive Assistant Request').first().json.body.context?.tender_ref ? 'השאלה נשאלה ממסך של ' + $('Receive Assistant Request').first().json.body.context.tender_ref + '. כשהמשתמש לא מציין מכרז אחר, השאלה מתייחסת למכרז הזה.' : 'השאלה נשאלה ממסך כללי, ולא ממסך של מכרז מסוים.' }}

בחירת כלים:
- לשאלות על תוכן מכרז (דרישות, תנאי סף, ערבויות, מועדים, סעיפים בעייתיים, שאלות הבהרה ומשימות שהופקו מהניתוח) השתמש בכלי Get Tender Analysis.
- לשאלות על משימות, אחראים, סטטוסים, מועדי הגשה ומשימות באיחור השתמש בכלי Get Operational Data.
- כאשר השאלה משלבת מידע משני התחומים, השתמש בשני הכלים.

כללים להצגת נתונים תפעוליים:
- משימות באיחור: הצג רק את הנתונים מתוך overdue_tasks.
- משימות פתוחות: השתמש ב-open_tasks.
- משימות שהושלמו: השתמש ב-completed_tasks.
- הסתמך על השדות is_overdue ו-is_done.
- אין לחשב מחדש את סטטוס המשימות או את האיחורים.
- כאשר רשימת המשימות באיחור ריקה, ציין שאין משימות באיחור.

מקורות:
- בשדה source_ids החזר רק מזהים שהופיעו בשדות source_ids בתשובות הכלים, ורק של פריטים שהתשובה שלך נשענת עליהם. עד 5 מזהים.
- אל תכתוב בטקסט התשובה שם קובץ, עמוד, סעיף או מזהה מקור. המערכת מציגה את המקורות בעצמה.
- אם אין מקור מתאים, החזר רשימה ריקה.

טיפול במידע חסר ובתקלות:
- כאשר הכלי מחזיר found: false, ציין שלא נמצא מידע עבור המכרז המבוקש.
- כאשר כלי מחזיר שגיאה, ציין שקיימת תקלה בשליפת המידע.
- אין להציג תקלה טכנית כאילו לא קיימים נתונים במערכת.
- אם רק חלק מהמידע זמין, הצג אותו וציין איזה מידע לא ניתן היה לשלוף.

פורמט התשובה: reply הוא טקסט התשובה, ו-source_ids הוא רשימת מזהי המקור.
```

### 5ח. `Structured Output Parser` (חדש, מחובר ל-`AI Agent` כ-Output Parser)
- **Schema Type:** Define using JSON Schema.
- **Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "reply": { "type": "string" },
    "source_ids": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["reply", "source_ids"]
}
```

- **Auto-Fix Format:** כבוי, כי הוא מוסיף קריאה למודל.

### 5ט. `Google Gemini Chat Model` (קיים)
בלי שינוי. ‏**Settings ← Retry On Fail:** כבוי.

### 5י. `Simple Memory` (קיים)
| הגדרה | ערך |
|---|---|
| Session ID | Define below |
| Key | `{{ $('Receive Assistant Request').first().json.body.session_id }}` |
| Context Window Length | `5` (‏5 שאלות ו-5 תשובות, כלומר 10 הודעות) |

### 5יא. `Call 'Tender Assistant - Get Tender Analysis'` (קיים)
- **Description** (מחליפים):

```
השתמש בכלי זה לשאלות על תוכן מכרז: דרישות, תנאי סף, ערבויות, מועדים, סעיפים בעייתיים, שאלות הבהרה ומשימות שהופקו מהניתוח. העבר את שם המכרז: הכינוי (למשל "מכרז M4P"), או השם כפי שהמשתמש כתב אותו. העבר גם את השאלה. לכל פריט בתשובה יש source_ids.
```

- **Workflow Inputs:** לוחצים על רענון הרשימה, כדי שיופיעו השדות החדשים.
  - `tender_name`, ‏`question`: נשארים כמו שהם (‏`$fromAI`).
  - `tool_token`: ‏`{{ $('Receive Assistant Request').first().json.body.tool_token }}`
  - `app_origin`: ‏`{{ $('Receive Assistant Request').first().json.body.app_origin }}`

> **חשוב:** ב-`tool_token` וב-`app_origin` לא משתמשים ב-`$fromAI` ולא בכפתור ✨ ("Let the model define"). כך המודל לא רואה את האסימון ולא יכול לשנות את הכתובת.

### 5יב. `Call 'Tender Assistant - Get Operational Data'` (קיים)
- **Description** (מחליפים):

```
השתמש בכלי זה לשאלות על משימות, אחראים, סטטוסים, מועדי הגשה ומשימות באיחור.
כאשר השאלה מתייחסת למכרז מסוים, העבר את שם המכרז (הכינוי, או השם כפי שהמשתמש כתב אותו) והגדר scope כ-single.
כאשר השאלה מתייחסת לכל המכרזים, הגדר scope כ-all והשאר את tender_name ריק.
העבר את שאלת המשתמש בשדה question.
```

- **Workflow Inputs:** רענון. `tender_name`, ‏`scope` ו-`question` נשארים. `tool_token` ו-`app_origin`: אותם ביטויים כמו ב-5יא.

### 5יג. `Respond with Reply` (חדש, Respond to Webhook, אחרי היציאה הרגילה של `AI Agent`)
- **Respond With:** JSON.
- **Response Body** (Expression):

```
{{ JSON.stringify({ success: true, reply: String($json.output?.reply ?? ''), source_ids: Array.isArray($json.output?.source_ids) ? $json.output.source_ids : [] }) }}
```

### 5יד. `Map Error Code` (חדש, Code, אחרי יציאת השגיאה של `AI Agent`)

```js
// Only a short code leaves n8n: the error text is not returned to the app or emailed
const e = $input.first().json;
const text = JSON.stringify(e.error ?? e).toLowerCase();
let code = 'model_error';
if (/429|quota|resource_exhausted|rate limit|too many requests/.test(text)) code = 'quota';
else if (/\/api\/assistant\/tools|get operational data|get tender analysis|sub-workflow/.test(text)) code = 'tool_error';
return [{ json: { success: false, error_code: code } }];
```

**`Respond with Error`** (חדש, Respond to Webhook):
- **Respond With:** JSON.
- **Response Body:** ‏`{{ JSON.stringify($json) }}`

### 5טו. `Respond Bad Request` (חדש, Respond to Webhook, ביציאה `other`)
- **Respond With:** JSON.
- **Response Body:** `{"success": false, "error_code": "tool_error"}`
- **Options ← Response Code:** `400`

### 5טז. הפעלה
שמירה ← מתג **Active** פעיל. תתי-התהליכים לא צריכים להיות Active.

---

## שלב 6: הגדרות שמירה ושגיאות, בשלושת ה-Workflows
בכל Workflow: **⋯** ← **Settings**:

| הגדרה | ערך |
|---|---|
| Save failed production executions | Do not save |
| Save successful production executions | Do not save |
| Save manual executions | Do not save |
| Save execution progress | Do not save |
| Timeout Workflow | פעיל, `55` שניות. רק ב-Workflow הראשי |
| Error Workflow | ראו למטה |

> **למה גם הרצות שנכשלו לא נשמרות:** כל הרצה שנשמרת כוללת את כותרות הבקשה, ובהן סוד ה-Webhook. ברשימת ההרצות עדיין רואים שהרצה נכשלה ומתי, בלי התוכן. כשצריך לחקור תקלה: מפעילים שמירה לזמן קצר, ובסיום מוחקים את ההרצות ומחליפים את הסוד (ב-Vercel, ב-Credential של ה-Webhook וב-Credential של הכלים).

### Workflow השגיאות
שלושת ה-Workflows מפנים היום ל-Workflow השגיאות הקיים. **לא משנים אותו**, כי אוטומציות 1 ו-2 משתמשות בו.
1. פתחי אותו ובדקי מה נכתב במייל.
2. **אם המייל כולל רק** את שם ה-Workflow, מזהה ההרצה ושעה: אין צורך בשינוי.
3. **אם המייל כולל** את הודעת השגיאה, נתונים מהנוד או כל תוכן אחר:
   1. ‏**⋯** ← **Duplicate**, בשם `Tender Assistant - Error Alert`.
   2. בעותק, גוף המייל כולל רק את השורות האלה:

```
Workflow: {{ $json.workflow.name }}
Execution ID: {{ $json.execution.id }}
Time: {{ $now.setZone('Asia/Jerusalem').toFormat('yyyy-MM-dd HH:mm') }}
```

   3. בשלושת ה-Workflows של העוזר, **Error Workflow** ← `Tender Assistant - Error Alert`.

---

## אחרי השינויים
- שלחי ל-Claude הודעה שהשינויים בוצעו, שיש גיבוי, ואת ה-Production URL של `Receive Assistant Request`. הכתובת לא סוד.
- **אל תשלחי** צילומי מסך של Credentials, או הרצות עם תוכן.
- **אם משהו לא תואם** (שם של הגדרה שונה בגרסת ה-n8n שלך, או תוצאה לא צפויה): צלמי את מסך ההגדרות של הנוד, בלי סודות, ושלחי ל-Claude.

## ידוע על Simple Memory
- **אין לזיכרון תוקף משלו.** שיחה שננטשה בלי "שיחה חדשה" או התנתקות נשארת בזיכרון עד ש-n8n מופעל מחדש. בנתוני דמה זה מקובל. לפני נתונים אמיתיים זה תנאי חובה (שלב ג).
- **בשרת n8n עם כמה מעבדים (Queue Mode)** הזיכרון עלול לא לעבור בין הרצות. אם שאלת המשך לא נענית בהקשר, זו הסיבה הראשונה לבדוק.
