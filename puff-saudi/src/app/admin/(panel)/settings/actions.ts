"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { admins } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import { onlineProviders, saveSettings } from "@/lib/settings";
import { removeGatewayCredentials, savePaylinkCredentials, saveTelrCredentials } from "@/lib/payments/credentials";
import { testGatewayPage } from "@/lib/payments";
import { paylinkCheckCredentials, PaylinkError } from "@/lib/payments/paylink";
import { telrCheckCredentials, TelrError } from "@/lib/payments/telr";
import { toLatinDigits } from "@/lib/normalize";
import { PIXEL_ID_RULES, PIXEL_KEYS, type PixelIds } from "@/lib/pixel-ids";
import { addPushDevice, PushError, removePushDevice, sendPush } from "@/lib/push";
import {
  disconnectTelegram,
  linkPendingChats,
  removeTelegramChat,
  saveBotToken,
  sendTelegramTest,
  TelegramError,
} from "@/lib/telegram";
import { bool, fail, firstError, ok, sarToHalalas, str, type ActionState } from "@/lib/admin-utils";

function refresh() {
  revalidateTag("settings");
  revalidatePath("/admin/settings");
}

const urlOrEmpty = (label: string) =>
  z
    .string()
    .max(300, `${label}: الرابط طويل جدًا`)
    .refine((v) => !v || /^https:\/\/[^\s]+$/i.test(v), `${label}: اكتب رابطًا كاملًا يبدأ بـ https://`);

const storeSchema = z.object({
  storeName: z.string().min(1, "اسم المتجر مطلوب").max(80, "اسم المتجر طويل جدًا"),
  tagline: z.string().max(160, "الوصف المختصر طويل جدًا"),
  email: z.string().max(200).refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "البريد الإلكتروني غير صحيح"),
  phone: z.string().max(30).refine((v) => !v || /^\+?[\d\s-]{6,20}$/.test(v), "رقم الهاتف غير صحيح"),
  whatsapp: z.string().max(30).refine((v) => !v || /^\+?\d{8,15}$/.test(v), "رقم واتساب: أرقام فقط مع مفتاح الدولة، مثل 9665XXXXXXXX"),
  instagram: urlOrEmpty("إنستغرام"),
  tiktok: urlOrEmpty("تيك توك"),
  snapchat: urlOrEmpty("سناب شات"),
  x: urlOrEmpty("X"),
  crNumber: z.string().max(40, "السجل التجاري طويل جدًا"),
  vatNumber: z.string().max(40, "الرقم الضريبي طويل جدًا"),
  vatRate: z.coerce.number({ message: "نسبة الضريبة يجب أن تكون رقمًا" }).min(0, "نسبة الضريبة لا تقل عن 0").max(100, "نسبة الضريبة لا تزيد عن 100"),
});

export async function saveStoreInfoAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = storeSchema.safeParse({
    storeName: str(fd, "storeName"),
    tagline: str(fd, "tagline"),
    email: str(fd, "email"),
    phone: toLatinDigits(str(fd, "phone")),
    whatsapp: toLatinDigits(str(fd, "whatsapp")).replace(/[\s-]/g, ""),
    instagram: str(fd, "instagram"),
    tiktok: str(fd, "tiktok"),
    snapchat: str(fd, "snapchat"),
    x: str(fd, "x"),
    crNumber: toLatinDigits(str(fd, "crNumber")),
    vatNumber: toLatinDigits(str(fd, "vatNumber")),
    vatRate: toLatinDigits(str(fd, "vatRate")) || "0",
  });
  if (!parsed.success) return fail(firstError(parsed.error));
  await saveSettings(parsed.data);
  refresh();
  return ok("تم حفظ بيانات المتجر");
}

const PIXEL_LABELS: Record<keyof PixelIds, string> = {
  metaPixelId: "معرّف Meta Pixel يتكون من أرقام فقط",
  tiktokPixelId: "معرّف TikTok Pixel يتكون من أحرف إنجليزية وأرقام فقط",
  snapPixelId: "معرّف Snap Pixel بهذه الصيغة: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
  googleAnalyticsId: "معرّف Google Analytics يبدأ بـ G- مثل G-AB12CD34EF",
  googleAdsId: "معرّف Google Ads يبدأ بـ AW- متبوعًا بأرقام مثل AW-123456789",
  googleAdsPurchaseLabel: "تسمية تحويل الشراء في Google Ads غير صحيحة — هي الجزء الذي بعد الشرطة المائلة",
  googleTagManagerId: "معرّف Google Tag Manager يبدأ بـ GTM- مثل GTM-AB12CD3",
  xPixelId: "معرّف X Pixel أحرف إنجليزية صغيرة وأرقام مثل o1abc",
  xPurchaseEventId: "معرّف حدث الشراء في X بهذه الصيغة: tw-xxxxx-yyyyy",
  pinterestTagId: "معرّف Pinterest Tag يتكون من أرقام فقط",
};

