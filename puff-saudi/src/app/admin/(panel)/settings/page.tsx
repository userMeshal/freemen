import { asc } from "drizzle-orm";
import { db } from "@/db";
import { admins } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { getSettings, onlineProviders, siteUrl } from "@/lib/settings";
import { gatewayOverview } from "@/lib/payments/credentials";
import { pushOverview } from "@/lib/push";
import { readTelegram, telegramLink } from "@/lib/telegram";
import { fmtDate, halalasToInput } from "@/lib/admin-utils";
import { Badge, btnCls, Card, Checkbox, Field, Input, PageHeader, Select } from "@/components/admin/ui";
import { ActionForm, ConfirmButton, CopyField, SubmitButton } from "@/components/admin/client";
import { PushCard } from "@/components/admin/PushCard";
import {
  addAdminAction,
  changePasswordAction,
  disconnectTelegramAction,
  linkTelegramAction,
  removeAdminAction,
  removeGatewayAction,
  removeTelegramChatAction,
  saveMarketingAction,
  savePaylinkAction,
  savePaymentAction,
  saveStoreInfoAction,
  saveTelegramTokenAction,
  saveTelrAction,
  testGatewayAction,
  testTelegramAction,
} from "./actions";

export const metadata = { title: "الإعدادات" };

export default async function AdminSettingsPage() {
  const me = await requireAdmin();
  const [s, adminRows, telegram, push, gateways] = await Promise.all([
    getSettings(),
    db.select().from(admins).orderBy(asc(admins.id)),
    readTelegram(),
    pushOverview(),
    gatewayOverview(),
  ]);

  const active = onlineProviders(s);
  const noPayment = !s.codEnabled && !active.length;
  const site = siteUrl();

  return (
    <>
      <PageHeader title="الإعدادات" subtitle="بيانات المتجر، الدفع، التتبع الإعلاني وحسابات المدراء" />

      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="بيانات المتجر" className="xl:col-span-2">
          <ActionForm action={saveStoreInfoAction}>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="اسم المتجر">
                <Input name="storeName" defaultValue={s.storeName} required maxLength={80} />
              </Field>
              <Field label="وصف مختصر (Tagline)" className="md:col-span-2">
                <Input name="tagline" defaultValue={s.tagline} maxLength={160} />
              </Field>
              <Field label="البريد الإلكتروني">
                <Input name="email" type="email" dir="ltr" defaultValue={s.email} />
              </Field>
              <Field label="الهاتف">
                <Input name="phone" dir="ltr" defaultValue={s.phone} placeholder="+966 5X XXX XXXX" />
              </Field>
              <Field label="واتساب" hint="أرقام مع مفتاح الدولة بدون + أو مسافات">
                <Input name="whatsapp" dir="ltr" defaultValue={s.whatsapp} placeholder="9665XXXXXXXX" />
              </Field>
              <Field label="إنستغرام">
                <Input name="instagram" dir="ltr" defaultValue={s.instagram} placeholder="https://instagram.com/…" />
              </Field>
              <Field label="تيك توك">
                <Input name="tiktok" dir="ltr" defaultValue={s.tiktok} placeholder="https://tiktok.com/@…" />
              </Field>
              <Field label="سناب شات">
                <Input name="snapchat" dir="ltr" defaultValue={s.snapchat} placeholder="https://snapchat.com/add/…" />
              </Field>
              <Field label="X (تويتر)">
                <Input name="x" dir="ltr" defaultValue={s.x} placeholder="https://x.com/…" />
              </Field>
              <Field label="السجل التجاري">
                <Input name="crNumber" dir="ltr" defaultValue={s.crNumber} />
              </Field>
              <Field label="الرقم الضريبي">
                <Input name="vatNumber" dir="ltr" defaultValue={s.vatNumber} />
              </Field>
              <Field label="نسبة ضريبة القيمة المضافة %" hint="الأسعار المعروضة شاملة للضريبة — تُستخدم لإظهار مبلغ الضريبة ضمن الإجمالي">
                <Input name="vatRate" dir="ltr" inputMode="decimal" defaultValue={s.vatRate} />
              </Field>
            </div>
            <div className="mt-4">
              <SubmitButton>حفظ بيانات المتجر</SubmitButton>
            </div>
          </ActionForm>
        </Card>

        <Card title="الشريط الإعلاني ومنصات التتبع (Pixels)" className="xl:col-span-2">
          <ActionForm action={saveMarketingAction} className="space-y-5">
            <Field label="نص الشريط الإعلاني أعلى المتجر" hint="اتركه فارغًا لإخفاء الشريط">
              <Input name="announcement" defaultValue={s.announcement} maxLength={200} placeholder="مثال: شحن مجاني للطلبات فوق 300 ر.س" />
            </Field>

            <div className="grid gap-4 md:grid-cols-2" data-pixels>
              <Field label="Meta Pixel (فيسبوك وإنستغرام)" hint="من Meta Events Manager — أرقام فقط">
                <Input name="metaPixelId" dir="ltr" inputMode="numeric" defaultValue={s.metaPixelId} placeholder="123456789012345" />
              </Field>
              <Field label="TikTok Pixel" hint="من TikTok Ads Manager ← Events">
                <Input name="tiktokPixelId" dir="ltr" defaultValue={s.tiktokPixelId} placeholder="CXXXXXXXXXXXXXXXXXXX" />
              </Field>
              <Field label="Snapchat Pixel" hint="من Snapchat Ads Manager ← Events Manager ← Pixel ID">
                <Input name="snapPixelId" dir="ltr" defaultValue={s.snapPixelId} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
              </Field>
              <Field label="X (تويتر) Pixel" hint="من X Ads ← Events Manager — الأحرف القصيرة مثل o1abc">
                <Input name="xPixelId" dir="ltr" defaultValue={s.xPixelId} placeholder="o1abc" />
              </Field>
              <Field label="X — معرّف حدث الشراء (اختياري)" hint="ليُحتسب الشراء كتحويل في X: أنشئ حدث Purchase وانسخ معرّفه">
                <Input name="xPurchaseEventId" dir="ltr" defaultValue={s.xPurchaseEventId} placeholder="tw-o1abc-o2xyz" />
              </Field>
              <Field label="Pinterest Tag" hint="من Pinterest Ads ← Conversions — أرقام فقط">
                <Input name="pinterestTagId" dir="ltr" inputMode="numeric" defaultValue={s.pinterestTagId} placeholder="2612345678901" />
              </Field>
              <Field label="Google Analytics 4" hint="من Google Analytics ← Admin ← Data streams ← Measurement ID">
                <Input name="googleAnalyticsId" dir="ltr" defaultValue={s.googleAnalyticsId} placeholder="G-XXXXXXXXXX" />
              </Field>
              <Field label="Google Tag Manager" hint="معرّف الحاوية — لمن يدير وسومه من GTM">
                <Input name="googleTagManagerId" dir="ltr" defaultValue={s.googleTagManagerId} placeholder="GTM-XXXXXXX" />
              </Field>
              <Field label="Google Ads" hint="معرّف التحويل (Conversion ID)">
                <Input name="googleAdsId" dir="ltr" defaultValue={s.googleAdsId} placeholder="AW-123456789" />
              </Field>
              <Field label="Google Ads — تسمية تحويل الشراء" hint="الجزء بعد الشرطة المائلة في send_to — أو الصق AW-…/… كاملًا">
                <Input name="googleAdsPurchaseLabel" dir="ltr" defaultValue={s.googleAdsPurchaseLabel} placeholder="AbCdEfGhIjKlMnOp" />
              </Field>
            </div>

            <p className="text-[11px] leading-relaxed text-ink-mute">
              اترك أي خانة فارغة لتعطيل منصتها. عند إضافة المعرّف تُرسَل الأحداث تلقائيًا لكل منصة: زيارة الصفحة، عرض المنتج، البحث، الإضافة إلى
              السلة، بدء إتمام الطلب، والشراء بقيمته (مرة واحدة لكل طلب). إن كنت تضيف Google Analytics داخل Tag Manager فلا تضف معرّف G- هنا
              أيضًا حتى لا تُحتسب الأحداث مرتين.
            </p>
            <SubmitButton>حفظ</SubmitButton>
          </ActionForm>
        </Card>

        <Card title="وسائل الدفع" className="xl:col-span-2">
          {noPayment ? (
            <p className="mb-4 rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm font-medium leading-7 text-amber-800">
              لا توجد وسيلة دفع متاحة للعملاء حاليًا — لا أحد يستطيع الطلب. أضف مفاتيح Paylink أو Telr في البطاقتين أدناه، أو فعّل الدفع عند الاستلام.
            </p>
          ) : null}
          <ActionForm action={savePaymentAction} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="rounded-xl border border-line p-4">
                <Checkbox name="paylinkEnabled" defaultChecked={s.paylinkEnabled} label={<strong>الدفع الإلكتروني عبر Paylink</strong>} />
                <p className="mt-1.5 text-xs leading-relaxed text-ink-mute">
                  {gateways.paylink.saved ? "المفاتيح محفوظة." : "يحتاج مفاتيح Paylink (البطاقة أدناه) ليعمل."}
                </p>
              </div>
              <div className="rounded-xl border border-line p-4">
                <Checkbox name="telrEnabled" defaultChecked={s.telrEnabled} label={<strong>الدفع الإلكتروني عبر Telr</strong>} />
                <p className="mt-1.5 text-xs leading-relaxed text-ink-mute">{gateways.telr.saved ? "المفاتيح محفوظة." : "يحتاج مفاتيح Telr (البطاقة أدناه) ليعمل."}</p>
              </div>
              <div className="rounded-xl border border-line p-4">
                <Checkbox name="codEnabled" defaultChecked={s.codEnabled} label={<strong>الدفع عند الاستلام</strong>} />
                <Field label="رسوم الدفع عند الاستلام (ر.س)" className="mt-3 max-w-[220px]" hint="0 = بدون رسوم">
                  <Input name="codFee" dir="ltr" inputMode="decimal" defaultValue={halalasToInput(s.codFee)} />
                </Field>
              </div>
            </div>
            <Field
              label="البوابة الأساسية"
              className="max-w-sm"
              hint="العميل يرى خيارًا واحدًا «دفع إلكتروني» ويُحوَّل لهذه البوابة. الأخرى بديل تلقائي: تُستعمل إن تعذّرت الأساسية، وعند إعادة المحاولة بعد فشل الدفع."
            >
              <Select name="primaryGateway" defaultValue={s.primaryGateway}>
                <option value="paylink">Paylink</option>
                <option value="telr">Telr</option>
              </Select>
            </Field>
            <p className="text-sm">
              الوضع الآن:{" "}
              <b>
                {active.length
                  ? `الدفع الإلكتروني يعمل عبر ${active.map((g) => (g === "paylink" ? "Paylink" : "Telr")).join(" ثم ")}`
                  : "الدفع الإلكتروني غير متاح"}
                {s.codEnabled ? " + الدفع عند الاستلام" : ""}
              </b>
            </p>
            <SubmitButton>حفظ إعدادات الدفع</SubmitButton>
          </ActionForm>
        </Card>

        <Card
          title="مفاتيح Paylink (بي لينك)"
          actions={
            <Badge tone={gateways.paylink.saved ? (gateways.paylink.mode === "live" ? "green" : "amber") : "neutral"}>
              {gateways.paylink.saved ? (gateways.paylink.mode === "live" ? "مربوط — تشغيل فعلي" : "مربوط — وضع الاختبار") : "غير مربوط"}
            </Badge>
          }
        >
          <div data-gateway="paylink">
            {gateways.paylink.saved ? (
              <p className="mb-4 text-sm">
                API ID المحفوظ: <code dir="ltr" className="rounded bg-paper-deep px-2 py-1 font-semibold">{gateways.paylink.id}</code>{" "}
                <span className="text-xs text-ink-mute">— المفتاح السري محفوظ مشفّرًا ولا يُعرض.</span>
              </p>
            ) : (
              <p className="mb-4 text-sm leading-relaxed text-ink-mute">
                من <span dir="ltr">my.paylink.sa</span> ← الإعدادات ← مفاتيح الربط (API). تحتاج باقة تدعم الربط البرمجي.
              </p>
            )}
            {gateways.paylink.fromEnv ? (
              <p className="text-xs text-ink-mute">المفاتيح مضبوطة من متغيرات البيئة في الاستضافة وتسبق ما يُدخَل هنا.</p>
            ) : (
              <ActionForm action={savePaylinkAction} className="space-y-3" resetOnSuccess>
                <Field label="API ID">
                  <Input name="apiId" dir="ltr" autoComplete="off" required placeholder="APP_ID_…" />
                </Field>
                <Field label="Secret Key" hint="يُحفظ مشفّرًا ولا يُعرض بعد الحفظ.">
                  <Input name="secretKey" type="password" dir="ltr" autoComplete="off" required />
                </Field>
                <Field label="الوضع" hint="مفاتيح الاختبار لا تعمل في التشغيل الفعلي والعكس.">
                  <Select name="mode" defaultValue={gateways.paylink.saved ? gateways.paylink.mode : "live"}>
                    <option value="live">تشغيل فعلي (مفاتيح حسابك)</option>
                    <option value="test">اختبار (مفاتيح Paylink التجريبية)</option>
                  </Select>
                </Field>
                <SubmitButton variant="dark">{gateways.paylink.saved ? "تحديث المفاتيح" : "حفظ والتحقق"}</SubmitButton>
              </ActionForm>
            )}
            {gateways.paylink.saved ? (
              <ActionForm action={testGatewayAction} className="mt-4 rounded-xl bg-paper-card p-4">
                <input type="hidden" name="gateway" value="paylink" />
                <p className="mb-2 text-xs leading-relaxed text-ink-mute">
                  تأكد أن Paylink تفتح صفحة دفع فعلًا قبل أن يجرّب العملاء: تُنشأ صفحة تجريبية بـ 5 ر.س ولا يُدفع شيء. إن رفضت يظهر ردّها هنا.
                </p>
                <SubmitButton variant="outline" size="sm">
                  تجربة فتح صفحة دفع
                </SubmitButton>
              </ActionForm>
            ) : null}
            {gateways.paylink.saved && !gateways.paylink.fromEnv ? (
              <ActionForm action={removeGatewayAction} className="mt-3">
                <input type="hidden" name="gateway" value="paylink" />
                <ConfirmButton message="حذف مفاتيح Paylink؟ سيتوقف الدفع عبرها.">حذف المفاتيح</ConfirmButton>
              </ActionForm>
            ) : null}
            <div className="mt-4 border-t border-line pt-4">
              <p className="mb-2 text-xs font-semibold text-ink-mute">رابط إشعار الدفع (Webhook) — أضفه في my.paylink.sa ← الإعدادات</p>
              <CopyField value={`${site}/api/webhooks/paylink`} label="رابط إشعار Paylink" />
              <p className="mt-2 text-[11px] leading-relaxed text-ink-mute">
                اختياري لكنه مستحسن: يؤكد الطلب لمن دفع وأغلق المتصفح قبل العودة للمتجر. بدون الإشعار يُؤكَّد الدفع عند عودة العميل.
              </p>
            </div>
          </div>
        </Card>

        <Card
          title="مفاتيح Telr (تلر)"
          actions={
            <Badge tone={gateways.telr.saved ? (gateways.telr.mode === "live" ? "green" : "amber") : "neutral"}>
              {gateways.telr.saved ? (gateways.telr.mode === "live" ? "مربوط — تشغيل فعلي" : "مربوط — وضع الاختبار") : "غير مربوط"}
            </Badge>
          }
        >
          <div data-gateway="telr">
            {gateways.telr.saved ? (
              <p className="mb-4 text-sm">
                Store ID المحفوظ: <code dir="ltr" className="rounded bg-paper-deep px-2 py-1 font-semibold">{gateways.telr.id}</code>{" "}
                <span className="text-xs text-ink-mute">— مفتاح التوثيق محفوظ مشفّرًا ولا يُعرض.</span>
              </p>
            ) : (
              <p className="mb-4 text-sm leading-relaxed text-ink-mute">
                من لوحة Telr ← Integrations ← Hosted Payment Page: تجد Store ID و Authentication Key.
              </p>
            )}
            {gateways.telr.fromEnv ? (
              <p className="text-xs text-ink-mute">المفاتيح مضبوطة من متغيرات البيئة في الاستضافة وتسبق ما يُدخَل هنا.</p>
            ) : (
              <ActionForm action={saveTelrAction} className="space-y-3" resetOnSuccess>
                <Field label="Store ID" hint="أرقام فقط">
                  <Input name="storeId" dir="ltr" inputMode="numeric" autoComplete="off" required placeholder="12345" />
                </Field>
                <Field label="Authentication Key" hint="مفتاح Hosted Payment Page. يُحفظ مشفّرًا ولا يُعرض بعد الحفظ.">
                  <Input name="authKey" type="password" dir="ltr" autoComplete="off" required />
                </Field>
                <Field label="الوضع" hint="في وضع الاختبار لا يُخصم أي مبلغ وتُقبل بطاقات Telr التجريبية فقط.">
                  <Select name="mode" defaultValue={gateways.telr.saved ? gateways.telr.mode : "live"}>
                    <option value="live">تشغيل فعلي</option>
                    <option value="test">اختبار</option>
                  </Select>
                </Field>
                <SubmitButton variant="dark">{gateways.telr.saved ? "تحديث المفاتيح" : "حفظ والتحقق"}</SubmitButton>
              </ActionForm>
            )}
            {gateways.telr.saved ? (
              <ActionForm action={testGatewayAction} className="mt-4 rounded-xl bg-paper-card p-4">
                <input type="hidden" name="gateway" value="telr" />
                <p className="mb-2 text-xs leading-relaxed text-ink-mute">
                  تأكد أن Telr تفتح صفحة دفع فعلًا قبل أن يجرّب العملاء: تُنشأ صفحة تجريبية بـ 5 ر.س ولا يُدفع شيء. إن رفضت يظهر ردّها هنا.
                </p>
                <SubmitButton variant="outline" size="sm">
                  تجربة فتح صفحة دفع
                </SubmitButton>
              </ActionForm>
            ) : null}
            {gateways.telr.saved && !gateways.telr.fromEnv ? (
              <ActionForm action={removeGatewayAction} className="mt-3">
                <input type="hidden" name="gateway" value="telr" />
                <ConfirmButton message="حذف مفاتيح Telr؟ سيتوقف الدفع عبرها.">حذف المفاتيح</ConfirmButton>
              </ActionForm>
            ) : null}
            <p className="mt-4 border-t border-line pt-4 text-[11px] leading-relaxed text-ink-mute">
              إشعار العملية يُرسَل رابطه مع كل طلب دفع تلقائيًا (<span dir="ltr">{site}/api/webhooks/telr</span>) — لا تحتاج إعدادًا في لوحة Telr.
            </p>
          </div>
        </Card>

        <Card
          title="إشعارات الطلبات على جوالك"
          className="xl:col-span-2"
          actions={<Badge tone={push.devices.length ? "green" : "amber"}>{push.devices.length ? `مفعّلة على ${push.devices.length} جهاز` : "غير مفعّلة"}</Badge>}
        >
          <div id="notifications" className="scroll-mt-24" />
          <PushCard publicKey={push.publicKey} devices={push.devices} />
        </Card>

        <Card
          title="إشعارات عبر تيليجرام (اختياري)"
          className="xl:col-span-2"
          actions={
            <Badge tone={telegram?.chats.length ? "green" : "amber"}>
              {telegram?.chats.length ? "مفعّلة" : telegram ? "بانتظار ربط الجوال" : "غير مفعّلة"}
            </Badge>
          }
        >
          <p className="text-sm leading-relaxed text-ink-mute">
            بديل أو إضافة للإشعارات المباشرة أعلاه — مناسب لقروب موظفين: رسالة على تيليجرام مع كل طلب مؤكَّد فيها رقم الطلب، المبلغ، العميل،
            المنتجات ورابط الطلب.
          </p>

          {!telegram ? (
            <>
              <ol className="mt-4 list-decimal space-y-1.5 pr-5 text-sm leading-relaxed">
                <li>
                  افتح تيليجرام وابحث عن <code dir="ltr">@BotFather</code> (عليه علامة التوثيق الزرقاء) واضغط Start.
                </li>
                <li>
                  أرسل له <code dir="ltr">/newbot</code> ثم اكتب اسمًا للبوت (مثل: طلبات بف)، ثم اسم مستخدم بالإنجليزية ينتهي بـ{" "}
                  <code dir="ltr">bot</code> (مثل: <code dir="ltr">puff_orders_bot</code>).
                </li>
                <li>سيعطيك رمزًا طويلًا — انسخه والصقه هنا.</li>
              </ol>
              <ActionForm action={saveTelegramTokenAction} className="mt-4 max-w-xl" resetOnSuccess>
                <Field label="رمز البوت (Token)" hint="يُحفظ في المتجر ولا يُعرض بعد الحفظ.">
                  <Input name="botToken" type="password" dir="ltr" autoComplete="off" required placeholder="123456789:AA…" />
                </Field>
                <SubmitButton variant="dark" className="mt-3">
                  حفظ البوت
                </SubmitButton>
              </ActionForm>
            </>
          ) : (
            <>
              <p className="mt-4 text-sm">
                البوت: <code dir="ltr" className="rounded bg-paper-deep px-2 py-1 font-semibold">@{telegram.botUsername}</code>
              </p>

              {telegram.chats.length ? (
                <ul className="mt-4 divide-y divide-line/70 rounded-xl border border-line">
                  {telegram.chats.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="min-w-0 truncate font-semibold">{c.name}</span>
                      <ActionForm action={removeTelegramChatAction} flashClassName="hidden">
                        <input type="hidden" name="chatId" value={c.id} />
                        <ConfirmButton message={`إيقاف الإشعارات عن «${c.name}»؟`}>إزالة</ConfirmButton>
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="mt-4 rounded-xl bg-paper-card p-4">
                <p className="text-sm font-semibold">{telegram.chats.length ? "ربط جوال آخر أو قروب" : "اربط جوالك — خطوتان"}</p>
                <ol className="mt-2 list-decimal space-y-1 pr-5 text-sm leading-relaxed text-ink-mute">
                  <li>افتح البوت من الزر التالي على الجوال الذي تريد أن تصله الإشعارات، واضغط Start.</li>
                  <li>ارجع إلى هنا واضغط «أكملت — اربط جوالي».</li>
                </ol>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <a href={telegramLink(telegram)} target="_blank" rel="noopener noreferrer" className={btnCls("primary", "sm")} data-telegram-link>
                    فتح البوت في تيليجرام
                  </a>
                  <a href={telegramLink(telegram, true)} target="_blank" rel="noopener noreferrer" className={btnCls("outline", "sm")}>
                    إضافته إلى قروب
                  </a>
                </div>
                <ActionForm action={linkTelegramAction} className="mt-3">
                  <SubmitButton variant="dark" size="sm">
                    أكملت — اربط جوالي
                  </SubmitButton>
                </ActionForm>
                <p className="mt-3 text-[11px] leading-relaxed text-ink-mute">
                  هذا الرابط خاص بك — لا ترسله إلا لمن تريد أن تصله إشعارات الطلبات.
                </p>
              </div>

              <div className="mt-4 flex flex-wrap items-start gap-3">
                {telegram.chats.length ? (
                  <ActionForm action={testTelegramAction}>
                    <SubmitButton variant="outline" size="sm">
                      إرسال إشعار تجريبي
                    </SubmitButton>
                  </ActionForm>
                ) : null}
                <ActionForm action={disconnectTelegramAction}>
                  <ConfirmButton message="فصل تيليجرام وحذف رمز البوت؟ ستتوقف كل الإشعارات.">فصل تيليجرام</ConfirmButton>
                </ActionForm>
              </div>
            </>
          )}
        </Card>

        <Card title="تغيير كلمة المرور">
          <ActionForm action={changePasswordAction} resetOnSuccess className="space-y-4">
            <Field label="كلمة المرور الحالية">
              <Input name="current" type="password" dir="ltr" autoComplete="current-password" required />
            </Field>
            <Field label="كلمة المرور الجديدة" hint="10 أحرف على الأقل">
              <Input name="next" type="password" dir="ltr" autoComplete="new-password" required minLength={10} />
            </Field>
            <Field label="تأكيد كلمة المرور الجديدة">
              <Input name="confirm" type="password" dir="ltr" autoComplete="new-password" required minLength={10} />
            </Field>
            <SubmitButton variant="dark">تغيير كلمة المرور</SubmitButton>
          </ActionForm>
        </Card>

        <Card title="المدراء" className="xl:col-span-2">
          <ul className="divide-y divide-line/70">
            {adminRows.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="font-semibold">
                    {a.name} {a.id === me.id ? <Badge tone="lime">أنت</Badge> : null}
                  </div>
                  <div className="text-xs text-ink-mute">
                    <span dir="ltr">{a.email}</span> · أُضيف {fmtDate(a.createdAt)}
                  </div>
                </div>
                {a.id !== me.id ? (
                  <ActionForm action={removeAdminAction}>
                    <input type="hidden" name="id" value={a.id} />
                    <ConfirmButton message={`حذف المدير ${a.email}؟ سيفقد صلاحية الدخول فورًا.`}>حذف</ConfirmButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
          <ActionForm action={addAdminAction} resetOnSuccess className="mt-5 border-t border-line pt-5">
            <div className="mb-3 text-sm font-bold">إضافة مدير</div>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="الاسم">
                <Input name="name" required maxLength={80} />
              </Field>
              <Field label="البريد الإلكتروني">
                <Input name="email" type="email" dir="ltr" required autoComplete="off" />
              </Field>
              <Field label="كلمة المرور" hint="10 أحرف على الأقل">
                <Input name="password" type="password" dir="ltr" required minLength={10} autoComplete="new-password" />
              </Field>
            </div>
            <div className="mt-4">
              <SubmitButton variant="dark">إضافة المدير</SubmitButton>
            </div>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
