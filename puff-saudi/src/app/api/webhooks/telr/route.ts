import { NextResponse } from "next/server";
import { cancelStaleUnpaidOrders } from "@/lib/orders";
import { findOrderByNumber, syncOrderPayment } from "@/lib/payments";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * إشعار العملية من Telr (نرسل رابطه مع كل طلب دفع). يصل كنموذج form فيه tran_cartid = رقم محاولتنا.
 * لا نثق بمحتواه: نأخذ منه رقم الطلب فقط ثم نسأل Telr نفسه (method=check) بمفاتيحنا.
 */
export async function POST(req: Request) {
  let cartid = "";
  try {
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("json")) {
      const json = (await req.json()) as { tran_cartid?: unknown; cartid?: unknown };
      cartid = String(json.tran_cartid ?? json.cartid ?? "");
    } else {
      cartid = String(new URLSearchParams(await req.text()).get("tran_cartid") ?? "");
    }
  } catch {
    cartid = "";
  }
  const order = await findOrderByNumber(cartid.split("-")[0].toUpperCase());
  if (order && (await rateLimit(`pay-hook:${order.number}`, 30, 600))) {
    await syncOrderPayment(order).catch((e) => console.error("[telr] webhook verification failed", e));
  }
  await cancelStaleUnpaidOrders().catch(() => {});
  return NextResponse.json({ received: true });
}
