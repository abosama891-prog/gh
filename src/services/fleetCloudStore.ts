import { doc, getDoc, runTransaction, setDoc } from 'firebase/firestore';
import { firebaseReady, firestore, isFirebaseConfigured } from './firebase';

const fleetDocument = firestore ? doc(firestore, 'fleet', 'company') : null;
const routeDocument = firestore ? doc(firestore, 'fleet', 'routes') : null;
let fleetSaveQueue: Promise<void> = Promise.resolve();
let routeSaveQueue: Promise<void> = Promise.resolve();

// ---------------------------------------------------------------------------
// البصمة المرجعية الموثوقة تُدار هنا داخل الـ store (وليس في الصفحة):
// تُحدَّث بعد نجاح كل حفظ وبعد كل تحميل، وتُقرأ داخل الـ queued task نفسه
// لحظة التنفيذ — فلا يُرسل حفظ متراكم بصمة قديمة فيتذكر تحديثه هو تحديثًا
// من جهاز آخر (سبب تكرار رسالة التعارض الكاذبة سابقًا).
// عند التعارض لا تُحدَّث البصمة المرجعية عمدًا: الحفظ اللاحق يظل محظورًا
// حتى يُعتمد أحد الطرفين صراحةً (سحب الأحدث أو إعادة تحميل).
// ---------------------------------------------------------------------------

let fleetKnownFingerprint: string | null = null;
let routesKnownFingerprint: string | null = null;

/** معرف الجلسة الحالية — للتشخيص فقط داخل syncMeta ولا يؤثر على التعارض */
const clientSessionId = `session-${Math.random().toString(36).slice(2, 10)}`;

export const markFleetCloudSynced = (fingerprint: string | null): void => {
  fleetKnownFingerprint = fingerprint;
};

export const markRoutesCloudSynced = (fingerprint: string | null): void => {
  routesKnownFingerprint = fingerprint;
};

/** حقل syncMeta يُخزَّن في المستند للتشخيص (وقت آخر كتابة ومعرف الجلسة) ولا يدخل في بصمة المحتوى */
type SyncMeta = { updatedAt: string; client: string };
const stripSyncMeta = (data: unknown): unknown => {
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const { syncMeta: _ignored, ...rest } = data as Record<string, unknown>;
    return rest;
  }
  return data;
};
const readSyncMeta = (data: unknown): SyncMeta | undefined => {
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const meta = (data as Record<string, unknown>).syncMeta as SyncMeta | undefined;
    if (meta && typeof meta.updatedAt === 'string') return meta;
  }
  return undefined;
};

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

/** بصمة مستند Firestore — محتوى فقط، تتجاهل syncMeta (الوقت/الجهاز لا يُحدثان تعارضًا) */
export const cloudDocFingerprint = (data: unknown): string => sortedStringify(stripSyncMeta(data)) ?? '';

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
    const data = snapshot.exists() ? snapshot.data() as T : null;
    markFleetCloudSynced(cloudDocFingerprint(data));
    return data;
  } catch (error) {
    console.error('Could not read fleet data from Firestore', error);
    return null;
  }
};

export const readCloudFleetDataStrict = async <T>(): Promise<T | null> => {
  if (!isFirebaseConfigured || !fleetDocument) throw new Error('Firestore is not configured');
  await firebaseReady;
  const snapshot = await getDoc(fleetDocument);
  const data = snapshot.exists() ? snapshot.data() as T : null;
  markFleetCloudSynced(cloudDocFingerprint(data));
  return data;
};

// ---------------------------------------------------------------------------
// الحفظ القديم (يظل موجوداً لاستخدامه في الاستيراد والحذف الجماعي والإشعارات)
// ---------------------------------------------------------------------------

