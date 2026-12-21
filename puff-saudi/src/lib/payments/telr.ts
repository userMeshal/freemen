import "server-only";
import type { TelrCredentials } from "./credentials";
import type { GatewayOrder, Initiated, Verified } from "./types";

/**
 * Telr (تلر) — صفحة الدفع المستضافة. المرجع: https://docs.telr.com
 *
 * 1) POST /gateway/order.json بـ method=create ← مرجع الطلب order.ref ورابط صفحة الدفع order.url.
 * 2) بعد الدفع يعود العميل لأحد روابط return. لا نثق بالرابط: نسأل Telr بـ method=check عن order.ref
 *    ونطابق الحالة والمبلغ والعملة ورقم الطلب (cartid) قبل اعتماد الدفع.
 *
 * حالات الطلب عند Telr: 1 قيد الانتظار، 2 مفوَّض غير مخصوم (معلّق للمراجعة)، 3 مدفوع، ‎-1 منتهٍ، ‎-2 ملغى، ‎-3 مرفوض.
 * الأخطاء ترجع برمز HTTP 200 وفي الجسم error.message.
 */

const endpoint = () => `${(process.env.TELR_BASE_URL || "https://secure.telr.com").replace(/\/$/, "")}/gateway/order.json`;

export class TelrError extends Error {
  constructor(
    message: string,
    public note = "",
  ) {
    super(note ? `${message} (${note})` : message);
    this.name = "TelrError";
  }
}

type TelrOrder = {
  ref?: string;
  url?: string;
  cartid?: string;
  amount?: string;
  currency?: string;
  status?: { code?: number | string; text?: string };
  transaction?: { ref?: string; status?: string; code?: string; message?: string };
  paymethod?: string;
  card?: { type?: string };
};
type TelrResponse = { order?: TelrOrder; error?: { message?: string; note?: string } };

async function call(body: Record<string, unknown>): Promise<TelrResponse> {
  let res: Response;
  try {
    res = await fetch(endpoint(), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new TelrError(`تعذّر الاتصال بـ Telr: ${e instanceof Error ? e.message : "network"}`);
  }
  const json = (await res.json().catch(() => null)) as TelrResponse | null;
  if (!json) throw new TelrError(`Telr HTTP ${res.status}`);
  return json;
}

const auth = (c: TelrCredentials) => ({ store: Number(c.storeId), authkey: c.authKey });

/**
 * للتحقق من المفاتيح عند حفظها: نسأل عن طلب غير موجود. مفاتيح خاطئة ← «Request authentication failed»؛
 * أي رد آخر (مثل «الطلب غير موجود») يعني أن Telr قبل المفاتيح.
 */
export async function telrCheckCredentials(c: TelrCredentials): Promise<void> {
  const res = await call({ method: "check", ...auth(c), order: { ref: "PUFF-CREDENTIAL-CHECK" } });
  const text = `${res.error?.message ?? ""} ${res.error?.note ?? ""}`;
  if (/authenticat|E01\b/i.test(text)) throw new TelrError("Telr رفض المفاتيح", res.error?.note ?? "");
}

const split = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return { forenames: parts.slice(0, -1).join(" ") || parts[0] || "-", surname: parts.length > 1 ? parts[parts.length - 1] : "-" };
};

export async function telrInitiate(c: TelrCredentials, order: GatewayOrder): Promise<Initiated> {
  const res = await call({
    method: "create",
    ...auth(c),
    framed: 0,
    order: {
      // cartid يجب أن يكون فريدًا لكل طلب دفع، وبحد أقصى 63 حرفًا
      cartid: order.attemptRef,
      test: c.mode === "live" ? "0" : "1",
      amount: (order.amountHalalas / 100).toFixed(2),
      currency: "SAR",
      description: order.description.slice(0, 63),
    },
    return: { authorised: order.returnUrl, declined: order.returnUrl, cancelled: order.returnUrl },
    customer: {
      ref: order.customer.phone,
      ...(order.customer.email ? { email: order.customer.email } : {}),
      name: split(order.customer.name),
      address: { line1: order.addressLine.slice(0, 60), city: order.city.slice(0, 40), country: "SA" },
      phone: order.customer.phone,
    },
    // Telr يقبل روابط https العامة فقط؛ محليًا نعتمد على عودة العميل
    ...(order.webhookUrl?.startsWith("https://") ? { webhooks: [{ url: order.webhookUrl }] } : {}),
  });
  if (res.error || !res.order?.ref || !res.order.url) throw new TelrError(res.error?.message ?? "Telr لم يرجع رابط صفحة الدفع", res.error?.note ?? "");
  return { ref: res.order.ref, url: res.order.url, raw: { ref: res.order.ref } };
}

export async function telrVerify(c: TelrCredentials, ref: string): Promise<Verified> {
  if (!/^[A-Za-z0-9]{8,128}$/.test(ref)) return { state: "pending", amountHalalas: null, attemptRef: null, currency: null, raw: null };
  const res = await call({ method: "check", ...auth(c), order: { ref } });
  if (res.error || !res.order) throw new TelrError(res.error?.message ?? "Telr لم يرجع حالة الطلب", res.error?.note ?? "");
  const o = res.order;
  const code = Number(o.status?.code);
  const amount = Number(o.amount);
  return {
    // 2 = مفوَّض لكنه معلّق للمراجعة ولم يُخصم بعد: لا يُعتمد كمدفوع
    state: code === 3 ? "approved" : code === -1 || code === -2 || code === -3 ? "declined" : "pending",
    final: code < 0,
    amountHalalas: Number.isFinite(amount) ? Math.round(amount * 100) : null,
    attemptRef: o.cartid ?? null,
    currency: o.currency ?? null,
    method: o.card?.type ?? o.paymethod ?? null,
    reason: code === 3 ? null : [o.status?.text, o.transaction?.message].filter(Boolean).join(" — ") || null,
    transactionRef: o.transaction?.ref ?? null,
    raw: { ref, cartid: o.cartid ?? null, amount: o.amount ?? null, currency: o.currency ?? null, status: o.status ?? null, transaction: o.transaction ?? null, paymethod: o.paymethod ?? null },
  };
}
