import "server-only";
import { and, desc, eq, sql as dsql } from "drizzle-orm";
import { db } from "@/db";
import { orders, paymentAttempts } from "@/db/schema";
import { markOrderPaid, noteOrderPaymentFailed } from "@/lib/orders";
import { getSettings, onlineProviders, siteUrl } from "@/lib/settings";
import { GATEWAYS, readGatewayCredentials, type Gateway, type GatewayCredentials } from "./credentials";
import { paylinkInitiate, paylinkVerify } from "./paylink";
import { telrInitiate, telrVerify } from "./telr";
import type { GatewayOrder, Initiated, Verified } from "./types";

/**
 * مسار الدفع الإلكتروني عبر بوابتَي Paylink و Telr (كلتاهما صفحة دفع مستضافة):
 *   startPayment  ← ينشئ صفحة دفع للطلب ويرجع رابطها. يجرّب البوابة الأساسية ثم الأخرى إن تعذّرت الأولى.
 *   syncOrderPayment ← يسأل البوابة عن محاولات الطلب ويعتمد الدفع أو يسجّل فشله. تستدعيه صفحة العودة،
 *                      صفحة الانتظار، والـ webhooks — فالحقيقة دائمًا من البوابة لا من المتصفح.
 */

type OrderRow = typeof orders.$inferSelect;
export const isGateway = (v: unknown): v is Gateway => GATEWAYS.includes(v as Gateway);

function initiate(gateway: Gateway, creds: GatewayCredentials, order: GatewayOrder): Promise<Initiated> {
  if (gateway === "paylink" && creds.paylink) return paylinkInitiate(creds.paylink, order);
  if (gateway === "telr" && creds.telr) return telrInitiate(creds.telr, order);
  throw new Error(`بوابة ${gateway} غير مهيأة`);
}

function verify(gateway: Gateway, creds: GatewayCredentials, ref: string): Promise<Verified> {
  if (gateway === "paylink" && creds.paylink) return paylinkVerify(creds.paylink, ref);
  if (gateway === "telr" && creds.telr) return telrVerify(creds.telr, ref);
  throw new Error(`بوابة ${gateway} غير مهيأة`);
}

/**
 * تجربة حقيقية من لوحة التحكم: ينشئ صفحة دفع صغيرة (5 ر.س، أقل مبلغ تقبله Paylink) عند البوابة ولا يدفع شيئًا.
 * التحقق من المفاتيح وحده لا يكفي: قد تُقبل المفاتيح ثم تُرفض إنشاء صفحة الدفع (باقة لا تدعم الربط، حساب غير مفعّل…)،
 * وهذا ما يظهر هنا بنص البوابة نفسه قبل أن يراه العميل.
 */
export async function testGatewayPage(gateway: Gateway): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const creds = await readGatewayCredentials();
  if (!creds[gateway]) return { ok: false, error: "المفاتيح غير محفوظة" };
  const stamp = Date.now().toString(36).toUpperCase();
  try {
    const started = await initiate(gateway, creds, {
      attemptRef: `TEST-${stamp}`,
      amountHalalas: 500,
      description: "PUFF SAUDI connection test",
      customer: { name: "Connection Test", email: null, phone: "966500000000" },
      city: "Riyadh",
      addressLine: "Riyadh",
      returnUrl: `${siteUrl()}/`,
    });
    return { ok: true, url: started.url };
  } catch (e) {
    console.error(`[payments] ${gateway} test page failed`, e);
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 400) : "خطأ غير معروف" };
  }
}

/** البوابات المتاحة الآن بالترتيب: مفعّلة في الإعدادات ومفاتيحها موجودة */
export async function availableGateways(): Promise<Gateway[]> {
  const [settings, creds] = await Promise.all([getSettings(), readGatewayCredentials()]);
  return onlineProviders(settings).filter((g) => Boolean(creds[g]));
}

export async function startPayment(order: OrderRow, opts: { avoid?: Gateway | null } = {}): Promise<{ url: string; gateway: Gateway }> {
  const [settings, creds] = await Promise.all([getSettings(), readGatewayCredentials()]);
  let candidates = onlineProviders(settings).filter((g) => Boolean(creds[g]));
  // إعادة المحاولة بعد فشل: نبدأ بالبوابة الأخرى إن وُجدت (قد يكون الخلل من البوابة نفسها)
  if (opts.avoid && candidates.length > 1) candidates = [...candidates.filter((g) => g !== opts.avoid), opts.avoid];
  if (!candidates.length) throw new Error("لا توجد بوابة دفع مفعّلة");

  const counted = await db
    .select({ c: dsql<number>`count(*)::int` })
    .from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id));
  let attempt = counted[0].c;
  const address = order.address as { city: string; shortAddress?: string; district?: string; street?: string };
  let lastError: unknown = null;

  for (const gateway of candidates) {
    attempt += 1;
    const attemptRef = `${order.number}-${attempt}`;
    try {
      const started = await initiate(gateway, creds, {
        attemptRef,
        amountHalalas: order.total,
        description: `PUFF SAUDI ${order.number}`,
        customer: { name: order.customerName, email: order.customerEmail, phone: order.customerPhone },
        city: address.city,
        addressLine: [address.shortAddress, address.district, address.street].filter(Boolean).join("، ") || address.city,
        returnUrl: `${siteUrl()}/checkout/return/${order.number}/${order.accessToken}`,
        webhookUrl: `${siteUrl()}/api/webhooks/${gateway}`,
      });
      await db.insert(paymentAttempts).values({
        orderId: order.id,
        provider: gateway,
        providerRef: started.ref,
        status: "initiated",
        amount: order.total,
        raw: { attemptRef, ...(started.raw as object) },
      });
      if (order.paymentMethod !== gateway) await db.update(orders).set({ paymentMethod: gateway, updatedAt: new Date() }).where(eq(orders.id, order.id));
      return { url: started.url, gateway };
    } catch (e) {
      lastError = e;
      console.error(`[payments] ${gateway} initiate failed for ${order.number}`, e);
      await db.insert(paymentAttempts).values({
        orderId: order.id,
        provider: gateway,
        providerRef: null,
        status: "error",
        amount: order.total,
        raw: { attemptRef, error: e instanceof Error ? e.message.slice(0, 300) : "unknown" },
      });
    }
  }
  throw lastError ?? new Error("تعذّر إنشاء صفحة الدفع");
}

