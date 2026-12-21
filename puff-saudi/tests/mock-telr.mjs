/**
 * Telr وهمي للاختبار المحلي فقط — يحاكي صفحة الدفع المستضافة كما في https://docs.telr.com :
 *   POST /gateway/order.json بـ method=create أو method=check ، وصفحة دفع بأزرار للنتائج.
 *
 *   node tests/mock-telr.mjs                    (المنفذ 4011)
 *   TELR_BASE_URL=http://127.0.0.1:4011 npm run dev
 *   المفاتيح التجريبية:  Store ID = 12345 ، Authentication Key = telr-test-key
 *
 * كما في Telr الحقيقي: الأخطاء ترجع برمز 200 وفي الجسم error ، وحالات الطلب 1 / 2 / 3 / ‎-1 / ‎-2 / ‎-3.
 * GET /__down?on=1 يجعل إنشاء الطلبات يفشل ، on=0 يعيده.
 */
import http from "node:http";
import { randomBytes } from "node:crypto";

const PORT = 4011;
const STORE = 12345;
const AUTHKEY = "telr-test-key";
const orders = new Map();
const carts = new Set();
let down = false;

const read = (req) =>
  new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve(null);
      }
    });
  });
const json = (res, body) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
const fail = (res, method, message, note) => json(res, { method, error: { message, note } });
const TEXT = { 1: "Pending", 2: "Authorised", 3: "Paid", "-1": "Expired", "-2": "Cancelled", "-3": "Declined" };

const page = (o) => `<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8"><title>Telr (اختبار)</title>
<body style="font-family:sans-serif;max-width:520px;margin:48px auto;line-height:2">
<h1>Telr — صفحة دفع تجريبية</h1>
<p>الطلب: <b>${o.cartid}</b> — المبلغ: <b>${o.amount} ${o.currency}</b></p>
<p><a id="approve" href="/gateway/act?o=${o.ref}&do=approve">ادفع (قبول)</a></p>
<p><a id="decline" href="/gateway/act?o=${o.ref}&do=decline">بطاقة مرفوضة</a></p>
<p><a id="cancel" href="/gateway/act?o=${o.ref}&do=cancel">إلغاء</a></p>
<p><a id="hold" href="/gateway/act?o=${o.ref}&do=hold">مفوَّض ومعلّق للمراجعة</a></p>
<p><a id="approve-noreturn" href="/gateway/act?o=${o.ref}&do=noreturn">ادفع ثم أغلق المتصفح</a></p>
</body></html>`;

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === "/__down") {
      down = url.searchParams.get("on") === "1";
      return json(res, { down });
    }
    if (url.pathname === "/gateway/order.json" && req.method === "POST") {
      const body = await read(req);
      const method = body?.method ?? "";
      if (!body || body.store !== STORE || body.authkey !== AUTHKEY) return fail(res, method, "E01:Invalid request", "Request authentication failed");
      if (method === "create") {
        if (down) return fail(res, method, "E99:Service unavailable", "Try again later");
        const o = body.order ?? {};
        const r = body.return ?? {};
        if (!o.cartid || !o.amount || !o.currency || !o.description || !r.authorised || !r.declined || !r.cancelled) return fail(res, method, "E03:Invalid request", "Missing field");
        if (!/^\d+\.\d{2}$/.test(o.amount)) return fail(res, method, "E04:Invalid amount", "Amount must be in major units with 2 decimals");
        if (String(o.cartid).length > 63 || String(o.description).length > 63) return fail(res, method, "E05:Invalid request", "Field too long");
        if (carts.has(o.cartid)) return fail(res, method, "E56:Duplicate transaction", "Cart ID must be unique");
        carts.add(o.cartid);
        const ref = randomBytes(32).toString("hex").toUpperCase();
        orders.set(ref, { ref, cartid: o.cartid, amount: o.amount, currency: o.currency, description: o.description, test: Number(o.test), code: 1, returns: r, webhooks: body.webhooks ?? [] });
        return json(res, { method, order: { ref, url: `http://127.0.0.1:${PORT}/gateway/process.html?o=${ref}` } });
      }
      if (method === "check") {
        const o = orders.get(body.order?.ref);
        if (!o) return fail(res, method, "E20:Invalid order reference", "Order not found");
        return json(res, {
          method,
          trace: "4000/1/mock",
          order: {
            ref: o.ref,
            url: `http://127.0.0.1:${PORT}/gateway/process.html?o=${o.ref}`,
            cartid: o.cartid,
            test: o.test,
            amount: o.amount,
            currency: o.currency,
            description: o.description,
            status: { code: o.code, text: TEXT[o.code] },
            ...(o.code === 1 ? {} : { transaction: { ref: `0400${o.ref.slice(0, 8)}`, type: "sale", status: o.code > 1 ? (o.code === 2 ? "H" : "A") : "D", code: o.code > 1 ? "912345" : "41", message: o.code > 1 ? "Authorised" : "Insufficient funds" }, paymethod: "Card", card: { type: "Visa Credit" } }),
          },
        });
      }
      return fail(res, method, "E02:Invalid request", "Unknown method");
    }
    if (url.pathname === "/gateway/process.html" && orders.has(url.searchParams.get("o"))) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(page(orders.get(url.searchParams.get("o"))));
    }
    if (url.pathname === "/gateway/act" && orders.has(url.searchParams.get("o"))) {
      const o = orders.get(url.searchParams.get("o"));
      const what = url.searchParams.get("do");
      const go = (target) => {
        res.writeHead(302, { Location: target });
        res.end();
      };
      if (what === "approve") return (o.code = 3), go(o.returns.authorised);
      if (what === "hold") return (o.code = 2), go(o.returns.authorised);
      if (what === "decline") return (o.code = -3), go(o.returns.declined);
      if (what === "cancel") return (o.code = -2), go(o.returns.cancelled);
      if (what === "noreturn") {
        o.code = 3;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end("<p id='done'>paid</p>");
      }
    }
    res.writeHead(404);
    res.end("not found");
  })
  .listen(PORT, "127.0.0.1", () => console.log(`mock telr on :${PORT}`));
