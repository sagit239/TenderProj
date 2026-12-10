# הגדרת Preview ב-Vercel לבדיקת עוזר ה-AI (M15, שלב ב)

> **המטרה:** כתובת בדיקה נפרדת ב-Vercel, שמחוברת רק למסד הפיתוח (`tenders-dev`). כך n8n בענן יכול לבדוק את העוזר על נתוני דמה, בלי לגעת במערכת האמיתית.
>
> **מי עושה מה:**
> - **את:** כל הפעולות ב-Vercel, ב-Supabase וב-n8n, וכל ההעתקה של סודות.
> - **Claude:** דוחף את הענף (רק אחרי האישור שלך), ובודק את ה-Preview בדפדפן.
>
> Claude לא רואה את הסודות, ולא מבצע שינויים ב-Vercel.

## מה לא משתנה
- הענף `main` לא משתנה, ולכן המערכת האמיתית (Production) לא מתעדכנת.
- במערכת האמיתית העוזר נשאר כבוי: `ASSISTANT_ENABLED` ו-`ASSISTANT_PRODUCTION_APPROVED` לא מוגדרים שם.
- אוטומציות 1 ו-2 לא משתנות.

---

## שלב 0: בדיקה לפני הכול — אילו משתנים כבר חלים על Preview
ב-Vercel, משתנה שמוגדר ל-"All Environments" חל גם על כל Preview. אם המשתנים של המערכת האמיתית מוגדרים כך, ה-Preview יקבל אותם, למשל את מפתח OpenAI, את פרטי המייל ואת כתובות האוטומציות.

1. ב-Vercel: הפרויקט ← **Settings** ← **Environment Variables**.
2. עברי על הרשימה. ליד כל משתנה כתוב לאילו סביבות הוא חל: Production, ‏Preview, ‏Development.
3. רשמי לעצמך כל משתנה שמסומן בו **Preview**. אל תעתיקי ערכים.
4. **אם יש כאלה:** לכל אחד מהם ← **⋯** ← **Edit** ← בטלי את הסימון של **Preview** (וגם של **Development**, אם מסומן) ← **Save**.
   - הסימון של **Production** נשאר, והערך לא משתנה.
   - השינוי חל רק על פריסות עתידיות. המערכת האמיתית לא נפרסת מחדש ולא משתנה.
5. אמרי ל-Claude אילו משתנים היו מסומנים ב-Preview: רק השמות, בלי ערכים.

> **למה זה חשוב:** בלי השלב הזה, שינוי סטטוס ב-Preview יכול להגיע להיסטוריה האמיתית ב-n8n, וניתוח מכרז ב-Preview יכול לחייב את חשבון OpenAI.

## שלב 1: הענף `assistant-m15`
- Claude יוצר את הענף ודוחף אותו ל-GitHub, **רק אחרי האישור שלך**.
- Vercel בונה אוטומטית Preview לענף. הבנייה הראשונה תיכשל או תעבוד בלי מסד נתונים, כי עוד אין לה משתנים. זה צפוי.

## שלב 2: הכתובת הקבועה של הענף
1. ב-Vercel: **Deployments** ← הפריסה של `assistant-m15` ← **Domains** (או "Visit").
2. העתיקי את הכתובת שנראית כך: `https://<שם-הפרויקט>-git-assistant-m15-<שם-החשבון>.vercel.app`.
   - זו כתובת קבועה לענף, ולא משתנה בכל פריסה.
   - **אל תשתמשי בכתובת עם מזהה אקראי** (למשל `...-a1b2c3d4-...vercel.app`). היא משתנה בכל פריסה.
3. שלחי את הכתובת ל-Claude. היא לא סוד.

בהמשך המסמך היא נקראת **כתובת ה-Preview**.

## שלב 3: סודות חדשים (לא להעתיק מהמערכת האמיתית)
צרי שני ערכים אקראיים חדשים. בכל אחד מהם, הריצי ב-PowerShell במחשב שלך:

