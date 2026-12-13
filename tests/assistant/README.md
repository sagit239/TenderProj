# בדיקות עוזר ה-AI (M15)

כלי הבדיקה של העוזר, לבדיקות רגרסיה. הם רצים רק מול סביבת הפיתוח (`tenders-dev`), ולא שולחים דבר ל-n8n האמיתי או למודל AI.

**אין כאן סודות.** בכל הרצה נוצרים סודות בדיקה אקראיים חדשים, בתיקייה `tests/assistant/.local/`, שחסומה מ-Git. באותה תיקייה נשמרים גם הלוגים של השרתים המדומים.

## בדיקות בלי שרת
```
npm run test:assistant
```
מריץ חמש קבוצות בדיקה:
- **בלי מסד נתונים:** הגדרות ו-Feature Flag, אסימונים ופרטיות, וניתוב השאלות. `intent-no-ai.ts` בודק ניסוחים טבעיים בעברית בלי AI (ADR-45): תוכן הניתוח, סוגי מועדים, מספרי מכרז, הבהרה כשיש כמה מכרזים, ושאלות המשך. ניסוח חדש שלא זוהה מוסיפים לשם. `status-history.ts` בודק את קריאת היסטוריית הסטטוסים מ-n8n (ADR-46) מול שרת מדומה.
- **מול מסד הפיתוח, בקריאה בלבד:** שכבת הקריאה, ו"באיחור" כולל מקרי קצה.

## הרצת המערכת מול n8n מדומה
ב-Claude Code: הגדרת ההרצה `dev-assistant-mock` (ב-`.claude/launch.json`). ידנית:
```
node tests/assistant/dev-with-mocks.mjs
```
- המערכת: http://localhost:3000, עם העוזר מופעל.
- n8n מדומה של העוזר, בפורט 4102. מודל מדומה לפי מילות מפתח, ובלי Gemini.
- n8n מדומה של אוטומציות 1 ו-2, בפורט 4101.

**מצב השרתים המדומים:** כותבים מילה אחת לקובץ ב-`.local/`:
- **`assistant-mode.txt`:** ‏`ok`, ‏`quota`, ‏`slow`, ‏`fail`, ‏`notjson`, ‏`badshape` או `badorigin`.
- **`automations-mode.txt`:** ‏`ok`, ‏`fail`, ‏`slow`, ‏`notsuccess`, ‏`badlink`, ‏`notjson` או `forbidden`.

## בדיקות שצריכות את המערכת רצה (עם `dev-with-mocks.mjs`)
| קובץ | מה בודק | הרצה |
|---|---|---|
| `a5.ts` | נתיבי הכלים: סוד, אסימון, תוקף, גוף הבקשה | `node --conditions=react-server --import tsx tests/assistant/a5.ts` |
| `leak.ts` | שבכל מה שנשלח ל-n8n המדומה אין שמות, מיילים או קישורים | `node --conditions=react-server --import tsx --env-file=.env tests/assistant/leak.ts tests/assistant/.local/assistant-requests.jsonl` |
| `mk-expired.ts` | יוצר אסימון שיחה שפג, לבדיקת "השיחה הקודמת הסתיימה" | `node --conditions=react-server --import tsx tests/assistant/mk-expired.ts <user id>` |
| `no-ai.ts` | העוזר בלי מסלול ה-AI (ADR-43, ADR-45): תשובות תפעוליות ומהניתוח השמור, "לא הבנתי" לשאלה לא מזוהה, שאלת המשך, כלים חסומים. מריצים עם `dev-with-mocks.mjs --no-ai`, או `--prod-check --approved --no-ai` (הגדרת ההרצה `assistant-prod-no-ai`) | `node --conditions=react-server --import tsx --env-file=.env --env-file=.env.test.local tests/assistant/no-ai.ts http://localhost:3001` |
| `prod-ai.ts` | כמו Production עם AI ומפתח נפרד לעוזר (ADR-49): שאלות פשוטות נשארות ישירות ולא נשלח כלום ל-n8n, שאלה פתוחה מגיעה לסוכן והכלים עובדים רק עם המפתח של העוזר, זיכרון. אחרי `npm run build` מריצים `dev-with-mocks.mjs --prod-check --approved --ai-approved --own-secret` | `node --conditions=react-server --import tsx --env-file=.env --env-file=.env.test.local tests/assistant/prod-ai.ts http://localhost:3001` |
| `login-helper.ts` | מחבר את משתמשת הבדיקה בדפדפן | `node --env-file=.env --env-file=.env.test.local --import tsx tests/assistant/login-helper.ts` |

## בדיקה שהעוזר חסום במערכת האמיתית
1. `npm run build`
2. `node tests/assistant/dev-with-mocks.mjs --prod-check`: המערכת על פורט 3001, כאילו היא Production, בלי `ASSISTANT_PRODUCTION_APPROVED`.
3. בחלון נוסף:
   - `node --conditions=react-server --import tsx tests/assistant/a7-routes.ts http://localhost:3001 blocked`
   - `node --env-file=.env --env-file=.env.test.local --import tsx tests/assistant/a7-authed.ts http://localhost:3001 blocked`
4. **התוצאה הצפויה:** כל הנתיבים מחזירים 404, והכפתור לא מוצג.
5. אותה בדיקה עם `--prod-check --no-vercel-env` בודקת שהמערכת חוסמת גם כש-`VERCEL_ENV` חסר.

כדי ש-`login-helper.ts` ו-`a7-authed.ts` יוכלו להתחבר, צריך קובץ `.env.test.local` (חסום מ-Git) עם `TEST_USER_EMAIL` ו-`TEST_USER_PASSWORD` של משתמשת הבדיקה ב-`tenders-dev`.
