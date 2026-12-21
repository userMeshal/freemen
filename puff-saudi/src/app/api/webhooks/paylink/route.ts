import { NextResponse } from "next/server";
import { cancelStaleUnpaidOrders } from "@/lib/orders";
import { findOrderByNumber, syncOrderPayment } from "@/lib/payments";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * إشعار الدفع من Paylink (يُضبط رابطه في my.paylink.sa ← الإعدادات). احتياط لمن دفع وأغلق المتصفح قبل العودة.
 * لا نثق بمحتوى الإشعار: نأخذ منه رقم الطلب فقط ثم نسأل Paylink نفسه عن الفاتورة بمفاتيحنا، فلا يستطيع
 * إشعار مزوّر اعتماد دفع لم يحصل.
 */
export async function POST(req: Request) {
  let body: { merchantOrderNumber?: unknown; orderNumber?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ received: true, ignored: true });
  }
  const number = String(body.merchantOrderNumber ?? body.orderNumber ?? "").split("-")[0].toUpperCase();
  const order = await findOrderByNumber(number);
  // حد لكل طلب: كل إشعار يكلّف اتصالًا بالبوابة
  if (order && (await rateLimit(`pay-hook:${order.number}`, 30, 600))) {
    await syncOrderPayment(order).catch((e) => console.error("[paylink] webhook verification failed", e));
  }
  await cancelStaleUnpaidOrders().catch(() => {});
  return NextResponse.json({ received: true });
}
