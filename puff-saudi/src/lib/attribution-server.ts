import "server-only";
import { and, desc, eq, gt, isNotNull, ne } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { db } from "@/db";
import { orders } from "@/db/schema";
import {
  ATTRIBUTION_COOKIE,
  ATTRIBUTION_MAX_AGE,
  cleanAttribution,
  decodeAttributionCookie,
  pickAttribution,
  type Attribution,
} from "@/lib/attribution";

export async function resolveOrderAttribution(clientInput: unknown, diag: unknown, phone: string): Promise<Attribution> {
  const client = cleanAttribution(clientInput);
  const [jar, head] = await Promise.all([cookies(), headers()]);
  const cookie = decodeAttributionCookie(jar.get(ATTRIBUTION_COOKIE)?.value);
  const userAgent = head.get("user-agent") ?? "";

  let previous: Attribution | null = null;
  if (!client && !(cookie && cookie.platform !== "direct")) {
    const rows = await db
      .select({ attribution: orders.attribution })
      .from(orders)
      .where(
        and(
          eq(orders.customerPhone, phone),
          isNotNull(orders.source),
          ne(orders.source, "direct"),
          gt(orders.createdAt, new Date(Date.now() - ATTRIBUTION_MAX_AGE * 1000)),
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(1);
    previous = rows[0]?.attribution ?? null;
  }
  return pickAttribution({ client, diag: typeof diag === "string" ? diag : undefined, cookie, userAgent, previous });
}
