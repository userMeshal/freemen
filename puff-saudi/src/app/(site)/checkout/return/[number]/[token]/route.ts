import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { syncOrderPayment } from "@/lib/payments";
import { siteUrl } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * عودة العميل من صفحة الدفع (Paylink أو Telr). الرابط لا يحمل نتيجة: نسأل البوابة عن محاولات هذا الطلب،
 * فإن أكدت الدفع وطابق المبلغ يُعتمد ويذهب العميل لصفحة طلبه، وإلا لصفحة «لم تكتمل عملية الدفع».
 * المسار بلا معاملات (?…) عمدًا لأن البوابات تضيف معاملاتها للرابط بطرق مختلفة.
 */
async function handle(_req: Request, ctx: { params: Promise<{ number: string; token: string }> }) {
  const { number, token } = await ctx.params;
  const home = siteUrl();
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.number, number.toUpperCase()), eq(orders.accessToken, token)))
    .limit(1);
  const order = rows[0];
  if (!order) return NextResponse.redirect(`${home}/`, 303);

  const outcome = await syncOrderPayment(order).catch((e) => {
    console.error("[payments] return verification failed", e);
    return "pending" as const;
  });
  if (outcome === "paid") return NextResponse.redirect(`${home}/order/${order.number}?t=${order.accessToken}&new=1`, 303);
  return NextResponse.redirect(`${home}/checkout/return?o=${order.number}&t=${order.accessToken}${outcome === "failed" ? "&s=failed" : ""}`, 303);
}

// بعض البوابات تعيد العميل بطلب POST
export { handle as GET, handle as POST };
