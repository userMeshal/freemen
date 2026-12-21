/**
 * Paylink وهمي للاختبار المحلي فقط — يحاكي ما في https://developer.paylink.sa :
 *   POST /api/auth ، POST /api/addInvoice ، GET /api/getInvoice/{transactionNo} ، وصفحة دفع بأزرار للنتائج.
 *
 *   node tests/mock-paylink.mjs                 (المنفذ 4010)
 *   PAYLINK_BASE_URL=http://127.0.0.1:4010 npm run dev
 *   المفاتيح التجريبية:  API ID = APP_ID_TEST ، Secret Key = paylink-test-secret
 *
 * كما في Paylink الحقيقي: رفض البطاقة يبقي الفاتورة Pending مع paymentErrors، والإشعار (webhook) يُرسَل عند الدفع.
 * GET /__down?on=1 يجعل إنشاء الفواتير يفشل (لاختبار البديل التلقائي) ، on=0 يعيده.
 */
import http from "node:http";

const PORT = 4010;
const API_ID = "APP_ID_TEST";
const SECRET = "paylink-test-secret";
const TOKEN = "mock-paylink-token";
const WEBHOOK = process.env.MOCK_PAYLINK_WEBHOOK || "http://localhost:3000/api/webhooks/paylink";
const invoices = new Map();
let seq = 1;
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
const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
const problem = (res, status, detail) => json(res, status, { detail, title: detail, type: "about:blank", status: String(status) });

const view = (inv) => ({
  gatewayOrderRequest: inv.request,
  amount: inv.amount,
  transactionNo: inv.no,
  orderStatus: inv.status,
  paymentErrors: inv.errors.length ? inv.errors : null,
  url: `http://127.0.0.1:${PORT}/pay/info/${inv.no}`,
  mobileUrl: `http://127.0.0.1:${PORT}/pay/frame/${inv.no}`,
  checkUrl: `http://127.0.0.1:${PORT}/api/getInvoice/${inv.no}`,
  success: true,
  digitalOrder: false,
  paymentReceipt: inv.status === "Paid" ? { paymentMethod: "mada", paymentDate: new Date().toISOString(), bankCardNumber: "1111" } : null,
});

async function notify(inv) {
  await fetch(WEBHOOK, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: inv.amount,
      merchantEmail: "merchant@example.com",
      transactionNo: inv.no,
      merchantOrderNumber: inv.request.orderNumber,
      orderStatus: "Paid",
      paymentType: "mada",
      apiVersion: "v2",
    }),
  }).catch(() => {});
}

const page = (inv) => `<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8"><title>Paylink (اختبار)</title>
<body style="font-family:sans-serif;max-width:520px;margin:48px auto;line-height:2">
<h1>Paylink — صفحة دفع تجريبية</h1>
<p>الطلب: <b>${inv.request.orderNumber}</b> — المبلغ: <b>${inv.amount} SAR</b></p>
<p><a id="approve" href="/pay/act/${inv.no}?do=approve">ادفع (قبول)</a></p>
<p><a id="decline" href="/pay/act/${inv.no}?do=decline">بطاقة مرفوضة</a></p>
<p><a id="cancel" href="/pay/act/${inv.no}?do=cancel">إلغاء</a></p>
<p><a id="approve-wrong" href="/pay/act/${inv.no}?do=wrong">دفع بمبلغ مختلف</a></p>
<p><a id="approve-noreturn" href="/pay/act/${inv.no}?do=noreturn">ادفع ثم أغلق المتصفح</a></p>
</body></html>`;

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const path = url.pathname;

    if (path === "/__down") {
      down = url.searchParams.get("on") === "1";
      return json(res, 200, { down });
    }
    if (path === "/api/auth" && req.method === "POST") {
      const body = await read(req);
      if (body?.apiId === API_ID && body?.secretKey === SECRET) return json(res, 200, { id_token: TOKEN });
      return json(res, 401, { errorCode: "71939", detail: "Bad credentials", title: "Bad credentials", status: "401" });
    }
    if (path.startsWith("/api/")) {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return problem(res, 401, "Unauthorized");
      if (path === "/api/addInvoice" && req.method === "POST") {
        if (down) return problem(res, 500, "Service unavailable");
        const body = await read(req);
        const ok = body && body.orderNumber && body.callBackUrl && body.clientName && body.clientMobile && Array.isArray(body.products) && body.products.length;
        if (!ok) return problem(res, 400, "Missing required parameters");
        if (!(Number(body.amount) >= 5)) return problem(res, 400, "The minimum invoice amount is SAR 5.00");
        const no = String(1716000000000 + seq++);
        const inv = { no, request: body, amount: Number(body.amount), status: "Pending", errors: [] };
        invoices.set(no, inv);
        return json(res, 200, { ...view(inv), orderStatus: "PENDING" });
      }
      const m = /^\/api\/getInvoice\/(\w+)$/.exec(path);
      if (m && req.method === "GET") {
        const inv = invoices.get(m[1]);
        return inv ? json(res, 200, view(inv)) : problem(res, 404, "Invoice not found");
      }
      return problem(res, 404, "Not found");
    }
    const pay = /^\/pay\/info\/(\w+)$/.exec(path);
    if (pay && invoices.has(pay[1])) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(page(invoices.get(pay[1])));
    }
    const act = /^\/pay\/act\/(\w+)$/.exec(path);
    if (act && invoices.has(act[1])) {
      const inv = invoices.get(act[1]);
      const what = url.searchParams.get("do");
      // Paylink يضيف رقم العملية ورقم الطلب لرابط العودة
      const back = (target) => {
        const u = new URL(target);
        u.searchParams.set("orderNumber", inv.request.orderNumber);
        u.searchParams.set("transactionNo", inv.no);
        res.writeHead(302, { Location: u.href });
        res.end();
      };
      if (what === "approve" || what === "noreturn" || what === "wrong") {
        inv.status = "Paid";
        if (what === "wrong") inv.amount = Math.max(5, inv.amount - 1);
        await notify(inv);
        if (what === "noreturn") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          return res.end("<p id='done'>paid</p>");
        }
        return back(inv.request.callBackUrl);
      }
      if (what === "decline") {
        inv.errors.push({ errorCode: "05", errorTitle: "Do Not Honor", errorMessage: "Do Not Honor", errorTime: new Date().toISOString() });
        return back(inv.request.callBackUrl);
      }
      if (what === "cancel") {
        inv.status = "Canceled";
        return back(inv.request.cancelUrl || inv.request.callBackUrl);
      }
    }
    res.writeHead(404);
    res.end("not found");
  })
  .listen(PORT, "127.0.0.1", () => console.log(`mock paylink on :${PORT}`));
