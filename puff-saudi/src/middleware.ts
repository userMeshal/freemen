import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_COOKIE, verifySession } from "@/lib/session";
import { ATTRIBUTION_COOKIE, ATTRIBUTION_MAX_AGE, detectAttribution } from "@/lib/attribution";

/**
 * 1) حماية لوحة التحكم: أي مسار تحت /admin (عدا صفحة الدخول) يتطلب جلسة مدير صالحة.
 * 2) مصدر الزيارة: عند دخول المتجر من رابط يحمل معرّف نقرة إعلان أو وسوم UTM، يُحفظ المصدر في كوكي
 *    من الخادم مباشرة — فلا يضيع إن لم يعمل تخزين المتصفح أو جافاسكربت. (يعمل فقط للروابط التي تحمل
 *    هذه المعاملات، انظر matcher أدناه، فلا يضيف حملًا على بقية الزيارات.)
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/") || pathname.startsWith("/api/admin");
  if (!isAdmin) return rememberSource(req);
  if (pathname === "/admin/login") return NextResponse.next();
  const session = await verifySession(req.cookies.get(ADMIN_COOKIE)?.value, "admin").catch(() => null);
  if (!session) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "غير مصرح" }, { status: 401 });
    const url = req.nextUrl.clone();
    url.pathname = "/admin/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

function rememberSource(req: NextRequest) {
  const res = NextResponse.next();
  try {
    const found = detectAttribution({
      url: req.nextUrl.href,
      referrer: req.headers.get("referer") ?? "",
      userAgent: req.headers.get("user-agent") ?? "",
      ownHost: req.nextUrl.hostname,
    });
    if (found.platform !== "direct") {
      found.at = new Date().toISOString();
      // Next يشفّر قيمة الكوكي بنفسه، فنعطيه النص كما هو
      res.cookies.set(ATTRIBUTION_COOKIE, JSON.stringify(found), {
        maxAge: ATTRIBUTION_MAX_AGE,
        path: "/",
        sameSite: "lax",
        secure: req.nextUrl.protocol === "https:",
      });
    }
  } catch {
    // لا شيء يمنع عرض الصفحة
  }
  return res;
}

// المصدر: صفحات المتجر فقط (لا ملفات ولا API)، وفقط عندما يحمل الرابط أحد هذه المعاملات.
// القيم مكتوبة حرفيًا في كل سطر لأن Next يقرأ matcher وقت البناء ولا يقبل متغيرات.

export const config = {
  matcher: [
    "/admin/:path*",
    "/api/admin/:path*",
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "ttclid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "ScCid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "sccid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "gclid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "gbraid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "wbraid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "twclid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "epik" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "fbclid" }] },
    { source: "/((?!api/|_next/|admin|media/|fonts/|.*\\.[a-z0-9]+$).*)", has: [{ type: "query", key: "utm_source" }] },
  ],
};
