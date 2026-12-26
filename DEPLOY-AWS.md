# פריסה ל-AWS תל אביב (il-central-1)

ארכיטקטורה: CloudFront (CDN) ← S3 (האתר) + API Gateway ← Lambda ← DynamoDB. הכול בישראל חוץ מה-CDN וה-certificate (ראו הערה).

## שלב 0: הפעלת אזור תל אביב בחשבון (חד-פעמי)
האזור il-central-1 כבוי כברירת מחדל. להפעיל אותו: בקונסולה → שם החשבון (למעלה מימין) → **Account** → **AWS Regions** → "Israel (Tel Aviv)" → **Enable**. ההפעלה לוקחת מספר דקות ועד כמה שעות, ובסיום הסטטוס הופך ל-Enabled.
או בשורת פקודה: `aws account enable-region --region-name il-central-1 --profile yuli`
(`aws login` אפשר לבצע עם eu-north-1, הפריסה עצמה רצה בתל אביב.)

## דרישות
- חשבון AWS, AWS CLI v2 ו-SAM CLI מותקנים; `aws configure` עם משתמש IAM עם הרשאות לפריסה.
- אזור: il-central-1 (נבחר אוטומטית ב-deploy.sh). אם האזור לא מופעל בחשבון – להפעיל אותו (Opt-in) בהגדרות Account → AWS Regions.

## פריסה ראשונה (בלי דומיין)
ב-Windows (PowerShell): `$env:AWS_PROFILE="yuli"; .\deploy.ps1`
ב-Mac/Linux/Git Bash: `./deploy.sh`
בסוף מודפסת כתובת `https://xxxx.cloudfront.net` – האתר כבר עובד שם, כולל שמירת משתמשים והתקדמות.

## חיבור הדומיין yao.co.il
1. ב-ACM באזור **us-east-1** (CloudFront דורש זאת) מבקשים certificate ל-`yao.co.il` ול-`www.yao.co.il` (אימות DNS).
2. מריצים:
```
DOMAIN=yao.co.il CERT_ARN=arn:aws:acm:us-east-1:... ALERT_EMAIL=you@example.com ./deploy.sh
```
3. ב-DNS: `www` ← CNAME לכתובת `*.cloudfront.net` שהודפסה. לשורש (yao.co.il) צריך ALIAS/ANAME – ב-Cloudflare DNS זה CNAME flattening אוטומטי (מומלץ להעביר אליו את ה-DNS), או להעביר ל-Route 53.

## עדכון האתר
עורכים `index.html` ומריצים שוב `./deploy.sh`.

## נתונים ופרטיות
- DynamoDB: משתמש + קוד 4 ספרות מוצפן (scrypt), כוכבים, יומן אחרון (300 רשומות) ומילים שטעו בהן. גיבוי PITR פעיל והטבלה לא נמחקת עם מחיקת ה-stack.
- הגנה: נעילה ל-5 דקות אחרי 5 ניסיונות כושלים, הגבלת קצב ב-API. קוד של 4 ספרות הוא הגנה בסיסית בלבד, מתאים לילדים ולא למידע רגיש.
- לפני שימוש עם ילדים מעבר למשפחה: מדיניות פרטיות, הסכמת הורים, וייתכן חובת רישום מאגר מידע – מומלץ לבדוק מול יועץ פרטיות.
- מחיקת משתמש: `aws dynamodb delete-item --table-name <TableName> --key '{"user":{"S":"שם"}}' --region il-central-1`

## עלות משוערת
תעבורה קטנה: בערך 1–3 דולר בחודש (CloudFront/S3/Lambda/DynamoDB on-demand הם כמעט בחינם בנפח כזה; הדומיין וה-certificate ללא עלות נוספת). התראת תקציב נוצרת אם מציינים ALERT_EMAIL.

## הערה על מיקום
S3, Lambda ו-DynamoDB (כל הנתונים) יושבים בתל אביב. CloudFront הוא שירות גלובלי שמשרת מ-edge קרוב למשתמש (בישראל יש edge), ו-ACM ל-CloudFront חייב להיות ב-us-east-1 (אין שם נתוני משתמשים).

