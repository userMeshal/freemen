/**
 * فحص كشف مصدر الطلب (lib/attribution.ts):  npx tsx tests/attribution.test.ts
 */
import assert from "node:assert/strict";
import { cleanAttribution, decodeAttributionCookie, detectAttribution, encodeAttributionCookie, pickAttribution, sourceText } from "../src/lib/attribution";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const d = (url: string, referrer = "", userAgent = IPHONE) => detectAttribution({ url: `https://puffsa.com${url}`, referrer, userAgent, ownHost: "puffsa.com" });

// معرّفات النقرات
assert.deepEqual([d("/p/a?ttclid=abc").platform, d("/p/a?ttclid=abc").paid, d("/p/a?ttclid=abc").via], ["tiktok", true, "click_id"]);
assert.equal(d("/?ScCid=xyz").platform, "snapchat");
assert.equal(d("/?gclid=1").platform, "google");
assert.equal(d("/?gbraid=1").paid, true);
assert.equal(d("/?twclid=1").platform, "x");
assert.equal(d("/?epik=1").platform, "pinterest");
// fbclid يأتي مع المنشورات العادية أيضًا: المنصة ميتا لكن «إعلان» فقط إن قال UTM ذلك
assert.deepEqual([d("/?fbclid=1").platform, d("/?fbclid=1").paid], ["meta", false]);
assert.equal(d("/?fbclid=1&utm_medium=paid_social").paid, true);
// معرّف النقرة أقوى من UTM المتعارض
assert.equal(d("/?ttclid=1&utm_source=facebook").platform, "tiktok");

// UTM
const utm = d("/shop?utm_source=Snapchat&utm_medium=cpc&utm_campaign=white-friday&utm_content=video1");
assert.deepEqual([utm.platform, utm.paid, utm.via, utm.campaign, utm.content, utm.landing], ["snapchat", true, "utm", "white-friday", "video1", "/shop"]);
assert.deepEqual([d("/?utm_source=ig&utm_medium=bio").platform, d("/?utm_source=ig&utm_medium=bio").paid], ["meta", false]);
assert.deepEqual([d("/?utm_source=newsletter").platform, d("/?utm_source=newsletter").source], ["other", "newsletter"]);
// «ads» كلمة مستقلة فقط
assert.equal(d("/?utm_source=x&utm_medium=broadcast").paid, false);

// متصفح التطبيق بلا أي معاملات
assert.deepEqual([d("/", "", IPHONE + " musical_ly_38.0.0 BytedanceWebview").platform, d("/", "", IPHONE + " musical_ly_38.0.0").via], ["tiktok", "app"]);
assert.equal(d("/", "", IPHONE + " Instagram 350.0.0").platform, "meta");
assert.equal(d("/", "", IPHONE + " Snapchat/13.0").platform, "snapchat");

// الموقع المُحيل
assert.deepEqual([d("/", "https://www.google.com.sa/").platform, d("/", "https://www.google.com.sa/").paid], ["google", false]);
assert.equal(d("/", "https://l.instagram.com/?u=x").platform, "meta");
assert.equal(d("/", "https://t.co/abc").platform, "x");
assert.deepEqual([d("/", "https://example.org/blog").platform, d("/", "https://example.org/blog").referrer], ["other", "example.org"]);
// التنقل داخل المتجر نفسه ليس مصدرًا
assert.equal(d("/cart", "https://puffsa.com/shop").platform, "direct");
assert.equal(d("/").platform, "direct");

// التنظيف على الخادم
assert.equal(cleanAttribution({ platform: "hacker" }), null);
assert.equal(cleanAttribution("tiktok"), null);
const cleaned = cleanAttribution({ platform: "tiktok", paid: "yes", via: "zzz", campaign: "<script>x</script>" + "a".repeat(300), landing: "https://evil.example", extra: 1, at: "not-a-date" });
assert.deepEqual([cleaned?.paid, cleaned?.via, cleaned?.landing, cleaned?.at, "extra" in (cleaned ?? {})], [false, "none", undefined, undefined, false]);
assert.ok(cleaned?.campaign && !/[<>]/.test(cleaned.campaign) && cleaned.campaign.length <= 120);