export async function saveMarketingAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const announcement = str(fd, "announcement");
  if (announcement.length > 200) return fail("نص الشريط الإعلاني طويل جدًا (200 حرف كحد أقصى)");

  const raw = (key: keyof PixelIds) => toLatinDigits(str(fd, key)).replace(/\s+/g, "");
  // يُقبل لصق «AW-123456789/AbCdEf» كاملًا في أي من خانتَي Google Ads
  let googleAdsId = raw("googleAdsId").toUpperCase();
  let googleAdsPurchaseLabel = raw("googleAdsPurchaseLabel");
  if (googleAdsId.includes("/")) [googleAdsId, googleAdsPurchaseLabel] = [googleAdsId.split("/")[0], googleAdsPurchaseLabel || raw("googleAdsId").split("/")[1]];
  if (googleAdsPurchaseLabel.includes("/")) googleAdsPurchaseLabel = googleAdsPurchaseLabel.split("/").pop() ?? "";

  const ids: PixelIds = {
    metaPixelId: raw("metaPixelId"),
    tiktokPixelId: raw("tiktokPixelId").toUpperCase(),
    snapPixelId: raw("snapPixelId").toLowerCase(),
    googleAnalyticsId: raw("googleAnalyticsId").toUpperCase(),
    googleAdsId,
    googleAdsPurchaseLabel,
    googleTagManagerId: raw("googleTagManagerId").toUpperCase(),
    xPixelId: raw("xPixelId").toLowerCase(),
    xPurchaseEventId: raw("xPurchaseEventId").toLowerCase(),
    pinterestTagId: raw("pinterestTagId"),
  };
  for (const key of PIXEL_KEYS) {
    if (ids[key] && !PIXEL_ID_RULES[key].test(ids[key])) return fail(PIXEL_LABELS[key]);
  }
  if (ids.googleAdsPurchaseLabel && !ids.googleAdsId) return fail("أضف معرّف Google Ads (AW-…) مع تسمية التحويل");
  if (ids.xPurchaseEventId && !ids.xPixelId) return fail("أضف معرّف X Pixel مع معرّف حدث الشراء");
  if (ids.xPurchaseEventId && ids.xPixelId && !ids.xPurchaseEventId.startsWith(`tw-${ids.xPixelId}-`)) {
    return fail("معرّف حدث الشراء في X لا يخص هذا البكسل — يجب أن يبدأ بـ tw-" + ids.xPixelId + "-");
  }

  await saveSettings({ announcement, ...ids });
  refresh();
  revalidatePath("/", "layout");
  return ok("تم حفظ إعدادات الإعلان والتتبع");
}

export async function savePaymentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const codFee = sarToHalalas(str(fd, "codFee")) ?? 0;
  if (Number.isNaN(codFee) || codFee > 100_000) return fail("رسوم الدفع عند الاستلام غير صالحة");
  const codEnabled = bool(fd, "codEnabled");
  const next = await saveSettings({
    paylinkEnabled: bool(fd, "paylinkEnabled"),
    telrEnabled: bool(fd, "telrEnabled"),
    primaryGateway: str(fd, "primaryGateway") === "telr" ? "telr" : "paylink",
    codEnabled,
    codFee,
  });
  refresh();
  if (!codEnabled && !onlineProviders(next).length) {
    return ok("تم الحفظ — تنبيه: لا توجد وسيلة دفع متاحة للعملاء الآن (أضف مفاتيح Paylink أو Telr وفعّلها، أو فعّل الدفع عند الاستلام).");
  }
  return ok("تم حفظ إعدادات الدفع");
}

/* ───────── مفاتيح بوابتَي الدفع Paylink و Telr ───────── */

const gatewayMode = (fd: FormData) => (str(fd, "mode") === "live" ? "live" : "test") as "live" | "test";

