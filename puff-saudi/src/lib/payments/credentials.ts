import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";

/**
 * مفاتيح بوابات الدفع (Paylink و Telr) — يدخلها التاجر من لوحة التحكم.
 *
 * تُحفظ في صف مستقل (settings.key = "gateways") لا تقرؤه واجهة المتجر، والمفتاح السري يُشفَّر (AES-256-GCM)
 * بمفتاح مشتق من AUTH_SECRET، فلا يكفي الوصول لقاعدة البيانات وحدها لقراءته. لا يُعرض السر في أي صفحة بعد حفظه.
 */

export const GATEWAYS = ["paylink", "telr"] as const;
export type Gateway = (typeof GATEWAYS)[number];
export type GatewayMode = "test" | "live";

export type PaylinkCredentials = { apiId: string; secretKey: string; mode: GatewayMode };
export type TelrCredentials = { storeId: string; authKey: string; mode: GatewayMode };
export type GatewayCredentials = { paylink: PaylinkCredentials | null; telr: TelrCredentials | null };

type Stored = {
  paylink?: { apiId: string; secret: string; mode: GatewayMode };
  telr?: { storeId: string; secret: string; mode: GatewayMode };
};

const KEY = "gateways";

function cipherKey(): Buffer {
  const secret = process.env.AUTH_SECRET || "";
  if (secret.length < 16) throw new Error("AUTH_SECRET غير مضبوط — لا يمكن حفظ مفاتيح بوابات الدفع");
  return createHash("sha256").update(`${secret}:gateway-credentials-v1`).digest();
}

function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cipherKey(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
}

function open(sealed: string): string | null {
  try {
    const [version, iv, tag, body] = sealed.split(".");
    if (version !== "v1" || !iv || !tag || !body) return null;
    const decipher = createDecipheriv("aes-256-gcm", cipherKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // تغيّر AUTH_SECRET أو عُبث بالقيمة: تُعامل كأنها غير موجودة ويعيد التاجر إدخال المفاتيح
    return null;
  }
}

async function readStored(): Promise<Stored> {
  const rows = await db.select().from(settings).where(eq(settings.key, KEY)).limit(1);
  return (rows[0]?.value ?? {}) as Stored;
}

const mode = (v: unknown): GatewayMode => (v === "live" ? "live" : "test");

/** للاختبار المحلي والتشغيل المتقدم: متغيرات البيئة تسبق ما في لوحة التحكم إن وُجدت */
function fromEnv(): Partial<GatewayCredentials> {
  const out: Partial<GatewayCredentials> = {};
  const e = process.env;
  if (e.PAYLINK_API_ID && e.PAYLINK_SECRET_KEY) out.paylink = { apiId: e.PAYLINK_API_ID, secretKey: e.PAYLINK_SECRET_KEY, mode: mode(e.PAYLINK_MODE) };
  if (e.TELR_STORE_ID && e.TELR_AUTH_KEY) out.telr = { storeId: e.TELR_STORE_ID, authKey: e.TELR_AUTH_KEY, mode: mode(e.TELR_MODE) };
  return out;
}

export async function readGatewayCredentials(): Promise<GatewayCredentials> {
  const stored = await readStored();
  const env = fromEnv();
  const paylinkSecret = stored.paylink ? open(stored.paylink.secret) : null;
  const telrSecret = stored.telr ? open(stored.telr.secret) : null;
  return {
    paylink: env.paylink ?? (stored.paylink && paylinkSecret ? { apiId: stored.paylink.apiId, secretKey: paylinkSecret, mode: mode(stored.paylink.mode) } : null),
    telr: env.telr ?? (stored.telr && telrSecret ? { storeId: stored.telr.storeId, authKey: telrSecret, mode: mode(stored.telr.mode) } : null),
  };
}

async function writeStored(next: Stored) {
  await db.insert(settings).values({ key: KEY, value: next }).onConflictDoUpdate({ target: settings.key, set: { value: next } });
}

export async function savePaylinkCredentials(c: PaylinkCredentials) {
  await writeStored({ ...(await readStored()), paylink: { apiId: c.apiId, secret: seal(c.secretKey), mode: c.mode } });
}

export async function saveTelrCredentials(c: TelrCredentials) {
  await writeStored({ ...(await readStored()), telr: { storeId: c.storeId, secret: seal(c.authKey), mode: c.mode } });
}

export async function removeGatewayCredentials(gateway: Gateway) {
  const stored = await readStored();
  delete stored[gateway];
  await writeStored(stored);
}

/** ما يُعرض في لوحة التحكم: هل المفاتيح محفوظة، المعرّف غير السري، والوضع — بلا أي سر */
export async function gatewayOverview(): Promise<Record<Gateway, { saved: boolean; id: string; mode: GatewayMode; fromEnv: boolean }>> {
  const all = await readGatewayCredentials();
  const env = fromEnv();
  return {
    paylink: { saved: Boolean(all.paylink), id: all.paylink?.apiId ?? "", mode: all.paylink?.mode ?? "test", fromEnv: Boolean(env.paylink) },
    telr: { saved: Boolean(all.telr), id: all.telr?.storeId ?? "", mode: all.telr?.mode ?? "test", fromEnv: Boolean(env.telr) },
  };
}