// تطبيقات أندرويد ترسل المُحيل باسم الحزمة
assert.deepEqual([d("/", "android-app://com.zhiliaoapp.musically/", "Mozilla/5.0 (Linux; Android 14)").platform, d("/", "android-app://com.zhiliaoapp.musically/", "Mozilla/5.0 (Linux; Android 14)").via], ["tiktok", "app"]);
assert.equal(d("/", "android-app://com.snapchat.android/", "Mozilla/5.0 (Linux; Android 14)").platform, "snapchat");

// الكوكي: يُقرأ ما كُتب، ويُرفض القديم والتالف
const now = new Date().toISOString();
const cookie = encodeAttributionCookie({ platform: "google", paid: true, via: "click_id", at: now });
assert.equal(decodeAttributionCookie(cookie)?.platform, "google");
assert.equal(decodeAttributionCookie(encodeAttributionCookie({ platform: "google", paid: true, via: "click_id", at: new Date(Date.now() - 31 * 864e5).toISOString() })), null);
// مشفّرة مرتين (كتبها الخادم وقرأها المتصفح) أو غير مشفّرة (قرأها الخادم)
assert.equal(decodeAttributionCookie(encodeURIComponent(cookie))?.platform, "google");
assert.equal(decodeAttributionCookie(decodeURIComponent(cookie))?.platform, "google");
assert.equal(decodeAttributionCookie("%7Bnot-json"), null);
assert.equal(decodeAttributionCookie(undefined), null);

// اختيار المصدر عند إنشاء الطلب
const TT = { platform: "tiktok" as const, paid: true, via: "click_id" as const, at: now };
const DIRECT = { platform: "direct" as const, paid: false, via: "none" as const, at: now };
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1";
const pick = (o: Partial<Parameters<typeof pickAttribution>[0]>) => pickAttribution({ client: null, diag: "empty", cookie: null, userAgent: SAFARI, previous: null, ...o });
// ما أرسله المتصفح هو الأصل، بلا ملاحظة
assert.deepEqual(pick({ client: TT, cookie: { ...TT, platform: "snapchat" } }), TT);
// المتصفح لم يرسل شيئًا: كوكي الخادم
assert.deepEqual([pick({ cookie: TT }).platform, pick({ cookie: TT }).paid, pick({ cookie: TT }).note], ["tiktok", true, "cookie:empty"]);
// صفحة طلب قديمة لا ترسل سبب الغياب
assert.equal(pick({ cookie: TT, diag: undefined }).note, "cookie:old_client");
// لا كوكي: التطبيق الذي أُرسل منه الطلب
assert.deepEqual([pick({ userAgent: SAFARI + " Snapchat/13.5" }).platform, pick({ userAgent: SAFARI + " Snapchat/13.5" }).note], ["snapchat", "app:empty"]);
// ثم آخر طلب للعميل نفسه
assert.deepEqual([pick({ previous: { ...TT, note: "cookie:empty" } }).platform, pick({ previous: { ...TT, note: "cookie:empty" } }).note], ["tiktok", "previous_order:empty"]);
// لا دليل إطلاقًا: «مباشر» مع سبب مكتوب — لا يبقى طلب بلا مصدر
assert.deepEqual([pick({ diag: "storage_error" }).platform, pick({ diag: "storage_error" }).note], ["direct", "none:storage_error"]);
// المتصفح قال «مباشر»: يُعتمد، إلا إذا وُجد دليل أقوى
assert.deepEqual(pick({ client: DIRECT, diag: "ok" }), DIRECT);
assert.deepEqual([pick({ client: DIRECT, diag: "ok", cookie: TT }).platform, pick({ client: DIRECT, diag: "ok", cookie: TT }).note], ["tiktok", "cookie:ok"]);
assert.equal(pick({ client: DIRECT, diag: "ok", previous: TT }).platform, "direct");
// سبب غير معروف من متصفح معبوث به لا يُكتب كما هو
assert.equal(pick({ diag: "<script>" }).note, "none:unknown");

// «مصدر آخر» يُعرض باسمه
assert.equal(sourceText({ platform: "other", paid: false, source: "chatgpt.com" }, true), "chatgpt.com");
assert.equal(sourceText({ platform: "tiktok", paid: true }, true), "تيك توك · إعلان");
assert.equal(sourceText(null), "غير معروف");
console.log("✓ attribution: كل الفحوص نجحت");