export const saveCloudFleetDataStrict = <T extends object>(data: T): Promise<void> => {
  if (!isFirebaseConfigured || !fleetDocument) return Promise.resolve();
  const save = fleetSaveQueue.then(async () => {
    await firebaseReady;
    const syncMeta: SyncMeta = { updatedAt: new Date().toISOString(), client: clientSessionId };
    await setDoc(fleetDocument, { ...data, syncMeta });
    markFleetCloudSynced(cloudDocFingerprint(data));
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
  | { status: 'conflict'; remoteFingerprint: string; remoteUpdatedAt?: string }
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
 * الـ queue تُسلسلها فلا يُرسَل إلى السحابة إلا بعد انتهاء الطلب السابق،
 * والبصمة المرجعية تُقرأ لحظة التنفيذ داخل الـ task نفسه (بعد تحديث الحفظ السابق).
 *
 * قواعد التعارض:
 * - لو محتوى السحابة مطابق تمامًا لما سنكتبه → لا كتابة ولا تعارض حتى لو
 *   كتبها جهاز/وقت مختلف (المحتوى هو الحكم، لا الوقت ولا معرف الجهاز).
 * - لو اختلفت نسخة السحابة عن بصمتنا المرجعية → تعارض حقيقي:
 *   لا كتابة فوق السحابة، والبصمة المرجعية لا تتغير.
 * - الكتابة المتطابقة مع السحابة (no-op) لا ترفع رقم النسخة ولا تُحدّث syncMeta.
 */
export const saveFleetDataWithConflictCheck = <T extends object>(
  data: T,
): Promise<ConflictCheckResult> => {
  if (!isFirebaseConfigured || !fleetDocument || !firestore) {
    return Promise.resolve({ status: 'network-error', error: new Error('Firestore not configured') });
  }

  const result = fleetSaveQueue.then(async (): Promise<ConflictCheckResult> => {
    await firebaseReady;
    const knownFingerprint = fleetKnownFingerprint;
    try {
      const contentFingerprint = cloudDocFingerprint(data);
      let newFingerprint = '';
      await runTransaction(firestore!, async (tx) => {
        const snapshot = await tx.get(fleetDocument!);
        const remoteData = snapshot.exists() ? snapshot.data() : null;
        const remoteFingerprint = cloudDocFingerprint(remoteData);

        // المحتوى متطابق تمامًا → لا تعارض ولا كتابة بلا تغيير فعلي
        if (snapshot.exists() && remoteFingerprint === contentFingerprint) {
          newFingerprint = remoteFingerprint;
          return;
        }

        // لو المستند غير موجود في السحابة بعد، نقبل الكتابة بلا قيود
        if (snapshot.exists() && knownFingerprint !== null && remoteFingerprint !== knownFingerprint) {
          // إلغاء الـ transaction بخطأ مخصص — دون تحديث البصمة المرجعية
          throw Object.assign(new Error('CONFLICT'), {
            isConflict: true,
            remoteFingerprint,
            remoteUpdatedAt: readSyncMeta(remoteData)?.updatedAt,
          });
        }

        const syncMeta: SyncMeta = { updatedAt: new Date().toISOString(), client: clientSessionId };
        tx.set(fleetDocument!, { ...data, syncMeta });
        newFingerprint = contentFingerprint;
      });
      fleetKnownFingerprint = newFingerprint;
      return { status: 'saved', newFingerprint };
    } catch (error) {
      if (error instanceof Error && (error as Error & { isConflict?: boolean }).isConflict) {
        const conflictError = error as Error & { remoteFingerprint?: string; remoteUpdatedAt?: string };
        return {
          status: 'conflict',
          remoteFingerprint: conflictError.remoteFingerprint ?? '',
          remoteUpdatedAt: conflictError.remoteUpdatedAt,
        };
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
  markRoutesCloudSynced(cloudDocFingerprint({ records: Array.isArray(records) ? records : null }));
  return Array.isArray(records) ? records as T[] : null;
};

export const saveCloudRouteEntries = async <T extends object>(records: T[]): Promise<void> => {
  if (!isFirebaseConfigured || !routeDocument) return;
  const save = routeSaveQueue.then(async () => {
    await firebaseReady;
    const syncMeta: SyncMeta = { updatedAt: new Date().toISOString(), client: clientSessionId };
    await setDoc(routeDocument, { records, syncMeta });
    markRoutesCloudSynced(cloudDocFingerprint({ records }));
  });
  routeSaveQueue = save.catch(() => undefined);
  await save;
};

export const saveRouteEntriesWithConflictCheck = <T extends object>(
  records: T[],
): Promise<ConflictCheckResult> => {
  if (!isFirebaseConfigured || !routeDocument || !firestore) {
    return Promise.resolve({ status: 'network-error', error: new Error('Firestore not configured') });
  }

  const result = routeSaveQueue.then(async (): Promise<ConflictCheckResult> => {
    await firebaseReady;
    const knownFingerprint = routesKnownFingerprint;
    try {
      const contentFingerprint = cloudDocFingerprint({ records });
      let newFingerprint = '';
      await runTransaction(firestore!, async (tx) => {
        const snapshot = await tx.get(routeDocument!);
        const remoteData = snapshot.exists() ? snapshot.data() : null;
        const remoteFingerprint = cloudDocFingerprint(remoteData);

        // المحتوى متطابق تمامًا → لا تعارض ولا كتابة بلا تغيير فعلي
        if (snapshot.exists() && remoteFingerprint === contentFingerprint) {
          newFingerprint = remoteFingerprint;
          return;
        }

        if (snapshot.exists() && knownFingerprint !== null && remoteFingerprint !== knownFingerprint) {
          throw Object.assign(new Error('CONFLICT'), {
            isConflict: true,
            remoteFingerprint,
            remoteUpdatedAt: readSyncMeta(remoteData)?.updatedAt,
          });
        }

        const syncMeta: SyncMeta = { updatedAt: new Date().toISOString(), client: clientSessionId };
        tx.set(routeDocument!, { records, syncMeta });
        newFingerprint = contentFingerprint;
      });
      routesKnownFingerprint = newFingerprint;
      return { status: 'saved', newFingerprint };
    } catch (error) {
      if (error instanceof Error && (error as Error & { isConflict?: boolean }).isConflict) {
        const conflictError = error as Error & { remoteFingerprint?: string; remoteUpdatedAt?: string };
        return {
          status: 'conflict',
          remoteFingerprint: conflictError.remoteFingerprint ?? '',
          remoteUpdatedAt: conflictError.remoteUpdatedAt,
        };
      }
      return { status: 'network-error', error };
    }
  });

  routeSaveQueue = result.then(() => undefined).catch(() => undefined);
  return result;
};
