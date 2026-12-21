"use server";

import { cleanAttribution } from "@/lib/attribution";
import { resolveOrderAttribution } from "@/lib/attribution-server";
import { queueOrderNotification } from "@/lib/notify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { clientIp, getCustomer } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { normalizeSaudiPhone, normalizeShortAddress, toLatinDigits } from "@/lib/normalize";
import { CheckoutError, createOrder } from "@/lib/orders";
import { availableGateways, hasUnresolvedPayment, lastGatewayTried, startPayment, syncOrderPayment } from "@/lib/payments";
import { getSettings, onlineProvider } from "@/lib/settings";

const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .transform((v) => v.replace(/[<>]/g, ""));

const checkoutSchema = z.object({
  items: z.array(z.object({ variantId: z.number().int().positive(), qty: z.number().int().min(1).max(20) })).min(1).max(60),
  expectedTotal: z.number().int().nonnegative(),
  couponCode: z.string().trim().max(40).nullish(),
  shippingMethodId: z.number().int().positive(),
  paymentMethod: z.enum(["paylink", "telr", "cod"]),
  name: text(3, 80),
  phone: z.string().trim().max(30),
  email: z.string().trim().toLowerCase().max(120).pipe(z.email()),
  city: text(2, 60),
  shortAddress: z.string().trim().max(20),
  street: z
    .string()
    .trim()
    .max(200)
    .transform((v) => v.replace(/[<>]/g, ""))
    .optional(),
  note: z.string().trim().max(500).optional(),
  /** مصدر الزيارة كما حفظه المتصفح — يُنظَّف بـ cleanAttribution قبل الحفظ، ولا يُرفض الطلب بسببه أبدًا */
  attribution: z.unknown().optional(),
  /** لماذا لم يجد المتصفح المصدر في تخزينه (للتشخيص). غيابه يعني صفحة طلب قديمة */
  attributionDiag: z.unknown().optional(),
});

export type CheckoutInput = z.input<typeof checkoutSchema>;
export type CheckoutResult =
  | { ok: true; redirect: string; external: boolean }
  | { ok: false; error: string; code?: string; fieldErrors?: Record<string, string> };

const FIELD_LABELS: Record<string, string> = {
  name: "اكتب الاسم الكامل",
  email: "بريد إلكتروني غير صحيح",
  city: "اكتب اسم المدينة",
};

export async function placeOrderAction(input: CheckoutInput): Promise<CheckoutResult> {
  const ip = await clientIp();
  // شبكات الجوال تشارك عنوان IP واحدًا بين عملاء كثيرين (CGNAT)، فحدّ الـ IP واسع ويعمل كصمّام أمان فقط؛
  // الحماية الفعلية من التكرار المزعج تكون لكل رقم جوال (أدناه).
  if (!(await rateLimit(`checkout:${ip}`, 200, 600))) {
    return { ok: false, error: "محاولات كثيرة. انتظر قليلًا ثم أعد المحاولة." };
  }

  const parsed = checkoutSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0]);
      if (FIELD_LABELS[key] && !fieldErrors[key]) fieldErrors[key] = FIELD_LABELS[key];
    }
    return { ok: false, error: "راجع البيانات المظللة ثم أعد المحاولة.", fieldErrors };
  }
  const data = parsed.data;
  const phone = normalizeSaudiPhone(toLatinDigits(data.phone));
  const shortAddress = normalizeShortAddress(data.shortAddress);
  if (!phone || !shortAddress) {
    return {
      ok: false,
      error: "راجع البيانات المظللة ثم أعد المحاولة.",
      fieldErrors: {
        ...(phone ? {} : { phone: "رقم جوال سعودي غير صحيح (مثال: 05XXXXXXXX)" }),
        ...(shortAddress ? {} : { shortAddress: "العنوان المختصر 4 أحرف إنجليزية ثم 4 أرقام (مثال: RRRD2929)" }),
      },
    };
  }
  if (data.paymentMethod !== "cod" && onlineProvider(await getSettings()) !== data.paymentMethod) {
    return { ok: false, error: "الدفع الإلكتروني غير متاح حاليًا. حدّث الصفحة ثم أعد المحاولة.", code: "payment" };
  }

  if (!(await rateLimit(`checkout-phone:${phone}`, 8, 600))) {
    return { ok: false, error: "محاولات كثيرة بهذا الرقم. انتظر بضع دقائق ثم أعد المحاولة." };
  }

  const customer = await getCustomer();
  let order;
  try {
    order = await createOrder({
      items: data.items,
      expectedTotal: data.expectedTotal,
      couponCode: data.couponCode || null,
      shippingMethodId: data.shippingMethodId,
      paymentMethod: data.paymentMethod,
      customer: { name: data.name, phone, email: data.email },
      address: { city: data.city, shortAddress, ...(data.street ? { street: data.street } : {}) },
      note: data.note,
      loggedInCustomerId: customer?.id ?? null,
      attribution: await resolveOrderAttribution(data.attribution, data.attributionDiag, phone).catch((e) => {
        // المصدر معلومة إضافية: أي خطأ في تحديده لا يمنع الطلب
        console.error("[attribution] resolve failed", e);
        return cleanAttribution(data.attribution);
      }),
    });
  } catch (e) {
    if (e instanceof CheckoutError) return { ok: false, error: e.message, code: e.code };
    console.error("[checkout] createOrder failed", e);
    return { ok: false, error: "تعذّر إنشاء الطلب. حاول مرة أخرى." };
  }

  const orderUrl = `/order/${order.number}?t=${order.accessToken}`;
  if (data.paymentMethod === "cod") {
    // طلب الدفع عند الاستلام مؤكَّد لحظة إنشائه؛ الدفع الإلكتروني يُشعَر به عند تأكيد الدفع
    queueOrderNotification(order.id);
    return { ok: true, redirect: `${orderUrl}&new=1`, external: false };
  }
  try {
    const { url } = await startPayment(order);
    return { ok: true, redirect: url, external: true };
  } catch (e) {
    console.error("[checkout] payment initiate failed", e);
    // الطلب محفوظ — نوجّه العميل لصفحته ليعيد محاولة الدفع
    return { ok: true, redirect: `${orderUrl}&pay=error`, external: false };
  }
}

