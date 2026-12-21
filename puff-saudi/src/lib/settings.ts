import "server-only";
import { unstable_cache } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";

export type StoreSettings = {
  storeName: string;
  tagline: string;
  email: string;
  phone: string;
  whatsapp: string;
  instagram: string;
  tiktok: string;
  snapchat: string;
  x: string;
  crNumber: string;
  vatNumber: string;
  /** نسبة الضريبة المضمّنة في الأسعار */
  vatRate: number;
  announcement: string;
  metaPixelId: string;
  tiktokPixelId: string;
  /** Snapchat Pixel ID (بصيغة UUID) */
  snapPixelId: string;
  /** Google Analytics 4 — G-XXXXXXX */
  googleAnalyticsId: string;
  /** Google Ads — AW-XXXXXXXXX ، وتسمية تحويل الشراء (الجزء بعد الشرطة المائلة) */
  googleAdsId: string;
  googleAdsPurchaseLabel: string;
  /** Google Tag Manager — GTM-XXXXXXX */
  googleTagManagerId: string;
  /** X (تويتر) Pixel ID ، ومعرّف حدث الشراء tw-xxxxx-yyyyy */
  xPixelId: string;
  xPurchaseEventId: string;
  /** Pinterest Tag ID */
  pinterestTagId: string;
  /** بوابتا الدفع الإلكتروني. المفاتيح نفسها تُحفظ مشفّرة خارج هذه الإعدادات (lib/payments/credentials.ts) */
  paylinkEnabled: boolean;
  telrEnabled: boolean;
  /** البوابة التي يبدأ بها الدفع؛ الأخرى بديل تلقائي إن تعذّرت الأولى أو عند إعادة المحاولة */
  primaryGateway: "paylink" | "telr";
  /** هل مفاتيح البوابة محفوظة وصالحة — يضبطها الخادم عند حفظ المفاتيح أو حذفها */
  paylinkReady: boolean;
  telrReady: boolean;
  codEnabled: boolean;
  /** رسوم الدفع عند الاستلام بالهللة */
  codFee: number;
};

export const DEFAULT_SETTINGS: StoreSettings = {
  storeName: "PUFF SAUDI",
  tagline: "أكواب بف — لونك، مزاجك، مشروبك",
  email: "",
  phone: "",
  whatsapp: "",
  instagram: "",
  tiktok: "",
  snapchat: "",
  x: "",
  crNumber: "",
  vatNumber: "",
  vatRate: 15,
  announcement: "",
  metaPixelId: "",
  tiktokPixelId: "",
  snapPixelId: "",
  googleAnalyticsId: "",
  googleAdsId: "",
  googleAdsPurchaseLabel: "",
  googleTagManagerId: "",
  xPixelId: "",
  xPurchaseEventId: "",
  pinterestTagId: "",
  paylinkEnabled: true,
  telrEnabled: true,
  primaryGateway: "paylink",
  paylinkReady: false,
  telrReady: false,
  codEnabled: false,
  codFee: 0,
};

async function readSettings(): Promise<StoreSettings> {
  const rows = await db.select().from(settings).where(eq(settings.key, "store")).limit(1);
  const value = (rows[0]?.value ?? {}) as Partial<StoreSettings>;
  return { ...DEFAULT_SETTINGS, ...value };
}

const getCachedSettings = unstable_cache(readSettings, ["store-settings"], {
  tags: ["settings"],
  revalidate: 3600,
});

/**
 * القيم الافتراضية تُدمج بعد القراءة من الكاش أيضًا: الكاش يبقى بين النشرات، فقيمة خُزّنت قبل إضافة
 * إعداد جديد لا تحتوي عليه — بدون هذا الدمج يظهر الإعداد الجديد كأنه «مطفأ» حتى تنتهي مدة الكاش.
 */
export async function getSettings(): Promise<StoreSettings> {
  return { ...DEFAULT_SETTINGS, ...(await getCachedSettings()) };
}

export async function saveSettings(patch: Partial<StoreSettings>) {
  const current = await readSettings();
  const next = { ...current, ...patch };
  await db
    .insert(settings)
    .values({ key: "store", value: next })
    .onConflictDoUpdate({ target: settings.key, set: { value: next } });
  return next;
}

/** بوابات الدفع الإلكتروني الفعّالة بالترتيب: الأساسية أولًا ثم البديلة. فارغة = لا دفع إلكتروني */
export function onlineProviders(s: Pick<StoreSettings, "paylinkEnabled" | "telrEnabled" | "paylinkReady" | "telrReady" | "primaryGateway">): ("paylink" | "telr")[] {
  const on = { paylink: s.paylinkEnabled && s.paylinkReady, telr: s.telrEnabled && s.telrReady };
  const order: ("paylink" | "telr")[] = s.primaryGateway === "telr" ? ["telr", "paylink"] : ["paylink", "telr"];
  return order.filter((g) => on[g]);
}

/** البوابة التي يبدأ بها الدفع، أو null إن لم يكن الدفع الإلكتروني متاحًا */
export const onlineProvider = (s: Parameters<typeof onlineProviders>[0]) => onlineProviders(s)[0] ?? null;

export function siteUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}
