# הגרסה הקצרה (Lite) בפרודקשן: גיבוי וחזרה לגרסה הקודמת

**תאריך המעבר:** 14.12.2026, באישורה, לפני ההצגה ביום רביעי.

## מה פעיל עכשיו בפרודקשן

| | הגרסה הקודמת | הגרסה הקצרה (פעילה) |
|---|---|---|
| שם ב-n8n | Tender Assistant - Gemini (Production) | Tender Assistant - Gemini (Lite) |
| מזהה | `6Jnt2oI8AeZHzjvo` | `OtTQSah0YjjDPrKy` |
| מצב | כבויה (Unpublished). התוכן לא השתנה | פעילה (Published) |
| גרסה | `0dd229ff-82d9-42df-8d87-d57a446b1342` | `afd8276a-4a95-44e2-ae88-8161683d87fc` |
| צמתים | 22 | 15 |

## הגדרות החיבור (לא השתנו)

- **הכתובת ב-n8n:** `https://sagitn8n.app.n8n.cloud/webhook/tender-assistant-production`. שתי הגרסאות משתמשות בה, ורק אחת מהן פעילה בכל רגע. בגרסה הקצרה שונתה רק הכתובת, מ-`tender-assistant-lite` לכתובת הזו.
- **המפתח הסודי:** ה-Credential `Tender Assistant Webhook (Production)` (`HQ9NtOEz69IoWIf7`).
- **תתי-התהליכים:** `oIAPbbm1NjTLaGXO` (ניתוח) ו-`F69ykvRymxSZm42H` (תפעולי), עם ה-Credential `Tender App Tools (Production)`. לא שונו.
- **כתובת האתר המורשית:** `https://tender-proj.vercel.app` בלבד.
- **Vercel (Production):** לא שונה כלום, ולא הייתה פריסה מחדש.
- **שמירת הרצות:** כבויה (none) בכל ארבעת הפלואו. **Central Error Handler** (`H6aoeHdPDxqpJ8rx`) מחובר בכולם.

## גיבוי

- **קובץ:** `docs/n8n/gemini-production-backup-0dd229ff.json`, עותק מלא של הגרסה הקודמת (22 צמתים, החיבורים וההגדרות).
- **ב-n8n:** הגרסה הקודמת עצמה נשארה כמו שהיא, עם היסטוריית הגרסאות שלה.

## חזרה לגרסה הקודמת (פחות מדקה, נבדק פעמיים ב-14.12)

1. ב-n8n, פותחים את **Tender Assistant - Gemini (Lite)** ולוחצים על Unpublish.
2. פותחים את **Tender Assistant - Gemini (Production)** ולוחצים על Publish.
3. אין צורך לשנות משהו ב-Vercel או באתר.

**חשוב לשמור על הסדר: קודם מכבים, אחר כך מדליקים.**