```powershell
[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

- **ערך 1: סוד n8n לבדיקות.** הוא ישמש גם ב-Vercel וגם ב-Credential חדש ב-n8n. הוא **שונה** מהסוד של אוטומציות 1 ו-2.
- **ערך 2: `ASSISTANT_TOKEN_SECRET`.** הוא נשמר רק ב-Vercel, ו-n8n לא צריך אותו.

שמרי את הערכים במקום בטוח, למשל במנהל הסיסמאות. אל תשלחי אותם ל-Claude ואל תשמרי אותם בקובץ בפרויקט.

> **למה סוד n8n נפרד:** כך ל-Preview אין את הסוד של המערכת האמיתית. אם הוא ידלוף, לא יהיה אפשר להפעיל איתו את אוטומציות 1 ו-2.

## שלב 4: הגנת Vercel ומפתח המעקף ל-n8n
ה-Preview מוגן: רק מי שמחובר/ת ל-Vercel יכול/ה לפתוח אותו. n8n צריך מפתח מעקף כדי לפנות לכלים.

1. ב-Vercel: **Settings** ← **Deployment Protection**.
2. ודאי ש-**Vercel Authentication** פעיל, ב-**Standard Protection**.
3. ב-**Protection Bypass for Automation** ← **Add Secret** (או "Generate") ← שמירה.
4. העתיקי את הסוד שנוצר. הוא ישמש רק ב-Credential של n8n (ראו המסמך `docs/assistant-n8n-changes.md`, שלב 1).

## שלב 4א: הבלם של מסד הנתונים
בניית Preview נכשלת אוטומטית, אלא אם כתובת מסד הנתונים ושני המפתחות שייכים ל-`tenders-dev`. אם משתנה חסר, גם אז הבנייה נכשלת. כך גם אם Vercel ישתמש בטעות בערכים של המערכת האמיתית, שום Preview לא יעלה מחובר אליה.
- **מה צריך:** משתנה `PREVIEW_SUPABASE_REF` לכל ה-Preview, עם קוד הפרויקט של `tenders-dev`. זה החלק הראשון בכתובת הפרויקט: ב-`https://abcdefghijklmnopqrst.supabase.co` הקוד הוא `abcdefghijklmnopqrst`. הוא לא סוד.
- **ב-Production הבלם לא פועל,** ולא צריך לשנות שם דבר.

## שלב 5: משתני הסביבה של ה-Preview, רק לענף `assistant-m15`
> **אם Vercel לא מאפשר להוסיף משתנה לענף** (השגיאה "already exists" ב-`NEXT_PUBLIC_SUPABASE_URL` וב-`NEXT_PUBLIC_SUPABASE_ANON_KEY`): מוסיפים אותם דרך Vercel CLI ב-PowerShell, עם `--environment preview --git-branch assistant-m15`. Claude מנחה פקודה אחר פקודה. את המשתנים הקיימים לא משנים.

ב-Vercel: **Settings** ← **Environment Variables** ← **Add New**. בכל משתנה:
- **Environments:** סמני **רק Preview**.
- בשדה **Git Branch** (מופיע אחרי שבוחרים Preview): כתבי `assistant-m15`.

