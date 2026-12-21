import { doc, getDoc, runTransaction, setDoc } from 'firebase/firestore';
import { firebaseReady, firestore, isFirebaseConfigured } from './firebase';

const fleetDocument = firestore ? doc(firestore, 'fleet', 'company') : null;
const routeDocument = firestore ? doc(firestore, 'fleet', 'routes') : null;
let fleetSaveQueue: Promise<void> = Promise.resolve();
let routeSaveQueue: Promise<void> = Promise.resolve();

// ---------------------------------------------------------------------------
// بصمة deterministic: ترتيب المفاتيح ثابت، undefined تُحذف كـ JSON.stringify
// لا نستخدم hash — المقارنة JSON نصية كاملة كافية هنا لأن
// البيانات تُنتَج من نفس الكود على نفس الجهاز ومرتبة بنفس الطريقة.
// الدالة موجودة أصلاً في CarFuelPage تحت اسم fleetDataFingerprint لكنها
// تعتمد JSON.stringify المباشر الذي لا يضمن ترتيب المفاتيح عبر المحركات.
// هنا نضمن ترتيباً ثابتاً بـ sortedStringify.
// ---------------------------------------------------------------------------

type JsonValue =
  | string | number | boolean | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** JSON.stringify مع فرز ثابت للمفاتيح في كل مستوى */
