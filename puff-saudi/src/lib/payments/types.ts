/** ما تحتاجه أي بوابة لإنشاء صفحة دفع لطلب */
export type GatewayOrder = {
  /** رقم الطلب مع رقم المحاولة، فريد لكل طلب دفع: PF100123-2 */
  attemptRef: string;
  amountHalalas: number;
  /** نص يظهر للعميل في صفحة الدفع وكشف العمليات: «PUFF SAUDI PF100123» */
  description: string;
  customer: { name: string; email: string | null; /** 9665XXXXXXXX */ phone: string };
  city: string;
  addressLine: string;
  /** رابط واحد يعود له العميل مهما كانت النتيجة؛ الحالة تُقرأ من البوابة لا من الرابط */
  returnUrl: string;
  webhookUrl?: string;
};

export type Initiated = { /** مرجع العملية عند البوابة، يُحفظ للتحقق لاحقًا */ ref: string; url: string; raw: unknown };

export type Verified = {
  state: "approved" | "declined" | "pending";
  /** للرفض فقط: true = انتهت هذه المحاولة نهائيًا ؛ false = رُفضت بطاقة لكن صفحة الدفع ما زالت مفتوحة للعميل */
  final?: boolean;
  amountHalalas: number | null;
  /** attemptRef كما أعادته البوابة — يُطابَق مع الطلب */
  attemptRef: string | null;
  currency: string | null;
  /** وسيلة الدفع إن ذكرتها البوابة (mada، visa…) */
  method?: string | null;
  reason?: string | null;
  transactionRef?: string | null;
  raw: unknown;
};