## התחברות עם Google
1. ב-[Google Cloud Console](https://console.cloud.google.com/) יוצרים פרויקט וממלאים את מסך ההסכמה (Google Auth Platform): שם האתר, מייל תמיכה, דף הבית `https://yao.co.il` ומדיניות פרטיות `https://yao.co.il/privacy.html`.
2. יוצרים OAuth Client מסוג **Web application**. ב-Authorized JavaScript origins: `https://yao.co.il`, `https://www.yao.co.il`, `http://localhost:8766`.
3. פעם אחת: `$env:GOOGLE_CLIENT_ID="<CLIENT_ID>.apps.googleusercontent.com"; .\deploy.ps1`. הפריסות הבאות זוכרות אותו (`.yuli-google`). בלי Client ID הכפתור לא מוצג.
4. מפרסמים את האפליקציה (In production) ומגישים לאימות מותג.

## הרצה מקומית לבדיקה
`node backend/handler.test.mjs`


## חשבונות ודף ניהול (ענף feature/open-registration)
- **הרשמה חופשית, בלי אישור:** בדף הראשי בוחרים "משתמש חדש" ומזינים שם משתמש, מייל וסיסמה. החשבון פעיל מיד והמשתמש נכנס אוטומטית.
- **שם משתמש בעברית או באנגלית:** 3–20 תווים, אותיות עבריות/a-z, ספרות ו-`_ . -`, בלי רווחים. אין הבדל בין אותיות גדולות לקטנות (`Dana` ו-`dana` הם אותו משתמש). המייל חובה, בפורמט תקין, והאתר ממליץ להזין מייל של ההורה.
- **כניסה:** שם משתמש וסיסמה (6 תווים לפחות, נשמרת מוצפנת ב-scrypt). 5 ניסיונות כושלים נועלים ל-5 דקות. חשבונות ישנים (שם בעברית, או כאלה שנוצרו בגרסה עם אישור) ממשיכים לעבוד.
- **דף ניהול:** `/admin.html`, נכנסים עם מפתח הניהול מהקובץ `.yuli-admin-key`. הטבלה (שדות באנגלית): `username`, `email`, `status` (approved/rejected, כאשר rejected הוא חסום), `active` (נכנס ב-30 הימים האחרונים), `freeAccess` (כניסה ללא תשלום, ברירת מחדל true), `totalStars`, `created`, `lastLogin`. אפשר לחסום ולשחרר משתמש ולהפעיל או לבטל `freeAccess`. משתמש חסום מאבד גישה מיד.
- **אין שליחת מיילים** (אין SES): ההרשמה לא תלויה בשום אישור.
- **הרצת בדיקות:** `node backend/handler.test.mjs`.


## חיבור הדומיין yao.co.il דרך AWS (Route 53)
**לפני שמתחילים:** אם לדומיין יש מייל (MX) או שירותים אחרים ב-DNS, צריך להעתיק את הרשומות ל-Route 53 לפני החלפת ה-nameservers, אחרת הם יפסיקו לעבוד. עלות: Route 53 hosted zone בערך 0.5 דולר לחודש, ו-ACM חינם.
1. `.\dns.ps1 zone`: יוצר hosted zone ומדפיס 4 nameservers.
2. ב-LiveDNS: בטופס ה-nameservers של yao.co.il מחליפים את הקיימים ב-4 שהודפסו (בלי IP). ההתפשטות יכולה לקחת עד 24 שעות (LiveDNS מעדכן 7 פעמים ביום).
3. `.\dns.ps1 cert`: מבקש certificate ב-us-east-1, מוסיף את רשומות האימות וממתין עד שהוא מונפק. מדפיס `CERT_ARN`.
4. `$env:DOMAIN="yao.co.il"; $env:CERT_ARN="<ARN>"; .\deploy.ps1` מצמיד את הדומיין ל-CloudFront.
5. `.\dns.ps1 records`: מפנה את `yao.co.il` ו-`www.yao.co.il` ל-CloudFront.


## שמירת הדומיין בפריסות
כשמריצים `deploy.ps1` עם `$env:DOMAIN` ו-`$env:CERT_ARN`, הערכים נשמרים בקובץ `.yuli-domain` (לא עולה ל-git). פריסות הבאות משתמשות בהם אוטומטית, גם בלי להגדיר משתנים.