/** المفاتيح تُجرَّب على البوابة قبل حفظها، فلا يُحفظ مفتاح خاطئ ثم يفشل الدفع أمام العميل */
export async function savePaylinkAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const creds = { apiId: str(fd, "apiId"), secretKey: str(fd, "secretKey"), mode: gatewayMode(fd) };
  if (!/^[A-Za-z0-9_.-]{4,80}$/.test(creds.apiId)) return fail("API ID غير صحيح — انسخه كما هو من my.paylink.sa");
  if (creds.secretKey.length < 8 || creds.secretKey.length > 200 || /\s/.test(creds.secretKey)) return fail("Secret Key غير صحيح — انسخه كاملًا بلا مسافات");
  try {
    await paylinkCheckCredentials(creds);
  } catch (e) {
    console.error("[paylink] credential check failed", e);
    return fail(
      e instanceof PaylinkError && e.status === 401
        ? `Paylink رفض المفاتيح في وضع «${creds.mode === "live" ? "التشغيل الفعلي" : "الاختبار"}». تأكد من API ID و Secret Key ومن اختيار الوضع الصحيح.`
        : "تعذّر الاتصال بـ Paylink للتحقق من المفاتيح. حاول بعد قليل.",
    );
  }
  await savePaylinkCredentials(creds);
  await saveSettings({ paylinkReady: true });
  refresh();
  return ok(`تم حفظ مفاتيح Paylink (${creds.mode === "live" ? "تشغيل فعلي" : "اختبار"}) بعد التحقق منها`);
}

export async function saveTelrAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const creds = { storeId: toLatinDigits(str(fd, "storeId")), authKey: str(fd, "authKey"), mode: gatewayMode(fd) };
  if (!/^\d{3,10}$/.test(creds.storeId)) return fail("Store ID أرقام فقط — تجده في لوحة Telr");
  if (creds.authKey.length < 6 || creds.authKey.length > 200 || /\s/.test(creds.authKey)) return fail("Authentication Key غير صحيح — انسخه كاملًا بلا مسافات");
  try {
    await telrCheckCredentials(creds);
  } catch (e) {
    console.error("[telr] credential check failed", e);
    return fail(
      e instanceof TelrError && /رفض المفاتيح/.test(e.message)
        ? "Telr رفض المفاتيح. تأكد من Store ID ومن مفتاح «Hosted Payment Page» (Authentication Key)."
        : "تعذّر الاتصال بـ Telr للتحقق من المفاتيح. حاول بعد قليل.",
    );
  }
  await saveTelrCredentials(creds);
  await saveSettings({ telrReady: true });
  refresh();
  return ok(`تم حفظ مفاتيح Telr (${creds.mode === "live" ? "تشغيل فعلي" : "اختبار"}) بعد التحقق منها`);
}

/** يجرّب إنشاء صفحة دفع فعلية عند البوابة ويعرض نص خطئها إن رفضت */
export async function testGatewayAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const gateway = str(fd, "gateway");
  if (gateway !== "paylink" && gateway !== "telr") return fail("طلب غير صحيح");
  const name = gateway === "paylink" ? "Paylink" : "Telr";
  const result = await testGatewayPage(gateway);
  if (result.ok) return ok(`نجحت التجربة: ${name} أنشأت صفحة دفع (5 ر.س تجريبية لم يُدفع منها شيء). الربط يعمل.`);
  return fail(`${name} رفضت إنشاء صفحة الدفع. ردّها بالنص: ${result.error}`);
}

export async function removeGatewayAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const gateway = str(fd, "gateway");
  if (gateway !== "paylink" && gateway !== "telr") return fail("طلب غير صحيح");
  await removeGatewayCredentials(gateway);
  await saveSettings(gateway === "paylink" ? { paylinkReady: false } : { telrReady: false });
  refresh();
  return ok(`حُذفت مفاتيح ${gateway === "paylink" ? "Paylink" : "Telr"} من المتجر`);
}

/* ───────── إشعارات الطلبات على الجوال مباشرة (Web Push) ───────── */

export async function savePushDeviceAction(
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  label: string,
): Promise<ActionState> {
  await requireAdmin();
  try {
    await addPushDevice(sub ?? {}, String(label ?? ""));
  } catch (e) {
    if (e instanceof PushError) return fail(e.message);
    console.error("[push] save device failed", e);
    return fail("تعذّر تفعيل الإشعارات على هذا الجهاز");
  }
  revalidatePath("/admin/settings");
  return ok("تم تفعيل الإشعارات على هذا الجهاز — جرّب «إرسال إشعار تجريبي»");
}

export async function removePushDeviceAction(id: string): Promise<ActionState> {
  await requireAdmin();
  if (!/^[0-9a-f]{24}$/.test(String(id))) return fail("طلب غير صحيح");
  await removePushDevice(id);
  revalidatePath("/admin/settings");
  return ok("أُوقفت الإشعارات عن الجهاز");
}

export async function testPushAction(): Promise<ActionState> {
  await requireAdmin();
  const delivered = await sendPush({
    title: "إشعار تجريبي — PUFF SAUDI",
    body: "هكذا سيصلك إشعار كل طلب جديد مع مبلغه.",
    url: "/admin/orders",
    tag: "test",
  });
  revalidatePath("/admin/settings");
  return delivered
    ? ok(`أُرسل الإشعار التجريبي إلى ${delivered} جهاز — يظهر خلال ثوانٍ`)
    : fail("لم يصل الإشعار لأي جهاز. فعّل الإشعارات على جوالك من جديد.");
}

