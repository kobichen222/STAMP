# פריסה ל־Vercel והעלייה לאוויר

## 1. יצירת הפרויקט
1. ב־Vercel: **Add New → Project → Import** את `kobichen222/STAMP`. Framework: Next.js (אוטומטי).
2. **Environment Variables** (Production + Preview, ראו `.env.example`):
   - חובה ל־Production: `NEXT_PUBLIC_SITE_URL`, `DATABASE_URL`, `RESEND_API_KEY`, `MAIL_FROM`, `ORDERS_EMAIL_TO`, `ADMIN_PASSWORD`, `PRODUCTION_PASSWORD`, `ADMIN_SECRET`.
   - אופציונלי: `ANTHROPIC_API_KEY` (עוזר AI), `PRICING_COUPONS`.
   - סודות Production לא מוגדרים ל־Preview (spec §215) – ל־Preview השתמשו במסד נתונים נפרד (branch של Neon ל־staging).
3. כל Pull Request מקבל Preview Deployment; merge ל־main → Production.

## 2. מסד נתונים – PostgreSQL (חובה)
האתר שומר את כל הנתונים ב־PostgreSQL דרך `DATABASE_URL` – זה מקום האחסון היחיד, ובלעדיו אין איפה לשמור הזמנות.
1. ב־Vercel → Storage / Integrations → Neon → לחבר לפרויקט. האינטגרציה מגדירה `DATABASE_URL` אוטומטית.
2. הטבלאות (`s2g_orders`, `s2g_files`, `s2g_contacts`) נוצרות לבד בבקשה הראשונה – אין צורך להריץ מיגרציה. גם ההזמנות הקיימות מומרות לבד לטבלאות החדשות (פריטים, יומן, הערות, הודעות); הזמנה שההמרה שלה לא תואמת מופיעה ב־/admin/orders/conversion/ ובהתראה בלוח הבקרה, ושם מסמנים אותה כנבדקה.
3. נשמרים: הזמנות (כולל גרסאות עיצוב והיסטוריה), קבצי ייצור (SVG/PDF/EPS), ופניות מטופס יצירת קשר (מוצגות ב־/admin/leads/).
4. Dashboard → "בריאות מערכת" מציג "מסד נתונים (Neon)" בירוק כשהחיבור פעיל.

5. בפיתוח מקומי אפשר להפנות את `DATABASE_URL` ל־PostgreSQL מקומי (`localhost`) – החיבור עובר אז דרך node-postgres במקום מנהל ה־HTTP של Neon.

## 3. אימייל (Resend)
לאמת את הדומיין stamp2go.co.il ב־Resend (רשומות SPF/DKIM ב־DNS), ואז `MAIL_FROM="Stamp2Go <orders@stamp2go.co.il>"`.
כל הזמנה נשלחת לסטודיו עם קבצי ה־PDF/SVG מצורפים – כך אפשר לעבוד גם לפני שמתרגלים לאדמין.

## 4. מדיה מהאתר הישן
כל התמונות של האתר הישן נמצאות ב־`public/wp-content/uploads` ומוגשות מהאתר עצמו, באותן כתובות.

## 5. דומיין, SSL ו־DNS Cutover
1. Vercel → Project → Settings → Domains: להוסיף `www.stamp2go.co.il` ו־`stamp2go.co.il` (redirect ל־www – נשמר ה־Canonical הקיים).
2. SSL מונפק אוטומטית (Let's Encrypt). HSTS מוגדר ב־`next.config.ts`.
3. להוריד TTL של רשומות ה־DNS ל־300 שניות יום לפני.
4. להחליף רשומות: `A @ 76.76.21.21`, `CNAME www cname.vercel-dns.com` (לפי ההנחיות במסך Domains).

## 6. בדיקות אחרי עלייה (spec §230)
- [ ] `npm run redirects:check -- https://www.stamp2go.co.il` – כל 118 ההפניות 301 → 200
- [ ] `/robots.txt`, `/sitemap.xml` – תקינים; ב־Preview ה־robots חוסם אינדוקס
- [ ] Google Search Console: הגשת sitemap, בדיקת Coverage
- [ ] דף בית, קטגוריה, מוצר, מעצב (דסקטופ + iPhone + Android)
- [ ] הזמנת ניסיון מלאה → מייל ללקוח ולסטודיו → אדמין → הורדת PDF/SVG → **פתיחה ב־CorelDRAW** → החתמה בפועל
- [ ] Lighthouse: LCP < 2s, CLS ≈ 0, INP < 200ms (Vercel Speed Insights)

## מערכת הניהול (/admin)
כניסה עם `ADMIN_PASSWORD` (מנהל – הכול) או `PRODUCTION_PASSWORD` (עובד ייצור – תור ייצור והורדת קבצים בלבד).

| מסך | מה עושים בו |
|---|---|
| לוח בקרה | הזמנות והכנסות היום והחודש, ממתינות לייצור / לתשלום / למשלוח, פניות פתוחות |
| הזמנות | חיפוש וסינון, פרטי הזמנה, סטטוסים, תשלום, מעקב משלוח, הערות, הורדת קבצים בכל פורמט, ייצוא CSV |
| תור ייצור | עבודות לפי סדר, עובד, התחלה/סיום, קבצים |
| לקוחות | כל הלקוחות לפי טלפון, היסטוריית הזמנות וסכום, לקוחות חוזרים, ייצוא CSV |
| פניות | פניות מטופס יצירת קשר, סימון "טופל" |
| מוצרים | מחיר לכל מוצר, הסתרה/הצגה באתר |
| תמחור | דיו צבעוני, מסגרת, לוגו, הנחת עיצוב באתר, קוד אישי להזמנה הבאה, הנחות כמות, משלוחים, מוצרים נוספים |
| קופונים | קודי הנחה (אחוז/סכום, מינימום, תוקף), וקודים אישיים שנוצרו ללקוחות |
| דוחות | הכנסות לפי יום, מוצרים מובילים, סטטוסים, צבעי דיו, תוספות, קופונים, משלוחים |
| הגדרות | טלפון, וואטסאפ, אימייל, מיילים להתראות, כתובת, שעות, הודעה בראש האתר; מצב החיבורים |

השינויים נשמרים בטבלה `s2g_settings` ב־Neon ומתעדכנים מיד בכל האתר (קטלוג, עורך, סל, קופה, פיד XML).
