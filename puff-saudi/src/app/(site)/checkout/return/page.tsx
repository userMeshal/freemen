import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { PaymentWait } from "./PaymentWait";

export const metadata: Metadata = { title: "تأكيد الدفع", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * صفحة «نتأكد من الدفع / لم يكتمل الدفع». يصلها العميل من مسار العودة (return/[number]/[token]) بعد أن
 * سُئلت البوابة ولم تؤكد الدفع بعد. الصفحة تعيد السؤال كل ثوانٍ (paymentStatusAction) وتعرض إعادة المحاولة.
 */
export default async function ReturnPage({ searchParams }: { searchParams: Promise<{ o?: string; t?: string; s?: string }> }) {
  const { o, t, s } = await searchParams;
  if (!o || !t) redirect("/");
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.number, o.toUpperCase()), eq(orders.accessToken, t)))
    .limit(1);
  const order = rows[0];
  if (!order) redirect("/");
  if (order.paymentStatus === "paid") redirect(`/order/${order.number}?t=${order.accessToken}&new=1`);

  return (
    <div className="wrap grid min-h-[100svh] place-items-center pb-20 pt-[calc(var(--header-h)+2rem)]">
      <PaymentWait number={order.number} token={order.accessToken} failedHint={s === "failed" || order.paymentStatus === "failed"} />
    </div>
  );
}
