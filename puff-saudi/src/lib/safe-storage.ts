import type { StateStorage } from "zustand/middleware";

/**
 * تخزين للمتصفح لا يتعطل: يكتب في localStorage إن أمكن، ويحتفظ بنسخة في الذاكرة دائمًا.
 * بعض المتصفحات (وضع «حظر كل الكوكيز»، أو متصفحات داخل تطبيقات) تمنع localStorage أو ترمي خطأ عند لمسه؛
 * بدون هذا لا تكتمل تهيئة السلة فلا تظهر صفحة إتمام الطلب أبدًا ويضيع الطلب.
 * مع الذاكرة تبقى السلة ما دام العميل يتنقل داخل الموقع.
 */
const memory = new Map<string, string>();

export const safeStorage: StateStorage = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key) ?? memory.get(key) ?? null;
    } catch {
      return memory.get(key) ?? null;
    }
  },
  setItem(key, value) {
    memory.set(key, value);
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // ممنوع أو ممتلئ — تكفي نسخة الذاكرة
    }
  },
  removeItem(key) {
    memory.delete(key);
    try {
      window.localStorage.removeItem(key);
    } catch {}
  },
};