const sortedStringify = (value: unknown): string => {
  const replacer = (_key: string, val: unknown): unknown => {
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = (val as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return val;
  };
  return JSON.stringify(value, replacer);
};

/** بصمة مستند Firestore — نفس المبدأ لكلا المستندين */
export const cloudDocFingerprint = (data: unknown): string => sortedStringify(data) ?? '';

export type CloudSyncState =
  | 'pending'      // لم يتم التحميل السحابي بعد
  | 'ready'        // تم التحميل، الحفظ مسموح
  | 'load-failed'  // فشل التحميل، الحفظ محظور
  | 'conflict';    // تعارض، الحفظ محظور

// ---------------------------------------------------------------------------
// قراءة بسيطة (لا تغيير)
// ---------------------------------------------------------------------------

export const readCloudFleetData = async <T>(): Promise<T | null> => {
  if (!isFirebaseConfigured || !fleetDocument) return null;
  try {
    await firebaseReady;
    const snapshot = await getDoc(fleetDocument);
    return snapshot.exists() ? snapshot.data() as T : null;
  } catch (error) {
    console.error('Could not read fleet data from Firestore', error);
    return null;
  }
};

export const readCloudFleetDataStrict = async <T>(): Promise<T | null> => {
  if (!isFirebaseConfigured || !fleetDocument) throw new Error('Firestore is not configured');
  await firebaseReady;
  const snapshot = await getDoc(fleetDocument);
  return snapshot.exists() ? snapshot.data() as T : null;
};

// ---------------------------------------------------------------------------
// الحفظ القديم (يظل موجوداً لاستخدامه في الاستيراد والحذف الجماعي والإشعارات)
// ---------------------------------------------------------------------------

export const saveCloudFleetDataStrict = <T extends object>(data: T): Promise<void> => {
  if (!isFirebaseConfigured || !fleetDocument) return Promise.resolve();
  const save = fleetSaveQueue.then(async () => {
    await firebaseReady;
    await setDoc(fleetDocument, data);
  });
  fleetSaveQueue = save.catch(() => undefined);
  return save;
};

export const saveCloudFleetData = async <T extends object>(data: T): Promise<void> => {
  try {
    await saveCloudFleetDataStrict(data);
  } catch (error) {
    console.error('Could not save fleet data to Firestore', error);
  }
};

// ---------------------------------------------------------------------------
// حفظ fleet/company بفحص تعارض عبر transaction
// ---------------------------------------------------------------------------

export type ConflictCheckResult =
  | { status: 'saved'; newFingerprint: string }
  | { status: 'conflict'; remoteFingerprint: string }
  | { status: 'network-error'; error: unknown };

/**
 * يحفظ FleetData داخل Firestore transaction:
 * 1. يقرأ المستند الحالي من السحابة
 * 2. يحسب بصمته ويقارنها بـ knownFingerprint (آخر بصمة تم تحميلها أو حفظها بنجاح)
 * 3. لو متطابقة → يكتب ويُرجع 'saved'
 * 4. لو مختلفة → يلغي الكتابة ويُرجع 'conflict'
 * 5. لو خطأ شبكة → يُرجع 'network-error'
 *
 * الـ queue تضمن أن طلبات الحفظ المتراكمة تُنفَّذ واحداً تلو الآخر.
 * الطلبات الوسيطة لا تضيع: كل طلب يمرر نسخته الخاصة من البيانات، لكن
 * الـ queue تُسلسلها فلا يُرسَل إلى السحابة إلا بعد انتهاء الطلب السابق.
 * البصمة المرجعية تبقى ثابتة حتى تُحدَّث من الخارج بعد نجاح الـ transaction.
 */
export const saveFleetDataWithConflictCheck = <T extends object>(
  data: T,
  knownFingerprint: string | null,
): Promise<ConflictCheckResult> => {
  if (!isFirebaseConfigured || !fleetDocument || !firestore) {
    return Promise.resolve({ status: 'network-error', error: new Error('Firestore not configured') });
  }

  const result = fleetSaveQueue.then(async (): Promise<ConflictCheckResult> => {
    await firebaseReady;
    try {
      let newFingerprint = '';
      await runTransaction(firestore!, async (tx) => {
        const snapshot = await tx.get(fleetDocument!);
        const remoteData = snapshot.exists() ? snapshot.data() : null;
        const remoteFingerprint = cloudDocFingerprint(remoteData);

        // لو المستند غير موجود في السحابة بعد، نقبل الكتابة بلا قيود
        if (snapshot.exists() && knownFingerprint !== null && remoteFingerprint !== knownFingerprint) {
          // إلغاء الـ transaction بخطأ مخصص
          throw Object.assign(new Error('CONFLICT'), { isConflict: true, remoteFingerprint });
        }

        tx.set(fleetDocument!, data);
        newFingerprint = cloudDocFingerprint(data);
      });
      return { status: 'saved', newFingerprint };
    } catch (error) {
      if (error instanceof Error && (error as Error & { isConflict?: boolean }).isConflict) {
        const remoteFingerprint = (error as Error & { remoteFingerprint?: string }).remoteFingerprint ?? '';
        return { status: 'conflict', remoteFingerprint };
      }
      return { status: 'network-error', error };
    }
  });

  // الـ queue تبتلع الأخطاء فقط كي لا تتوقف
  fleetSaveQueue = result.then(() => undefined).catch(() => undefined);
  return result;
};

// ---------------------------------------------------------------------------
// قراءة وحفظ خطوط السير — نفس النمط
// ---------------------------------------------------------------------------

export const readCloudRouteEntries = async <T>(): Promise<T[] | null> => {
  if (!isFirebaseConfigured || !routeDocument) return null;
  await firebaseReady;
  const snapshot = await getDoc(routeDocument);
  const records = snapshot.exists() ? snapshot.data().records : null;
  return Array.isArray(records) ? records as T[] : null;
};

export const saveCloudRouteEntries = async <T extends object>(records: T[]): Promise<void> => {
  if (!isFirebaseConfigured || !routeDocument) return;
  const save = routeSaveQueue.then(async () => {
    await firebaseReady;
    await setDoc(routeDocument, { records });
  });
  routeSaveQueue = save.catch(() => undefined);
  await save;
};

export const saveRouteEntriesWithConflictCheck = <T extends object>(
  records: T[],
  knownFingerprint: string | null,
): Promise<ConflictCheckResult> => {
  if (!isFirebaseConfigured || !routeDocument || !firestore) {
    return Promise.resolve({ status: 'network-error', error: new Error('Firestore not configured') });
  }

  const result = routeSaveQueue.then(async (): Promise<ConflictCheckResult> => {
    await firebaseReady;
    try {
      let newFingerprint = '';
      await runTransaction(firestore!, async (tx) => {
        const snapshot = await tx.get(routeDocument!);
        const remoteData = snapshot.exists() ? snapshot.data() : null;
        const remoteFingerprint = cloudDocFingerprint(remoteData);

        if (snapshot.exists() && knownFingerprint !== null && remoteFingerprint !== knownFingerprint) {
          throw Object.assign(new Error('CONFLICT'), { isConflict: true, remoteFingerprint });
        }

        tx.set(routeDocument!, { records });
        newFingerprint = cloudDocFingerprint({ records });
      });
      return { status: 'saved', newFingerprint };
    } catch (error) {
      if (error instanceof Error && (error as Error & { isConflict?: boolean }).isConflict) {
        const remoteFingerprint = (error as Error & { remoteFingerprint?: string }).remoteFingerprint ?? '';
        return { status: 'conflict', remoteFingerprint };
      }
      return { status: 'network-error', error };
    }
  });

  routeSaveQueue = result.then(() => undefined).catch(() => undefined);
  return result;
};
