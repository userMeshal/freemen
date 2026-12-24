/**
 * اختبار شامل لدورة المتجر على قاعدة البيانات المحلية.
 * المتطلبات: المتجر يعمل على :3000 مع البوابات الوهمية (tests/mock-paylink.mjs و tests/mock-telr.mjs) — انظر README.
 *   node tests/e2e.cjs
 */
const { chromium, devices } = require("playwright");
const pgmod = require("postgres");
const postgres = pgmod.default || pgmod;

const BASE = process.env.STORE_URL || "http://localhost:3000";
const ADMIN = { email: process.env.ADMIN_EMAIL || "admin@puff.test", password: process.env.ADMIN_PASSWORD || "PuffAdmin-2026-Test" };
const sql = postgres(process.env.DATABASE_URL || "postgres://postgres@127.0.0.1:5432/puff", { max: 1 });

let passed = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name} ${extra}`);
  }
}

// منصات التتبع: سكربتات المنصات لا تُحمَّل في بيئة الاختبار، فتبقى الأحداث في طوابير الانتظار التي ينشئها كود التهيئة — نقرؤها من هناك
const PX = {
  metaPixelId: "123456789012345",
  tiktokPixelId: "CTESTPIXEL0000000001",
  snapPixelId: "11111111-2222-3333-4444-555555555555",
  xPixelId: "o1abc",
  xPurchaseEventId: "tw-o1abc-o2xyz",
  pinterestTagId: "2612345678901",
  googleAnalyticsId: "G-TEST123456",
  googleTagManagerId: "GTM-TEST123",
};
const pixelQueues = (page) =>
  page.evaluate(() => {
    const list = (q) => Array.from(q || []).map((a) => Array.from(a));
    const dl = (window.dataLayer || []).map((x) => (Object.prototype.toString.call(x) === "[object Arguments]" ? { gtag: Array.from(x).map((v) => (v instanceof Date ? "date" : v)) } : x));
    return {
      snap: list(window.snaptr && window.snaptr.queue),
      twq: list(window.twq && window.twq.queue),
      pin: list(window.pintrk && window.pintrk.queue),
      gtag: dl.filter((x) => x && x.gtag).map((x) => x.gtag),
      gtm: dl.filter((x) => x && !x.gtag),
      fb: list(window.fbq && window.fbq.queue),
      scripts: [...document.scripts].map((el) => el.src).filter(Boolean),
    };
  });
const has = (queue, ...head) => queue.find((call) => head.every((v, i) => call[i] === v));

// خدمة الإشعارات الوهمية (tests/mock-push.mjs): المتجر يرسل لها إشعارات مشفّرة نفكّها هنا بمفتاح «الجهاز»
const nodeCrypto = require("node:crypto");
const ece = require("http_ece");
const PUSH = "http://127.0.0.1:4014";
const pushKey = nodeCrypto.createECDH("prime256v1");
pushKey.generateKeys();
const pushDevice = {
  endpoint: `${PUSH}/push/admin-phone`,
  p256dh: pushKey.getPublicKey("base64url"),
  auth: nodeCrypto.randomBytes(16).toString("base64url"),
};
async function pushMessages() {
  const raw = await (await fetch(`${PUSH}/__received`)).json();
  return raw.map((r) => ({
    headers: r.headers,
    data: JSON.parse(
      ece.decrypt(Buffer.from(r.body, "base64"), { version: "aes128gcm", privateKey: pushKey, authSecret: pushDevice.auth }).toString("utf8"),
    ),
  }));
}
async function pushWaitFor(needle) {
  for (let i = 0; i < 20; i++) {
    const hit = (await pushMessages()).find((x) => x.data.title.includes(needle));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

// خادم تيليجرام الوهمي (tests/mock-telegram.mjs)
const TG = "http://127.0.0.1:4013";
const TG_TOKEN = "123456789:AAmockTokenForLocalTestsOnly_0123456789";
const tgPush = (text, chat) => fetch(`${TG}/__push`, { method: "POST", body: JSON.stringify({ text, chat }) });
const tgMessages = async () => (await fetch(`${TG}/__sent`)).json();
async function tgWaitFor(needle) {
  for (let i = 0; i < 20; i++) {
    const hit = (await tgMessages()).find((x) => x.text.includes(needle));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

async function fillCheckout(page, { phone = "0551234567", email = "buyer@example.com" } = {}) {
  await page.fill("#f-name", "عميل تجريبي");
  await page.fill("#f-phone", phone);
  await page.fill("#f-email", email);
  await page.fill("#f-city", "الرياض");
  await page.fill("#f-shortAddress", "rrrd2929");
  await page.fill("#f-street", "حي العليا، شارع التحلية");
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, label) => {
    page.on("pageerror", (e) => errors.push(`${label}: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(`${label}: ${m.text().slice(0, 200)}`);
    });
  };

  // ─────────────── 1) لوحة التحكم: دخول + تفعيل الدفع عند الاستلام + كوبون ───────────────
  console.log("\n[1] لوحة التحكم");
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await adminCtx.grantPermissions(["notifications"], { origin: new URL(BASE).origin });
  // متصفح الاختبار لا يتصل بخدمة إشعارات حقيقية: نستبدل الاشتراك باشتراك يشير إلى الخدمة الوهمية
  await adminCtx.addInitScript((d) => {
    if (!("PushManager" in window)) return;
    const fake = {
      endpoint: d.endpoint,
      toJSON: () => ({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }),
      unsubscribe: async () => (localStorage.removeItem("fake-push"), true),
    };
    PushManager.prototype.subscribe = async () => (localStorage.setItem("fake-push", "1"), fake);
    PushManager.prototype.getSubscription = async () => (localStorage.getItem("fake-push") ? fake : null);
    Notification.requestPermission = async () => "granted";
    // المتصفح بلا واجهة يبلّغ دائمًا أن الإشعارات «مرفوضة»
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
  }, pushDevice);
  const admin = await adminCtx.newPage();
  admin.on("dialog", (dlg) => dlg.accept());
  watch(admin, "admin");
  await admin.goto(`${BASE}/admin`);
  check("غير المسجّل يُحوَّل لصفحة الدخول", admin.url().includes("/admin/login"));
  await admin.fill('input[name="email"]', ADMIN.email);
  await admin.fill('input[name="password"]', "wrong-password-123");
  await admin.click('button[type="submit"]');
  await admin.waitForTimeout(1500);
  check("كلمة مرور خاطئة تُرفض", admin.url().includes("/admin/login"));
  await admin.fill('input[name="password"]', ADMIN.password);
  await admin.click('button[type="submit"]');
  await admin.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 });
  check("دخول المدير", new URL(admin.url()).pathname === "/admin");
  check("لوحة المعلومات تُعرض", (await admin.locator("body").innerText()).includes("الطلبات"));

  // ─────────────── إشعارات الجوال المباشرة: تطبيق اللوحة + تفعيل الإشعارات ───────────────
  console.log("\n[إشعارات الجوال] التفعيل");
  await sql`delete from settings where key = 'webpush'`;
  const anon = await browser.newContext();
  const manifestRes = await anon.request.get(`${BASE}/admin-app.webmanifest`);
  check("التطبيق: ملف التعريف متاح بلا تسجيل دخول", manifestRes.status() === 200 && (await manifestRes.json()).start_url === "/admin/orders");
  check("التطبيق: ملف الإشعارات والأيقونة متاحان", (await anon.request.get(`${BASE}/admin-sw.js`)).status() === 200 && (await anon.request.get(`${BASE}/admin-icon-192.png`)).status() === 200);
  const loginHtml = await (await anon.request.get(`${BASE}/admin/login`)).text();
  check("التطبيق: صفحة الدخول تشير لتطبيق اللوحة لا لتطبيق المتجر", loginHtml.includes('href="/admin-app.webmanifest"') && !loginHtml.includes('href="/manifest.webmanifest"'), (loginHtml.match(/<link rel="manifest"[^>]*>/g) || []).join(" "));
  const homeHtml = await (await anon.request.get(`${BASE}/`)).text();
  check("التطبيق: المتجر يحتفظ بتعريفه الخاص", homeHtml.includes('href="/manifest.webmanifest"') && !homeHtml.includes("admin-app.webmanifest"));
  await anon.close();
  await admin.goto(`${BASE}/admin/settings`);
  const pushCard = admin.locator("[data-push-card]");
  await pushCard.getByRole("button", { name: /تفعيل الإشعارات على هذا الجهاز/ }).click();
  await pushCard.getByText("الإشعارات مفعّلة على هذا الجهاز").waitFor({ timeout: 15000 });
  let pushRow = (await sql`select value from settings where key = 'webpush'`)[0].value;
  check("إشعارات الجوال: الجهاز سُجّل", pushRow.devices.length === 1 && pushRow.devices[0].endpoint === pushDevice.endpoint);
  check("إشعارات الجوال: الجهاز يظهر في القائمة «هذا الجهاز»", (await pushCard.innerText()).includes("(هذا الجهاز)"));
  check("إشعارات الجوال: المفتاح الخاص لا يظهر في الصفحة", !(await admin.content()).includes(pushRow.privateKey));
  // جهاز قديم ألغى اشتراكه: الخدمة ترد 410 فيُحذف تلقائيًا عند أول إرسال
  pushRow.devices.push({ id: "0".repeat(24), endpoint: `${PUSH}/push/gone-device`, keys: pushRow.devices[0].keys, label: "جهاز قديم", addedAt: new Date().toISOString() });
  await sql`update settings set value = ${sql.json(pushRow)} where key = 'webpush'`;
  await pushCard.getByRole("button", { name: "إرسال إشعار تجريبي" }).click();
  const testPush = await pushWaitFor("إشعار تجريبي");
  check("إشعارات الجوال: الإشعار التجريبي يصل مشفّرًا ويُفك بمفتاح الجهاز", !!testPush && testPush.data.url === "/admin/orders");
  check("إشعارات الجوال: ترويسات Web Push صحيحة", !!testPush && /^vapid t=.+, k=.+/.test(testPush.headers.authorization || "") && testPush.headers["content-encoding"] === "aes128gcm" && testPush.headers.ttl === "86400" && testPush.headers.urgency === "high", testPush && JSON.stringify(testPush.headers));
  await admin.waitForTimeout(1000);
  pushRow = (await sql`select value from settings where key = 'webpush'`)[0].value;
  check("إشعارات الجوال: الجهاز الملغى حُذف تلقائيًا", pushRow.devices.length === 1 && pushRow.devices[0].endpoint === pushDevice.endpoint);

  // ─────────────── إشعارات تيليجرام: ربط البوت والجوال ───────────────
  console.log("\n[تيليجرام] ربط الإشعارات");
  await sql`delete from settings where key = 'telegram'`;
  await admin.goto(`${BASE}/admin/settings`);
  const tgCard = admin.locator("section", { hasText: "إشعارات عبر تيليجرام" });
  await tgCard.locator('input[name="botToken"]').fill("111111111:AAwrongTokenWrongTokenWrongToken_00000");
  await tgCard.getByRole("button", { name: "حفظ البوت" }).click();
  await admin.waitForTimeout(1500);
  check("تيليجرام: رمز خاطئ يُرفض", (await tgCard.innerText()).includes("لم يقبل هذا الرمز"));
  await tgCard.locator('input[name="botToken"]').fill(TG_TOKEN);
  await tgCard.getByRole("button", { name: "حفظ البوت" }).click();
  await tgCard.locator("a[data-telegram-link]").waitFor({ timeout: 10000 });
  const tgHref = await tgCard.locator("a[data-telegram-link]").getAttribute("href");
  const tgCode = (/^https:\/\/t\.me\/puff_test_bot\?start=([0-9a-f]{24})$/.exec(tgHref || "") || [])[1];
  check("تيليجرام: رابط الربط يحمل رمزًا سريًا", !!tgCode, String(tgHref));
  check("تيليجرام: رمز البوت لا يظهر في الصفحة", !(await admin.content()).includes(TG_TOKEN));
  await tgCard.getByRole("button", { name: /أكملت/ }).click();
  await admin.waitForTimeout(1500);
  check("تيليجرام: الربط قبل الضغط على Start يُنبّه", (await tgCard.innerText()).includes("لم نجد رسالتك"));
  // غريب وجد البوت وأرسل /start بلا الرمز الصحيح ← لا يُربط ، وصاحب المتجر بالرمز ← يُربط
  await tgPush("/start", { id: 999, type: "private", first_name: "غريب" });
  await tgPush("/start deadbeefdeadbeefdeadbeef", { id: 998, type: "private", first_name: "متطفل" });
  await tgPush(`/start ${tgCode}`, { id: 555, type: "private", first_name: "مشعل" });
  await tgCard.getByRole("button", { name: /أكملت/ }).click();
  await admin.waitForTimeout(2000);
  const tgRow = (await sql`select value from settings where key = 'telegram'`)[0].value;
  check("تيليجرام: رُبط صاحب الرمز فقط", tgRow.chats.length === 1 && tgRow.chats[0].id === 555, JSON.stringify(tgRow.chats));
  check("تيليجرام: الجوال المربوط يظهر في الإعدادات", (await tgCard.innerText()).includes("مشعل"));
  let tgSent = await tgMessages();
  check("تيليجرام: رسالة تأكيد الربط وصلت لصاحب الرمز فقط", tgSent.length === 1 && tgSent[0].chat_id === 555);
  await tgCard.getByRole("button", { name: "إرسال إشعار تجريبي" }).click();
  await admin.waitForTimeout(1500);
  tgSent = await tgMessages();
  check("تيليجرام: الإشعار التجريبي يصل", tgSent.length === 2 && tgSent[1].text.includes("إشعار تجريبي"));

  await admin.goto(`${BASE}/admin/settings`);
  const cod = admin.locator('input[name="codEnabled"]');
  if (!(await cod.isChecked())) await cod.check();
  await admin.fill('input[name="codFee"]', "10");
  await cod.locator("xpath=ancestor::form").locator('button[type="submit"]').click();
  await admin.waitForTimeout(1800);
  const st = (await sql`select value from settings where key='store'`)[0].value;
  check("حفظ إعدادات الدفع (COD مفعّل برسوم 10 ر.س)", st.codEnabled === true && st.codFee === 1000, JSON.stringify(st));

  // ─────────────── بوابتا الدفع Paylink و Telr: المفاتيح من اللوحة ───────────────
  console.log("\n[البوابات] ربط Paylink و Telr من اللوحة");
  await admin.goto(`${BASE}/admin/settings`);
  // تشغيل سابق قد يكون ترك مفاتيح محفوظة: نحذفها من اللوحة نفسها لتعود الحالة «غير مربوط»
  for (const gw of ["paylink", "telr"]) {
    const remove = admin.locator(`[data-gateway="${gw}"]`).getByRole("button", { name: "حذف المفاتيح" });
    if (await remove.count()) {
      await remove.click();
      await admin.locator(`[data-gateway="${gw}"]`).getByRole("button", { name: /حفظ والتحقق/ }).waitFor({ timeout: 10000 });
    }
  }
  await admin.goto(`${BASE}/admin/settings`);
  check("البوابات: قبل الربط لا يُعرض الدفع الإلكتروني كمتاح", (await admin.locator("section", { hasText: "وسائل الدفع" }).first().innerText()).includes("الدفع الإلكتروني غير متاح"));
  const plCard = admin.locator('[data-gateway="paylink"]');
  const fillPaylink = async (secret) => {
    await plCard.locator('input[name="apiId"]').fill("APP_ID_TEST");
    await plCard.locator('input[name="secretKey"]').fill(secret);
    await plCard.locator('select[name="mode"]').selectOption("test");
    await plCard.getByRole("button", { name: /حفظ والتحقق|تحديث المفاتيح/ }).click();
  };
  await fillPaylink("wrong-secret-value");
  await admin.waitForTimeout(1800);
  check("البوابات: مفتاح Paylink خاطئ يُرفض ولا يُحفظ", (await plCard.innerText()).includes("Paylink رفض المفاتيح") && !((await sql`select value from settings where key='gateways'`)[0] || { value: {} }).value.paylink);
  await fillPaylink("paylink-test-secret");
  await plCard.getByText("API ID المحفوظ").waitFor({ timeout: 10000 });
  const tlCard = admin.locator('[data-gateway="telr"]');
  await tlCard.locator('input[name="storeId"]').fill("12345");
  await tlCard.locator('input[name="authKey"]').fill("wrong-key");
  await tlCard.locator('select[name="mode"]').selectOption("test");
  await tlCard.getByRole("button", { name: /حفظ والتحقق/ }).click();
  await admin.waitForTimeout(1800);
  check("البوابات: مفتاح Telr خاطئ يُرفض", (await tlCard.innerText()).includes("Telr رفض المفاتيح"));
  await tlCard.locator('input[name="authKey"]').fill("telr-test-key");
  await tlCard.getByRole("button", { name: /حفظ والتحقق/ }).click();
  await tlCard.getByText("Store ID المحفوظ").waitFor({ timeout: 10000 });
  // تجربة فتح صفحة دفع من اللوحة: تنجح مع بوابة تعمل، وتعرض نص رفض البوابة إن رفضت
  await plCard.getByRole("button", { name: "تجربة فتح صفحة دفع" }).click();
  await plCard.getByText("نجحت التجربة").waitFor({ timeout: 10000 });
  check("البوابات: «تجربة فتح صفحة دفع» تنجح مع Paylink", true);
  await fetch("http://127.0.0.1:4010/__down?on=1");
  await plCard.getByRole("button", { name: "تجربة فتح صفحة دفع" }).click();
  await plCard.getByText("رفضت إنشاء صفحة الدفع").waitFor({ timeout: 10000 });
  check("البوابات: وعند الرفض يظهر ردّ البوابة بنصه ورمز الحالة", /Paylink HTTP 500: Service unavailable/.test(await plCard.innerText()), (await plCard.innerText()).replace(/\s+/g, " ").slice(-160));
  await fetch("http://127.0.0.1:4010/__down?on=0");
  await tlCard.getByRole("button", { name: "تجربة فتح صفحة دفع" }).click();
  await tlCard.getByText("نجحت التجربة").waitFor({ timeout: 10000 });
  check("البوابات: «تجربة فتح صفحة دفع» تنجح مع Telr", true);
  const gwRow = JSON.stringify((await sql`select value from settings where key='gateways'`)[0].value);
  check("البوابات: المفاتيح السرية محفوظة مشفّرة لا نصًا", !gwRow.includes("paylink-test-secret") && !gwRow.includes("telr-test-key") && gwRow.includes("APP_ID_TEST") && gwRow.includes("v1."), gwRow.slice(0, 160));
  const settingsHtml = await admin.content();
  check("البوابات: المفاتيح السرية لا تظهر في الصفحة", !settingsHtml.includes("paylink-test-secret") && !settingsHtml.includes("telr-test-key"));
  const stGw = (await sql`select value from settings where key='store'`)[0].value;
  check("البوابات: الحالة «مربوط» والدفع الإلكتروني صار متاحًا عبر Paylink ثم Telr", stGw.paylinkReady === true && stGw.telrReady === true && (await admin.locator("section", { hasText: "وسائل الدفع" }).first().innerText()).includes("Paylink ثم Telr"));

  // ─────────────── منصات التتبع (Pixels) من اللوحة ───────────────
  console.log("\n[البكسلات] الإعداد من اللوحة");
  const pxForm = admin.locator("form", { has: admin.locator('input[name="snapPixelId"]') });
  await pxForm.locator('input[name="snapPixelId"]').fill("not-a-pixel-id");
  await pxForm.locator('button[type="submit"]').click();
  await admin.waitForTimeout(1500);
  check("البكسلات: معرّف بصيغة خاطئة يُرفض برسالة واضحة", (await pxForm.innerText()).includes("معرّف Snap Pixel بهذه الصيغة"));
  for (const [name, value] of Object.entries(PX)) await pxForm.locator(`input[name="${name}"]`).fill(value);
  // لصق AW-…/… كاملًا في خانة المعرّف يوزَّع على الخانتين
  await pxForm.locator('input[name="googleAdsId"]').fill("aw-123456789/AbCdEfGhIj");
  await pxForm.locator('button[type="submit"]').click();
  await admin.waitForTimeout(2000);
  const pxSaved = (await sql`select value from settings where key='store'`)[0].value;
  check("البكسلات: حُفظت معرّفات المنصات كلها", Object.entries(PX).every(([k, v]) => pxSaved[k] === v), JSON.stringify(Object.fromEntries(Object.keys(PX).map((k) => [k, pxSaved[k]]))));
  check("البكسلات: Google Ads وُزّع إلى معرّف وتسمية تحويل", pxSaved.googleAdsId === "AW-123456789" && pxSaved.googleAdsPurchaseLabel === "AbCdEfGhIj", `${pxSaved.googleAdsId} | ${pxSaved.googleAdsPurchaseLabel}`);

  await sql`delete from coupons where code = 'TEST20'`;
  await admin.goto(`${BASE}/admin/coupons`);
  const couponForm = admin.locator("form").filter({ has: admin.locator('input[name="code"]') }).first();
  await couponForm.locator('input[name="code"]').fill("test20");
  await couponForm.locator('select[name="type"]').selectOption("percent");
  await couponForm.locator('input[name="value"]').fill("20");
  await couponForm.locator('button[type="submit"]').click();
  await admin.waitForTimeout(1800);
  const cp = await sql`select * from coupons where code = 'TEST20'`;
  check("إنشاء كوبون TEST20 (20%)", cp.length === 1 && cp[0].type === "percent" && cp[0].value === 20);

  // مخزون محدود لمنتج واحد عبر الإجراء الجماعي في اللوحة (لاختبار الخصم من المخزون)
  const straw = (await sql`select v.id from variants v join products p on p.id=v.product_id where p.slug='flippy-straws'`)[0];
  const setStock = async (value) => {
    await admin.goto(`${BASE}/admin/products?q=${encodeURIComponent("ماصات")}`);
    await admin.locator('input[name="ids"]').first().check();
    if (value === null) await admin.getByRole("button", { name: "اجعل المخزون غير محدود" }).click();
    else {
      await admin.fill('input[name="stock"]', String(value));
      await admin.getByRole("button", { name: "تعيين الكمية" }).click();
    }
    await admin.waitForTimeout(1800);
  };
  await setStock(3);
  check("ضبط المخزون من اللوحة (3 حبات)", (await sql`select stock from variants where id = ${straw.id}`)[0].stock === 3);

  // ─────────────── 2) المتجر (جوال): تصفح ← سلة ← كوبون ← دفع عند الاستلام ───────────────
  console.log("\n[2] المتجر — جوال: شراء بالدفع عند الاستلام");
  const mobile = await browser.newContext({ ...devices["iPhone 13"] });
  const m = await mobile.newPage();
  watch(m, "mobile");
  const cspBlocks = [];
  m.on("console", (msg) => /Content Security Policy/i.test(msg.text()) && cspBlocks.push(msg.text().slice(0, 160)));
  // الزائر يدخل من إعلان تيك توك: معرّف النقرة + وسوم UTM في الرابط
  const homeRes = await m.goto(`${BASE}/?ttclid=E2ECLICK&utm_source=tiktok&utm_medium=paid&utm_campaign=white-friday`, { waitUntil: "networkidle" });
  await m.waitForTimeout(2800);
  let px = await pixelQueues(m);
  check("البكسلات: سكربتات المنصات الست كلها في الصفحة", ["connect.facebook.net", "analytics.tiktok.com", "sc-static.net/scevent.min.js", "googletagmanager.com/gtag/js?id=G-TEST123456", "googletagmanager.com/gtm.js?id=GTM-TEST123", "static.ads-twitter.com/uwt.js", "s.pinimg.com/ct/core.js"].every((u) => px.scripts.some((src) => src.includes(u))), px.scripts.filter((u) => !u.includes("localhost")).join(" "));
  check("البكسلات: Snapchat — تهيئة وزيارة صفحة", !!has(px.snap, "init", PX.snapPixelId) && !!has(px.snap, "track", "PAGE_VIEW"), JSON.stringify(px.snap));
  check("البكسلات: Google — تهيئة Analytics و Ads", !!has(px.gtag, "config", "G-TEST123456") && !!has(px.gtag, "config", "AW-123456789"), JSON.stringify(px.gtag));
  check("البكسلات: Tag Manager — بدء الحاوية", px.gtm.some((x) => x.event === "gtm.js"));
  check("البكسلات: X — تهيئة", !!has(px.twq, "config", "o1abc"), JSON.stringify(px.twq));
  check("البكسلات: Pinterest — تحميل وزيارة صفحة", !!has(px.pin, "load", PX.pinterestTagId) && !!has(px.pin, "page"), JSON.stringify(px.pin));
  const csp = homeRes.headers()["content-security-policy"] || "";
  check("البكسلات: سياسة الأمان تسمح بنطاقات المنصات", ["sc-static.net", "*.snapchat.com", "*.googletagmanager.com", "*.google-analytics.com", "static.ads-twitter.com", "s.pinimg.com", "*.pinterest.com"].every((d) => csp.includes(d)));
  check("الرئيسية: كلمة PUFF العملاقة ظاهرة", await m.locator(".hero-word").isVisible());
  check("لا يوجد تمرير أفقي على الجوال", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  await m.goto(`${BASE}/shop`, { waitUntil: "networkidle" });
  await m.waitForTimeout(1200);
  const cards = await m.locator("article").count();
  check("المتجر يعرض المنتجات", cards >= 12, `(${cards})`);

  // منتج بمتغيرات: اختيار لون ثم إضافة
  await m.goto(`${BASE}/p/sippy-350`, { waitUntil: "networkidle" });
  await m.waitForTimeout(1500);
  const swatches = m.locator('fieldset button[aria-pressed]');
  check("صفحة المنتج: 25 لونًا", (await swatches.count()) === 25, `(${await swatches.count()})`);
  await swatches.nth(4).click();
  await m.waitForTimeout(700);
  check("تغيير اللون يحدّث الرابط", m.url().includes("?v="));
  px = await pixelQueues(m);
  check("البكسلات: عرض المنتج عند فتح الصفحة مباشرة يصل لـ Meta و TikTok", !!has(px.fb, "track", "ViewContent") && (await m.evaluate(() => Array.from(window.ttq || []).some((c) => c[0] === "track" && c[1] === "ViewContent"))), JSON.stringify(px.fb.map((c) => c.slice(0, 2))));
  check("البكسلات: عرض المنتج يُرسَل لـ Snapchat و Google و Pinterest", !!has(px.snap, "track", "VIEW_CONTENT") && !!has(px.gtag, "event", "view_item") && !!has(px.pin, "track", "pagevisit") && px.gtm.some((x) => x.event === "view_item" && x.ecommerce && x.ecommerce.items.length === 1), JSON.stringify([px.snap, px.pin]));
  await m.getByRole("button", { name: /أضف إلى السلة/ }).first().click();
  await m.waitForTimeout(1600);
  px = await pixelQueues(m);
  const snapCart = has(px.snap, "track", "ADD_CART");
  check("البكسلات: الإضافة للسلة بقيمتها (146 ر.س)", !!snapCart && snapCart[2].price === 146 && snapCart[2].currency === "SAR" && has(px.gtag, "event", "add_to_cart")[2].value === 146 && has(px.pin, "track", "addtocart")[2].value === 146, JSON.stringify(snapCart));
  check("السلة الجانبية تفتح بعد الإضافة", await m.getByRole("dialog", { name: "سلة المشتريات" }).isVisible());
  await m.getByRole("button", { name: "إغلاق السلة" }).click();
  await m.waitForTimeout(800);

  // منتج محدود المخزون (3 حبات) × 2
  await m.goto(`${BASE}/p/flippy-straws`, { waitUntil: "networkidle" });
  await m.waitForTimeout(1200);
  await m.getByRole("button", { name: "زيادة الكمية" }).first().click();
  await m.getByRole("button", { name: /أضف إلى السلة/ }).first().click();
  await m.waitForTimeout(1500);

  await m.goto(`${BASE}/cart`, { waitUntil: "networkidle" });
  await m.waitForTimeout(1500);
  check("صفحة السلة: بندان", (await m.locator("ul.divide-y > li").count()) === 2);
  await m.fill('input[aria-label="كود الخصم"]', "nope");
  await m.getByRole("button", { name: "تطبيق" }).click();
  await m.waitForTimeout(1500);
  check("كوبون خاطئ يُرفض برسالة", (await m.locator("body").innerText()).includes("الكوبون غير صحيح"));
  await m.fill('input[aria-label="كود الخصم"]', "test20");
  await m.getByRole("button", { name: "تطبيق" }).click();
  await m.waitForTimeout(1500);
  check("كوبون TEST20 يُطبَّق", (await m.locator("body").innerText()).includes("خصم 20%"));

  await m.goto(`${BASE}/checkout`, { waitUntil: "networkidle" });
  await m.waitForTimeout(2000);
  // زر الدفع بمبلغ فيه كسور (طلب عليه كوبون) كان يخرج عن عرض الجوال فيصغّر الصفحة كلها
  check("إتمام الطلب على الجوال: الصفحة بعرض الشاشة مع كوبون (لا تصغير)", await m.evaluate(() => window.innerWidth === document.documentElement.clientWidth && document.documentElement.scrollWidth <= window.innerWidth + 1), JSON.stringify(await m.evaluate(() => [window.innerWidth, document.documentElement.clientWidth, document.documentElement.scrollWidth])));
  check("وزر الدفع داخل حدود الشاشة", await m.evaluate(() => { const r = [...document.querySelectorAll('button[type="submit"]')].pop().getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth; }));
  // التحقق من الحقول
  await m.locator('button[type="submit"]').last().click();
  await m.waitForTimeout(1500);
  check("التحقق من الحقول: رسالة خطأ عند ترك البيانات فارغة", (await m.locator('[role="alert"]').count()) > 0);
  await fillCheckout(m);
  // العنوان الوطني المختصر: صيغة خاطئة تُرفض
  await m.fill("#f-shortAddress", "AB12");
  await m.locator('input[name="payment"]').last().check();
  await m.waitForTimeout(1200);
  await m.locator('button[type="submit"]').last().click();
  await m.waitForTimeout(1500);
  check("عنوان مختصر بصيغة خاطئة يُرفض", (await m.locator("body").innerText()).includes("العنوان المختصر 4 أحرف"));
  await m.fill("#f-shortAddress", "rrrd2929");
  check("حقل العنوان المختصر يحوّل الأحرف إلى كبيرة", (await m.inputValue("#f-shortAddress")) === "RRRD2929");
  // شركة الشحن: أرامكس أو سمسا
  const carriers = await m.locator('input[name="shipping"]').count();
  check("خياران لشركة الشحن (أرامكس / سمسا)", carriers === 2, `(${carriers})`);
  await m.locator('label:has(input[name="shipping"])', { hasText: "سمسا" }).click();
  await m.locator('input[name="payment"]').last().check(); // الدفع عند الاستلام
  await m.waitForTimeout(1500);
  const bodyBefore = await m.locator("aside").innerText();
  check("رسوم الدفع عند الاستلام تظهر في الملخص", bodyBefore.includes("رسوم الدفع عند الاستلام"));
  // 146 + 2×20 = 186 ، خصم 20% = 37.2 ، شحن 25 ، COD 10 → 183.80
  check("الإجمالي محسوب صحيحًا (183.80)", bodyBefore.includes("183.80"), bodyBefore.replace(/\s+/g, " ").slice(-200));
  await m.locator('button[type="submit"]').last().click();
  await m.waitForURL(/\/order\/PF\d+/, { timeout: 20000 });
  await m.waitForTimeout(2500);
  const codNumber = m.url().match(/PF\d+/)[0];
  const codOrder = (await sql`select * from orders where number = ${codNumber}`)[0];
  check(`إنشاء الطلب ${codNumber} في قاعدة البيانات`, !!codOrder);
  check("إجمالي الطلب في القاعدة 18380 هللة", codOrder.total === 18380, String(codOrder.total));
  px = await pixelQueues(m);
  const snapBuy = has(px.snap, "track", "PURCHASE");
  check("البكسلات: الشراء لـ Snapchat برقم الطلب والمبلغ", !!snapBuy && snapBuy[2].transaction_id === codNumber && snapBuy[2].price === 183.8, JSON.stringify(snapBuy));
  const gaBuy = has(px.gtag, "event", "purchase");
  check("البكسلات: الشراء لـ Google Analytics", !!gaBuy && gaBuy[2].transaction_id === codNumber && gaBuy[2].value === 183.8 && gaBuy[2].items.length === 2, JSON.stringify(gaBuy));
  const adsBuy = has(px.gtag, "event", "conversion");
  check("البكسلات: تحويل الشراء لـ Google Ads", !!adsBuy && adsBuy[2].send_to === "AW-123456789/AbCdEfGhIj" && adsBuy[2].value === 183.8 && adsBuy[2].transaction_id === codNumber, JSON.stringify(adsBuy));
  check("البكسلات: الشراء في dataLayer لـ Tag Manager", px.gtm.some((x) => x.event === "purchase" && x.ecommerce && x.ecommerce.transaction_id === codNumber && x.ecommerce.value === 183.8));
  const xBuy = has(px.twq, "event", "tw-o1abc-o2xyz");
  check("البكسلات: تحويل الشراء لـ X", !!xBuy && xBuy[2].value === 183.8 && xBuy[2].conversion_id === codNumber, JSON.stringify(px.twq));
  const pinBuy = has(px.pin, "track", "checkout");
  check("البكسلات: الشراء لـ Pinterest", !!pinBuy && pinBuy[2].order_id === codNumber && pinBuy[2].value === 183.8 && pinBuy[2].order_quantity === 3, JSON.stringify(pinBuy));
  check("البكسلات: سياسة الأمان لم تحجب أي سكربت", cspBlocks.length === 0, cspBlocks.join(" | "));
  check("المصدر: طلب من إعلان تيك توك يُكتب عليه مصدره وحملته", codOrder.source === "tiktok" && codOrder.attribution.paid === true && codOrder.attribution.via === "click_id" && codOrder.attribution.campaign === "white-friday" && codOrder.attribution.landing === "/", JSON.stringify([codOrder.source, codOrder.attribution]));
  const codPush = await pushWaitFor(codNumber);
  check("إشعارات الجوال: إشعار طلب الدفع عند الاستلام بالمبلغ", !!codPush && codPush.data.title.includes("183.80") && codPush.data.body.includes("الدفع عند الاستلام") && codPush.data.url === `/admin/orders/${codOrder.id}`, codPush && JSON.stringify(codPush.data));
  const codMsg = await tgWaitFor(codNumber);
  check("تيليجرام: إشعار طلب الدفع عند الاستلام وصل", !!codMsg);
  check("المصدر: يظهر في إشعار الجوال وفي تيليجرام", !!codPush && codPush.data.body.includes("من تيك توك · إعلان") && !!codMsg && codMsg.text.includes("المصدر: تيك توك · إعلان — white-friday"), JSON.stringify([codPush && codPush.data.body, codMsg && codMsg.text]));
  check("تيليجرام: الإشعار فيه المبلغ وطريقة الدفع ورابط الطلب", !!codMsg && codMsg.text.includes("183.80") && codMsg.text.includes("عند الاستلام") && codMsg.text.includes(`/admin/orders/${codOrder.id}`), codMsg && codMsg.text);
  check("خصم الكوبون 3720 والشحن 2500 ورسوم COD 1000", codOrder.discount === 3720 && codOrder.shipping === 2500 && codOrder.cod_fee === 1000);
  check("الجوال مخزَّن بصيغة موحدة", codOrder.customer_phone === "966551234567");
  check("العنوان المختصر والمدينة محفوظان", codOrder.address.shortAddress === "RRRD2929" && codOrder.address.city === "الرياض", JSON.stringify(codOrder.address));
  check("شركة الشحن المختارة محفوظة (سمسا)", codOrder.shipping_method_name === "سمسا", codOrder.shipping_method_name);
  const strawStock = (await sql`select stock from variants where id = ${straw.id}`)[0].stock;
  check("المخزون المحدود نقص من 3 إلى 1", strawStock === 1, String(strawStock));
  check("عدّاد الكوبون زاد", (await sql`select used_count from coupons where code='TEST20'`)[0].used_count === 1);
  check("صفحة الطلب تعرض الشكر ورقم الطلب", (await m.locator("body").innerText()).includes(codNumber));
  check("السلة فُرّغت بعد الطلب", await m.evaluate(() => JSON.parse(localStorage.getItem("puff-cart-v1")).state.items.length === 0));
  check("الطلب بدون الرمز السري غير متاح (404)", (await m.request.get(`${BASE}/order/${codNumber}`)).status() === 404);

  // تجاوز المخزون: بقي 1 فقط
  await m.goto(`${BASE}/p/flippy-straws`, { waitUntil: "networkidle" });
  await m.waitForTimeout(1200);
  check("تنبيه «بقي 1 فقط» للمخزون المنخفض", (await m.locator("body").innerText()).includes("بقي"));

  // ─────────────── 3) تتبع الطلب ───────────────
  console.log("\n[3] تتبع الطلب");
  await m.goto(`${BASE}/track`, { waitUntil: "networkidle" });
  await m.fill("#t-number", codNumber);
  await m.fill("#t-phone", "0559999999");
  await m.getByRole("button", { name: "تتبّع الطلب" }).click();
  await m.waitForTimeout(1500);
  check("التتبع برقم جوال خاطئ يُرفض", (await m.locator("body").innerText()).includes("لم نجد طلبًا"));
  await m.fill("#t-number", codNumber.replace("PF", ""));
  await m.fill("#t-phone", "+966 55 123 4567");
  await m.getByRole("button", { name: "تتبّع الطلب" }).click();
  await m.waitForURL(/\/order\/PF\d+\?t=/, { timeout: 15000 });
  check("التتبع بالبيانات الصحيحة يفتح صفحة الطلب", true);

  // ─────────────── 4) لوحة التحكم: إدارة الطلب والشحن ───────────────
  console.log("\n[4] اللوحة: إدارة الطلب");
  await admin.goto(`${BASE}/admin/orders`);
  check("الطلب يظهر في قائمة الطلبات", (await admin.locator("body").innerText()).includes(codNumber));
  check("المصدر: يظهر في قائمة الطلبات", (await admin.locator("tr", { hasText: codNumber }).innerText()).includes("تيك توك · إعلان"));
  await admin.goto(`${BASE}/admin/orders?source=tiktok`);
  check("المصدر: التصفية بالمنصة تعرض طلباتها", (await admin.locator("table").innerText()).includes(codNumber));
  await admin.goto(`${BASE}/admin/orders?source=snapchat`);
  check("المصدر: والتصفية بمنصة أخرى تخفيها", !(await admin.locator("main").innerText()).includes(codNumber));
  await admin.goto(`${BASE}/admin`);
  const srcCard = admin.locator("section", { hasText: "مصادر الطلبات" });
  check("المصدر: جدول المنصات في الرئيسية يعرض تيك توك", (await srcCard.locator("tr", { hasText: "تيك توك" }).count()) === 1, (await srcCard.innerText()).replace(/\s+/g, " ").slice(0, 200));
  await admin.goto(`${BASE}/admin/orders/${codOrder.id}`);
  await admin.waitForTimeout(800);
  const srcDetail = await admin.locator("section", { hasText: "مصدر الطلب" }).first().innerText();
  check("المصدر: صفحة الطلب تعرض المنصة والحملة", srcDetail.includes("تيك توك") && srcDetail.includes("إعلان مدفوع") && srcDetail.includes("white-friday"), srcDetail.replace(/\s+/g, " ").slice(0, 200));
  const track = admin.locator("form").filter({ has: admin.locator('input[name="carrier"]') }).first();
  check("شركة الشحن معبّأة مسبقًا في نموذج التتبع", (await track.locator('input[name="carrier"]').inputValue()) === "سمسا");
  await track.locator('input[name="number"]').fill("SMSA123456789");
  await track.locator('button[type="submit"]').first().click();
  let after;
  for (let i = 0; i < 12; i++) {
    await admin.waitForTimeout(700);
    after = (await sql`select status, tracking_number from orders where id = ${codOrder.id}`)[0];
    if (after.tracking_number) break;
  }
  check("حفظ رقم التتبع من اللوحة", after.tracking_number === "SMSA123456789", JSON.stringify(after));
  await m.reload({ waitUntil: "networkidle" });
  check("رقم التتبع يظهر للعميل في صفحة الطلب", (await m.locator("body").innerText()).includes("SMSA123456789"));

  // ─────────────── 5) سطح المكتب: الدفع الإلكتروني (Paylink أساسية، Telr بديلة) ───────────────
  console.log("\n[5] سطح المكتب: دفع إلكتروني عبر Paylink ثم Telr");
  const PAYLINK_PAGE = /127\.0\.0\.1:4010\/pay\/info\//;
  const TELR_PAGE = /127\.0\.0\.1:4011\/gateway\/process\.html/;
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const d = await desk.newPage();
  watch(d, "desktop");
  await d.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await d.waitForTimeout(3000);
  // انتقال الصفحات عبر الستارة
  await d.locator('header nav a[href="/shop"]').click();
  await d.waitForURL(/\/shop/, { timeout: 15000 });
  await d.waitForTimeout(1500);
  check("انتقال الصفحات (الستارة) يعمل", new URL(d.url()).pathname === "/shop");
  // بحث
  await d.getByRole("button", { name: "بحث" }).click();
  await d.waitForTimeout(600);
  await d.fill('input[aria-label="ابحث في المتجر"]', "بيبي بلو");
  await d.waitForTimeout(1600);
  const hits = await d.locator('[role="dialog"][aria-label="البحث"] li').count();
  check("البحث الفوري يعيد نتائج", hits > 0, `(${hits})`);
  await d.keyboard.press("Escape");
  await d.waitForTimeout(700);

  await d.goto(`${BASE}/p/coffee-450-03`, { waitUntil: "networkidle" });
  await d.waitForTimeout(1200);
  await d.getByRole("button", { name: "اشترِ الآن" }).click();
  await d.waitForURL(/\/checkout/, { timeout: 15000 });
  await d.waitForTimeout(2200);
  await fillCheckout(d, { phone: "0567654321", email: "card@example.com" });
  await d.locator('input[name="payment"]').first().check(); // دفع إلكتروني
  await d.waitForTimeout(1200);
  await d.locator('button[type="submit"]').last().click();
  await d.waitForURL(PAYLINK_PAGE, { timeout: 20000 });
  check("التحويل إلى صفحة دفع البوابة الأساسية (Paylink)", true);
  const pending = (await sql`select * from orders order by id desc limit 1`)[0];
  check("الطلب محفوظ «غير مدفوع» قبل الدفع", pending.payment_status === "unpaid" && pending.payment_method === "paylink");
  check("المصدر: زائر كتب الرابط مباشرة ← «مباشر»", pending.source === "direct" && pending.attribution.paid === false, JSON.stringify([pending.source, pending.attribution]));
  check("صفحة الدفع تعرض مبلغ الطلب", (await d.locator("body").innerText()).includes("213 SAR"));
  // رفض ثم إعادة محاولة ثم قبول
  await d.click("#decline");
  await d.waitForURL(/\/checkout\/return\?/, { timeout: 15000 });
  await d.waitForTimeout(2500);
  check("صفحة فشل الدفع تظهر", (await d.locator("body").innerText()).includes("لم تكتمل عملية الدفع"));
  check("حالة الدفع «failed» بعد الرفض", (await sql`select payment_status from orders where id=${pending.id}`)[0].payment_status === "failed");
  check("العميل لا يرى اسم البوابة في صفحة الفشل", !/paylink|telr/i.test(await d.locator("main").innerText()));
  await d.getByRole("button", { name: /إعادة محاولة الدفع/ }).click();
  await d.waitForURL(TELR_PAGE, { timeout: 20000 });
  check("إعادة المحاولة تفتح البوابة الأخرى (Telr)", true);
  await d.click("#approve");
  await d.waitForURL(/\/order\/PF\d+/, { timeout: 25000 });
  await d.waitForTimeout(2000);
  const paid = (await sql`select * from orders where id=${pending.id}`)[0];
  check("الدفع مؤكَّد عند العودة: «paid» والطلب «processing»", paid.payment_status === "paid" && paid.status === "processing", JSON.stringify([paid.payment_status, paid.status]));
  check("الطلب يسجّل البوابة التي دُفع بها فعلًا (Telr)", paid.payment_method === "telr" && !!paid.gateway_transaction_id, JSON.stringify([paid.payment_method, paid.gateway_transaction_id]));
  check("الإجمالي 188 + 25 شحن = 213 ر.س", paid.total === 21300, String(paid.total));
  await admin.goto(`${BASE}/admin/orders/${paid.id}`);
  const paidAdmin = await admin.locator("main").innerText();
  check("اللوحة: صفحة الطلب تعرض اسم البوابة ومحاولات الدفع", paidAdmin.includes("Telr") && paidAdmin.includes("paylink") && paidAdmin.includes("telr"));

  // إشعار مزوّر: يدّعي أن طلبًا لم يُدفع قد دُفع. المتجر يسأل البوابة نفسها فلا يعتمده.
  for (const [gw, req] of [
    ["paylink", { data: { amount: 1, transactionNo: "999", merchantOrderNumber: `${codNumber}-1`, orderStatus: "Paid" } }],
    ["telr", { form: { tran_cartid: `${codNumber}-1`, tran_status: "A", tran_amount: "1.00" } }],
  ]) {
    const forged = await d.request.post(`${BASE}/api/webhooks/${gw}`, req);
    check(`إشعار ${gw} مزوّر لا يعتمد الدفع`, forged.status() === 200 && (await sql`select payment_status from orders where number=${codNumber}`)[0].payment_status === "unpaid");
  }

  // ─────────────── 5ب) حالات الدفع: مبلغ مختلف، إغلاق المتصفح، تعليق، تعطل بوابة ───────────────
  console.log("\n[5ب] حالات الدفع الإلكتروني");
  const startOnlineOrder = async (phone) => {
    // نفس الزائر يعود لاحقًا من إعلان سناب شات: آخر مصدر غير مباشر هو المعتمد
    // بعد صفحات البوابة تبقى طلبات التحميل المسبق للروابط «مفتوحة» في نظر المتصفح الآلي مع أن ردودها وصلت،
    // فلا تتحقق networkidle. ننتظر اكتمال الصفحة وظهور الزر بدلها.
    await d.goto(`${BASE}/p/sippy-550-22?utm_source=snapchat&utm_medium=cpc&utm_campaign=snap-video`, { waitUntil: "load" });
    await d.getByRole("button", { name: "اشترِ الآن" }).waitFor({ timeout: 15000 });
    await d.waitForTimeout(1500);
    await d.getByRole("button", { name: "اشترِ الآن" }).click();
    await d.waitForURL(/\/checkout$/, { timeout: 15000 });
    await d.waitForTimeout(2200);
    await fillCheckout(d, { phone, email: "online@example.com" });
    await d.locator('input[name="payment"]').first().check();
    await d.waitForTimeout(1200);
    await d.locator('button[type="submit"]').last().click();
    await d.waitForURL(/127\.0\.0\.1:401[01]\//, { timeout: 20000 });
    return (await sql`select * from orders order by id desc limit 1`)[0];
  };
  const orderNow = async (id) => (await sql`select * from orders where id=${id}`)[0];

  let mo = await startOnlineOrder("0541110001");
  const mNum = mo.number;
  check("المصدر: العودة من بوابة الدفع لا تغيّر المصدر، وإعلان سناب يُسجَّل", mo.source === "snapchat" && mo.attribution.paid === true && mo.attribution.via === "utm" && mo.attribution.campaign === "snap-video", JSON.stringify([mo.source, mo.attribution]));
  // بطاقة مرفوضة
  await d.click("#decline");
  await d.waitForURL(/\/checkout\/return\?/, { timeout: 15000 });
  await d.waitForTimeout(1500);
  mo = await orderNow(mo.id);
  check("بطاقة مرفوضة: الطلب «failed» وصفحة الفشل تظهر", mo.payment_status === "failed" && (await d.locator("main").innerText()).includes("لم تكتمل عملية الدفع"), mo.payment_status);
  check("إشعارات الجوال: لا إشعار لطلب لم يُدفع", !(await pushMessages()).some((x) => x.data.title.includes(mNum)));
  check("تيليجرام: لا إشعار لطلب لم يُدفع", !(await tgMessages()).some((x) => x.text.includes(mNum)));
  // اللوحة: الطلب غير المدفوع لا يظهر في «الطلبات» بل في «سلات متروكة»
  await admin.goto(`${BASE}/admin/orders`);
  check("اللوحة: طلب لم يُدفع لا يظهر في قائمة الطلبات", !(await admin.locator("table").innerText()).includes(mNum));
  await admin.goto(`${BASE}/admin/orders?view=abandoned`);
  const abandonedRow = admin.locator("tr", { hasText: mNum });
  check("اللوحة: الطلب يظهر في «سلات متروكة»", (await abandonedRow.count()) === 1);
  check("اللوحة: رابط واتساب للعميل في السلة المتروكة", (await abandonedRow.locator('a[href="https://wa.me/966541110001"]').count()) === 1);
  await admin.goto(`${BASE}/admin/orders?view=all`);
  check("اللوحة: تبويب «الكل» يعرض الطلب أيضًا", (await admin.locator("table").innerText()).includes(mNum));
  // إعادة المحاولة ببطاقة مقبولة
  await d.getByRole("button", { name: /إعادة محاولة الدفع/ }).click();
  await d.waitForURL(/127\.0\.0\.1:401[01]\//, { timeout: 20000 });
  await d.click("#approve");
  await d.waitForURL(/\/order\/PF\d+/, { timeout: 30000 });
  await d.waitForTimeout(1500);
  mo = await orderNow(mo.id);
  check("إعادة المحاولة بدفع مقبول — «paid» و«processing»", mo.payment_status === "paid" && mo.status === "processing", JSON.stringify([mo.payment_status, mo.status]));
  const paidPush = await pushWaitFor(mNum);
  check("إشعارات الجوال: إشعار عند اكتمال الدفع الإلكتروني", !!paidPush && paidPush.data.title.includes("199") && paidPush.data.body.includes("مدفوع إلكترونيًا"), paidPush && JSON.stringify(paidPush.data));
  const paidMsg = await tgWaitFor(mNum);
  check("تيليجرام: إشعار عند اكتمال الدفع الإلكتروني", !!paidMsg && paidMsg.text.includes("199") && paidMsg.text.includes("مدفوع إلكترونيًا"), paidMsg && paidMsg.text);
  await admin.waitForTimeout(1500);
  check("إشعارات الجوال: إشعار واحد فقط للطلب", (await pushMessages()).filter((x) => x.data.title.includes(mNum)).length === 1);
  check("تيليجرام: إشعار واحد فقط للطلب", (await tgMessages()).filter((x) => x.text.includes(mNum)).length === 1);
  await admin.goto(`${BASE}/admin/orders`);
  check("اللوحة: بعد الدفع ينتقل الطلب إلى قائمة الطلبات", (await admin.locator("table").innerText()).includes(mNum));
  await admin.goto(`${BASE}/admin/orders?view=abandoned`);
  check("اللوحة: ويخرج من «سلات متروكة»", (await admin.locator("tr", { hasText: mNum }).count()) === 0);
  check("الإجمالي 174 + 25 = 199 ر.س", mo.total === 19900, String(mo.total));

  // دُفع عند البوابة مبلغ غير مبلغ الطلب: لا يُعتمد، يُعلَّم للمراجعة، ولا تُفتح للعميل صفحة دفع ثانية
  let mw = await startOnlineOrder("0541110006");
  await d.click("#approve-wrong");
  await d.waitForURL(/\/checkout\/return\?/, { timeout: 15000 });
  await d.waitForTimeout(1500);
  mw = await orderNow(mw.id);
  check("دفع بمبلغ لا يطابق الطلب لا يُعتمد", mw.payment_status !== "paid", mw.payment_status);
  check("ويُعلَّم في محاولات الدفع للمراجعة", (await sql`select count(*)::int as c from payment_attempts where order_id=${mw.id} and status='mismatch'`)[0].c === 1);
  await d.goto(`${BASE}/order/${mw.number}?t=${mw.access_token}`, { waitUntil: "load" });
  await d.getByRole("button", { name: /أكمل الدفع الآن/ }).click();
  await d.waitForTimeout(2500);
  check("ولا تُفتح للعميل صفحة دفع ثانية (حتى لا يدفع مرتين)", new URL(d.url()).pathname.startsWith("/order/") && (await d.locator("main").innerText()).includes("لا تدفع مرة أخرى"));

  // العميل يدفع ثم يغلق المتصفح قبل العودة: إشعار البوابة وحده يؤكد الطلب
  let mo2 = await startOnlineOrder("0541110002");
  await d.click("#approve-noreturn");
  await d.locator("#done").waitFor({ timeout: 10000 });
  for (let i = 0; i < 15 && mo2.payment_status !== "paid"; i++) {
    await d.waitForTimeout(700);
    mo2 = await orderNow(mo2.id);
  }
  check("Paylink: الإشعار يؤكد الدفع دون عودة العميل", mo2.payment_status === "paid" && mo2.status === "processing" && mo2.payment_method === "paylink", JSON.stringify([mo2.payment_status, mo2.status, mo2.payment_method]));

  // تعطل البوابة الأساسية: الطلب يذهب للبديلة تلقائيًا بلا خطأ أمام العميل
  await fetch("http://127.0.0.1:4010/__down?on=1");
  let mo3 = await startOnlineOrder("0541110003");
  check("تعطل Paylink: العميل يُحوَّل إلى Telr تلقائيًا", TELR_PAGE.test(d.url()) && mo3.payment_method === "telr", d.url().slice(0, 60));
  await admin.goto(`${BASE}/admin/orders/${mo3.id}`);
  check("وسبب فشلها يظهر للتاجر في صفحة الطلب بنص البوابة", (await admin.locator("section", { hasText: "محاولات الدفع" }).first().innerText()).includes("Paylink HTTP 500: Service unavailable"));
  check("والمحاولة الفاشلة مسجّلة للتاجر", (await sql`select count(*)::int as c from payment_attempts where order_id=${mo3.id} and provider='paylink' and status='error'`)[0].c === 1);
  await fetch("http://127.0.0.1:4010/__down?on=0");
  // Telr: مفوَّض لكنه معلّق للمراجعة (لم يُخصم) ← لا يُعتمد كمدفوع
  await d.click("#hold");
  await d.waitForURL(/\/checkout\/return\?/, { timeout: 15000 });
  await d.waitForTimeout(1500);
  mo3 = await orderNow(mo3.id);
  check("Telr: عملية معلّقة للمراجعة لا تُعتمد كمدفوعة", mo3.payment_status === "unpaid", mo3.payment_status);
  check("ويرى العميل أنه بانتظار التأكيد لا أنها فشلت", (await d.locator("main").innerText()).includes("نتأكد من عملية الدفع"));
  // Telr: دفع ثم إغلاق المتصفح — الإشعار (نموذج form) يؤكد
  let mo4 = await startOnlineOrder("0541110004");
  check("البوابة الأساسية عادت بعد زوال العطل", PAYLINK_PAGE.test(d.url()));
  await d.click("#cancel");
  await d.waitForURL(/\/checkout\/return\?/, { timeout: 15000 });
  await d.waitForTimeout(1500);
  check("إلغاء العميل في صفحة الدفع يعرض «لم تكتمل»", (await d.locator("main").innerText()).includes("لم تكتمل عملية الدفع"));
  await d.getByRole("button", { name: /إعادة محاولة الدفع/ }).click();
  await d.waitForURL(TELR_PAGE, { timeout: 20000 });
  await d.click("#approve-noreturn");
  await d.locator("#done").waitFor({ timeout: 10000 });
  mo4 = await orderNow(mo4.id);
  check("Telr: قبل الإشعار الطلب ما زال غير مدفوع", mo4.payment_status !== "paid");
  const telrAttempt = (await sql`select raw from payment_attempts where order_id=${mo4.id} and provider='telr' order by id desc limit 1`)[0].raw.attemptRef;
  await d.request.post(`${BASE}/api/webhooks/telr`, { form: { tran_cartid: telrAttempt, tran_status: "A", tran_store: "12345" } });
  mo4 = await orderNow(mo4.id);
  check("Telr: الإشعار يؤكد الدفع دون عودة العميل", mo4.payment_status === "paid" && mo4.payment_method === "telr", JSON.stringify([mo4.payment_status, mo4.payment_method]));

  // تغيير البوابة الأساسية من اللوحة
  await admin.goto(`${BASE}/admin/settings`);
  const payForm = admin.locator("form", { has: admin.locator('select[name="primaryGateway"]') });
  await payForm.locator('select[name="primaryGateway"]').selectOption("telr");
  await payForm.locator('button[type="submit"]').click();
  await admin.waitForTimeout(1800);
  const mo5 = await startOnlineOrder("0541110005");
  check("البوابة الأساسية من اللوحة: الطلب يبدأ بـ Telr", TELR_PAGE.test(d.url()) && mo5.payment_method === "telr");
  await payForm.locator('select[name="primaryGateway"]').selectOption("paylink");
  await payForm.locator('button[type="submit"]').click();
  await admin.waitForTimeout(1800);

  // ─────────────── 6) حساب العميل ───────────────
  console.log("\n[6] حساب العميل");
  const email = `u${Date.now()}@example.com`;
  await d.goto(`${BASE}/account/register`, { waitUntil: "load" });
  await d.fill("#a-name", "سارة التجريبية");
  await d.fill("#a-phone", `053${String(Date.now()).slice(-7)}`);
  await d.fill("#a-email", email);
  await d.fill("#a-password", "secret-pass-123");
  await d.getByRole("button", { name: "إنشاء الحساب" }).click();
  await d.waitForURL(/\/account$/, { timeout: 15000 });
  check("إنشاء حساب عميل والدخول", (await d.locator("body").innerText()).includes("طلباتي"));
  await d.getByRole("button", { name: "تسجيل الخروج" }).click();
  await d.waitForURL(`${BASE}/`, { timeout: 15000 });
  await d.goto(`${BASE}/account/login`, { waitUntil: "load" });
  await d.fill("#a-email", email);
  await d.fill("#a-password", "bad-password");
  await d.getByRole("button", { name: "تسجيل الدخول" }).click();
  await d.waitForTimeout(1500);
  check("دخول بكلمة مرور خاطئة يُرفض", (await d.locator("body").innerText()).includes("غير صحيحة"));
  check("البريد يبقى في الحقل بعد الخطأ", (await d.inputValue("#a-email")) === email);
  await d.fill("#a-password", "secret-pass-123");
  await d.getByRole("button", { name: "تسجيل الدخول" }).click();
  await d.waitForURL(/\/account$/, { timeout: 15000 });
  check("دخول العميل", true);

  // ─────────────── 7) الإلغاء يعيد المخزون ───────────────
  console.log("\n[7] إلغاء الطلب من اللوحة");
  await admin.goto(`${BASE}/admin/orders/${codOrder.id}`);
  await admin.waitForTimeout(600);
  const cancelBtn = admin.getByRole("button", { name: /إلغاء الطلب/ }).first();
  if (await cancelBtn.count()) {
    await cancelBtn.click();
    await admin.waitForTimeout(800);
    const confirm = admin.getByRole("button", { name: /تأكيد|نعم/ }).first();
    if (await confirm.count()) await confirm.click().catch(() => {});
    await admin.waitForTimeout(2000);
  }
  const cancelled = (await sql`select status from orders where id=${codOrder.id}`)[0].status;
  check("إلغاء الطلب من اللوحة", cancelled === "cancelled", cancelled);
  check("المخزون عاد إلى 3 بعد الإلغاء", (await sql`select stock from variants where id=${straw.id}`)[0].stock === 3);
  check("عدّاد الكوبون عاد إلى 0", (await sql`select used_count from coupons where code='TEST20'`)[0].used_count === 0);

  // إعادة المخزون غير محدود من اللوحة
  await setStock(null);
  check("إعادة المخزون «غير محدود» من اللوحة", (await sql`select stock from variants where id = ${straw.id}`)[0].stock === null);

  // ─────────────── مصدر الطلب عندما لا يرسله المتصفح ───────────────
  console.log("\n[المصدر] بدائل الخادم");
  const cookieOf = async (url) => {
    const ctx = await browser.newContext();
    const res = await ctx.request.get(`${BASE}${url}`);
    const set = (res.headersArray().find((h) => h.name.toLowerCase() === "set-cookie" && h.value.startsWith("puff_src=")) || {}).value || "";
    await ctx.close();
    if (!set) return null;
    // كما يقرؤها المتصفح: القيمة مشفّرة مرة واحدة
    const value = decodeURIComponent(set.split(";")[0].slice("puff_src=".length));
    return value.startsWith("{") ? JSON.parse(value) : { platform: "DOUBLE-ENCODED: " + value.slice(0, 30) };
  };
  const gCookie = await cookieOf("/shop?gclid=E2E&utm_campaign=search-brand");
  check("المصدر: الخادم يضع كوكي المصدر عند الدخول من رابط إعلان", !!gCookie && gCookie.platform === "google" && gCookie.paid === true && gCookie.campaign === "search-brand", JSON.stringify(gCookie));
  check("المصدر: سناب بحروفه ScCid", ((await cookieOf("/p/sippy-350-05?ScCid=E2E")) || {}).platform === "snapchat");
  check("المصدر: لا كوكي للزيارة العادية ولا لملفات الموقع", (await cookieOf("/shop")) === null && (await cookieOf("/icon.svg?utm_source=tiktok")) === null);

  // يطلب عميل من متصفح بحالة معيّنة ويرجع الطلب كما حُفظ
  const orderFrom = async ({ landing, init, userAgent, strip }) => {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], ...(userAgent ? { userAgent } : {}) });
    if (init) await ctx.addInitScript(init);
    const pg = await ctx.newPage();
    // «صفحة طلب قديمة»: نحذف المصدر من الطلب المرسل كأن الصفحة فُتحت قبل إضافة الميزة
    if (strip)
      await pg.route("**/checkout", (route) => {
        const req = route.request();
        if (req.method() !== "POST" || !req.postData()) return route.continue();
        try {
          const args = JSON.parse(req.postData());
          if (!args[0] || !("attributionDiag" in args[0])) return route.continue();
          delete args[0].attribution;
          delete args[0].attributionDiag;
          return route.continue({ postData: JSON.stringify(args) });
        } catch {
          return route.continue();
        }
      });
    try {
      await pg.goto(`${BASE}${landing}`, { waitUntil: "networkidle" });
      await pg.waitForTimeout(1000);
      await pg.getByRole("button", { name: /اشترِ الآن/ }).first().click();
      await pg.waitForURL(/\/checkout/, { timeout: 15000 });
      await pg.locator("#f-name").waitFor({ timeout: 15000 });
      await pg.waitForTimeout(2000);
      await fillCheckout(pg, { phone: "05" + String(Date.now()).slice(-8), email: "src@example.com" });
      await pg.locator('input[name="payment"]').last().check(); // الدفع عند الاستلام
      await pg.waitForTimeout(1200);
      await pg.locator('button[type="submit"]').last().click();
      await pg.waitForURL(/\/order\/PF\d+/, { timeout: 20000 });
      return (await sql`select source, attribution from orders where number = ${pg.url().match(/PF\d+/)[0]}`)[0];
    } catch (e) {
      return { source: "FAILED: " + e.message.split("\n")[0].slice(0, 90), attribution: {} };
    } finally {
      await ctx.close();
    }
  };
  const AD = "/p/sippy-350-05?ttclid=E2E&utm_medium=paid&utm_campaign=nostore";
  const blocked = {
    "يرمي خطأ عند لمس التخزين": () => Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("insecure", "SecurityError"); } }),
    "التخزين غير موجود": () => Object.defineProperty(window, "localStorage", { configurable: true, get() { return null; } }),
    "الكتابة في التخزين مرفوضة": () => { Storage.prototype.setItem = function () { throw new DOMException("quota", "QuotaExceededError"); }; },
  };
  for (const [name, init] of Object.entries(blocked)) {
    const o = await orderFrom({ landing: AD, init });
    check(`المصدر: متصفح «${name}» يستطيع الطلب ويُكتب مصدره`, o.source === "tiktok" && o.attribution.paid === true && o.attribution.campaign === "nostore", JSON.stringify(o));
  }
  let o = await orderFrom({ landing: AD, strip: true });
  check("المصدر: صفحة طلب قديمة — المصدر من كوكي الخادم", o.source === "tiktok" && o.attribution.paid === true && o.attribution.note === "cookie:old_client", JSON.stringify(o));
  const SNAP_UA = devices["iPhone 13"].userAgent + " Snapchat/13.5.0.42 (iPhone14,5; iOS 18.0; gzip)";
  // المتصفح نفسه يكتب الكوكي أيضًا، فنمنع الكوكيز هنا ليبقى الدليل الوحيد هو التطبيق المرسِل
  const noCookies = () => Object.defineProperty(document, "cookie", { configurable: true, get: () => "", set: () => {} });
  o = await orderFrom({ landing: "/p/sippy-350-05", userAgent: SNAP_UA, strip: true, init: noCookies });
  check("المصدر: بلا كوكي — من التطبيق الذي أُرسل منه الطلب", o.source === "snapchat" && o.attribution.note === "app:old_client", JSON.stringify(o));
  o = await orderFrom({ landing: "/p/sippy-350-05", userAgent: SNAP_UA, strip: true });
  check("المصدر: والكوكي الذي يكتبه المتصفح نفسه يكفي الخادم", o.source === "snapchat" && o.attribution.note === "cookie:old_client", JSON.stringify(o));
  o = await orderFrom({ landing: "/p/sippy-350-05", strip: true });
  check("المصدر: بلا أي دليل — «مباشر» مع السبب، لا طلب بلا مصدر", o.source === "direct" && o.attribution.note === "none:old_client", JSON.stringify(o));
  check("المصدر: لا طلب جديد بلا مصدر في هذا التشغيل", (await sql`select count(*)::int as c from orders where source is null and created_at > now() - interval '20 minutes'`)[0].c === 0);
  // «مصدر آخر» يُعرض باسمه في اللوحة
  o = await orderFrom({ landing: "/p/sippy-350-05?utm_source=chatgpt.com" });
  await admin.goto(`${BASE}/admin/orders?source=other`);
  check("المصدر: «مصدر آخر» يظهر باسمه في قائمة الطلبات", o.source === "other" && (await admin.locator("table").innerText()).includes("chatgpt.com"), JSON.stringify(o));

  // فصل تيليجرام يحذف رمز البوت من المتجر
  await admin.goto(`${BASE}/admin/settings`);
  // تفريغ خانات البكسلات يوقف المنصات
  const pxOff = admin.locator("form", { has: admin.locator('input[name="snapPixelId"]') });
  for (const name of [...Object.keys(PX), "googleAdsId", "googleAdsPurchaseLabel"]) await pxOff.locator(`input[name="${name}"]`).fill("");
  await pxOff.locator('button[type="submit"]').click();
  await admin.waitForTimeout(2000);
  const offPage = await mobile.newPage();
  await offPage.goto(`${BASE}/`, { waitUntil: "networkidle" });
  check("البكسلات: تفريغ الخانات يزيل كل السكربتات من المتجر", await offPage.evaluate(() => !window.snaptr && !window.fbq && !window.ttq && !window.twq && !window.pintrk && !window.gtag));
  await offPage.close();
  await admin.locator("[data-push-card]").getByRole("button", { name: "إيقافها على هذا الجهاز" }).click();
  await admin.locator("[data-push-card]").getByRole("button", { name: /تفعيل الإشعارات على هذا الجهاز/ }).waitFor({ timeout: 10000 });
  check("إشعارات الجوال: الإيقاف يحذف الجهاز", (await sql`select value from settings where key = 'webpush'`)[0].value.devices.length === 0);
  await admin.locator("section", { hasText: "إشعارات عبر تيليجرام" }).getByRole("button", { name: "فصل تيليجرام" }).click();
  await admin.waitForTimeout(2000);
  check("تيليجرام: الفصل يحذف رمز البوت", (await sql`select count(*)::int as c from settings where key = 'telegram'`)[0].c === 0);

  console.log(`\n${passed} ناجح، ${failures.length} فاشل`);
  if (failures.length) console.log("الفاشلة:\n - " + failures.join("\n - "));
  if (errors.length) console.log("أخطاء المتصفح:\n - " + [...new Set(errors)].slice(0, 15).join("\n - "));
  await browser.close();
  await sql.end();
  process.exit(failures.length ? 1 : 0);
})().catch(async (e) => {
  console.error("TEST CRASH", e);
  await sql.end();
  process.exit(2);
});