/* ───────── إشعارات الطلبات على تيليجرام ───────── */

const telegramFail = (e: unknown, fallback: string) => {
  if (e instanceof TelegramError) return fail(e.message);
  console.error("[telegram]", e);
  return fail(fallback);
};

export async function saveTelegramTokenAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  try {
    const config = await saveBotToken(str(fd, "botToken"));
    revalidatePath("/admin/settings");
    return ok(`تم حفظ البوت @${config.botUsername} — افتحه الآن واضغط Start ثم اضغط «أكملت — اربط جوالي»`);
  } catch (e) {
    return telegramFail(e, "تعذّر حفظ رمز البوت");
  }
}

export async function linkTelegramAction(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  await requireAdmin();
  try {
    const added = await linkPendingChats();
    revalidatePath("/admin/settings");
    if (!added.length) return fail("لم نجد رسالتك بعد. افتح رابط البوت من الزر أعلاه، اضغط Start داخل تيليجرام، ثم أعد المحاولة.");
    return ok(`تم ربط: ${added.join("، ")} — وصلتك رسالة تأكيد على تيليجرام`);
  } catch (e) {
    return telegramFail(e, "تعذّر إكمال الربط");
  }
}

export async function testTelegramAction(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  await requireAdmin();
  try {
    const delivered = await sendTelegramTest();
    return delivered ? ok("أُرسل الإشعار التجريبي — تفقّد تيليجرام") : fail("لم تصل الرسالة. إن كنت حظرت البوت أو حذفت المحادثة فأعد الربط.");
  } catch (e) {
    return telegramFail(e, "تعذّر إرسال الإشعار التجريبي");
  }
}

export async function removeTelegramChatAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const id = Number(str(fd, "chatId"));
  if (!Number.isSafeInteger(id)) return fail("طلب غير صحيح");
  await removeTelegramChat(id);
  revalidatePath("/admin/settings");
  return ok("أُزيل الجوال من الإشعارات");
}

export async function disconnectTelegramAction(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  await requireAdmin();
  await disconnectTelegram();
  revalidatePath("/admin/settings");
  return ok("تم فصل تيليجرام وحذف رمز البوت من المتجر");
}

const passwordRule = z.string().min(10, "كلمة المرور يجب ألا تقل عن 10 أحرف").max(200, "كلمة المرور طويلة جدًا");

export async function changePasswordAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const current = String(fd.get("current") ?? "");
  const next = String(fd.get("next") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  const parsed = passwordRule.safeParse(next);
  if (!parsed.success) return fail(firstError(parsed.error));
  if (next !== confirm) return fail("تأكيد كلمة المرور غير مطابق");
  if (!(await verifyPassword(current, admin.passwordHash))) return fail("كلمة المرور الحالية غير صحيحة");
  if (next === current) return fail("كلمة المرور الجديدة مطابقة للحالية");
  await db
    .update(admins)
    .set({ passwordHash: await hashPassword(next) })
    .where(eq(admins.id, admin.id));
  return ok("تم تغيير كلمة المرور");
}

const adminSchema = z.object({
  email: z.string().trim().toLowerCase().email("البريد الإلكتروني غير صحيح").max(200),
  name: z.string().min(2, "اسم المدير مطلوب").max(80, "الاسم طويل جدًا"),
  password: passwordRule,
});

export async function addAdminAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = adminSchema.safeParse({
    email: str(fd, "email"),
    name: str(fd, "name"),
    password: String(fd.get("password") ?? ""),
  });
  if (!parsed.success) return fail(firstError(parsed.error));
  const exists = await db.select({ id: admins.id }).from(admins).where(eq(admins.email, parsed.data.email)).limit(1);
  if (exists.length) return fail("يوجد مدير بهذا البريد مسبقًا");
  await db.insert(admins).values({
    email: parsed.data.email,
    name: parsed.data.name,
    passwordHash: await hashPassword(parsed.data.password),
  });
  revalidatePath("/admin/settings");
  return ok(`تمت إضافة المدير ${parsed.data.email}`);
}

export async function removeAdminAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const parsed = z.coerce.number().int().positive().safeParse(fd.get("id"));
  if (!parsed.success) return fail("مدير غير صالح");
  if (parsed.data === admin.id) return fail("لا يمكنك حذف حسابك الحالي");
  await db.delete(admins).where(eq(admins.id, parsed.data));
  revalidatePath("/admin/settings");
  return ok("تم حذف المدير");
}