| משתנה | ערך | מאיפה |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | הכתובת של `tenders-dev` | Supabase ← הפרויקט `tenders-dev` ← **Project Settings** ← **API** |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | המפתח הציבורי (anon / publishable) של `tenders-dev` | אותו מסך |
| `SUPABASE_SERVICE_ROLE_KEY` | מפתח ה-service_role (secret) של `tenders-dev` | אותו מסך. סמני "Sensitive" ב-Vercel |
| `APP_URL` | כתובת ה-Preview, בלי `/` בסוף | שלב 2 |
| `ASSISTANT_ENABLED` | `true` | |
| `N8N_ASSISTANT_WEBHOOK_URL` | ה-Production URL של ה-Webhook ב-n8n | בהתחלה: של **Workflow הבדיקה בלי AI** (‏`docs/assistant-n8n-test.md`). אחר כך: של העוזר האמיתי |
| `N8N_WEBHOOK_SECRET` | ערך 1 משלב 3 | סמני "Sensitive" |
| `ASSISTANT_TOKEN_SECRET` | ערך 2 משלב 3 | סמני "Sensitive" |
| `ASSISTANT_BLOCKED_TERMS` | לא חובה. למשל שם חברה, מופרד ב-`;` | |
| `ASSISTANT_DEMO_TENDER_PREFIX` | `דמו -` | **חובה ב-Preview**, יחד עם המשתנה הבא (ADR-41) |
| `ASSISTANT_DEMO_TENDER_IDS` | המזהים של מכרזי הדמה המאושרים, מופרדים בפסיק | **חובה ב-Preview.** רק מכרז שהמזהה שלו ברשימה **וגם** שמו מתחיל ב-`דמו -` מגיע לכלים של העוזר, ולכן למודל. בלי שני המשתנים העוזר ב-Preview כבוי |

**לא מגדירים ב-Preview** (וודאי בשלב 0 שהם לא מגיעים אליו מהגדרה כללית):
- `ASSISTANT_PRODUCTION_APPROVED`
- `N8N_STATUS_WEBHOOK_URL`, ‏`N8N_EXPORT_WEBHOOK_URL`
- `OPENAI_API_KEY`, ‏`OPENAI_MODEL`
- `GMAIL_USER`, ‏`GMAIL_APP_PASSWORD`, ‏`NOTIFY_EMAIL`
- `CRON_SECRET`

> בלי מפתח OpenAI, ניתוח מכרז ב-Preview ייכשל בהודעה רגילה. בלי פרטי מייל, לא יישלחו מיילים. זה מכוון.

## שלב 6: פריסה מחדש של ה-Preview
משתנים חדשים חלים רק על פריסה חדשה.
1. **Deployments** ← הפריסה האחרונה של `assistant-m15` ← **⋯** ← **Redeploy**.
2. ודאי שכתוב **Preview** ולא Production, ואשרי.

## שלב 7: התחברות למסד הפיתוח
- המשתמשת לבדיקות של Claude ב-`tenders-dev` כבר קיימת, ואין צורך ליצור משתמשת חדשה.
- כדי לפתוח את ה-Preview בדפדפן, צריך להיות מחוברים ל-Vercel. אם Claude בודק בדפדפן המובנה, תתבקשי להתחבר בו ל-Vercel בעצמך.

## שלב 8: בדיקות של Claude לפני כל בדיקה של העוזר
Claude נכנס ל-Preview עם משתמשת הבדיקה, ומוודא:

| # | בדיקה | התוצאה הצפויה |
|---|---|---|
| 1 | רשימת המכרזים | מכרזי הפיתוח מוצגים. מכרז הדמה של המערכת האמיתית לא מופיע |
| 2 | כפתור "עוזר המכרזים" | מוצג |
| 3 | תפריט "ייצוא" | אין בו "Google Drive" |
| 4 | שינוי סטטוס של מכרז פיתוח, והחזרה | עובד. **את** בודקת שלא נוספה שורה בהיסטוריה ב-n8n |
| 5 | פנייה ישירה לכלי מהדפדפן, בלי הסוד | ‏401 |
| 6 | הכתובת המלאה של הדף | כתובת ה-Preview, ולא כתובת המערכת האמיתית |

אם אחת הבדיקות נכשלת, עוצרים ולא שולחים שום שאלה לעוזר.

## בסוף שלב ב (אחרי כל הבדיקות)
- **לפני הדחיפה ל-`main`:** אין צורך לשנות דבר ב-Production. הקוד נכנס, והעוזר נשאר כבוי.
- **ענף `assistant-m15`:** נמחק אחרי המיזוג, באישור שלך. אפשר למחוק גם את משתני ה-Preview שלו ואת מפתח המעקף.
- **סוד n8n לבדיקות:** אם לא ממשיכים מיד לשלב ג, אפשר להשבית את ה-Credential ב-n8n.