export type PaymentOutcome = "paid" | "failed" | "pending";

/**
 * يتحقق من محاولات الدفع المفتوحة لهذا الطلب لدى البوابات، من الأحدث للأقدم (العميل قد يدفع على رابط أقدم).
 * يُعتمد الدفع فقط إذا قالت البوابة أنه مدفوع وطابق المبلغ والعملة ورقم محاولتنا. آمن للتكرار.
 */
export async function syncOrderPayment(order: OrderRow): Promise<PaymentOutcome> {
  if (order.paymentStatus === "paid") return "paid";
  if (order.status === "cancelled") return "failed";
  const attempts = await db
    .select()
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, order.id), eq(paymentAttempts.status, "initiated")))
    .orderBy(desc(paymentAttempts.id))
    .limit(6);
  if (!attempts.length) return order.paymentStatus === "failed" ? "failed" : "pending";

  const creds = await readGatewayCredentials();
  // حكم الطلب يتبع أحدث محاولة أمكن سؤال البوابة عنها؛ أي محاولة أقدم «مدفوعة» تحسم الأمر
  let newest: { state: "declined" | "pending"; reason: string | null } | null = null;

  for (const attempt of attempts) {
    if (!isGateway(attempt.provider) || !attempt.providerRef || !creds[attempt.provider]) continue;
    const gateway = attempt.provider;
    let result: Verified;
    try {
      result = await verify(gateway, creds, attempt.providerRef);
    } catch (e) {
      console.error(`[payments] ${gateway} verify failed for ${order.number}`, e);
      newest ??= { state: "pending", reason: null };
      continue;
    }
    if (result.state === "approved") {
      const expectedRef = (attempt.raw as { attemptRef?: string } | null)?.attemptRef;
      const refOk = Boolean(result.attemptRef) && result.attemptRef === expectedRef && result.attemptRef!.startsWith(`${order.number}-`);
      const amountOk = result.amountHalalas === attempt.amount && attempt.amount === order.total;
      const currencyOk = !result.currency || result.currency.toUpperCase() === "SAR";
      if (!refOk || !amountOk || !currencyOk) {
        // مدفوع عند البوابة لكنه لا يطابق طلبنا: لا يُعتمد، ويُترك للمراجعة اليدوية
        console.error("[payments] paid but mismatched — not accepted", { order: order.number, gateway, refOk, amountOk, currencyOk, got: result.attemptRef, amount: result.amountHalalas });
        await db.update(paymentAttempts).set({ status: "mismatch", raw: { ...(attempt.raw as object), verify: result.raw } }).where(eq(paymentAttempts.id, attempt.id));
        newest ??= { state: "pending", reason: null };
        continue;
      }
      await db.update(paymentAttempts).set({ status: "completed" }).where(eq(paymentAttempts.id, attempt.id));
      await markOrderPaid(order.id, result.transactionRef ?? attempt.providerRef, { gateway, method: result.method ?? null, ...(result.raw as object) }, gateway);
      return "paid";
    }
    if (result.state === "declined") {
      // رفض نهائي: تُغلق المحاولة فلا نسأل عنها مرة أخرى. غير النهائي يبقى مفتوحًا لأن العميل قد يدفع على الصفحة نفسها
      if (result.final) {
        await db
          .update(paymentAttempts)
          .set({ status: "declined", raw: { ...(attempt.raw as object), reason: result.reason ?? null, verify: result.raw } })
          .where(eq(paymentAttempts.id, attempt.id));
      }
      newest ??= { state: "declined", reason: result.reason ?? null };
    } else {
      newest ??= { state: "pending", reason: null };
    }
  }

  if (newest?.state === "declined") {
    await noteOrderPaymentFailed(order.id, newest.reason);
    return "failed";
  }
  if (!newest) return order.paymentStatus === "failed" ? "failed" : "pending";
  return "pending";
}

/**
 * هل وصل لهذا الطلب دفع عند البوابة لم نعتمده (مبلغ أو مرجع لا يطابق)؟ عندها لا نفتح صفحة دفع جديدة
 * حتى لا يدفع العميل مرتين — الطلب يحتاج مراجعة التاجر.
 */
export async function hasUnresolvedPayment(orderId: number): Promise<boolean> {
  const rows = await db
    .select({ id: paymentAttempts.id })
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, orderId), eq(paymentAttempts.status, "mismatch")))
    .limit(1);
  return rows.length > 0;
}

/** آخر بوابة جُرّبت لهذا الطلب — لإعادة المحاولة بالبوابة الأخرى */
export async function lastGatewayTried(orderId: number): Promise<Gateway | null> {
  const rows = await db
    .select({ provider: paymentAttempts.provider })
    .from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, orderId))
    .orderBy(desc(paymentAttempts.id))
    .limit(1);
  return isGateway(rows[0]?.provider) ? rows[0].provider : null;
}

export async function findOrderByNumber(number: string): Promise<OrderRow | null> {
  if (!/^PF\d{4,}$/.test(number)) return null;
  const rows = await db.select().from(orders).where(eq(orders.number, number)).limit(1);
  return rows[0] ?? null;
}
