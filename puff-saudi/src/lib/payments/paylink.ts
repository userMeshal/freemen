import "server-only";
import type { PaylinkCredentials } from "./credentials";
import type { GatewayOrder, Initiated, Verified } from "./types";

/**
 * Paylink (بي لينك) — المرجع: https://developer.paylink.sa
 *
 * 1) POST /api/auth بالـ API ID والمفتاح السري ← رمز دخول مؤقت (30 دقيقة).
 * 2) POST /api/addInvoice ← رقم العملية transactionNo ورابط صفحة الدفع url.
 * 3) بعد الدفع يعود العميل إلى callBackUrl. لا نثق بما في الرابط: نجلب الفاتورة بـ GET /api/getInvoice/{transactionNo}
 *    ونطابق الحالة (Paid) والمبلغ ورقم الطلب قبل اعتماد الدفع — كما يشترط توثيقهم.
 */

const base = (c: PaylinkCredentials) =>
  (process.env.PAYLINK_BASE_URL || (c.mode === "live" ? "https://restapi.paylink.sa" : "https://restpilot.paylink.sa")).replace(/\/$/, "");

export class PaylinkError extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
    this.name = "PaylinkError";
  }
}

async function call<T>(url: string, init: { method: string; token?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new PaylinkError(`تعذّر الاتصال بـ Paylink: ${e instanceof Error ? e.message : "network"}`);
  }
  const json = (await res.json().catch(() => null)) as (T & { detail?: string; title?: string }) | null;
  if (!res.ok || !json) {
    // نص Paylink نفسه مع رمز الحالة: هو ما يحتاجه التاجر ودعم Paylink لمعرفة السبب
    const said = [json?.title, json?.detail].filter((v, i, list) => v && list.indexOf(v) === i).join(" — ");
    throw new PaylinkError(`Paylink HTTP ${res.status}${said ? `: ${said}` : ""}`, res.status);
  }
  return json;
}

// رمز الدخول صالح 30 دقيقة؛ نعيد استعماله 25 دقيقة لكل زوج مفاتيح
const tokens = new Map<string, { token: string; until: number }>();

async function token(c: PaylinkCredentials, fresh = false): Promise<string> {
  const key = `${base(c)}|${c.apiId}|${c.secretKey.slice(-6)}`;
  const cached = tokens.get(key);
  if (!fresh && cached && cached.until > Date.now()) return cached.token;
  const res = await call<{ id_token?: string }>(`${base(c)}/api/auth`, {
    method: "POST",
    body: { apiId: c.apiId, secretKey: c.secretKey, persistToken: false },
  });
  if (!res.id_token) throw new PaylinkError("Paylink لم يرجع رمز الدخول");
  tokens.set(key, { token: res.id_token, until: Date.now() + 25 * 60 * 1000 });
  return res.id_token;
}

/** يعيد المحاولة مرة برمز جديد إن رُفض الرمز المحفوظ (انتهى قبل موعده أو أُعيد تشغيل الخدمة) */
async function authed<T>(c: PaylinkCredentials, run: (token: string) => Promise<T>): Promise<T> {
  try {
    return await run(await token(c));
  } catch (e) {
    if (e instanceof PaylinkError && (e.status === 401 || e.status === 403)) return run(await token(c, true));
    throw e;
  }
}

/** للتحقق من صحة المفاتيح عند حفظها من لوحة التحكم */
export async function paylinkCheckCredentials(c: PaylinkCredentials): Promise<void> {
  await token(c, true);
}

type Invoice = {
  transactionNo?: string | number;
  orderStatus?: string;
  amount?: number;
  url?: string;
  mobileUrl?: string;
  success?: boolean;
  gatewayOrderRequest?: { orderNumber?: string; currency?: string } | null;
  paymentErrors?: { errorCode?: string; errorTitle?: string; errorMessage?: string }[] | string | null;
  paymentReceipt?: { paymentMethod?: string } | null;
};

export async function paylinkInitiate(c: PaylinkCredentials, order: GatewayOrder): Promise<Initiated> {
  const amount = order.amountHalalas / 100;
  // «0500000000» كما في أمثلة توثيقهم
  const mobile = order.customer.phone.startsWith("966") ? `0${order.customer.phone.slice(3)}` : order.customer.phone;
  const invoice = await authed(c, (t) =>
    call<Invoice>(`${base(c)}/api/addInvoice`, {
      method: "POST",
      token: t,
      body: {
        orderNumber: order.attemptRef,
        amount,
        callBackUrl: order.returnUrl,
        cancelUrl: order.returnUrl,
        clientName: order.customer.name,
        clientMobile: mobile,
        ...(order.customer.email ? { clientEmail: order.customer.email } : {}),
        currency: "SAR",
        // بند واحد بمبلغ الطلب كاملًا: مجموع البنود لا يطابق الإجمالي عند وجود خصم أو شحن
        products: [{ title: order.description, price: amount, qty: 1 }],
        note: order.description,
        displayPending: true,
      },
    }),
  );
  const ref = invoice.transactionNo ? String(invoice.transactionNo) : "";
  if (!ref || !invoice.url) {
    const errors = Array.isArray(invoice.paymentErrors) ? JSON.stringify(invoice.paymentErrors).slice(0, 160) : String(invoice.paymentErrors ?? "");
    throw new PaylinkError(`Paylink لم يرجع رابط صفحة الدفع (success=${String(invoice.success)}, orderStatus=${invoice.orderStatus ?? "-"}${errors ? `, ${errors}` : ""})`);
  }
  return { ref, url: invoice.url, raw: { transactionNo: ref, orderStatus: invoice.orderStatus ?? null, url: invoice.url } };
}

export async function paylinkVerify(c: PaylinkCredentials, ref: string): Promise<Verified> {
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(ref)) return { state: "pending", amountHalalas: null, attemptRef: null, currency: null, raw: null };
  const invoice = await authed(c, (t) => call<Invoice>(`${base(c)}/api/getInvoice/${encodeURIComponent(ref)}`, { method: "GET", token: t }));
  const status = String(invoice.orderStatus ?? "").toLowerCase();
  const errors = Array.isArray(invoice.paymentErrors) ? invoice.paymentErrors : [];
  const lastError = errors[errors.length - 1];
  // الرفض عند Paylink يبقي الفاتورة Pending مع paymentErrors؛ العميل يستطيع إعادة المحاولة على الصفحة نفسها
  const state = status === "paid" ? "approved" : status === "canceled" || status === "cancelled" || errors.length ? "declined" : "pending";
  return {
    state,
    final: status === "canceled" || status === "cancelled",
    amountHalalas: typeof invoice.amount === "number" ? Math.round(invoice.amount * 100) : null,
    attemptRef: invoice.gatewayOrderRequest?.orderNumber ?? null,
    currency: invoice.gatewayOrderRequest?.currency ?? "SAR",
    method: invoice.paymentReceipt?.paymentMethod ?? null,
    reason: lastError ? [lastError.errorCode, lastError.errorTitle || lastError.errorMessage].filter(Boolean).join(" ") : null,
    // لا نحفظ بيانات العميل المكررة ولا روابط الإيصال — يكفي ما يلزم للتدقيق
    raw: { transactionNo: ref, orderStatus: invoice.orderStatus ?? null, amount: invoice.amount ?? null, paymentMethod: invoice.paymentReceipt?.paymentMethod ?? null, paymentErrors: errors.slice(-3) },
  };
}