const refSchema = z.object({ number: z.string().trim().max(20), token: z.string().trim().max(80) });

async function findOrder(number: string, token: string) {
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.number, number.toUpperCase()), eq(orders.accessToken, token)))
    .limit(1);
  return rows[0] ?? null;
}

export async function retryPaymentAction(input: { number: string; token: string }): Promise<CheckoutResult> {
  const ip = await clientIp();
  const { number, token } = refSchema.parse(input);
  // الحد لكل طلب (لا لكل IP) حتى لا يتأثر العملاء الذين يتشاركون عنوان الشبكة نفسه
  if (!(await rateLimit(`pay-retry:${ip}`, 200, 600)) || !(await rateLimit(`pay-retry-order:${number.toUpperCase()}`, 8, 600)))
    return { ok: false, error: "محاولات كثيرة. انتظر قليلًا." };
  const order = await findOrder(number, token);
  if (!order) return { ok: false, error: "الطلب غير موجود." };
  if (order.paymentStatus === "paid") return { ok: true, redirect: `/order/${order.number}?t=${order.accessToken}`, external: false };
  if (order.status === "cancelled") return { ok: false, error: "هذا الطلب ملغي. أنشئ طلبًا جديدًا." };
  if (order.paymentMethod === "cod" || !(await availableGateways()).length) return { ok: false, error: "الدفع الإلكتروني غير متاح لهذا الطلب." };
  // ربما دُفع فعلًا ولم يصلنا التأكيد بعد: نسأل البوابة قبل فتح صفحة دفع جديدة حتى لا يدفع العميل مرتين
  if ((await syncOrderPayment(order).catch(() => "pending")) === "paid") {
    return { ok: true, redirect: `/order/${order.number}?t=${order.accessToken}&new=1`, external: false };
  }
  if (await hasUnresolvedPayment(order.id)) {
    return { ok: false, error: "وصلتنا عملية دفع لهذا الطلب تحتاج مراجعة. لا تدفع مرة أخرى — تواصل معنا وسنؤكد طلبك." };
  }
  try {
    const { url } = await startPayment(order, { avoid: await lastGatewayTried(order.id) });
    return { ok: true, redirect: url, external: true };
  } catch (e) {
    console.error("[checkout] retry initiate failed", e);
    return { ok: false, error: "تعذّر فتح صفحة الدفع. حاول بعد قليل." };
  }
}

export async function paymentStatusAction(input: { number: string; token: string }) {
  const { number, token } = refSchema.parse(input);
  let order = await findOrder(number, token);
  if (!order) return { found: false as const };
  // نسأل البوابة مباشرة بدل انتظار إشعارها
  if (order.paymentMethod !== "cod" && order.paymentStatus !== "paid" && order.status !== "cancelled") {
    if (await rateLimit(`pay-status:${order.number}`, 60, 300)) {
      await syncOrderPayment(order).catch((e) => console.error("[payments] status check failed", e));
      order = (await findOrder(number, token)) ?? order;
    }
  }
  return { found: true as const, paymentStatus: order.paymentStatus, status: order.status };
}
