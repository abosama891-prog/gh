import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { Activity, AlertCircle, ArrowRight, Bell, BusFront, CalendarDays, Calculator, Car, CarFront, CarTaxiFront, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Copy, Disc, Download, Droplet, Droplets, FileText, Fuel, Gavel, Gauge, GitMerge, Home, KeyRound, LayoutDashboard, ListOrdered, LogOut, MapPin, MapPinned, MoreHorizontal, MoreVertical, Palette, Pencil, Plus, PlusCircle, Receipt, RefreshCw, RotateCcw, Save, Search, Settings, Siren, Sparkles, Trash2, TrendingDown, TrendingUp, Truck, Upload, Users, Utensils, Wrench, X } from 'lucide-react';
import { addGuest, addManager, changeManagerPassword, deleteGuest as deleteGuestFromCloud, deleteManager as deleteManagerFromCloud, readAdmins, setGuestActive, setManagerActive, subscribeToFleetManagers, subscribeToFleetUsers, updateGuest, updateManager } from '../../services/fleetUserStore';
import type { FleetGuest, FleetManager, FleetUser } from '../../services/fleetUserStore';
import { firestore, isFirebaseConfigured } from '../../services/firebase';
import { cloudDocFingerprint, readCloudFleetData, readCloudFleetDataStrict, readCloudRouteEntries, saveFleetDataWithConflictCheck, saveRouteEntriesWithConflictCheck } from '../../services/fleetCloudStore';
import type { CloudSyncState } from '../../services/fleetCloudStore';
import { firebaseAuth } from '../../services/firebase';
import { publishDeviationNotification, subscribeToDeviationNotifications } from '../../services/deviationNotificationStore';
import type { DeviationNotification, FleetNotification, FleetUpdateNotification } from '../../services/deviationNotificationStore';
import { clearFleetAuditLog, recordFleetAuditEntry, subscribeToFleetAuditLog } from '../../services/fleetAuditLog';
import type { FleetAuditAction, FleetAuditEntry } from '../../services/fleetAuditLog';
import { applyUpdate } from '../../services/serviceWorker';
import { clearDeferredPrompt, getDeferredPrompt } from '../../services/pwaInstall';
import DailyStatementBoard from './DailyStatementBoard';
import { loadMoreGpsLogs, subscribeToGpsLogs } from '../../services/gpsStore';
import type { GpsLog, GpsLogCursor } from '../../services/gpsStore';
import './car-fuel.css';

type VehicleType = 'dmax' | 'chevrolet' | 'bus';
type VehicleTypeColors = Record<VehicleType, string>;
const vehicleTypeOptions: { value: VehicleType; label: string }[] = [
  { value: 'dmax', label: 'ديمكس' },
  { value: 'chevrolet', label: 'شفر' },
  { value: 'bus', label: 'منى باص' },
];
const isVehicleType = (value: string): value is VehicleType => vehicleTypeOptions.some((option) => option.value === value);
const defaultVehicleTypeColors: VehicleTypeColors = {
  dmax: '#19776c',
  chevrolet: '#8a3f70',
  bus: '#426f91',
};
const normalizeVehicleTypeColors = (colors?: Partial<VehicleTypeColors>): VehicleTypeColors => ({
  dmax: typeof colors?.dmax === 'string' && /^#[0-9a-f]{6}$/i.test(colors.dmax) ? colors.dmax : defaultVehicleTypeColors.dmax,
  chevrolet: typeof colors?.chevrolet === 'string' && /^#[0-9a-f]{6}$/i.test(colors.chevrolet) ? colors.chevrolet : defaultVehicleTypeColors.chevrolet,
  bus: typeof colors?.bus === 'string' && /^#[0-9a-f]{6}$/i.test(colors.bus) ? colors.bus : defaultVehicleTypeColors.bus,
});
const vehicleTypeLabel = (vehicle: Vehicle) => {
  const type = vehicle.vehicleType || inferVehicleType(vehicle.name);
  return vehicleTypeOptions.find((option) => option.value === type)?.label || 'نوع غير محدد';
};
const inferVehicleType = (name: string): VehicleType | undefined => {
  const normalizedName = name.toLocaleLowerCase('ar');
  if (/ديمكس|ديماكس|d-?max/.test(normalizedName)) return 'dmax';
  if (/شفر|شيفر|شفروليه|chevrolet/.test(normalizedName)) return 'chevrolet';
  if (/باص|أتوبيس|اوتوبيس|bus/.test(normalizedName)) return 'bus';
  return undefined;
};

type Vehicle = {
  id: string;
  name: string;
  vehicleType?: VehicleType;
  plate: string;
  driver: string;
  openingOdometer: number;
  kmPerLiter: number;
  fuelLitersPer105Km?: number;
  fuelDistanceBaseKm?: number;
};

type FuelEntry = {
  id: string;
  createdAt?: string;
  documentNumber?: string;
  vehicleId: string;
  date: string;
  startOdometer: number;
  currentOdometer: number;
  liters: number;
  pricePerLiter: number;
  allowancePricePerLiter?: number;
  fuelActualValue?: number;
  fuelActualExpression?: string;
  driver?: string;
  note: string;
  route?: string;
  allowanceValue?: number;
  expenses?: Partial<ExpenseBreakdown>;
  expenseExpressions?: Partial<Record<keyof ExpenseBreakdown, string>>;
};

// ملاحظات أرقام المستندات الناقصة (تُخزَّن مع بيانات الموقع وتتزامن وتدخل النسخة الاحتياطية)
type SequenceNoteKind = 'maintenance' | 'cancelled';
// سطر صيانة داخل الملاحظة: سيارة ومبلغها (رقم واحد ممكن يبقى صيانة لكذا سيارة)
type SequenceNoteLine = { vehicleId: string; vehicleName: string; amount: number };
type SequenceDocumentNote = { kind: SequenceNoteKind; note: string; lines?: SequenceNoteLine[] };
type SequenceDocumentNotes = Record<string, SequenceDocumentNote>;
// مفتاح الملاحظة: السنة والشهر (YYYY-MM) + رقم المستند
const sequenceNoteKey = (month: string, number: number) => `${month}_${number}`;
// نص الملاحظة المشتق من أسطر الصيانة (صيانة + اسم السيارة + المبلغ)
const maintenanceNoteSummary = (lines: SequenceNoteLine[]) => lines.map((line) => `${line.vehicleName} ${numberFormat.format(line.amount)}`).join(' · ');
// رقم مستند الصيانة التالي: آخر رقم مستند معروض + 1، ويتخطى ملاحظات التسلسل المتصلة بعده مباشرة بس
// في نفس الشهر ده (month = YYYY-MM) — ملاحظة من شهر تاني نفس الرقم ما تقفزش بالاقتراح
const nextDocumentNumberAfter = (lastDisplayed: string | null, notes?: SequenceDocumentNotes, extraConsumed?: number, month?: string): string => {
  if (!lastDisplayed) return '';
  const base = parseInt(lastDisplayed.trim(), 10);
  if (!Number.isFinite(base)) return '';
  const noted = new Set<number>();
  for (const key of Object.keys(notes || {})) {
    const separator = key.lastIndexOf('_');
    if (separator < 0) continue;
    // مفتاح الملاحظة = YYYY-MM_رقم: ناخد ملاحظات نفس الشهر بس
    if (month && key.slice(0, separator) !== month) continue;
    const digits = key.slice(separator + 1);
    if (/^\d+$/.test(digits)) noted.add(parseInt(digits, 10));
  }
  if (typeof extraConsumed === 'number' && Number.isFinite(extraConsumed)) noted.add(extraConsumed);
  let next = base + 1;
  while (noted.has(next)) next += 1;
  return String(next);
};
type SequenceRowStatus = 'entered' | 'missing' | 'duplicate' | 'noted';
type SequenceRow = {
  number: number;
  raw: string;
  status: SequenceRowStatus;
  dates: string[];
  count: number;
  entry: FuelEntry | null;
  entries: FuelEntry[];
  noteKind: SequenceNoteKind | null;
  noteText: string;
  noteLines: SequenceNoteLine[];
};
// تنظيف اختياري: البيانات القديمة من غير ملاحظات تشتغل زي ما هي من غير ترحيل ولا فقد
const normalizeSequenceNoteLines = (lines?: SequenceNoteLine[]): SequenceNoteLine[] | undefined => {
  if (!Array.isArray(lines)) return undefined;
  const result: SequenceNoteLine[] = [];
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue;
    const amount = typeof line.amount === 'number' && Number.isFinite(line.amount) ? line.amount : 0;
    const vehicleName = typeof line.vehicleName === 'string' ? line.vehicleName : '';
    if (!vehicleName && amount === 0) continue;
    result.push({ vehicleId: typeof line.vehicleId === 'string' ? line.vehicleId : '', vehicleName, amount });
  }
  return result.length > 0 ? result : undefined;
};
const normalizeSequenceDocumentNotes = (notes?: SequenceDocumentNotes): SequenceDocumentNotes | undefined => {
  if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return undefined;
  const result: SequenceDocumentNotes = {};
  for (const [key, value] of Object.entries(notes)) {
    if (!value || typeof value !== 'object') continue;
    const kind = (value as SequenceDocumentNote).kind;
    if (kind !== 'maintenance' && kind !== 'cancelled') continue;
    const lines = normalizeSequenceNoteLines((value as SequenceDocumentNote).lines);
    result[key] = {
      kind,
      note: typeof (value as SequenceDocumentNote).note === 'string' ? (value as SequenceDocumentNote).note : '',
      ...(lines ? { lines } : {}),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
};
const sequenceNoteKindLabel = (kind: SequenceNoteKind | null) => (kind === 'maintenance' ? 'صيانة' : kind === 'cancelled' ? 'ملغي' : 'ملاحظة');

type RouteEntry = {
  id: string;
  date: string;
  vehicleId: string | null;
  isDailyVehicle?: boolean;
  dailyVehicleId?: string;
  vehicleName: string;
  plate: string;
  departure: string;
  route: string;
  representative: string;
  driver: string;
};

type RouteDailyDraft = Pick<RouteEntry, 'departure' | 'route' | 'representative' | 'driver'>;
type RouteBoardVehicle = { id: string; fleetVehicleId: string | null; name: string; plate: string; isDailyOnly: boolean };
type DeviationNote = { text: string; createdAt: string };
type DeviationNotesByMonth = Record<string, Record<string, DeviationNote>>;

type ExpenseBreakdown = {
  mealAllowance: number;
  tolls: number;
  traffic: number;
  violations: number;
  maintenance: number;
  extra: number;
  carWash: number;
  tireExpenses: number;
  oilChange: number;
  transport: number;
  other: number;
};

type ExpenseInputs = Record<keyof ExpenseBreakdown, string>;

type EntryForm = {
  documentNumber: string;
  vehicleId: string;
  driver: string;
  startOdometer: string;
  currentOdometer: string;
  liters: string;
  pricePerLiter: string;
  fuelActualValue: string;
  allowanceValue: string;
  date: string;
  route: string;
  note: string;
  expenses: ExpenseInputs;
};

type EntryDraft = {
  form: EntryForm;
  fuelAmountDraft: string;
  expenseAmountDrafts: ExpenseInputs;
  entryPlateSearch: string;
};

type EntryColumnKey = 'documentNumber' | 'date' | 'vehicle' | 'startOdometer' | 'currentOdometer' | 'distance' | 'expectedFuel' | 'fuel' | 'deviation' | 'totalCost';
type DetailColumnKey = 'documentNumber' | 'date' | 'driver' | 'route' | 'startOdometer' | 'currentOdometer' | 'distance' | 'liters' | 'allowance' | 'actual' | 'deviation' | 'rate' | `expense:${keyof ExpenseBreakdown}` | 'totalCost';
const entryColumns: { key: EntryColumnKey; label: string }[] = [
  { key: 'documentNumber', label: 'رقم المستند' },
  { key: 'date', label: 'التاريخ' },
  { key: 'vehicle', label: 'السيارة' },
  { key: 'startOdometer', label: 'سابقة' },
  { key: 'currentOdometer', label: 'حالية' },
  { key: 'distance', label: 'الفجوة (كم)' },
  { key: 'expectedFuel', label: 'الوقود المتوقع' },
  { key: 'fuel', label: 'المصروف' },
  { key: 'deviation', label: 'انحراف التموين (جنيه)' },
  { key: 'totalCost', label: 'الإجمالي' },
];
const defaultEntryColumnVisibility = Object.fromEntries(entryColumns.map(({ key }) => [key, true])) as Record<EntryColumnKey, boolean>;
const readDetailColumnVisibility = (storageKey: string, legacyStorageKey: string): Partial<Record<DetailColumnKey, boolean>> => {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || 'null') as unknown;
    const legacy = JSON.parse(localStorage.getItem(legacyStorageKey) || 'null') as unknown;
    const storedPreferences = stored && typeof stored === 'object' && !Array.isArray(stored)
      ? stored as Record<string, unknown>
      : legacy && typeof legacy === 'object' && !Array.isArray(legacy)
        ? Object.values(legacy as Record<string, unknown>).find((value) => value && typeof value === 'object' && !Array.isArray(value)) as Record<string, unknown> | undefined
        : undefined;
    if (!storedPreferences) return {};
    return Object.fromEntries(
      Object.entries(storedPreferences).filter((entry): entry is [DetailColumnKey, boolean] => typeof entry[1] === 'boolean'),
    ) as Partial<Record<DetailColumnKey, boolean>>;
  } catch (error) {
    console.error('Failed to read vehicle detail column preferences', error);
    return {};
  }
};

type FleetData = { vehicles: Vehicle[]; entries: FuelEntry[]; allowancePricePerLiter?: number; vehicleTypeColors?: VehicleTypeColors; hiddenDeviationVehicleIds?: string[]; customDriverNames?: string[]; customRouteNames?: string[]; hiddenDriverNames?: string[]; hiddenRouteNames?: string[]; sequenceDocumentNotes?: SequenceDocumentNotes };
const STORAGE_KEY = 'company-fleet-fuel-v1';
const ROUTE_STORAGE_KEY = 'company-fleet-routes-v1';
const DEFAULT_ALLOWANCE_PRICE = 15.75;
const themePresets = {
  'dark-premium': {
    label: 'داكن',
    emoji: 'ً🌟',
    description: 'خلفية داكنة + ذهبي',
    background: '#0a0f1c',
    surface: '#111827',
    soft: '#1f2937',
    ink: '#f9fafb',
    inkSoft: '#d1d5db',
    inkMuted: '#9ca3af',
    line: '#1f2937',
    accent: '#fbbf24',
    accentDark: '#f59e0b',
    accentSoft: 'rgba(251,191,36,0.12)',
    heading: '#fbbf24',
    fontHeading: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  'emerald-light': {
    label: 'دافئ',
    emoji: '✨',
    description: 'كريمي + بني ذهبي',
    background: '#fdfbf7',
    surface: '#fffbf0',
    soft: '#f5ead5',
    ink: '#44403c',
    inkSoft: '#57534e',
    inkMuted: '#78716c',
    line: '#e7e5e4',
    accent: '#b45309',
    accentDark: '#92400e',
    accentSoft: 'rgba(180,83,9,0.12)',
    heading: '#78350f',
    fontHeading: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  'warm-luxury': {
    label: 'برتقالي',
    emoji: '🚚',
    description: 'برتقالي حيوي + رمادي ثلجي',
    background: '#f8fafc',
    surface: '#ffffff',
    soft: '#fff7ed',
    ink: '#1e293b',
    inkSoft: '#334155',
    inkMuted: '#64748b',
    line: '#ffedd5',
    accent: '#ea580c',
    accentDark: '#c2410c',
    accentSoft: 'rgba(234,88,12,0.12)',
    heading: '#9a3412',
    fontHeading: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
} as const;
type ThemeKey = keyof typeof themePresets;
const resolveTheme = (storedTheme: string | null): ThemeKey => {
  if (storedTheme === 'dark-premium' || storedTheme === 'emerald-light' || storedTheme === 'warm-luxury') {
    return storedTheme;
  }
  return 'warm-luxury';
};
const themeOptions: ThemeKey[] = ['dark-premium', 'emerald-light', 'warm-luxury'];
const fontSizePresets = { small: 'صغير', medium: 'متوسط', large: 'كبير' } as const;
type FontSizeKey = keyof typeof fontSizePresets;
const today = () => new Date().toISOString().slice(0, 10);
const vehicleToneStyle = (vehicleId: string, vehicles: Vehicle[], vehicleTypeColors: VehicleTypeColors = defaultVehicleTypeColors): React.CSSProperties => {
  const vehicle = vehicles.find((item) => item.id === vehicleId);
  const vehicleType = vehicle?.vehicleType || (vehicle ? inferVehicleType(vehicle.name) : undefined);
  const accent = vehicleType ? vehicleTypeColors[vehicleType] : undefined;
  const index = vehicles.findIndex((item) => item.id === vehicleId);
  const palette = [
    ['#19776c', '#edf6f3', '#cfe4dc'],
    ['#426f91', '#eef4f8', '#d3e0e9'],
    ['#a66e2d', '#faf4e9', '#e8dbc2'],
    ['#a85851', '#faf0ef', '#ead7d4'],
    ['#6d7d45', '#f3f5ec', '#dfe4d0'],
  ];
  const [fallbackAccent, tint, line] = index < palette.length
    ? palette[Math.max(0, index)]
    : (() => {
      const hue = (index * 137.508 + 29) % 360;
      return [`hsl(${hue} 36% 38%)`, `hsl(${hue} 32% 96%)`, `hsl(${hue} 25% 84%)`];
    })();
  const effectiveAccent = accent || fallbackAccent;
  return {
    '--vehicle-accent': effectiveAccent,
    '--vehicle-tint': accent ? `color-mix(in srgb, ${accent} 8%, white)` : tint,
    '--vehicle-line': accent ? `color-mix(in srgb, ${accent} 25%, white)` : line,
  } as React.CSSProperties;
};

const initialData: FleetData = {
  vehicleTypeColors: defaultVehicleTypeColors,
  vehicles: [
    { id: 'v1', name: 'تويوتا هايلوكس', plate: 'ر س د 4821', driver: 'أحمد العتيبي', openingOdometer: 42800, kmPerLiter: 8.5, fuelLitersPer105Km: 20 },
    { id: 'v2', name: 'نيسان باترول', plate: 'ر س د 1936', driver: 'خالد الحربي', openingOdometer: 71650, kmPerLiter: 6.8, fuelLitersPer105Km: 20 },
    { id: 'v3', name: 'فورد ترانزيت', plate: 'ر س د 7054', driver: 'سالم القحطاني', openingOdometer: 25400, kmPerLiter: 9.2, fuelLitersPer105Km: 20 },
  ],
  entries: [
    { id: 'e1', vehicleId: 'v1', date: '2026-09-24', startOdometer: 42800, currentOdometer: 43120, liters: 43, pricePerLiter: 2.18, note: 'محطة طريق المطار' },
    { id: 'e2', vehicleId: 'v2', date: '2026-09-25', startOdometer: 71650, currentOdometer: 72058, liters: 68, pricePerLiter: 2.18, note: 'مهمة ميدانية' },
    { id: 'e3', vehicleId: 'v3', date: '2026-09-26', startOdometer: 25400, currentOdometer: 25720, liters: 32, pricePerLiter: 2.18, note: '' },
  ],
};

const readData = (): FleetData => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return initialData;
    const parsed = JSON.parse(stored) as FleetData;
    return {
      ...parsed,
      vehicleTypeColors: normalizeVehicleTypeColors(parsed.vehicleTypeColors),
      hiddenDeviationVehicleIds: Array.isArray(parsed.hiddenDeviationVehicleIds)
        ? [...new Set(parsed.hiddenDeviationVehicleIds.filter((id): id is string => typeof id === 'string'))]
        : [],
      sequenceDocumentNotes: normalizeSequenceDocumentNotes(parsed.sequenceDocumentNotes),
    };
  } catch {
    return initialData;
  }
};

const normalizeFleetData = (data: FleetData): FleetData => migrateLegacyFuelEntries({
  ...data,
  vehicleTypeColors: normalizeVehicleTypeColors(data.vehicleTypeColors),
  hiddenDeviationVehicleIds: Array.isArray(data.hiddenDeviationVehicleIds)
    ? [...new Set(data.hiddenDeviationVehicleIds.filter((id): id is string => typeof id === 'string'))]
    : [],
  sequenceDocumentNotes: normalizeSequenceDocumentNotes(data.sequenceDocumentNotes),
});
const fleetDataFingerprint = (data: FleetData) => JSON.stringify({
  vehicles: data.vehicles,
  entries: data.entries,
  allowancePricePerLiter: data.allowancePricePerLiter,
  vehicleTypeColors: normalizeVehicleTypeColors(data.vehicleTypeColors),
  hiddenDeviationVehicleIds: data.hiddenDeviationVehicleIds || [],
  sequenceDocumentNotes: data.sequenceDocumentNotes || {},
});
const isFleetUpdateNotification = (notification: FleetNotification): notification is FleetUpdateNotification => notification.kind === 'fleet-update';
const normalizeVehicleSearchText = (value: string) => value
  .toLocaleLowerCase('ar')
  .normalize('NFKC')
  .replace(/[أإآٱ]/g, 'ا')
  .replace(/ؤ/g, 'و')
  .replace(/ئ/g, 'ي')
  .replace(/ء/g, '')
  .normalize('NFKD')
  .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
  .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
  .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
  .replace(/\s+/g, ' ')
  .trim();
const normalizeVehicleSearchKey = (value: string) => normalizeVehicleSearchText(value).replace(/\s/g, '');
const filterVehicles = (query: string, vehicles: Vehicle[]) => {
  const searchKey = normalizeVehicleSearchKey(query);
  if (!searchKey) return vehicles;
  return vehicles.filter((vehicle) => (
    normalizeVehicleSearchKey(vehicle.plate).includes(searchKey)
    || normalizeVehicleSearchKey(vehicle.name).includes(searchKey)
  ));
};
const findUniqueVehicleMatch = (query: string, vehicles: Vehicle[]) => {
  const matches = filterVehicles(query, vehicles);
  return normalizeVehicleSearchKey(query) && matches.length === 1 ? matches[0] : undefined;
};
const matchesVehicleSearchText = (query: string, value: string) => {
  const searchKey = normalizeVehicleSearchKey(query);
  return !searchKey || normalizeVehicleSearchKey(value).includes(searchKey);
};
type NotificationListItem = { kind: 'single'; notification: FleetNotification } | {
  kind: 'deviation-group';
  id: string;
  notifications: DeviationNotification[];
  plates: string[];
  createdAt: string;
};
const formatNotificationTimestamp = (value: string) => {
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime())
    ? ''
    : new Intl.DateTimeFormat('ar-EG', { dateStyle: 'short', timeStyle: 'short' }).format(timestamp);
};

/** رسالة تعارض موحّدة: تعرض وقت آخر تحديث سحابي ووقت آخر مزامنة على هذا الجهاز */
const conflictNoticeText = (remoteUpdatedAt: string | undefined, localSyncTime: string | null, subject: string): string => {
  const remoteTime = remoteUpdatedAt ? `آخر تحديث سحابي: ${formatNotificationTimestamp(remoteUpdatedAt)}` : 'آخر تحديث سحابي: غير معروف';
  const localTime = localSyncTime ? `آخر مزامنة على هذا الجهاز: ${formatNotificationTimestamp(localSyncTime)}` : 'آخر مزامنة على هذا الجهاز: لم تتم بعد';
  return `⚠️ تم إيقاف الحفظ السحابي لـ${subject} حمايةً لبياناتك: يوجد تحديث أحدث من جهاز آخر ونسخة هذا الجهاز مختلفة عنه. ${remoteTime}. ${localTime}. بياناتك المحلية محفوظة ولم تُمس، والسحابة لم تُكتب فوقها. صدّر نسخة احتياطية JSON ثم أعد تحميل الصفحة لاسترجاع النسخة الأحدث.`;
};

const isRouteEntry = (value: unknown): value is RouteEntry => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<RouteEntry>;
  return typeof entry.id === 'string'
    && typeof entry.date === 'string'
    && (typeof entry.vehicleId === 'string' || entry.vehicleId === null)
    && (entry.isDailyVehicle === undefined || typeof entry.isDailyVehicle === 'boolean')
    && (entry.dailyVehicleId === undefined || typeof entry.dailyVehicleId === 'string')
    && typeof entry.vehicleName === 'string'
    && typeof entry.plate === 'string'
    && typeof entry.departure === 'string'
    && typeof entry.route === 'string'
    && typeof entry.representative === 'string'
    && typeof entry.driver === 'string';
};

const readRouteEntries = (): RouteEntry[] => {
  try {
    const stored = localStorage.getItem(ROUTE_STORAGE_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isRouteEntry) : [];
  } catch (error) {
    console.error('Failed to read daily route records', error);
    return [];
  }
};

const numberFormat = new Intl.NumberFormat('en-EG', { maximumFractionDigits: 1 });
const currencyFormat = new Intl.NumberFormat('en-EG', { style: 'currency', currency: 'EGP', maximumFractionDigits: 0 });
const rateFormat = new Intl.NumberFormat('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit' });
const formatDateArabic = (value: string) => dateFormat.format(new Date(`${value}T00:00:00`));
const formatDateFilter = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
};
const parseDateFilter = (value: string): string | null => {
  const normalized = normalizeVehicleSearchText(value).replace(/[.-]/g, '/');
  if (!normalized) return '';
  const match = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const [, dayText, monthText, yearText] = match;
  const day = Number(dayText);
  const month = Number(monthText);
  const year = Number(yearText);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${yearText}-${monthText.padStart(2, '0')}-${dayText.padStart(2, '0')}`;
};
const fuelAllowanceRate = (data: FleetData) => data.allowancePricePerLiter ?? DEFAULT_ALLOWANCE_PRICE;
const vehicleFuelRate = (vehicle: Vehicle) => vehicle.fuelLitersPer105Km ?? 20;
const vehicleDistanceBase = (vehicle: Vehicle) => vehicle.fuelDistanceBaseKm ?? 105;
const litersForDistance = (vehicle: Vehicle, distance: number) => Math.max(0, distance) / vehicleDistanceBase(vehicle) * vehicleFuelRate(vehicle);
const litersForEntry = (entry: FuelEntry, vehicle?: Vehicle) => vehicle ? litersForDistance(vehicle, entry.currentOdometer - entry.startOdometer) : entry.liters;
const expenseFields: Array<{ key: keyof ExpenseBreakdown; label: string; shortLabel: string; color: string }> = [
  { key: 'mealAllowance', label: 'بدل وجبات', shortLabel: 'مصاريف', color: '#3d7a26' },
  { key: 'extra', label: 'إضافي', shortLabel: 'إضافي', color: '#7c3fa0' },
  { key: 'maintenance', label: 'صيانة', shortLabel: 'صيانة', color: '#1e5c9e' },
  { key: 'tolls', label: 'كارتة', shortLabel: 'كارتة', color: '#8a6000' },
  { key: 'traffic', label: 'مرور', shortLabel: 'مرور', color: '#3c3fb8' },
  { key: 'violations', label: 'مخالفات', shortLabel: 'مخالفات', color: '#b02020' },
  { key: 'carWash', label: 'غسيل سيارة', shortLabel: 'غسيل', color: '#1478a0' },
  { key: 'tireExpenses', label: 'مصاريف كاوتش', shortLabel: 'كاوتش', color: '#6b5040' },
  { key: 'oilChange', label: 'غيار زيت', shortLabel: 'زيت', color: '#c05000' },
  { key: 'transport', label: 'نقل وانتقال', shortLabel: 'مواصلات', color: '#1a6b60' },
  { key: 'other', label: 'أخرى', shortLabel: 'أخرى', color: '#56607a' },
];
const qcExpenseIcons: Record<keyof ExpenseBreakdown, typeof Utensils> = {
  mealAllowance: Utensils,
  extra: PlusCircle,
  maintenance: Wrench,
  tolls: Receipt,
  traffic: Siren,
  violations: Gavel,
  carWash: Droplets,
  tireExpenses: Disc,
  oilChange: Droplet,
  transport: BusFront,
  other: MoreHorizontal,
};
const compactExpenseHeaders: Record<keyof ExpenseBreakdown, string> = {
  mealAllowance: 'مصاريف',
  extra: 'إضافي',
  maintenance: 'صيانة',
  tolls: 'كارتة',
  traffic: 'مرور',
  violations: 'مخالفات',
  carWash: 'غسيل',
  tireExpenses: 'كاوتش',
  oilChange: 'زيت',
  transport: 'مواصلات',
  other: 'أخرى',
};
const templateHeaderAliases: Record<string, string> = {
  'اللوحة': 'رقم اللوحة',
  'السيارة': 'اسم السيارة',
  'السائق': 'اسم السائق',
  'خط سير': 'خط السير',
  'المسار': 'خط السير',
  'سابقة': 'القراءة السابقة',
  'حالية': 'القراءة الحالية',
  'قراءة سابقة': 'القراءة السابقة',
  'قراءة حالية': 'القراءة الحالية',
  'تموين فعلي': 'مصروف الوقود الفعلي (جنيه)',
  'التموين الفعلي': 'مصروف الوقود الفعلي (جنيه)',
  'مصروف الوقود': 'مصروف الوقود الفعلي (جنيه)',
  'مصروف الوقود الفعلي': 'مصروف الوقود الفعلي (جنيه)',
  'قيمة التموين الفعلية': 'مصروف الوقود الفعلي (جنيه)',
  'قيمة التموين الفعلية (جنيه)': 'مصروف الوقود الفعلي (جنيه)',
  'اللترات': 'التموين الفعلي (لتر - محسوب)',
  'عدد اللترات': 'التموين الفعلي (لتر - محسوب)',
  'تموين قراءة': 'قيمة التموين المقررة (جنيه - محسوبة)',
  'التموين المقرر': 'قيمة التموين المقررة (جنيه - محسوبة)',
  'قيمة التموين المقررة': 'قيمة التموين المقررة (جنيه - محسوبة)',
  'الانحراف': 'الانحراف (جنيه - محسوب)',
  'الإجمالي': 'إجمالي مصاريف السيارة (جنيه - محسوب)',
  'إجمالي المصروف': 'إجمالي مصاريف السيارة (جنيه - محسوب)',
  'ملاحظات': 'التفصيل',
  ...Object.fromEntries(expenseFields.map(({ key, label }) => [
    compactExpenseHeaders[key],
    `${label} (جنيه)`,
  ])),
};
const normalizeTemplateHeader = (header: string) => {
  const normalized = header.trim();
  return Object.prototype.hasOwnProperty.call(templateHeaderAliases, normalized)
    ? templateHeaderAliases[normalized]
    : normalized;
};
const normalizeTemplateHeaders = (headers: string[]) => {
  const normalizedHeaders: string[] = [];
  const seenHeaders = new Set<string>();

  headers.forEach((headerValue) => {
    const header = normalizeTemplateHeader((headerValue ?? '').trim());
    if (!header) return;
    const trimmed = header.trim();
    const isWorksheetTitle = /^(سجل السيارة|قالب مصروفات السيارة|كشف الحركة|قالب|بيانات السيارة)/i.test(trimmed)
      && /[-–—]/.test(trimmed);
    if (isWorksheetTitle) return;
    if (seenHeaders.has(trimmed)) return;
    seenHeaders.add(trimmed);
    normalizedHeaders.push(trimmed);
  });

  return normalizedHeaders;
};
const detailColumns: { key: DetailColumnKey; label: string }[] = [
  { key: 'documentNumber', label: 'رقم المستند' },
  { key: 'date', label: 'التاريخ' },
  { key: 'driver', label: 'السائق' },
  { key: 'route', label: 'خط سير' },
  { key: 'startOdometer', label: 'سابقة' },
  { key: 'currentOdometer', label: 'حالية' },
  { key: 'distance', label: 'الفجوة (كم)' },
  { key: 'liters', label: 'عدد اللترات' },
  { key: 'allowance', label: 'تموين قراءة' },
  { key: 'actual', label: 'تموين فعلي' },
  { key: 'deviation', label: 'الانحراف' },
  { key: 'rate', label: 'كم/لتر' },
  ...expenseFields.map(({ key }) => ({ key: `expense:${key}` as const, label: compactExpenseHeaders[key] })),
  { key: 'totalCost', label: 'الإجمالي' },
];
const defaultDetailColumnVisibility = Object.fromEntries(detailColumns.map(({ key }) => [key, true])) as Record<DetailColumnKey, boolean>;
const emptyExpenses = (): ExpenseBreakdown => ({ mealAllowance: 0, tolls: 0, traffic: 0, violations: 0, maintenance: 0, extra: 0, carWash: 0, tireExpenses: 0, oilChange: 0, transport: 0, other: 0 });
const emptyExpenseInputs = (): ExpenseInputs => Object.fromEntries(expenseFields.map(({ key }) => [key, ''])) as ExpenseInputs;
const createEmptyEntryForm = (): EntryForm => ({ documentNumber: '', vehicleId: '', driver: '', startOdometer: '', currentOdometer: '', liters: '', pricePerLiter: '2.18', fuelActualValue: '', allowanceValue: '', date: '', route: '', note: '', expenses: emptyExpenseInputs() });
const DEVIATION_NOTES_STORAGE_KEY = 'cars-site-deviation-notes-v1';
const readDeviationNotes = (): DeviationNotesByMonth => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DEVIATION_NOTES_STORAGE_KEY) || '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return stored as DeviationNotesByMonth;
  } catch (error) {
    console.error('Failed to read monthly deviation notes', error);
    return {};
  }
};
const createVehicleWorksheetName = (plate: string, usedNames: Set<string>): string => {
  const baseName = plate.trim()
    .replace(/\s+/g, '-')
    .replace(/[\\/?*:\[\]]/g, '')
    .replace(/^'+|'+$/g, '')
    .replace(/-+/g, '-')
    .slice(0, 31)
    .replace(/'+$/g, '') || 'سيارة';
  let worksheetName = baseName;
  let suffix = 2;
  while (usedNames.has(worksheetName.toLocaleLowerCase('ar-EG'))) {
    const suffixText = `-${suffix}`;
    worksheetName = `${baseName.slice(0, 31 - suffixText.length)}${suffixText}`;
    suffix += 1;
  }
  usedNames.add(worksheetName.toLocaleLowerCase('ar-EG'));
  return worksheetName;
};
const readEntryDraft = (storageKey: string): EntryDraft | null => {
  try {
    const stored = localStorage.getItem(storageKey);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as Partial<EntryDraft>;
    if (!parsed.form || typeof parsed.form !== 'object' || !parsed.form.expenses || typeof parsed.form.expenses !== 'object') return null;
    const defaults = createEmptyEntryForm();
    const form: EntryForm = {
      ...defaults,
      ...parsed.form,
      expenses: { ...defaults.expenses, ...parsed.form.expenses },
    };
    return {
      form,
      fuelAmountDraft: typeof parsed.fuelAmountDraft === 'string' ? parsed.fuelAmountDraft : '',
      expenseAmountDrafts: { ...emptyExpenseInputs(), ...parsed.expenseAmountDrafts },
      entryPlateSearch: typeof parsed.entryPlateSearch === 'string' ? parsed.entryPlateSearch : '',
    };
  } catch (error) {
    console.error('Failed to read the unsaved entry draft', error);
    return null;
  }
};
const sumExpenses = (expenses?: Partial<ExpenseBreakdown>) => Math.round(expenseFields.reduce((sum, field) => sum + (Number(expenses?.[field.key]) || 0), 0));
const entryFuelCost = (entry: FuelEntry) => Math.round(entry.fuelActualValue ?? entry.liters * entry.pricePerLiter);
const allowanceCost = (liters: number, rate: number) => Math.round(Math.max(0, Number(liters) || 0) * rate);
const entryAllowancePrice = (entry: FuelEntry, fallbackRate: number) => entry.allowancePricePerLiter ?? fallbackRate;
const entryAllowanceValue = (entry: FuelEntry, fallbackRate: number, liters = entry.liters) => (
  entry.allowanceValue ?? allowanceCost(liters, entryAllowancePrice(entry, fallbackRate))
);
const entryDeviation = (entry: FuelEntry, rate: number, liters = entry.liters) => entryFuelCost(entry) - entryAllowanceValue(entry, rate, liters);
const entryTotalCost = (entry: FuelEntry) => Math.round(entryFuelCost(entry) + sumExpenses(entry.expenses));
const migrateLegacyFuelEntries = (data: FleetData): FleetData => {
  const fallbackRate = fuelAllowanceRate(data);
  let hasLegacyEntries = false;
  const entries = data.entries.map((entry) => {
    if (entry.allowancePricePerLiter !== undefined && entry.allowanceValue !== undefined) return entry;
    hasLegacyEntries = true;
    const allowancePricePerLiter = entry.allowancePricePerLiter ?? fallbackRate;
    return {
      ...entry,
      allowancePricePerLiter,
      allowanceValue: entry.allowanceValue ?? allowanceCost(entry.liters, allowancePricePerLiter),
    };
  });
  return hasLegacyEntries ? { ...data, entries } : data;
};

const parseCsvRows = (content: string): string[][] => {
  const text = content.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  let quoted = false;
  let commas = 0;
  let semicolons = 0;
  for (let index = 0; index < firstLine.length; index += 1) {
    if (firstLine[index] === '"') {
      if (quoted && firstLine[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (!quoted && firstLine[index] === ',') commas += 1;
    else if (!quoted && firstLine[index] === ';') semicolons += 1;
  }
  const delimiter = semicolons > commas ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && field.length === 0) quoted = true;
    else if (character === delimiter) {
      row.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      row.push(field);
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
      field = '';
      if (character === '\r' && text[index + 1] === '\n') index += 1;
    } else field += character;
  }

  if (quoted) throw new Error('يوجد حقل نصي بعلامة اقتباس غير مكتملة في الملف.');
  row.push(field);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  return rows;
};

const parseTemplateNumber = (value: string) => {
  const westernDigits = value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٬,،\s]/g, '')
    .replace(/٫/g, '.');
  return Number(westernDigits);
};

const normalizeTemplateDate = (value: string): string | null => {
  const normalized = value
    .trim()
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
  const isoDate = normalized.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  let year: number;
  let month: number;
  let day: number;
  if (isoDate) {
    year = Number(isoDate[1]);
    month = Number(isoDate[2]);
    day = Number(isoDate[3]);
  } else {
    const dayFirstDate = normalized.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (!dayFirstDate) return null;
    const first = Number(dayFirstDate[1]);
    const second = Number(dayFirstDate[2]);
    year = Number(dayFirstDate[3]);
    if (year < 100) year += year < 50 ? 2000 : 1900;
    if (first > 12) {
      day = first;
      month = second;
    } else if (second > 12) {
      month = first;
      day = second;
    } else {
      day = first;
      month = second;
    }
  }
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const parseAmountExpression = (value: string): number | null => {
  const normalized = value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/٫/g, '.')
    .replace(/[٬,،\s]/g, '');
  if (!normalized) return 0;
  const amounts = normalized.split('+');
  if (amounts.some((amount) => !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount))) return null;
  const total = amounts.reduce((sum, amount) => sum + Number(amount), 0);
  return Number.isFinite(total) ? Math.round(total) : null;
};
const parseSingleAmount = (value: string) => value.includes('+') ? null : parseAmountExpression(value);
const splitAmountExpression = (value: string) => value.split('+').map((amount) => amount.trim()).filter(Boolean);

const fleetSections = [
  { key: 'overview', label: 'نظرة عامة', description: 'ملخص الأداء والحركات', Icon: LayoutDashboard },
  { key: 'vehicles', label: 'منظومة سيارات الشركة', description: 'بيانات ومصروفات المركبات', Icon: CarFront },
  { key: 'entries', label: 'سجل التعبئة', description: 'حركات الوقود المسجلة', Icon: Fuel },
  { key: 'routes', label: 'GPS', description: 'تسجيل ومتابعة تحركات السيارات', Icon: MapPinned },
  { key: 'audit', label: 'سجل العمليات', description: 'تعديلات وحذف البيانات', Icon: ClipboardList },
] as const;
const fleetHomeActions = [
  { key: 'users', label: 'إدارة المستخدمين', description: 'الأدمن والمديرون والزوار وصلاحياتهم', Icon: Settings },
] as const;
type FirebaseAuthUserSnapshot = { email: string | null } | null;
type CarFuelPageProps = { onLogout?: () => void; currentUser: FleetUser; firebaseAuthUser?: FirebaseAuthUserSnapshot; firebaseAuthFailed?: boolean; onRetryFirebaseAuth?: () => void };
type LedgerPeriod = 'all' | 'month' | 'custom';
type FleetRoute = { tab: 'home' | 'overview' | 'vehicles' | 'entries' | 'routes' | 'users' | 'audit'; selectedVehicleId: string | null; entryPage?: boolean };
type FleetHistoryState = { fleetRoute?: FleetRoute };

const dateInputValue = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const formatEntryDateInput = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
};
const parseEntryDateInput = (value: string): string | null => {
  // Normalize Eastern Arabic-Indic digits to ASCII
  const trimmed = value.trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
  // Helper: validate and format
  const makeISO = (day: number, month: number, year: number): string | null => {
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  };
  // DD/MM, DD-MM, DD.MM  (year defaults to current year)
  let m = /^(\d{1,2})[\/\-\.](\d{1,2})$/.exec(trimmed);
  if (m) return makeISO(Number(m[1]), Number(m[2]), new Date().getFullYear());
  // DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY
  m = /^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/.exec(trimmed);
  if (m) return makeISO(Number(m[1]), Number(m[2]), Number(m[3]));
  // YYYY-MM-DD
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (m) return makeISO(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
};
const parseDriverSettlementDate = (value: string) => parseEntryDateInput(value
  .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))));
// إعادة بناء مسودة التاريخ من لوحة الأرقام: أرقام فقط و / تلقائي بعد اليوم والشهر
const rebuildQuickDateDraft = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  let out = digits.slice(0, 2);
  if (digits.length > 2) out += '/' + digits.slice(2, 4);
  if (digits.length > 4) out += '/' + digits.slice(4);
  return out;
};
// لوحة أرقام الإدخال السريع: جزء من شريط التحرير مش نافذة طايرة
type QuickNumpadProps = {
  onKey: (key: string) => void;
  onBackspace: () => void;
  onClear: () => void;
  onCommit: () => void;
  dotLabel: string;
  dotDisabled?: boolean;
  commitLabel?: string;
  commitDisabled?: boolean;
};
const QuickNumpad = ({ onKey, onBackspace, onClear, onCommit, dotLabel, dotDisabled, commitLabel = 'تثبيت وانتقال', commitDisabled }: QuickNumpadProps) => (
  <div className="qc-numpad" dir="ltr" aria-label="لوحة الأرقام">
    {(['7', '8', '9'] as const).map((digit) => <button key={digit} type="button" className="qc-numpad-key" onMouseDown={(event) => event.preventDefault()} onClick={() => onKey(digit)}>{digit}</button>)}
    <button type="button" className="qc-numpad-key qc-numpad-key--action" aria-label="حذف" onMouseDown={(event) => event.preventDefault()} onClick={onBackspace}>⌫</button>
    {(['4', '5', '6'] as const).map((digit) => <button key={digit} type="button" className="qc-numpad-key" onMouseDown={(event) => event.preventDefault()} onClick={() => onKey(digit)}>{digit}</button>)}
    <button type="button" className="qc-numpad-key qc-numpad-key--action" onMouseDown={(event) => event.preventDefault()} onClick={onClear}>مسح</button>
    {(['1', '2', '3'] as const).map((digit) => <button key={digit} type="button" className="qc-numpad-key" onMouseDown={(event) => event.preventDefault()} onClick={() => onKey(digit)}>{digit}</button>)}
    <button type="button" className="qc-numpad-key" disabled={dotDisabled} onMouseDown={(event) => event.preventDefault()} onClick={() => onKey('.')}>{dotLabel}</button>
    <button type="button" className="qc-numpad-key qc-numpad-key--zero" onMouseDown={(event) => event.preventDefault()} onClick={() => onKey('0')}>0</button>
    <button type="button" className={`qc-numpad-key qc-numpad-key--commit${commitDisabled ? ' qc-numpad-key--commit-disabled' : ''}`} disabled={commitDisabled} onMouseDown={(event) => event.preventDefault()} onClick={onCommit}>{commitLabel}</button>
  </div>
);
const deviationClass = (value: number) => value < 0 ? 'ledger-ok' : value > 250 ? 'ledger-warning' : 'ledger-neutral';
const CLEAR_ENTRIES_CONFIRMATION_PASSWORD = '1020350';
const monthNames = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat('ar-EG', { month: 'long' }).format(new Date(2020, index, 1)));
const deviationMonthDisplayName = (month: string): string => {
  const [year, monthNumber] = month.split('-').map(Number);
  return `${monthNames[monthNumber - 1]} ${year}`;
};
type MonthYearPickerProps = {
  selectedMonth: string | null;
  onSelectMonth: (monthYear: string) => void;
  ariaLabel: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  placeholder?: string;
  isActive?: boolean;
  className?: string;
  includeAllMonths?: boolean;
  onSelectAllMonths?: () => void;
  portalStyle: React.CSSProperties;
};
const MonthYearPicker: React.FC<MonthYearPickerProps> = ({
  selectedMonth,
  onSelectMonth,
  ariaLabel,
  isOpen,
  onOpenChange,
  placeholder = 'اختر الشهر والسنة',
  isActive = true,
  className = '',
  includeAllMonths = false,
  onSelectAllMonths,
  portalStyle,
}) => {
  const [year, setYear] = useState(() => selectedMonth ? Number(selectedMonth.slice(0, 4)) : new Date().getFullYear());
  const selectedLabel = selectedMonth
    ? new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' }).format(new Date(`${selectedMonth}-01T00:00:00`))
    : placeholder;

  return <div className={`ledger-month-picker ${className}`.trim()}>
    <button
      type="button"
      className={`ledger-month-select${isActive ? ' is-active' : ''}`}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={() => {
        if (!isOpen) setYear(selectedMonth ? Number(selectedMonth.slice(0, 4)) : new Date().getFullYear());
        onOpenChange(!isOpen);
      }}
    >
      {selectedLabel}
    </button>
    {isOpen && createPortal(<div
      className="ledger-month-picker-modal-backdrop"
      style={portalStyle}
      dir="rtl"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onOpenChange(false)}
    >
      <div className="ledger-month-picker-panel" role="dialog" aria-modal="true" aria-label={ariaLabel}>
        {includeAllMonths && <button
          type="button"
          className={`deviation-all-months-option${selectedMonth === null ? ' is-selected' : ''}`}
          onClick={() => {
            onSelectAllMonths?.();
            onOpenChange(false);
          }}
        >
          كل الأشهر
        </button>}
        <div className="ledger-month-picker-header">
          <button type="button" aria-label="السنة السابقة" onClick={() => setYear((currentYear) => currentYear - 1)}>‹</button>
          <strong>{year}</strong>
          <button type="button" aria-label="السنة التالية" onClick={() => setYear((currentYear) => currentYear + 1)}>›</button>
        </div>
        <div className="ledger-month-picker-months">
          {monthNames.map((month, index) => {
            const value = `${year}-${String(index + 1).padStart(2, '0')}`;
            return <button
              key={month}
              type="button"
              className={selectedMonth === value ? 'is-selected' : ''}
              onClick={() => {
                onSelectMonth(value);
                onOpenChange(false);
              }}
            >
              {month}
            </button>;
          })}
        </div>
      </div>
    </div>, document.body)}
  </div>;
};
// تطبيع النص العربي للبحث: الهمزات + ة/ه + ى/ي + مسافات زيادة
const normalizeArabic = (s: string): string =>
  s.trim().replace(/\s+/g, ' ')
    .replace(/[أإآا]/g, 'ا')
    .replace(/[ةه]/g, 'ه')
    .replace(/[يى]/g, 'ي')
    .replace(/[ؤو]/g, 'و')
    .replace(/ء/g, '')
    .toLowerCase();

const matchesArabic = (haystack: string, needle: string): boolean =>
  normalizeArabic(haystack).includes(normalizeArabic(needle));

// تطبيع اسم السائق/خط السير (همزات + ة/ه + ي/ى) — نفس منطق قوائم الأسماء
const normalizeArName = (s: string): string =>
  s.trim().replace(/[اأإآ]/g, 'ا').replace(/[ةه]/g, 'ه').replace(/[يى]/g, 'ي');

// قائمة اقتراحات موحّدة: اسم واحد لكل مجموعة بعد التطبيع (الصيغة الأكثر استخدامًا) مرتبة الأكثر استخدامًا
const dedupeSuggestionNames = (list: string[], entries: FuelEntry[], kind: 'driver' | 'route'): string[] => {
  const rawUsage = new Map<string, number>();
  entries.forEach((e) => {
    const v = kind === 'driver' ? e.driver : e.route;
    if (v && v.trim()) { const t = v.trim(); rawUsage.set(t, (rawUsage.get(t) || 0) + 1); }
  });
  const groups = new Map<string, string[]>();
  list.forEach((s) => {
    const k = normalizeArName(s);
    if (!k) return;
    const g = groups.get(k);
    if (g) { if (!g.includes(s)) g.push(s); } else groups.set(k, [s]);
  });
  const rows = Array.from(groups.values()).map((variants) => {
    const groupUsage = variants.reduce((sum, v) => sum + (rawUsage.get(v.trim()) || 0), 0);
    const rep = variants.slice().sort((a, b) => (rawUsage.get(b.trim()) || 0) - (rawUsage.get(a.trim()) || 0) || a.localeCompare(b, 'ar'))[0];
    return { rep, groupUsage };
  });
  rows.sort((a, b) => b.groupUsage - a.groupUsage || a.rep.localeCompare(b.rep, 'ar'));
  return rows.map((r) => r.rep);
};

const SEED_ROUTES = ['أسيوط','الفيوم','العجمي','الإسماعيلية','دمياط','الصالحية','الإسكندرية','قنا','مطروح','الغربية','جمصة','العاشر','سوهاج','العبور','الأقصر','كفر الشيخ','بورسعيد','بدر','المنيا','الغردقة','صيانة','الطور','الوادي'];
const SEED_DRIVERS = ['السيد عبدالله','بشير','مصطفى عبدالحق','مجدي طلبة','مصطفى عبدالناصر','حمادة إسماعيل','وائل سلطان','علاء عبدالعزيز','علي سعد','حسن صبحي','حمادة فرج','محمد جمال','عمرو عبداللطيف','محمد حسن','محمد عبداللاه','أحمد صلاح','أحمد حسن','محمد مصطفى','مصطفى الحضري','شريف محمد علي','محمد شعبان','أحمد الشاذلي','عبدالله عبدالحميد','محمد نصر','جمال السعيد','إكرامي صلاح','السيد عبدالمحسن','أحمد عبدالحي','محمود رشاد','محمد طلبة','صيانة','بدوي محمد','سامح أحمد'];

// Set to true to re-enable the operations audit log feature
const OPERATIONS_LOG_ENABLED = false;

const CarFuelPage: React.FC<CarFuelPageProps> = ({ onLogout, currentUser, firebaseAuthUser = null, firebaseAuthFailed = false, onRetryFirebaseAuth }) => {
  const entryDraftStorageKey = `company-fleet-entry-draft-v1-${encodeURIComponent(currentUser.email || currentUser.username)}`;
  const expenseInputModeStorageKey = `company-fleet-entry-expense-mode-v1-${encodeURIComponent(currentUser.email || currentUser.username)}`;
  const [initialEntryDraft] = useState(() => readEntryDraft(entryDraftStorageKey));
  const entryDraftSuppressedRef = useRef(false);
  const [data, setData] = useState<FleetData>(() => normalizeFleetData(readData()));
  const latestFleetDataRef = useRef(data);
  latestFleetDataRef.current = data;
  const lastSyncedFleetFingerprintRef = useRef<string | null>(null);
  // --- حالة المزامنة السحابية ---
  // pending: لم يتم التحميل السحابي بعد → الحفظ السحابي محظور
  // ready: تم التحميل، الحفظ مسموح
  // load-failed: فشل التحميل → الحفظ محظور حتى إعادة التحميل (refresh)
  // conflict: تعارض مع نسخة أحدث على السحابة → الحفظ محظور حتى refresh
  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>(isFirebaseConfigured ? 'pending' : 'ready');
  const [routesSyncState, setRoutesSyncState] = useState<CloudSyncState>(isFirebaseConfigured ? 'pending' : 'ready');
  // بصمة آخر نسخة تم تحميلها أو حفظها بنجاح من/إلى السحابة (مرجع للفحص)
  const cloudFleetFingerprintRef = useRef<string | null>(null);
  const cloudRoutesFingerprintRef = useRef<string | null>(null);
  // وقت آخر مزامنة سحابية على هذا الجهاز (لعرضها في رسالة التعارض)
  const latestFleetSyncTimeRef = useRef<string | null>(null);
  const latestRouteSyncTimeRef = useRef<string | null>(null);
  // وقت آخر تحديث سحابي معروف (يُعرض في رسالة التعارض)
  const [conflictRemoteFleetTime, setConflictRemoteFleetTime] = useState<string | null>(null);
  const [conflictRemoteRoutesTime, setConflictRemoteRoutesTime] = useState<string | null>(null);
  const [routeEntries, setRouteEntries] = useState<RouteEntry[]>(readRouteEntries);
  const latestRouteEntriesRef = useRef(routeEntries);
  latestRouteEntriesRef.current = routeEntries;
  const [gpsLogs, setGpsLogs] = useState<GpsLog[]>([]);
  const [gpsLogCursor, setGpsLogCursor] = useState<GpsLogCursor | null>(null);
  const [hasMoreGpsLogs, setHasMoreGpsLogs] = useState(false);
  const [isLoadingGpsLogs, setIsLoadingGpsLogs] = useState(false);
  const [isLoadingMoreGpsLogs, setIsLoadingMoreGpsLogs] = useState(false);
  const [gpsLogsError, setGpsLogsError] = useState('');
  const [cloudLoaded, setCloudLoaded] = useState(!isFirebaseConfigured);
  const [routesCloudLoaded, setRoutesCloudLoaded] = useState(!isFirebaseConfigured);
  const [routesCloudAvailable, setRoutesCloudAvailable] = useState(!isFirebaseConfigured);
  const [tab, setTab] = useState<'home' | 'overview' | 'vehicles' | 'entries' | 'routes' | 'users' | 'audit'>('home');
  const routeHistoryRef = useRef<FleetRoute | null>(null);
  const skipRoutePushRef = useRef(false);
  const exitConfirmedRef = useRef(false);
  const currentTabRef = useRef(tab);
  currentTabRef.current = tab;
  const [guests, setGuests] = useState<FleetGuest[]>([]);
  const [auditEntries, setAuditEntries] = useState<FleetAuditEntry[]>([]);
  const [auditLogError, setAuditLogError] = useState('');
  const [isClearingAuditLog, setIsClearingAuditLog] = useState(false);
  const [isClearAuditLogConfirmOpen, setIsClearAuditLogConfirmOpen] = useState(false);
  const [clearAuditLogConfirmationPassword, setClearAuditLogConfirmationPassword] = useState('');
  const [guestDraft, setGuestDraft] = useState({ password: '', employeeName: '' });
  const [editingGuest, setEditingGuest] = useState<FleetGuest | null>(null);
  const [showGuestDialog, setShowGuestDialog] = useState(false);
  const [isSavingGuest, setIsSavingGuest] = useState(false);
  const [managers, setManagers] = useState<FleetManager[]>([]);
  const [managerDraft, setManagerDraft] = useState({ username: '', password: '', employeeName: '' });
  const [editingManager, setEditingManager] = useState<FleetManager | null>(null);
  const [showManagerDialog, setShowManagerDialog] = useState(false);
  const [isSavingManager, setIsSavingManager] = useState(false);
  // نافذة تغيير كلمة مرور المدير
  const [showChangePasswordDialog, setShowChangePasswordDialog] = useState(false);
  const [changePwDraft, setChangePwDraft] = useState({ current: '', newPw: '', confirm: '' });
  const [changePwError, setChangePwError] = useState('');
  const [changePwSuccess, setChangePwSuccess] = useState(false);
  const [isSavingChangePw, setIsSavingChangePw] = useState(false);
  const [deletingManagerId, setDeletingManagerId] = useState<string | null>(null);
  const themeStorageKey = `cars-site-theme-${currentUser.email || currentUser.username}`;
  const dismissedDeviationNotificationsKey = `cars-site-dismissed-deviation-notifications-${encodeURIComponent(currentUser.email || currentUser.username)}`;
  const entryColumnVisibilityKey = `cars-site-entry-columns-${encodeURIComponent(currentUser.id || currentUser.email || currentUser.username)}`;
  const detailColumnVisibilityKey = 'fleet-columns-global';
  const legacyDetailColumnVisibilityKey = `cars-site-vehicle-detail-columns-${encodeURIComponent(currentUser.id || currentUser.email || currentUser.username)}`;
  const [themeKey, setThemeKey] = useState<ThemeKey>(() => resolveTheme(localStorage.getItem(themeStorageKey)));
  const [fontSizeKey, setFontSizeKey] = useState<FontSizeKey>(() => (localStorage.getItem(`${themeStorageKey}-font`) as FontSizeKey) || 'medium');
  const [openingOdometerDrafts, setOpeningOdometerDrafts] = useState<Record<string, string>>({});
  const [isThemePickerOpen, setIsThemePickerOpen] = useState(false);
  const [isMobileActionsOpen, setIsMobileActionsOpen] = useState(false);
  const mobileActionsRef = useRef<HTMLDivElement>(null);
  const theme = themePresets[themeKey];
  const monthPickerPortalStyle = {
    '--ink': theme.ink,
    '--surface': theme.surface,
    '--surface-soft': theme.soft,
    '--line': theme.line,
    '--teal': theme.accent,
    '--fleet-font-scale': fontSizeKey === 'small' ? '.88' : fontSizeKey === 'large' ? '1.12' : '1',
  } as React.CSSProperties;
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [isRateSummaryExpanded, setIsRateSummaryExpanded] = useState(true);
  const [isQuickNavOpen, setIsQuickNavOpen] = useState(false);
  const quickNavRef = useRef<HTMLDivElement>(null);
  const [expandedVehicleCardId, setExpandedVehicleCardId] = useState<string | null>(null);
  const [expandedMovementCards, setExpandedMovementCards] = useState<Set<string>>(() => new Set());
  const [vehicleCardSearch, setVehicleCardSearch] = useState('');
  const [search, setSearch] = useState('');
  const [ledgerSummaryVehicleId, setLedgerSummaryVehicleId] = useState(() => data.vehicles[0]?.id ?? '');
  const [entryColumnVisibility, setEntryColumnVisibility] = useState<Record<EntryColumnKey, boolean>>(() => {
    try {
      const storedVisibility = JSON.parse(localStorage.getItem(entryColumnVisibilityKey) || 'null') as Partial<Record<EntryColumnKey, unknown>> | null;
      if (!storedVisibility || typeof storedVisibility !== 'object') return defaultEntryColumnVisibility;
      return Object.fromEntries(entryColumns.map(({ key }) => [
        key,
        typeof storedVisibility[key] === 'boolean' ? storedVisibility[key] : true,
      ])) as Record<EntryColumnKey, boolean>;
    } catch (error) {
      console.error('Failed to read entry table column preferences', error);
      return defaultEntryColumnVisibility;
    }
  });
  const [isEntryColumnsPanelOpen, setIsEntryColumnsPanelOpen] = useState(false);
  const [detailColumnVisibility, setDetailColumnVisibility] = useState(() => readDetailColumnVisibility(detailColumnVisibilityKey, legacyDetailColumnVisibilityKey));
  const [isDetailColumnsPanelOpen, setIsDetailColumnsPanelOpen] = useState(false);
  const [ledgerFilters, setLedgerFilters] = useState({ vehicleId: 'all', from: '', to: '', search: '' });
  const [ledgerFromDateDraft, setLedgerFromDateDraft] = useState('');
  const [ledgerToDateDraft, setLedgerToDateDraft] = useState('');
  const [ledgerPeriod, setLedgerPeriod] = useState<LedgerPeriod>('all');
  const [ledgerMonthYear, setLedgerMonthYear] = useState('');
  const [isLedgerMonthPickerOpen, setIsLedgerMonthPickerOpen] = useState(false);
  const [isDriverSettlementOpen, setIsDriverSettlementOpen] = useState(false);
  const [driverSettlementDriver, setDriverSettlementDriver] = useState('');
  const [driverSettlementPeriodMode, setDriverSettlementPeriodMode] = useState<'month' | 'date'>('date');
  const [driverSettlementMonth, setDriverSettlementMonth] = useState(() => dateInputValue(new Date()).slice(0, 7));
  const [isDriverSettlementMonthPickerOpen, setIsDriverSettlementMonthPickerOpen] = useState(false);
  const [driverSettlementFrom, setDriverSettlementFrom] = useState('');
  const [driverSettlementTo, setDriverSettlementTo] = useState('');
  const [driverSettlementFromDraft, setDriverSettlementFromDraft] = useState('');
  const [driverSettlementToDraft, setDriverSettlementToDraft] = useState('');
  const driverSettlementFromPickerRef = useRef<HTMLInputElement>(null);
  const driverSettlementToPickerRef = useRef<HTMLInputElement>(null);
  const [monthlySummaryMonth, setMonthlySummaryMonth] = useState(() => dateInputValue(new Date()).slice(0, 7));
  const [isMonthlySummaryCollapsed, setIsMonthlySummaryCollapsed] = useState(true);
  const [isLedgerSheetCollapsed, setIsLedgerSheetCollapsed] = useState(true);
  const [isDeviationSummaryCollapsed, setIsDeviationSummaryCollapsed] = useState(true);
  const [isFollowupSummaryCollapsed, setIsFollowupSummaryCollapsed] = useState(true);
  const [followupSummaryMonth, setFollowupSummaryMonth] = useState(() => dateInputValue(new Date()).slice(0, 7));
  const [isFollowupSummaryMonthPickerOpen, setIsFollowupSummaryMonthPickerOpen] = useState(false);
  const [deviationSummaryVehicleId, setDeviationSummaryVehicleId] = useState('all');
  const [selectedDeviationMonths, setSelectedDeviationMonths] = useState<string[]>([]);
  const [isDeviationSummaryPickerOpen, setIsDeviationSummaryPickerOpen] = useState(false);
  const [isMonthlySummaryPickerOpen, setIsMonthlySummaryPickerOpen] = useState(false);
  const monthlySummaryMonthSelectedRef = useRef(false);
  const [vehicleDialog, setVehicleDialog] = useState(false);
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null);
  const vehicleImportRef = useRef<HTMLInputElement>(null);
  const allVehiclesImportRef = useRef<HTMLInputElement>(null);
  const [isImportingVehicles, setIsImportingVehicles] = useState(false);
  const [isImportingAllVehicleData, setIsImportingAllVehicleData] = useState(false);
  const vehicleHistoryImportRef = useRef<HTMLInputElement>(null);
  const [isImportingVehicleHistory, setIsImportingVehicleHistory] = useState(false);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [entryDialog, setEntryDialog] = useState(false);
  const [entryFormError, setEntryFormError] = useState('');
  const entryDatePickerRef = useRef<HTMLInputElement>(null);
  const entryDateTextRef = useRef<HTMLInputElement>(null);
  const [maintenanceDialog, setMaintenanceDialog] = useState(false);
  // قسم الصيانة المطوي داخل الإدخال السريع: نفس حالة ونفس معالجات نافذة الصيانة بالظبط
  const [maintenanceSectionOpen, setMaintenanceSectionOpen] = useState(false);
  const [isSavingMaintenanceInline, setIsSavingMaintenanceInline] = useState(false);
  const maintenanceSectionVehicleSearchRef = useRef<HTMLInputElement>(null);
  const maintenanceAmountInputRef = useRef<HTMLInputElement>(null);
  const [maintenanceForm, setMaintenanceForm] = useState({ vehicleId: '', amount: '', amountDraft: '', documentNumber: '' });
  const [maintenanceVehicleSearch, setMaintenanceVehicleSearch] = useState('');
  const [maintenanceVehicleOpen, setMaintenanceVehicleOpen] = useState(false);
  const [maintenanceVehicleHighlight, setMaintenanceVehicleHighlight] = useState(0);
  const [maintenanceVehicleSelected, setMaintenanceVehicleSelected] = useState(false);
  const [maintenanceDropRect, setMaintenanceDropRect] = useState<{top:number;left:number;width:number}|null>(null);
  const [maintenanceVehicleError, setMaintenanceVehicleError] = useState('');
  const currentEntryDialogRef = useRef(entryDialog);
  currentEntryDialogRef.current = entryDialog;
  const [isFuelSectionExpanded, setIsFuelSectionExpanded] = useState(false);
  const [isExpenseSectionExpanded, setIsExpenseSectionExpanded] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [savedDraftBeforeEdit, setSavedDraftBeforeEdit] = useState<ReturnType<typeof createEmptyEntryForm> | null>(null);
  const [docSearchOpen, setDocSearchOpen] = useState(false);
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [docSearchResults, setDocSearchResults] = useState<FuelEntry[]>([]);
  const [docSearchHighlight, setDocSearchHighlight] = useState(0);
  const [docSearchError, setDocSearchError] = useState('');
  const docSearchInputRef = useRef<HTMLInputElement>(null);
  const docSearchToolbarRef = useRef<HTMLDivElement>(null);
  const docSearchSummaryRef = useRef<HTMLDivElement>(null);
  // إغلاق وتصفير خانة بحث المستند: النص + النتائج + رسالة الخطأ
  const resetDocSearch = () => {
    setDocSearchOpen(false);
    setDocSearchQuery('');
    setDocSearchResults([]);
    setDocSearchError('');
    setDocSearchHighlight(0);
  };
  const [allowanceRateDraft, setAllowanceRateDraft] = useState(String(DEFAULT_ALLOWANCE_PRICE));
  const [isInstallAvailable, setIsInstallAvailable] = useState(() => Boolean(getDeferredPrompt()));
  const [isAppInstalled, setIsAppInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);
  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => {
      setNotice('');
      setNoticeIsError(false);
    }, 3000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const [deviationNotifications, setDeviationNotifications] = useState<FleetNotification[]>([]);
  const [isDeviationNotificationPanelOpen, setIsDeviationNotificationPanelOpen] = useState(false);
  const [expandedNotificationIds, setExpandedNotificationIds] = useState<Set<string>>(() => new Set());
  const [isMarkingAllNotificationsRead, setIsMarkingAllNotificationsRead] = useState(false);
  const [refreshingNotificationId, setRefreshingNotificationId] = useState<string | null>(null);
  const dismissedDeviationNotificationsRef = useRef(new Set<string>());
  const knownNotificationIdsRef = useRef(new Set<string>());
  const hasLoadedNotificationSnapshotRef = useRef(false);
  const notificationAudioContextRef = useRef<AudioContext | null>(null);
  const notificationSoundEnabledRef = useRef(false);
  const pendingDeviationNavigationRef = useRef<DeviationNotification | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [pendingDeleteEntry, setPendingDeleteEntry] = useState<FuelEntry | null>(null);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [isClearEntriesConfirmationOpen, setIsClearEntriesConfirmationOpen] = useState(false);
  const [clearEntriesConfirmationPassword, setClearEntriesConfirmationPassword] = useState('');
  const [clearEntriesMode, setClearEntriesMode] = useState<'all' | 'month'>('all');
  const [clearEntriesMonth, setClearEntriesMonth] = useState(() => dateInputValue(new Date()).slice(0, 7));
  const [isClearEntriesMonthPickerOpen, setIsClearEntriesMonthPickerOpen] = useState(false);
  const [isClearingAllEntries, setIsClearingAllEntries] = useState(false);
  const [isAllTemplateDownloadOpen, setIsAllTemplateDownloadOpen] = useState(false);
  const [allTemplateScope, setAllTemplateScope] = useState<'all' | 'month'>('month');
  const [allTemplateYear, setAllTemplateYear] = useState('');
  const [allTemplateMonthIndex, setAllTemplateMonthIndex] = useState(() => new Date().getMonth());
  const allTemplateYears = useMemo(
    () => Array.from(new Set(data.entries.map((entry) => entry.date.slice(0, 4))))
      .filter((year) => /^\d{4}$/.test(year))
      .sort((a, b) => b.localeCompare(a)),
    [data.entries],
  );
  const [isRateEditorOpen, setIsRateEditorOpen] = useState(false);
  const [isRateCardExpanded, setIsRateCardExpanded] = useState(false);
  const [deviationNotes, setDeviationNotes] = useState<DeviationNotesByMonth>(readDeviationNotes);
  const [editingDeviationNote, setEditingDeviationNote] = useState<{ vehicleId: string; month: string } | null>(null);
  const [deviationNoteDraft, setDeviationNoteDraft] = useState('');
  const [vehicleForm, setVehicleForm] = useState({ name: '', vehicleType: 'dmax' as VehicleType, plate: '', driver: '', openingOdometer: '', kmPerLiter: '20', distanceBaseKm: '105' });
  const [entryForm, setEntryForm] = useState<EntryForm>(() => initialEntryDraft?.form ?? createEmptyEntryForm());
  const [routeDateFilter, setRouteDateFilter] = useState(today);
  const [routeDateFilterDraft, setRouteDateFilterDraft] = useState(() => formatEntryDateInput(today()));
  const routeDatePickerRef = useRef<HTMLInputElement>(null);
  const [routeDailyDrafts, setRouteDailyDrafts] = useState<Record<string, RouteDailyDraft>>({});
  const [expandedRouteVehicleIds, setExpandedRouteVehicleIds] = useState<Set<string>>(() => new Set());
  const [savingRouteVehicleIds, setSavingRouteVehicleIds] = useState<Set<string>>(() => new Set());
  const [routeVehicleDialog, setRouteVehicleDialog] = useState<{ vehicleId: string | null; isDailyOnly: boolean; plate: string; name: string } | null>(null);
  const [routeVehicleDialogError, setRouteVehicleDialogError] = useState('');
  const [dailyStatementOpenSignal, setDailyStatementOpenSignal] = useState(0);
  const [isExportingRoutes, setIsExportingRoutes] = useState(false);
  const [entryPlateSearch, setEntryPlateSearch] = useState(initialEntryDraft?.entryPlateSearch ?? '');
  const [fuelAmountDraft, setFuelAmountDraft] = useState(initialEntryDraft?.fuelAmountDraft ?? '');
  const [expenseAmountDrafts, setExpenseAmountDrafts] = useState<ExpenseInputs>(() => initialEntryDraft?.expenseAmountDrafts ?? emptyExpenseInputs());
  const [recentlyAddedAmount, setRecentlyAddedAmount] = useState<{ target: string; token: number } | null>(null);
  const amountFlashTokenRef = useRef(0);
  const amountFlashTimeoutRef = useRef<number | null>(null);
  const [expandedExpenseKey, setExpandedExpenseKey] = useState<keyof ExpenseBreakdown | null>(null);
  // --- حالة تعديل القراءة السابقة يدويًا ---
  const [startOdometerEditMode, setStartOdometerEditMode] = useState(false);
  const [startOdometerEditDraft, setStartOdometerEditDraft] = useState('');
  const [startOdometerManuallySet, setStartOdometerManuallySet] = useState(false);
  const [startOdometerEditError, setStartOdometerEditError] = useState('');
  // القيمة قبل فتح وضع التعديل (للإلغاء)
  const startOdometerBeforeEditRef = useRef('');
  // -----------------------------------------
  // بصمة أول تحميل محلي: تُستخدم لتمييز التعديلات المحلية قبل جاهزية السحابة
  const initialLocalFleetFingerprintRef = useRef(fleetDataFingerprint(data));
  const initialLocalRoutesFingerprintRef = useRef(cloudDocFingerprint({ records: routeEntries }));
  const isAdminUser = currentUser.role === 'admin';
  const canManageUsers = currentUser.role === 'admin' && Boolean(firebaseAuthUser);
  // الأدمن والمدير يسجلان ويعدلان فور نجاح الدخول المحلي؛ الكتابة السحابية تنتظر التوكن والتحميل
  const canEditFleet = currentUser.role === 'admin' || currentUser.role === 'manager';
  const firebaseAuthTokenReady = Boolean(firebaseAuthUser);
  const canAccessEntries = currentUser.role !== 'viewer';
  const isClearEntriesPasswordValid = clearEntriesConfirmationPassword.trim().toLowerCase() === CLEAR_ENTRIES_CONFIRMATION_PASSWORD;
  const isClearAuditLogPasswordValid = clearAuditLogConfirmationPassword.trim() === 'موافق';

  const handleClearAuditLog = async () => {
    if (!isAdminUser || !firebaseAuthTokenReady || !isClearAuditLogPasswordValid || !cloudLoaded || isClearingAuditLog) return;
    setIsClearingAuditLog(true);
    try {
      await clearFleetAuditLog();
      setNotice('تم مسح سجل العمليات بالكامل');
    } catch (error) {
      setNoticeIsError(true);
      setNotice(`تعذر مسح سجل العمليات: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    } finally {
      setIsClearingAuditLog(false);
      setIsClearAuditLogConfirmOpen(false);
      setClearAuditLogConfirmationPassword('');
    }
  };

  // --- حالة التعارض: تصدير JSON قبل الاستبدال ---
  const [conflictPendingExport, setConflictPendingExport] = useState(false);

  // --- وضع الإدخال: quick (جدول) أو full (نموذج كامل) ---
  const [entryMode, setEntryMode] = useState<'quick' | 'full'>('quick');

  // --- مسودات محلية للخلايا أثناء الكتابة ---
  const [quickDateDraft, setQuickDateDraft] = useState('');
  const [calendarViewMonth, setCalendarViewMonth] = useState<{ year: number; month: number } | null>(null);
  const [quickCurrentOdometerDraft, setQuickCurrentOdometerDraft] = useState('');
  // المسودة نشطة = المستخدم فاتح خانة القراءة (كتابة أو مسح) — والمسودة الفاضية وقتها معناها فاضية فعلًا
  const [odometerDraftActive, setOdometerDraftActive] = useState(false);
  const [quickCellError, setQuickCellError] = useState('');
  
  // --- بحث السيارة في الجدول (state منفصل عن بحث النموذج الكامل) ---
  const [quickVehicleSearch, setQuickVehicleSearch] = useState('');
  const [quickVehicleHighlight, setQuickVehicleHighlight] = useState(-1);
  const [quickRouteManuallyEdited, setQuickRouteManuallyEdited] = useState(false);
  const [quickSaveCount, setQuickSaveCount] = useState(0);
  const [quickDocumentUserEdited, setQuickDocumentUserEdited] = useState(false);
  
  // --- وضع الإدخال الذكي للمصاريف ---
  const [expenseInputMode, setExpenseInputMode] = useState<'manual'|'smart'>(() => {
    try {
      return localStorage.getItem(expenseInputModeStorageKey) === 'smart' ? 'smart' : 'manual';
    } catch {
      return 'manual';
    }
  });
  // صفحة الذكي مفتوحة مباشرة (من غير المرور على صفحة الكروت ثم كارت المصاريف)
  const [smartEntryOpen, setSmartEntryOpen] = useState(false);
  // صفحة فحص تسلسل المستندات (من سجل التعبئة) — حساب للعرض فقط، من غير أي تغيير في البيانات
  const [sequenceCheckOpen, setSequenceCheckOpen] = useState(false);
  const [sequenceMonth, setSequenceMonth] = useState('');
  const [sequenceFilter, setSequenceFilter] = useState<'all' | 'missing' | 'duplicate' | 'noted'>('all');
  // محرر الملاحظة: رقم واحد أو تحديد جماعي + نوع سريع + نص
  const [sequenceNoteTarget, setSequenceNoteTarget] = useState<{ month: string; numbers: number[]; raws: string[]; existing: SequenceDocumentNote | null } | null>(null);
  const [sequenceNoteKindDraft, setSequenceNoteKindDraft] = useState<SequenceNoteKind>('maintenance');
  const [sequenceNoteTextDraft, setSequenceNoteTextDraft] = useState('');
  const [sequenceSelected, setSequenceSelected] = useState<Set<number>>(() => new Set());
  const [sequenceExpandedDuplicates, setSequenceExpandedDuplicates] = useState<Set<number>>(() => new Set());
  const [sequenceExpandedNotes, setSequenceExpandedNotes] = useState<Set<number>>(() => new Set());
  // لوحة "ناقص من غير ملاحظة" السريعة في شريط الإدخال (تحت الشريط — مش صفحة جديدة)
  const [sequenceQuickPanelOpen, setSequenceQuickPanelOpen] = useState(false);
  const [sequenceQuickKind, setSequenceQuickKind] = useState<SequenceNoteKind>('cancelled');
  const [sequenceQuickBulkNote, setSequenceQuickBulkNote] = useState('');
  const [sequenceQuickSelected, setSequenceQuickSelected] = useState<Set<number>>(() => new Set());
  const [sequenceQuickDrafts, setSequenceQuickDrafts] = useState<Record<number, string>>({});
  const sequenceQuickBadgeRef = useRef<HTMLButtonElement>(null);
  const sequenceQuickPanelRef = useRef<HTMLDivElement>(null);
  // مكان التركيز في التسجيل قبل فتح اللوحة — عشان يرجع لمكانه بعد القفل/الحفظ
  const sequenceQuickReturnFocusRef = useRef<HTMLElement | null>(null);
  const [smartTypeQuery, setSmartTypeQuery] = useState('');
  const [smartTypeOpen, setSmartTypeOpen] = useState(false);
  const [smartTypeHighlight, setSmartTypeHighlight] = useState(0);
  const [smartSelectedType, setSmartSelectedType] = useState<keyof ExpenseBreakdown | null>(null);
  const [smartOtherDraft, setSmartOtherDraft] = useState('');
  const [smartAmountDraft, setSmartAmountDraft] = useState('');
  const [smartAmountError, setSmartAmountError] = useState(false);
  const [smartTypeError, setSmartTypeError] = useState(false);
  const smartAmountRef = useRef<HTMLInputElement>(null);
  const smartTypeInputRef = useRef<HTMLInputElement>(null);

  // --- شريط بيانات الحركة في الإدخال الذكي ---
  const [sbVehicleDraft, setSbVehicleDraft] = useState('');
  const [sbVehicleOpen, setSbVehicleOpen] = useState(false);
  const [sbVehicleAllMode, setSbVehicleAllMode] = useState(false);
  const [sbVehicleHighlight, setSbVehicleHighlight] = useState(0);
  const [sbDriverDraft, setSbDriverDraft] = useState('');
  const [sbDriverHighlight, setSbDriverHighlight] = useState(0);
  const [sbRouteHighlight, setSbRouteHighlight] = useState(0);
  const smartDropRef = useRef<HTMLDivElement>(null);  const [sbDriverOpen, setSbDriverOpen] = useState(false);
  const [sbRouteDraft, setSbRouteDraft] = useState('');
  const [sbRouteOpen, setSbRouteOpen] = useState(false);
  const [sbDateDraft, setSbDateDraft] = useState<string|null>(null);
  const [sbDateError, setSbDateError] = useState(false);
  const [entryDateMissing, setEntryDateMissing] = useState(false);
  const [sbVehicleError, setSbVehicleError] = useState(false);
  // تأكيد حفظ فرق عداد كبير (> 5000 كم): فيه السابقة والحالية والفرق للعرض في نافذة التأكيد
  const [pendingLargeDiffSave, setPendingLargeDiffSave] = useState<{ start: number; current: number; diff: number } | null>(null);
  const sbDocRef = useRef<HTMLInputElement>(null);
  const sbDateRef = useRef<HTMLInputElement>(null);
  const sbOdoRef = useRef<HTMLInputElement>(null);
  const sbVehicleRef = useRef<HTMLInputElement>(null);
  const sbDriverRef = useRef<HTMLInputElement>(null);
  const sbRouteRef = useRef<HTMLInputElement>(null);
  const sbVehicleDropRef = useRef<HTMLDivElement>(null);
  const sbDriverDropRef = useRef<HTMLDivElement>(null);
  const sbRouteDropRef = useRef<HTMLDivElement>(null);
  // عند استدعاء مستند للتعديل وأنت في الذكي: نفضل على صفحة الذكي مباشرة
  const smartEditInvokeRef = useRef(false);

  // --- آخر قراءة لكل سيارة (useMemo) ---
  const vehicleLastOdo = useMemo(() => {
    const map = new Map<string, {odo: number; date: string; docNum: string; entryId: string}>();
    for (const e of data.entries) {
      const prev = map.get(e.vehicleId);
      if (!prev || e.date > prev.date || (e.date === prev.date && e.id > prev.entryId)) {
        map.set(e.vehicleId, {odo: e.currentOdometer, date: e.date, docNum: e.documentNumber || '', entryId: e.id});
      }
    }
    return map;
  }, [data.entries]);

  // --- قائمة المصاريف ومبلغ الوقود ---
  const [quickExpensesMenuOpen, setQuickExpensesMenuOpen] = useState(false);
  const [quickExpenseType, setQuickExpenseType] = useState<keyof ExpenseBreakdown | null>(null);
  const [quickExpenseAmountDraft, setQuickExpenseAmountDraft] = useState('');
  const [quickExpenseHighlight, setQuickExpenseHighlight] = useState(-1);
  const quickExpenseSnapshotRef = useRef<Record<keyof ExpenseBreakdown, string> | null>(null);
  const [quickExpenseMenuAbove, setQuickExpenseMenuAbove] = useState(false);
  const [quickFuelAmountDraft, setQuickFuelAmountDraft] = useState('');
  const [lastSelectedExpenseType, setLastSelectedExpenseType] = useState<keyof ExpenseBreakdown | null>(null);
  
  // --- مراجع الخلايا للتنقل ---
  const quickVehicleInputRef = useRef<HTMLInputElement>(null);
  const quickDocumentInputRef = useRef<HTMLInputElement>(null);
  const quickDateInputRef = useRef<HTMLInputElement>(null);
  const quickDriverInputRef = useRef<HTMLInputElement>(null);
  const quickRouteInputRef = useRef<HTMLInputElement>(null);
  const quickCurrentOdometerInputRef = useRef<HTMLInputElement>(null);
  const quickFuelInputRef = useRef<HTMLInputElement>(null);
  const quickExpensesBtnRef = useRef<HTMLButtonElement>(null);
  const quickExpenseAmountInputRef = useRef<HTMLInputElement>(null);
  const quickExpenseListRef = useRef<HTMLDivElement>(null);
  const quickExpenseRowsRef = useRef<HTMLDivElement>(null);
  const quickExpenseMenuRef = useRef<HTMLDivElement>(null);
  const quickExpenseTypesPanelRef = useRef<HTMLDivElement>(null);

  // --- شبكة الكروت ---
  const [quickActiveCard, setQuickActiveCard] = useState<string | null>(null);
  const [qcCardsCollapsed, setQcCardsCollapsed] = useState(false);
  const [quickEditorDraft, setQuickEditorDraft] = useState('');
  const quickEditorInputRef = useRef<HTMLInputElement>(null);

  // طي الكروت تلقائياً لما المصاريف تفتح، وإرجاعها لما تقفل
  useEffect(() => {
    if (quickActiveCard === 'expenses' || (expenseInputMode === 'smart' && smartEntryOpen)) {
      setQcCardsCollapsed(true);
      // سكرول القائمة للأسفل لما المصاريف تفتح
      window.setTimeout(() => {
        quickExpenseRowsRef.current?.scrollTo({ top: quickExpenseRowsRef.current.scrollHeight, behavior: 'smooth' });
      }, 100);
    } else {
      setQcCardsCollapsed(false);
    }
  }, [quickActiveCard, expenseInputMode, smartEntryOpen]);

  // حفظ وضع الإدخال (ذكي/يدوي) لاستعادته عند فتح الصفحة (المتطلب 6)
  useEffect(() => {
    try {
      localStorage.setItem(expenseInputModeStorageKey, expenseInputMode);
    } catch {
      /* تجاهل أخطاء التخزين */
    }
  }, [expenseInputMode, expenseInputModeStorageKey]);
  // إدارة اقتراحات السائق / خط السير
  const [suggestManageMode, setSuggestManageMode] = useState<'driver'|'route'|null>(null);
  const [suggestShowHidden, setSuggestShowHidden] = useState<'driver'|'route'|null>(null);
  const [suggestAddMode, setSuggestAddMode] = useState<'driver'|'route'|null>(null);
  const [suggestAddDraft, setSuggestAddDraft] = useState('');
  const [suggestAddNotice, setSuggestAddNotice] = useState('');
  const [suggestFilter, setSuggestFilter] = useState<'all'|'dup'|'unused'>('all');
  const [suggestMergePreview, setSuggestMergePreview] = useState<{ kind: 'driver'|'route'; groups: { key: string; variants: string[]; usage: number }[]; keep: Record<string,string> } | null>(null);
  const [suggestDeletePreview, setSuggestDeletePreview] = useState<{ kind: 'driver'|'route'; names: { name: string; usage: number }[]; unused: boolean } | null>(null);

  // تصفير فلاتر ومعاينات إدارة الأسماء عند تغيير الكارت المفتوح (يبدأ دائمًا بوضع الاختيار)
  useEffect(() => {
    setSuggestManageMode(null);
    setSuggestFilter('all');
    setSuggestAddNotice('');
    setSuggestMergePreview(null);
    setSuggestDeletePreview(null);
  }, [quickActiveCard]);

  // تركيز تلقائي على الكمبيوتر بعد رسم المحرر الجديد
  useEffect(() => {
    if (!quickActiveCard) return;
    // على الشاشات اللمسية لا نفتح لوحة مفاتيح الجهاز
    const isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    if (isTouch) return;
    const raf = requestAnimationFrame(() => {
      if (quickActiveCard === 'fuel') {
        const el = quickFuelInputRef.current;
        if (el) { el.focus(); el.select(); }
      } else if (quickActiveCard === 'expenses') {
        const el = quickExpenseAmountInputRef.current;
        if (el) { el.focus(); el.select(); }
      } else if (['vehicle','documentNumber','date','driver','route','currentOdometer'].includes(quickActiveCard)) {
        const el = quickEditorInputRef.current;
        if (el) { el.focus(); if (quickActiveCard !== 'vehicle') el.select(); }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [quickActiveCard]);

  // تركيز تلقائي على خانة السيارة في شريط بيانات الحركة عند فتح صفحة الذكي مباشرة
  useEffect(() => {
    if (!smartEntryOpen || entryMode !== 'quick' || expenseInputMode !== 'smart') return;
    const isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    if (isTouch) return;
    const raf = requestAnimationFrame(() => {
      const el = sbVehicleRef.current;
      if (el) { el.focus(); el.select(); }
    });
    return () => cancelAnimationFrame(raf);
  }, [smartEntryOpen, entryMode, expenseInputMode, entryDialog]);

  const exportLocalDataAsJson = () => {
    try {
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `fleet-backup-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setNotice('تعذر تصدير البيانات المحلية.');
      setNoticeIsError(true);
    }
  };
  // -----------------------------------------------

  // إعادة حساب liters عند تغيير currentOdometer (functional update)
  const updateCurrentOdometer = useCallback((value: string) => {
    setEntryForm((current) => {
      const currentOdometer = value;
      const start = Number(current.startOdometer);
      const curr = Number(currentOdometer);
      const liters = current.vehicleId && Number.isFinite(start) && Number.isFinite(curr) && curr >= start
        ? calculateFuelLiters(current.vehicleId, start, curr).toFixed(1)
        : '';
      return { ...current, currentOdometer, liters };
    });
  }, []);

  // إضافة مبلغ وقود مباشرة (بدون الاعتماد على draft state)
  const appendFuelAmountDirect = useCallback((amountValue: string): boolean => {
    const amount = parseSingleAmount(amountValue.trim());
    if (amount === null || !amountValue.trim()) return false;
    const sliceIndex = splitAmountExpression(entryForm.fuelActualValue).length;
    setEntryForm((current) => ({
      ...current,
      fuelActualValue: [...splitAmountExpression(current.fuelActualValue), String(amount)].join('+'),
    }));
    flashAddedAmount(`fuel:${sliceIndex}`);
    return true;
  }, [entryForm.fuelActualValue]);

  // استبدال مبلغ الوقود (تعديل) — لو اتحدد مؤشر يعدّل المبلغ ده مكانه فقط، وإلا يستبدل الإجمالي
  const setFuelAmountDirect = useCallback((amountValue: string, index?: number | null): boolean => {
    const amount = parseSingleAmount(amountValue.trim());
    if (amount === null || !amountValue.trim()) return false;
    setEntryForm((current) => {
      const slices = splitAmountExpression(current.fuelActualValue);
      if (typeof index === 'number' && index >= 0 && index < slices.length) {
        const next = [...slices];
        next[index] = String(amount);
        return { ...current, fuelActualValue: next.join('+') };
      }
      return { ...current, fuelActualValue: String(amount) };
    });
    return true;
  }, []);

  // إضافة مبلغ مصروف مباشرة (بدون الاعتماد على draft state)
  const appendExpenseAmountDirect = useCallback((key: keyof ExpenseBreakdown, amountValue: string): boolean => {
    const amount = parseSingleAmount(amountValue.trim());
    if (amount === null || !amountValue.trim()) return false;
    const sliceIndex = splitAmountExpression(entryForm.expenses[key]).length;
    setEntryForm((current) => {
      const newExpenses = { ...current.expenses, [key]: [...splitAmountExpression(current.expenses[key]), String(amount)].join('+') };
      // تحديث snapshot ليكون متزامنًا مع الحالة الجديدة
      quickExpenseSnapshotRef.current = { ...newExpenses };
      return { ...current, expenses: newExpenses };
    });
    flashAddedAmount(`expense:${key}:${sliceIndex}`);
    // سكرول القائمة للأسفل لما يتضاف مبلغ جديد
    window.setTimeout(() => {
      quickExpenseRowsRef.current?.scrollTo({ top: quickExpenseRowsRef.current.scrollHeight, behavior: 'smooth' });
    }, 50);
    return true;
  }, [entryForm.expenses]);

  // --- دوال جدول الإدخال السريع ---
  
  // التنقل للخلية التالية/السابقة
  const quickNavNext = useCallback(() => {
    if (quickFuelInputRef.current === document.activeElement) {
      quickExpensesBtnRef.current?.focus();
    } else if (quickCurrentOdometerInputRef.current === document.activeElement) {
      quickFuelInputRef.current?.focus();
    } else if (quickRouteInputRef.current === document.activeElement) {
      quickCurrentOdometerInputRef.current?.focus();
    } else if (quickDriverInputRef.current === document.activeElement) {
      quickRouteInputRef.current?.focus();
    } else if (quickDateInputRef.current === document.activeElement) {
      quickDriverInputRef.current?.focus();
    } else if (quickDocumentInputRef.current === document.activeElement) {
      quickDateInputRef.current?.focus();
    } else if (quickVehicleInputRef.current === document.activeElement) {
      quickDocumentInputRef.current?.focus();
    }
  }, []);

  const quickNavPrev = useCallback(() => {
    if (quickExpensesBtnRef.current === document.activeElement) {
      quickFuelInputRef.current?.focus();
    } else if (quickFuelInputRef.current === document.activeElement) {
      quickCurrentOdometerInputRef.current?.focus();
    } else if (quickCurrentOdometerInputRef.current === document.activeElement) {
      quickRouteInputRef.current?.focus();
    } else if (quickRouteInputRef.current === document.activeElement) {
      quickDriverInputRef.current?.focus();
    } else if (quickDriverInputRef.current === document.activeElement) {
      quickDateInputRef.current?.focus();
    } else if (quickDateInputRef.current === document.activeElement) {
      quickDocumentInputRef.current?.focus();
    } else if (quickDocumentInputRef.current === document.activeElement) {
      quickVehicleInputRef.current?.focus();
    }
  }, []);

  // تثبيت مسودة التاريخ
  const commitQuickDate = useCallback((): boolean => {
    if (!quickDateDraft.trim()) {
      setQuickDateDraft('');
      return true;
    }
    const isoDate = parseEntryDateInput(quickDateDraft);
    if (isoDate) {
      setEntryForm(current => ({ ...current, date: formatEntryDateInput(isoDate) }));
      setQuickDateDraft('');
      setQuickCellError('');
      setEntryDateMissing(false);
      return true;
    }
    setQuickCellError('صيغة التاريخ غير صحيحة');
    return false;
  }, [quickDateDraft]);

  // Update suggested startOdometer when date changes (skip if manually set or editing existing entry)
  useEffect(() => {
    if (editingEntryId) return;
    if (startOdometerManuallySet) return;
    if (!entryForm.vehicleId || !entryForm.date) return;
    const isoDate = parseEntryDateInput(entryForm.date);
    if (!isoDate) return;
    const suggested = getPriorOdometer(entryForm.vehicleId, isoDate);
    setEntryForm(current => ({ ...current, startOdometer: String(suggested) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryForm.date, entryForm.vehicleId, editingEntryId]);

  // تثبيت مسودة القراءة الحالية
  const commitQuickCurrentOdometer = useCallback((): boolean => {
    const val = quickCurrentOdometerDraft.trim();
    if (!val) {
      // المستخدم مسح الخانة: القيمة المثبتة تتمسح كمان — مفيش رقم قديم يرجع
      updateCurrentOdometer('');
      setQuickCurrentOdometerDraft('');
      return true;
    }
    const curr = Number(val);
    const start = Number(entryForm.startOdometer);
    if (!Number.isFinite(curr) || curr < 0) {
      setQuickCellError('أدخل قراءة صحيحة');
      return false;
    }
    if (curr < start) {
      setQuickCellError('القراءة الحالية لا يمكن أن تكون أقل من السابقة');
      return false;
    }
    updateCurrentOdometer(val);
    setQuickCurrentOdometerDraft('');
    setQuickCellError('');
    return true;
  }, [quickCurrentOdometerDraft, entryForm.startOdometer, updateCurrentOdometer]);

  // تثبيت مبلغ الوقود
  const commitQuickFuelAmount = useCallback((): boolean => {
    const val = quickFuelAmountDraft.trim();
    if (!val) return true;
    if (!appendFuelAmountDirect(val)) {
      setQuickCellError('أدخل مبلغًا صحيحًا');
      return false;
    }
    setQuickFuelAmountDraft('');
    setQuickCellError('');
    return true;
  }, [quickFuelAmountDraft, appendFuelAmountDirect]);

  // تثبيت مبلغ المصروف
  const commitQuickExpenseAmount = useCallback((): boolean => {
    const val = quickExpenseAmountDraft.trim();
    if (!val || !quickExpenseType) return true;
    if (!appendExpenseAmountDirect(quickExpenseType, val)) {
      setQuickCellError('أدخل مبلغًا صحيحًا');
      return false;
    }
    setQuickExpenseAmountDraft('');
    setQuickCellError('');
    return true;
  }, [quickExpenseAmountDraft, quickExpenseType, appendExpenseAmountDirect]);

  // --- خريطة التنقل البصري لأنواع المصاريف ---
  // العمود الأيمن (من فوق لتحت): مصاريف، كارتة، غسيل، مواصلات، زيت
  // العمود الأيسر (من فوق لتحت): كاوتش، صيانة، إضافي، مرور، مخالفات
  // أخرى في النص تحتهما
  const expenseNavigationGrid: (keyof ExpenseBreakdown | null)[][] = [
    ['mealAllowance', 'tireExpenses'],      // row 0: right=مصاريف, left=كاوتش
    ['tolls', 'maintenance'],                // row 1: right=كارتة, left=صيانة
    ['carWash', 'extra'],                   // row 2: right=غسيل, left=إضافي
    ['transport', 'traffic'],               // row 3: right=مواصلات, left=مرور
    ['oilChange', 'violations'],            // row 4: right=زيت, left=مخالفات
    ['other', null],                        // row 5: other centered
  ];

  // البحث عن موقع نوع في الشبكة
  const findExpensePosition = (key: keyof ExpenseBreakdown): { row: number; col: number } | null => {
    for (let r = 0; r < expenseNavigationGrid.length; r++) {
      for (let c = 0; c < expenseNavigationGrid[r].length; c++) {
        if (expenseNavigationGrid[r][c] === key) {
          return { row: r, col: c };
        }
      }
    }
    return null;
  };

  // معالجة تنقل الأسهم في شبكة المصاريف
  const handleExpenseArrowKey = useCallback((direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight') => {
    const current = quickExpenseType || lastSelectedExpenseType;
    if (!current) {
      // أول اختيار: مصاريف
      setQuickExpenseType('mealAllowance');
      setLastSelectedExpenseType('mealAllowance');
      return;
    }

    const pos = findExpensePosition(current);
    if (!pos) return;

    let nextKey: keyof ExpenseBreakdown | null = null;
    let nextRow = pos.row;
    let nextCol = pos.col;

    switch (direction) {
      case 'ArrowUp':
        nextRow = pos.row - 1;
        if (nextRow < 0) {
          // في الصف الأول: وقف مكانه
          nextRow = 0;
        }
        break;
      case 'ArrowDown':
        nextRow = pos.row + 1;
        if (nextRow >= expenseNavigationGrid.length) {
          // في الصف الأخير: وقف مكانه
          nextRow = expenseNavigationGrid.length - 1;
        }
        break;
      case 'ArrowLeft':
        if (current === 'other') {
          // من أخرى شمال: زيت
          nextKey = 'oilChange';
        } else {
          nextCol = pos.col + 1;
          if (nextCol >= expenseNavigationGrid[pos.row].length) {
            // في الطرف الأيمن: وقف مكانه
            nextCol = expenseNavigationGrid[pos.row].length - 1;
          }
        }
        break;
      case 'ArrowRight':
        if (current === 'other') {
          // من أخرى يمين: مخالفات
          nextKey = 'violations';
        } else {
          nextCol = pos.col - 1;
          if (nextCol < 0) {
            // في الطرف الأيسر: وقف مكانه
            nextCol = 0;
          }
        }
        break;
    }

    if (nextKey === null) {
      const cell = expenseNavigationGrid[nextRow]?.[nextCol];
      if (cell) {
        nextKey = cell;
      }
    }

    if (nextKey) {
      setQuickExpenseType(nextKey);
      setLastSelectedExpenseType(nextKey);
      setQuickCellError('');
    }
  }, [quickExpenseType, lastSelectedExpenseType]);

  // حفظ من جدول الإدخال السريع (Ctrl+Enter)
  // --- دوال شبكة الكروت ---
  // ترتيب الانتقال بين الكروت: السيارة ثم رقم المستند حتى المصاريف
  const CARD_EDIT_ORDER = ['vehicle', 'documentNumber', 'date', 'driver', 'route', 'currentOdometer', 'fuel', 'expenses'];

  // هل الكارت ممتلئ؟
  const isCardFilled = useCallback((id: string): boolean => {
    switch (id) {
      case 'vehicle': return !!entryForm.vehicleId;
      case 'documentNumber': return !!entryForm.documentNumber.trim();
      case 'date': return !!entryForm.date;
      case 'driver': return !!entryForm.driver.trim();
      case 'route': return !!entryForm.route.trim();
      case 'currentOdometer': return !!entryForm.currentOdometer;
      case 'fuel': return parseAmountExpression(entryForm.fuelActualValue) !== null && parseAmountExpression(entryForm.fuelActualValue)! > 0;
      case 'expenses': return Object.values(entryForm.expenses).some(v => v.trim());
      default: return false;
    }
  }, [entryForm]);

  // ثبّت مسودة المحرر وارجع نجاح/فشل
  const commitEditorDraft = useCallback((cardId: string, overrideValue?: string): boolean => {
    // لو فيه قيمة بديلة (اختيار شريحة اقتراح) استخدمها بدل مسودة الخانة
    const textValue = overrideValue !== undefined ? overrideValue : quickEditorDraft;
    switch (cardId) {
      case 'date': {
        const ok = commitQuickDate();
        return ok;
      }
      case 'currentOdometer': {
        const ok = commitQuickCurrentOdometer();
        return ok;
      }
      case 'documentNumber':
        setEntryForm(f => ({ ...f, documentNumber: textValue }));
        return true;
      case 'driver':
        setEntryForm(f => ({ ...f, driver: textValue }));
        return true;
      case 'route':
        setEntryForm(f => ({ ...f, route: textValue }));
        return true;
      case 'vehicle':
        // السيارة تثبت من اختيار كروت النتائج فقط
        return !!entryForm.vehicleId;
      case 'fuel':
        return commitQuickFuelAmount();
      case 'expenses':
        return commitQuickExpenseAmount();
      default: return true;
    }
  }, [quickEditorDraft, entryForm.vehicleId, commitQuickDate, commitQuickCurrentOdometer, commitQuickFuelAmount, commitQuickExpenseAmount]);

  // إغلاق أي محرر كارت مفتوح في اليدوي مع تثبيت مسوداته (من غير فقد أي بيانات)
  const closeQuickEditors = useCallback(() => {
    if (quickActiveCard) {
      if (quickActiveCard === 'fuel') {
        if (quickFuelAmountDraft.trim()) commitQuickFuelAmount();
      } else if (quickActiveCard === 'expenses') {
        if (quickExpenseAmountDraft.trim()) commitQuickExpenseAmount();
      } else if (CARD_EDIT_ORDER.includes(quickActiveCard)) {
        const draftIsLive =
          quickActiveCard === 'date' ? quickDateDraft !== entryForm.date :
          quickActiveCard === 'currentOdometer' ? quickCurrentOdometerDraft !== String(entryForm.currentOdometer ?? '') :
          quickActiveCard === 'vehicle' ? quickVehicleSearch.trim() !== '' :
          quickEditorDraft !== '';
        if (draftIsLive) commitEditorDraft(quickActiveCard);
      }
    }
    quickExpenseSnapshotRef.current = null;
    setQuickActiveCard(null);
    setOdometerDraftActive(false);
    setQuickExpensesMenuOpen(false);
    setQuickExpenseType(null);
    setQuickCellError('');
  }, [quickActiveCard, quickFuelAmountDraft, quickExpenseAmountDraft, quickDateDraft, quickCurrentOdometerDraft, quickVehicleSearch, quickEditorDraft, entryForm, commitQuickFuelAmount, commitQuickExpenseAmount, commitEditorDraft]);

  // افتح كارت -- ثبّت المسودة الحالية الأول لو فيه
  const openCard = useCallback((id: string, skipCommit?: boolean) => {
    if (quickActiveCard && quickActiveCard !== id) {
      // ثبّت المسودة الحالية -- لو فشل ابقى في الكارت الحالي
      const editable = CARD_EDIT_ORDER.includes(quickActiveCard);
      if (editable && !skipCommit) {
        // date and odometer have their own drafts; others use quickEditorDraft
        // للمصاريف: التحقق من وجود بنود مضافة أو مبلغ مكتوب
        const hasAddedExpenses = Object.values(entryForm.expenses).some(v => v.trim());
        const expensesDraftIsLive = quickActiveCard === 'expenses' && (quickExpenseAmountDraft.trim() !== '' || hasAddedExpenses);
        const draftIsLive = quickActiveCard === 'date' ? quickDateDraft !== entryForm.date : quickActiveCard === 'currentOdometer' ? quickCurrentOdometerDraft !== String(entryForm.currentOdometer ?? '') : quickActiveCard === 'vehicle' ? quickVehicleSearch.trim() !== '' : quickActiveCard === 'fuel' ? quickFuelAmountDraft.trim() !== '' : expensesDraftIsLive ? true : quickEditorDraft !== '';
        if (draftIsLive) {
          if (!commitEditorDraft(quickActiveCard)) return; // stay on current
        }
        // للمصاريف: لو فيه بنود مadded والمبلغ المكتوب فارغ، تثبيت المبلغ المكتوب (فاضي) آمن لأن البنود محفوظة
        if (quickActiveCard === 'expenses' && hasAddedExpenses && quickExpenseAmountDraft.trim() !== '') {
          commitQuickExpenseAmount();
        }
      }
    }
    // Sync draft for new card
    if (id === 'vehicle') setQuickVehicleSearch('');
    else if (id === 'fuel') setQuickFuelAmountDraft('');
    else if (id === 'expenses') {
      // حفظ نسخة من مصاريف النموذج عند فتح المحرر
      quickExpenseSnapshotRef.current = { ...entryForm.expenses };
      setQuickExpenseAmountDraft('');
      // استعادة آخر نوع مختار لو موجود
      setQuickExpenseType(lastSelectedExpenseType);
      setQuickExpensesMenuOpen(true);
    }
    if (id === 'date') setQuickDateDraft(entryForm.date || '');
    else if (id === 'currentOdometer') { setOdometerDraftActive(true); setQuickCurrentOdometerDraft(entryForm.currentOdometer ? String(entryForm.currentOdometer) : ''); }
    else if (id === 'documentNumber') setQuickEditorDraft(entryForm.documentNumber || suggestedDocumentNumber);
    else if (id === 'driver') setQuickEditorDraft(entryForm.driver);
    else if (id === 'route') setQuickEditorDraft(entryForm.route);
    setQuickActiveCard(id);
    setQuickCellError('');
  }, [quickActiveCard, quickDateDraft, quickCurrentOdometerDraft, quickEditorDraft, entryForm, commitEditorDraft, quickFuelAmountDraft, quickExpenseAmountDraft, quickExpenseType, lastSelectedExpenseType, commitQuickExpenseAmount]);

  // بعد تثبيت ناجح: افتح الكارت التالي في الترتيب نفسه (مكتوب قبل كده ولا فاضي)
  const advanceToNextCard = useCallback((currentId: string, skipCommit?: boolean) => {
    const idx = CARD_EDIT_ORDER.indexOf(currentId);
    const next = idx >= 0 ? CARD_EDIT_ORDER[idx + 1] : undefined;
    if (next) {
      openCard(next, skipCommit);
      return;
    }
    // آخر كارت في الترتيب -- اقفل المحرر
    setQuickActiveCard(null);
    setQuickCellError('');
  }, [openCard]);

  // أدوات لوحة الأرقام: تكتب عند المؤشر وتستبدل التحديد، والتركيز يفضل جوه خانة الكتابة
  const makeQuickNumpad = (options: { getInput: () => HTMLInputElement | null; getValue: () => string; setValue: (value: string) => void; isDate?: boolean; allowDot?: boolean }) => ({
    press: (key: string) => {
      const input = options.getInput();
      const value = options.getValue();
      const start = input ? (input.selectionStart ?? value.length) : value.length;
      const end = input ? (input.selectionEnd ?? start) : value.length;
      if (key === '.' && !options.isDate && (!options.allowDot || value.includes('.'))) return;
      const inserted = options.isDate && key === '.' ? '/' : key;
      let next = value.slice(0, start) + inserted + value.slice(end);
      if (options.isDate) next = rebuildQuickDateDraft(next);
      options.setValue(next);
      const caret = options.isDate ? next.length : start + inserted.length;
      window.setTimeout(() => { input?.focus(); if (input) { try { input.setSelectionRange(caret, caret); } catch { /* تجاهل */ } } }, 0);
    },
    backspace: () => {
      const input = options.getInput();
      const value = options.getValue();
      const start = input ? (input.selectionStart ?? value.length) : value.length;
      const end = input ? (input.selectionEnd ?? start) : value.length;
      let next = value;
      let caret = start;
      if (end > start) next = value.slice(0, start) + value.slice(end);
      else if (start > 0) { next = value.slice(0, start - 1) + value.slice(start); caret = start - 1; }
      else return;
      if (options.isDate) next = rebuildQuickDateDraft(next);
      options.setValue(next);
      window.setTimeout(() => { input?.focus(); if (input) { try { input.setSelectionRange(caret, caret); } catch { /* تجاهل */ } } }, 0);
    },
    clear: () => { options.setValue(''); options.getInput()?.focus(); },
  });

  const saveFromQuickTable = useCallback((event: React.KeyboardEvent, skipExpenseCommit = false) => {
    // تثبيت المسودات الأول
    if (quickActiveCard && CARD_EDIT_ORDER.includes(quickActiveCard)) {
      if (!commitEditorDraft(quickActiveCard)) return;
    }
    // في وضع الذكي: فحص صحة مسودة التاريخ قبل الحفظ
    if (expenseInputMode === 'smart' && sbDateDraft !== null && sbDateDraft.trim()) {
      const isoSb = parseEntryDateInput(sbDateDraft.trim());
      if (!isoSb) {
        setSbDateError(true);
        sbDateRef.current?.focus();
        sbDateRef.current?.select();
        return;
      }
    }
    if (expenseInputMode === 'smart' && sbDateError) {
      sbDateRef.current?.focus();
      sbDateRef.current?.select();
      return;
    }
    if (!commitQuickDate()) {
      quickDateInputRef.current?.focus();
      return;
    }
    if (!commitQuickCurrentOdometer()) {
      quickCurrentOdometerInputRef.current?.focus();
      return;
    }
    if (!commitQuickFuelAmount()) {
      quickFuelInputRef.current?.focus();
      return;
    }
    if (!skipExpenseCommit && !commitQuickExpenseAmount()) {
      quickExpenseAmountInputRef.current?.focus();
      return; // التركيز يفضل في خانة المبلغ
    }
    setQuickExpensesMenuOpen(false);
    setQuickExpenseType(null);

    // استدعاء الحفظ الحالي
    const form = event.currentTarget ? event.currentTarget.closest('form') : document.querySelector('form');
    if (form) {
      form.requestSubmit();
    }

    // بعد الحفظ الناجح، التركيز يرجع لخلية السيارة (useEffect منفصل يتابع editingEntryId)
  }, [quickActiveCard, commitEditorDraft, commitQuickDate, commitQuickCurrentOdometer, commitQuickFuelAmount, commitQuickExpenseAmount, expenseInputMode, sbDateDraft, sbDateError]);

  // إرجاع التركيز لخلية السيارة بعد حفظ تعبئة جديدة
  useEffect(() => {
    if (quickSaveCount === 0) return;
    const ref = expenseInputMode === 'smart' ? sbVehicleRef : quickVehicleInputRef;
    setTimeout(() => ref.current?.focus(), 100);
  }, [quickSaveCount]);

  // --- منطق الإدخال الذكي للمصاريف ---
  const [smartConfirmMsg, setSmartConfirmMsg] = useState('');
  const [smartFuelEditMode, setSmartFuelEditMode] = useState(false);
  // مؤشر مبلغ الوقود الجاري تعديله في الذكي (null = إضافة مبلغ جديد)
  const [smartFuelEditIndex, setSmartFuelEditIndex] = useState<number | null>(null);

  // اختيارات الذكي: مصروف الوقود أولاً ثم المصاريف
  const SMART_FUEL_KEY = '__fuel__' as const;
  type SmartTypeKey = keyof ExpenseBreakdown | typeof SMART_FUEL_KEY;

  const normAr = (s: string) => s.trim().replace(/[أإآا]/g,'ا').replace(/[ةه]/g,'ه').replace(/[يى]/g,'ي').replace(/\s+/g,' ').toLowerCase();

  const smartSuggestions = useMemo(() => {
    const q = normAr(smartTypeQuery);
    const fuelNorm = 'وقود مصروف الوقود';
    const fuelMatch = !q || fuelNorm.includes(q);
    const matches = expenseFields.filter(f =>
      !q ||
      normAr(f.shortLabel).includes(q) ||
      normAr(f.label).includes(q)
    );
    // starts-with أولاً
    const starts = matches.filter(f => normAr(f.shortLabel).startsWith(q) || normAr(f.label).startsWith(q));
    const rest = matches.filter(f => !starts.includes(f));
    const expenseMatches = [...starts, ...rest];
    return { fuelMatch, expenseMatches };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [smartTypeQuery]);

  const commitSmartExpense = useCallback(() => {
    const amt = smartAmountDraft.trim();
    const hasAmt = !!amt && (parseAmountExpression(amt) ?? 0) > 0;
    const hasType = !!smartSelectedType;
    if (!hasAmt) { setSmartAmountError(true); smartAmountRef.current?.focus(); return; }
    if (!hasType) { setSmartTypeError(true); smartTypeInputRef.current?.focus(); return; }
    setSmartAmountError(false); setSmartTypeError(false);
    if ((smartSelectedType as string) === SMART_FUEL_KEY) {
      const ok = smartFuelEditMode ? setFuelAmountDirect(amt, smartFuelEditIndex) : appendFuelAmountDirect(amt);
      if (!ok) return;
      setSmartFuelEditMode(false);
      setSmartFuelEditIndex(null);
      setSmartConfirmMsg('');
    } else {
      if (!appendExpenseAmountDirect(smartSelectedType as keyof ExpenseBreakdown, amt)) return;
      setSmartConfirmMsg('');
    }
    setSmartAmountDraft('');
    setSmartTypeQuery('');
    setSmartSelectedType(null);
    setSmartTypeOpen(false);
    setSmartTypeHighlight(0);
    window.setTimeout(() => { smartAmountRef.current?.focus(); smartAmountRef.current?.select(); }, 0);
  }, [smartAmountDraft, smartSelectedType, smartFuelEditMode, smartFuelEditIndex, appendExpenseAmountDirect, appendFuelAmountDirect, setFuelAmountDirect]);

  // بدء تعديل مبلغ وقود محدد في الذكي: يطلع المبلغ في خانة المبلغ والنوع مصروف الوقود
  const startSmartFuelEdit = useCallback((index: number, amount: string) => {
    setSmartAmountDraft(amount);
    setSmartSelectedType(SMART_FUEL_KEY as unknown as keyof ExpenseBreakdown);
    setSmartTypeQuery('مصروف الوقود');
    setSmartFuelEditMode(true);
    setSmartFuelEditIndex(index);
    setSmartTypeOpen(false);
    setSmartAmountError(false);
    setSmartTypeError(false);
    window.setTimeout(() => { smartAmountRef.current?.focus(); smartAmountRef.current?.select(); }, 0);
  }, []);

  // إلغاء تعديل مبلغ وقود في الذكي من غير أي تغيير
  const cancelSmartFuelEdit = useCallback(() => {
    setSmartFuelEditMode(false);
    setSmartFuelEditIndex(null);
    setSmartAmountDraft('');
    setSmartSelectedType(null);
    setSmartTypeQuery('');
    smartAmountRef.current?.focus();
  }, []);

  const selectSmartType = useCallback((key: SmartTypeKey) => {
    setSmartSelectedType(key as keyof ExpenseBreakdown);
    setSmartTypeQuery(key === SMART_FUEL_KEY ? 'مصروف الوقود' : (expenseFields.find(f => f.key === key)?.label ?? ''));
    setSmartTypeOpen(false);
    setSmartTypeHighlight(0);
    setSmartTypeError(false);
    // لو المبلغ موجود أضف مباشرة
    window.setTimeout(() => {
      const amt = smartAmountRef.current?.value?.trim();
      const hasAmt = !!amt && (parseAmountExpression(amt) ?? 0) > 0;
      if (hasAmt) {
        // trigger commitSmartExpense via click equivalent
        const btn = document.querySelector('.qc-smart-add-btn') as HTMLButtonElement | null;
        btn?.click();
      } else {
        smartAmountRef.current?.focus();
      }
    }, 0);
  }, []);

  // رفع قائمة المصاريف فوق الخلية لو قريبة من آخر الجدول
  useEffect(() => {
    if (!quickExpensesMenuOpen) {
      setQuickExpenseMenuAbove(false);
      return;
    }
    const timer = window.setTimeout(() => {
      const menu = quickExpenseMenuRef.current;
      if (menu && menu.getBoundingClientRect().bottom > window.innerHeight - 8) {
        setQuickExpenseMenuAbove(true);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [quickExpensesMenuOpen]);

  // ضبط وضع الإدخال عند فتح النموذج
  useEffect(() => {
    if (entryDialog) {
      // استدعاء مستند للتعديل وأنت في الذكي -> نفضل على صفحة الذكي مباشرة
      const keepSmartOnEdit = smartEditInvokeRef.current && !!editingEntryId;
      smartEditInvokeRef.current = false;
      if (keepSmartOnEdit) {
        setEntryMode('quick');
        setSmartEntryOpen(true);
      } else {
        // تعبئة جديدة -> quick، تعديل تعبئة موجودة -> full
        setEntryMode(editingEntryId ? 'full' : 'quick');
        // الوضع المحفوظ ذكي + تعبئة جديدة -> نفتح صفحة الذكي مباشرة
        setSmartEntryOpen(!editingEntryId && expenseInputMode === 'smart');
      }
      setQuickDateDraft('');
      setQuickActiveCard(null);
      setQuickCurrentOdometerDraft('');
      setQuickCellError('');
      setEntryDateMissing(false);
      setSbDateError(false);
      setQuickVehicleSearch('');
      setQuickExpensesMenuOpen(false);
      setQuickExpenseType(null);
      setQuickExpenseAmountDraft('');
      setQuickExpenseHighlight(-1);
    }
  }, [entryDialog, editingEntryId]);

  // قفل تمرير الصفحة/الجسم وقت فتح صفحة الإدخال: يمنع مسطرة التمرير الخارجية المكررة (اللي على يمين الشاشة)
  // ويفضل التمرير الوحيد إما للصفحة نفسها (الأوضاع العادية) أو جوه قائمة البنود في الوضع الذكي
  useEffect(() => {
    if (!entryDialog) return;
    const bodyOverflow = document.body.style.overflow;
    const htmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = bodyOverflow;
      document.documentElement.style.overflow = htmlOverflow;
    };
  }, [entryDialog]);

  // مزامنة المسودات مع entryForm عند تغيير السيارة أو التبديل بين الوضعين
  useEffect(() => {
    // تغيير السيارة يمسح القراءة الحالية، فمسودتها تتمسح
    setQuickDateDraft('');
    setQuickCurrentOdometerDraft('');
    setQuickCellError('');
  }, [entryForm.vehicleId, entryMode]);

  const recordAudit = (action: FleetAuditAction, itemName: string) => {
    if (!OPERATIONS_LOG_ENABLED) return; // audit log disabled -- change constant to re-enable
    // سجل العمليات يخص الأدمن فقط؛ تعديلات المدير لا تُسجَّل ولا تُظهر أخطاء مزامنة للسجل
    if (!canEditFleet || currentUser.role !== 'admin') return;
    void recordFleetAuditEntry(currentUser, action, itemName).catch((error: unknown) => {
      console.error('Could not record fleet audit entry', error);
      setNoticeIsError(true);
      setNotice(`تم تنفيذ العملية، لكن تعذر تسجيلها في سجل العمليات: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    });
  };
  const notifyAccessDenied = () => {
    setNotice('هذا القسم مخصص للمسؤولين فقط. ليس لديك صلاحية للوصول');
    setNoticeIsError(true);
  };

  useEffect(() => {
    const handleUpdateAvailable = () => setUpdateAvailable(true);
    window.addEventListener('sw-update-available', handleUpdateAvailable);
    return () => window.removeEventListener('sw-update-available', handleUpdateAvailable);
  }, []);

  useEffect(() => {
    if (!isQuickNavOpen) return undefined;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !quickNavRef.current?.contains(event.target)) {
        setIsQuickNavOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsQuickNavOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isQuickNavOpen]);

  useEffect(() => {
    if (!isMobileActionsOpen) return undefined;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !mobileActionsRef.current?.contains(event.target)) {
        setIsMobileActionsOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsMobileActionsOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isMobileActionsOpen]);

  // إغلاق وتصفير خانة بحث المستند عند أي تنقل: تبديل الوضع/الصيانة/الدخول والخروج من شاشة الإدخال/تبديل التبويب
  useEffect(() => {
    setDocSearchOpen(false);
    setDocSearchQuery('');
    setDocSearchResults([]);
    setDocSearchError('');
    setDocSearchHighlight(0);
  }, [entryMode, expenseInputMode, maintenanceSectionOpen, entryDialog, tab]);

  // إغلاق خانة بحث المستند بالنقر خارجها أو بمفتاح Esc (الشارة والأيقونة بتفضل جوه فبتقفل لوحدها)
  useEffect(() => {
    if (!docSearchOpen) return undefined;
    const closeOnOutsideClick = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (docSearchToolbarRef.current?.contains(target)) return;
      if (docSearchSummaryRef.current?.contains(target)) return;
      setDocSearchOpen(false);
      setDocSearchQuery('');
      setDocSearchResults([]);
      setDocSearchError('');
      setDocSearchHighlight(0);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDocSearchOpen(false);
        setDocSearchQuery('');
        setDocSearchResults([]);
        setDocSearchError('');
        setDocSearchHighlight(0);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [docSearchOpen]);

  useEffect(() => {
    setLedgerFromDateDraft(formatDateFilter(ledgerFilters.from));
  }, [ledgerFilters.from]);

  useEffect(() => {
    setLedgerToDateDraft(formatDateFilter(ledgerFilters.to));
  }, [ledgerFilters.to]);

  useEffect(() => {
    if (!entryDialog || editingEntryId || entryDraftSuppressedRef.current) return;
    const draft: EntryDraft = { form: entryForm, fuelAmountDraft, expenseAmountDrafts, entryPlateSearch };
    try {
      localStorage.setItem(entryDraftStorageKey, JSON.stringify(draft));
    } catch (error) {
      console.error('Failed to save the unsaved entry draft', error);
      setNotice('تعذر حفظ مسودة الحركة على هذا الجهاز');
      setNoticeIsError(true);
    }
  }, [entryDialog, editingEntryId, entryDraftStorageKey, entryForm, entryPlateSearch, expenseAmountDrafts, fuelAmountDraft]);

  useEffect(() => () => {
    if (amountFlashTimeoutRef.current !== null) window.clearTimeout(amountFlashTimeoutRef.current);
  }, []);

  useEffect(() => {
    if (!canManageUsers) return undefined;
    return subscribeToFleetUsers(setGuests, (error) => {
      setNotice(error.message);
      setNoticeIsError(true);
    });
  }, [canManageUsers]);

  useEffect(() => {
    if (!canManageUsers) return undefined;
    return subscribeToFleetManagers(setManagers, (error) => {
      setNotice(error.message);
      setNoticeIsError(true);
    });
  }, [canManageUsers]);

  const [isSyncWaitTimedOut, setIsSyncWaitTimedOut] = useState(false);
  useEffect(() => {
    const isWaitingForFirebase = currentUser.role !== 'viewer' && isFirebaseConfigured && !firebaseAuthTokenReady && !firebaseAuthFailed;
    if (!isWaitingForFirebase) {
      setIsSyncWaitTimedOut(false);
      return undefined;
    }
    setIsSyncWaitTimedOut(false);
    const timeoutId = window.setTimeout(() => setIsSyncWaitTimedOut(true), 10000);
    return () => window.clearTimeout(timeoutId);
  }, [currentUser.role, firebaseAuthTokenReady, firebaseAuthFailed, isFirebaseConfigured]);

  useEffect(() => {
    const currentRoute: FleetRoute = { tab, selectedVehicleId, entryPage: entryDialog };
    const historyState = window.history.state as FleetHistoryState | null;
    if (!routeHistoryRef.current) {
      window.history.replaceState({ ...historyState, fleetRoute: currentRoute }, '');
      routeHistoryRef.current = currentRoute;
      return;
    }

    const previousRoute = routeHistoryRef.current;
    routeHistoryRef.current = currentRoute;
    if (!previousRoute || (previousRoute.tab === tab && previousRoute.selectedVehicleId === selectedVehicleId && previousRoute.entryPage === entryDialog)) return;
    if (skipRoutePushRef.current) {
      skipRoutePushRef.current = false;
      return;
    }
    window.history.pushState({ fleetRoute: currentRoute }, '');
  }, [entryDialog, selectedVehicleId, tab]);

  useEffect(() => {
    if (canAccessEntries || (tab !== 'entries' && !entryDialog)) return;
    setTab('home');
    setEntryDialog(false);
    notifyAccessDenied();
  }, [canAccessEntries, entryDialog, tab]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (exitConfirmedRef.current) {
        exitConfirmedRef.current = false;
        return;
      }

      const historyState = event.state as FleetHistoryState | null;
      const previousRoute = historyState?.fleetRoute;
      if (currentEntryDialogRef.current) {
        if (previousRoute) {
          skipRoutePushRef.current = true;
          const denied = (!canAccessEntries && (previousRoute.tab === 'entries' || previousRoute.entryPage))
            || (!canManageUsers && previousRoute.tab === 'audit') || (previousRoute.tab === 'audit' && !OPERATIONS_LOG_ENABLED);
          setTab(denied ? 'home' : previousRoute.tab);
          setSelectedVehicleId(previousRoute.selectedVehicleId);
          setEntryDialog(canAccessEntries && (previousRoute.entryPage ?? false));
          if (denied) notifyAccessDenied();
        } else {
          setEntryDialog(false);
        }
        return;
      }

      if (currentTabRef.current === 'home' && window.matchMedia('(max-width: 768px)').matches) {
        const shouldExit = window.confirm('هل تريد الخروج من التطبيق؟');
        if (!shouldExit) {
          const currentRoute = routeHistoryRef.current;
          if (currentRoute) window.history.pushState({ fleetRoute: currentRoute }, '');
          return;
        }
        exitConfirmedRef.current = true;
        window.history.back();
        return;
      }

      if (!previousRoute) return;

      skipRoutePushRef.current = true;
      const denied = (!canAccessEntries && (previousRoute.tab === 'entries' || previousRoute.entryPage))
        || (!canManageUsers && previousRoute.tab === 'audit') || (previousRoute.tab === 'audit' && !OPERATIONS_LOG_ENABLED);
      setTab(denied ? 'home' : previousRoute.tab);
      setSelectedVehicleId(previousRoute.selectedVehicleId);
      setEntryDialog(canAccessEntries && (previousRoute.entryPage ?? false));
      if (denied) notifyAccessDenied();
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [canAccessEntries, canManageUsers]);

  useEffect(() => {
    const storedTheme = localStorage.getItem(themeStorageKey) as ThemeKey | null;
    setThemeKey(resolveTheme(storedTheme));
    const storedFontSize = localStorage.getItem(`${themeStorageKey}-font`) as FontSizeKey | null;
    setFontSizeKey(storedFontSize && storedFontSize in fontSizePresets ? storedFontSize : 'medium');
  }, [themeStorageKey]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themeKey);
  }, [themeKey]);

  useEffect(() => {
    try {
      localStorage.setItem(entryColumnVisibilityKey, JSON.stringify(entryColumnVisibility));
    } catch (error) {
      console.error('Failed to save entry table column preferences', error);
      setNoticeIsError(true);
      setNotice('تعذر حفظ إعدادات أعمدة سجل التعبئة على هذا الجهاز.');
    }
  }, [entryColumnVisibility, entryColumnVisibilityKey]);

  useEffect(() => {
    try {
      localStorage.setItem(detailColumnVisibilityKey, JSON.stringify(detailColumnVisibility));
    } catch (error) {
      console.error('Failed to save vehicle detail column preferences', error);
      setNoticeIsError(true);
      setNotice('تعذر حفظ إعدادات أعمدة تفاصيل السيارات على هذا الجهاز.');
    }
  }, [detailColumnVisibility, detailColumnVisibilityKey]);

  useEffect(() => {
    if (!cloudLoaded || monthlySummaryMonthSelectedRef.current || data.entries.length === 0) return;
    const latestEntryMonth = data.entries.reduce((latest, entry) => entry.date.slice(0, 7) > latest ? entry.date.slice(0, 7) : latest, '');
    if (!latestEntryMonth) return;
    setMonthlySummaryMonth(latestEntryMonth);
  }, [cloudLoaded, data.entries]);

  useEffect(() => {
    if (tab !== 'overview') return;
    setIsFollowupSummaryCollapsed(true);
    setIsLedgerSheetCollapsed(true);
    setIsMonthlySummaryCollapsed(true);
    setIsMonthlySummaryPickerOpen(false);
    setIsDeviationSummaryPickerOpen(false);
    const pendingNotification = pendingDeviationNavigationRef.current;
    if (pendingNotification) {
      setSelectedDeviationMonths([pendingNotification.month]);
      setDeviationSummaryVehicleId(pendingNotification.vehicleId);
      setIsDeviationSummaryCollapsed(false);
      pendingDeviationNavigationRef.current = null;
    } else {
      setIsDeviationSummaryCollapsed(true);
    }
  }, [tab]);

  const chooseTheme = (nextTheme: ThemeKey) => {
    setThemeKey(nextTheme);
    localStorage.setItem(themeStorageKey, nextTheme);
    setIsThemePickerOpen(false);
  };

  const chooseFontSize = (nextFontSize: FontSizeKey) => {
    setFontSizeKey(nextFontSize);
    localStorage.setItem(`${themeStorageKey}-font`, nextFontSize);
    setIsThemePickerOpen(false);
  };

  const renderThemeOptions = () => themeOptions.map((key) => {
    const preset = themePresets[key];
    return <button
      key={key}
      type="button"
      className={`fleet-theme-option${themeKey === key ? ' is-active' : ''}`}
      aria-pressed={themeKey === key}
      onClick={() => chooseTheme(key)}
    >{preset.label}</button>;
  });

  const renderFontSizePicker = () => <div className="fleet-font-picker">
    <strong>حجم الخط</strong>
    <div className="fleet-font-options">{(Object.keys(fontSizePresets) as FontSizeKey[]).map((key) => <button
      key={key}
      type="button"
      className={fontSizeKey === key ? 'is-active' : ''}
      aria-pressed={fontSizeKey === key}
      onClick={() => chooseFontSize(key)}
    >{fontSizePresets[key]}</button>)}</div>
  </div>;

  const loadOlderGpsLogs = async () => {
    if (!gpsLogCursor || isLoadingMoreGpsLogs) return;
    setIsLoadingMoreGpsLogs(true);
    setGpsLogsError('');
    try {
      const page = await loadMoreGpsLogs(gpsLogCursor);
      setGpsLogs((current) => {
        const logsById = new Map(current.map((log) => [log.id, log]));
        page.logs.forEach((log) => logsById.set(log.id, log));
        return [...logsById.values()].sort((first, second) => second.timestamp.localeCompare(first.timestamp));
      });
      setGpsLogCursor(page.cursor);
      setHasMoreGpsLogs(page.hasMore);
    } catch (error) {
      console.error('Could not load older GPS logs', error);
      setGpsLogsError(error instanceof Error ? error.message : 'تعذر تحميل سجلات GPS الأقدم');
    } finally {
      setIsLoadingMoreGpsLogs(false);
    }
  };

  const routeBoardVehicles: RouteBoardVehicle[] = [
    ...data.vehicles.map((vehicle) => {
      const savedDescription = routeEntries.find((entry) => entry.isDailyVehicle && entry.vehicleId === vehicle.id);
      return {
        id: vehicle.id,
        fleetVehicleId: vehicle.id,
        name: savedDescription?.vehicleName || vehicle.name,
        plate: savedDescription?.plate || vehicle.plate,
        isDailyOnly: false,
      };
    }),
    ...routeEntries.filter((entry) => entry.isDailyVehicle && entry.vehicleId === null).map((entry) => ({
      id: entry.id,
      fleetVehicleId: null,
      name: entry.vehicleName,
      plate: entry.plate,
      isDailyOnly: true,
    })),
  ];

  const saveRouteVehicleMetadata = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEditFleet || !routeVehicleDialog) return;
    const plate = routeVehicleDialog.plate.trim();
    const name = routeVehicleDialog.name.trim();
    if (!plate || !name) {
      setRouteVehicleDialogError('أدخل رقم السيارة والوصف.');
      return;
    }
    const duplicateVehicle = routeBoardVehicles.some((vehicle) => (
      vehicle.id !== routeVehicleDialog.vehicleId
      && vehicle.plate.trim().toLocaleLowerCase('ar-EG') === plate.toLocaleLowerCase('ar-EG')
    ));
    if (duplicateVehicle) {
      setRouteVehicleDialogError('رقم السيارة موجود بالفعل في بيان الحركة.');
      return;
    }

    const dailyOnly = routeVehicleDialog.isDailyOnly;
    const markerId = dailyOnly
      ? routeVehicleDialog.vehicleId || `route-vehicle:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      : `route-vehicle-meta:${routeVehicleDialog.vehicleId}`;
    const marker: RouteEntry = {
      id: dailyOnly ? markerId : `route-vehicle-meta:${routeVehicleDialog.vehicleId}`,
      date: '__vehicle__',
      vehicleId: dailyOnly ? null : routeVehicleDialog.vehicleId,
      isDailyVehicle: true,
      vehicleName: name,
      plate,
      departure: '',
      route: '',
      representative: '',
      driver: '',
    };
    setRouteEntries((current) => {
      const existing = current.findIndex((entry) => (
        dailyOnly ? entry.id === marker.id : entry.isDailyVehicle && entry.vehicleId === routeVehicleDialog.vehicleId
      ));
      return existing >= 0
        ? current.map((entry, index) => index === existing ? marker : entry)
        : [...current, marker];
    });
    setRouteVehicleDialog(null);
    setRouteVehicleDialogError('');
    setNoticeIsError(false);
    setNotice(dailyOnly ? 'تمت إضافة السيارة إلى بيان الحركة فقط.' : 'تم تحديث وصف السيارة في بيان الحركة فقط.');
  };

  const saveRouteVehicle = async (vehicle: RouteBoardVehicle) => {
    const parsedDate = parseDriverSettlementDate(routeDateFilterDraft);
    if (!canEditFleet || !routesCloudLoaded || !parsedDate || parsedDate !== routeDateFilter || savingRouteVehicleIds.has(vehicle.id)) return;
    setSavingRouteVehicleIds((current) => new Set(current).add(vehicle.id));
    const key = `${routeDateFilter}|${vehicle.id}`;
    const draft = routeDailyDrafts[key] || { departure: '', route: '', representative: '', driver: '' };
    const existing = latestRouteEntriesRef.current.find((entry) => !entry.isDailyVehicle
      && entry.date === routeDateFilter
      && (vehicle.fleetVehicleId
        ? entry.vehicleId === vehicle.fleetVehicleId
        : entry.dailyVehicleId === vehicle.id || (!entry.vehicleId && entry.plate.trim() === vehicle.plate.trim())));
    const savedEntry: RouteEntry = {
      id: existing?.id || `r${routeDateFilter}-${vehicle.id}`,
      date: routeDateFilter,
      vehicleId: vehicle.fleetVehicleId,
      isDailyVehicle: false,
      dailyVehicleId: vehicle.isDailyOnly ? vehicle.id : undefined,
      vehicleName: vehicle.name,
      plate: vehicle.plate,
      departure: draft.departure.trim(),
      route: draft.route.trim(),
      representative: draft.representative.trim(),
      driver: draft.driver.trim(),
    };
    const nextEntries = existing
      ? latestRouteEntriesRef.current.map((entry) => entry.id === existing.id ? savedEntry : entry)
      : [...latestRouteEntriesRef.current, savedEntry];
    latestRouteEntriesRef.current = nextEntries;
    setRouteEntries(nextEntries);
    setNoticeIsError(false);
    try {
      localStorage.setItem(ROUTE_STORAGE_KEY, JSON.stringify(nextEntries));
      if (isFirebaseConfigured) {
        if (!routesCloudAvailable) throw new Error('لا يتوفر اتصال Firestore حاليًا');
        const result = await saveRouteEntriesWithConflictCheck(nextEntries);
        if (result.status === 'conflict') {
          setRoutesSyncState('conflict');
          setNoticeIsError(true);
          setNotice(conflictNoticeText(result.remoteUpdatedAt, latestRouteSyncTimeRef.current, 'خطوط السير'));
          return;
        }
        if (result.status === 'network-error') {
          throw result.error instanceof Error ? result.error : new Error(String(result.error));
        }
        latestRouteSyncTimeRef.current = new Date().toISOString();
        cloudRoutesFingerprintRef.current = result.newFingerprint;
      }
      setNotice(`${isFirebaseConfigured ? 'تم حفظ' : 'تم حفظ محليًا'} بيان حركة سيارة ${vehicle.plate} بتاريخ ${formatDateArabic(routeDateFilter)}`);
    } catch (error) {
      console.error('Could not save daily vehicle route to Firestore', error);
      setNoticeIsError(true);
      setNotice(`تعذر حفظ بيان حركة السيارة في Firestore: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    } finally {
      setSavingRouteVehicleIds((current) => {
        const next = new Set(current);
        next.delete(vehicle.id);
        return next;
      });
    }
  };

  const exportRouteEntries = async () => {
    setIsExportingRoutes(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      if (!ExcelJS) {
        setNoticeIsError(true);
        setNotice('تعذر تحميل مكتبة Excel. تحقق من اتصال الإنترنت.');
        return;
      }
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'مراقبة سيارات شركة أبو غالي';
      workbook.subject = 'خط سير السيارات اليومي';
      const worksheet = workbook.addWorksheet(routeDateFilter, { views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 2 }] });
      worksheet.columns = [
        { width: 8 }, { width: 16 }, { width: 19 }, { width: 34 },
        { width: 36 }, { width: 24 }, { width: 24 },
      ];
      worksheet.mergeCells('A1:G1');
      worksheet.getCell('A1').value = `خط سير السيارات اليومي - ${formatDateArabic(routeDateFilter)}`;
      worksheet.getCell('A1').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF9A682C' } };
      worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 32;
      const header = ['م', 'الوصف', 'رقم السيارة', 'نقطة الإنطلاق', 'خط السير', 'المندوب', 'السائق'];
      const headerRow = worksheet.addRow(header);
      headerRow.height = 26;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5D4025' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
      routeBoardVehicles.forEach((vehicle, index) => {
        const entry = routeEntriesForDate.find((route) => vehicle.fleetVehicleId
          ? route.vehicleId === vehicle.fleetVehicleId
          : route.dailyVehicleId === vehicle.id || (!route.vehicleId && route.plate.trim() === vehicle.plate.trim()));
        const row = worksheet.addRow([index + 1, vehicle.name, vehicle.plate, entry?.departure || '', entry?.route || '', entry?.representative || '', entry?.driver || '']);
        row.eachCell((cell) => {
          cell.font = { name: 'Arial', size: 11 };
          cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
          if (index % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAF4E9' } };
        });
      });
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `خط-سير-السيارات-${routeDateFilter}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNoticeIsError(false);
      setNotice('تم تصدير كشف خط السير إلى Excel');
    } catch (error) {
      console.error('Failed to export daily route sheet', error);
      setNoticeIsError(true);
      setNotice(error instanceof Error ? error.message : 'تعذر تصدير ملف خط السير. أعد المحاولة.');
    } finally {
      setIsExportingRoutes(false);
    }
  };

  const routeEntriesForDate = routeEntries
    .filter((entry) => entry.date === routeDateFilter)
    .sort((first, second) => first.plate.localeCompare(second.plate, 'ar'));
  const savedRouteVehicleCount = routeBoardVehicles.filter((vehicle) => routeEntriesForDate.some((entry) => (
    vehicle.fleetVehicleId
      ? entry.vehicleId === vehicle.fleetVehicleId
      : entry.dailyVehicleId === vehicle.id || (!entry.vehicleId && entry.plate.trim() === vehicle.plate.trim())
  ))).length;
  const routeDateFilterInvalid = !parseDriverSettlementDate(routeDateFilterDraft);

  const saveOpeningOdometer = (vehicle: Vehicle, entriesCount: number) => {
    if (!canEditFleet) return;
    const value = Number(openingOdometerDrafts[vehicle.id] ?? vehicle.openingOdometer);
    if (!Number.isFinite(value) || value < 0) {
      setNotice('أدخل قراءة سابقة صحيحة');
      return;
    }
    setData((current) => ({ ...current, vehicles: current.vehicles.map((item) => item.id === vehicle.id ? { ...item, openingOdometer: value } : item) }));
    setOpeningOdometerDrafts((current) => ({ ...current, [vehicle.id]: String(value) }));
    recordAudit('edit', `القراءة السابقة لسيارة ${vehicle.plate}`);
    setNotice(entriesCount ? `تم حفظ القراءة السابقة لسيارة ${vehicle.name} وتطبيقها كقراءة بداية لاحقة` : `تم حفظ القراءة السابقة وتطبيقها على سيارة ${vehicle.name}`);
  };

  const saveGuest = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageUsers) return;
    setIsSavingGuest(true);
    try {
      if (editingGuest) {
        await updateGuest(editingGuest.id, guestDraft);
        setNotice('تم تحديث بيانات الزائر');
        recordAudit('edit', `بيانات الزائر ${guestDraft.employeeName.trim()}`);
      } else {
        await addGuest(guestDraft);
        setNotice('تمت إضافة الزائر');
      }
      setGuestDraft({ password: '', employeeName: '' });
      setEditingGuest(null);
      setShowGuestDialog(false);
      setNoticeIsError(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إضافة الزائر');
      setNoticeIsError(true);
    }
    finally {
      setIsSavingGuest(false);
    }
  };

  const toggleGuestActive = async (guest: FleetGuest) => {
    if (!canManageUsers) return;
    try {
      await setGuestActive(guest.id, !guest.active);
      recordAudit('edit', `حالة الزائر ${guest.employeeName}`);
      setNotice(guest.active ? 'تم إيقاف الزائر' : 'تم تفعيل الزائر');
      setNoticeIsError(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تحديث حالة الزائر');
      setNoticeIsError(true);
    }
  };

  const deleteGuest = async (guest: FleetGuest) => {
    if (!canManageUsers) return;
    if (!window.confirm(`هل تريد حذف الزائر ${guest.employeeName}؟`)) return;
    try {
      await deleteGuestFromCloud(guest.id);
      recordAudit('delete', `الزائر ${guest.employeeName}`);
      setNotice('تم حذف الزائر');
      setNoticeIsError(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حذف الزائر');
      setNoticeIsError(true);
    }
  };

  const adminAccounts = useMemo(() => readAdmins().map(({ username }) => username), []);

  const allRoutes = useMemo(() => {
    const fromEntries = data.entries.map(e => e.route).filter(Boolean) as string[];
    const fromRouteEntries = routeEntries.map(r => r.route).filter(Boolean) as string[];
    const custom = data.customRouteNames || [];
    const hidden = data.hiddenRouteNames || [];
    const rawCombined = [...new Set([...SEED_ROUTES, ...fromEntries, ...fromRouteEntries, ...custom])];
    const normalizeAr = (s: string) => s.trim().replace(/[اأإآ]/g,'ا').replace(/[ةه]/g,'ه').replace(/[يى]/g,'ي');
    const hiddenNorm = hidden.map(normalizeAr);
    return rawCombined
      .filter(s => s.trim().length > 0)
      .filter(s => !s.startsWith('GPS:'))
      .filter(s => s.trim() !== 'صيانة')
      .filter(s => !hiddenNorm.includes(normalizeAr(s)));
  }, [data.entries, data.customRouteNames, data.hiddenRouteNames, routeEntries]);

  const allDrivers = useMemo(() => {
    const fromEntries = data.entries.map(e => e.driver).filter(Boolean) as string[];
    const fromVehicles = data.vehicles.map(v => v.driver).filter(Boolean) as string[];
    const custom = data.customDriverNames || [];
    const hidden = data.hiddenDriverNames || [];
    const rawCombined = [...new Set([...SEED_DRIVERS, ...fromEntries, ...fromVehicles, ...custom])];
    const normalizeAr = (s: string) => s.trim().replace(/[اأإآ]/g,'ا').replace(/[ةه]/g,'ه').replace(/[يى]/g,'ي');
    const hiddenNorm = hidden.map(normalizeAr);
    return rawCombined
      .filter(s => s.trim().length > 0)
      .filter(s => s.trim() !== 'صيانة')
      .filter(s => !hiddenNorm.includes(normalizeAr(s)));
  }, [data.entries, data.vehicles, data.customDriverNames, data.hiddenDriverNames]);

  const normalizeAr = (s: string) => s.trim().replace(/[اأإآ]/g,'ا').replace(/[ةه]/g,'ه').replace(/[يى]/g,'ي');

  // اقتراحات موحّدة للسائق/خط السير (اسم واحد لكل مجموعة) — تُستخدم في اليدوي والذكي والنموذج الكامل
  const driverSuggestionNames = useMemo(() => dedupeSuggestionNames(allDrivers, data.entries, 'driver'), [allDrivers, data.entries]);
  const routeSuggestionNames = useMemo(() => dedupeSuggestionNames(allRoutes, data.entries, 'route'), [allRoutes, data.entries]);

  // آخر رقم مستند = رقم مستند آخر حركة عادية (غير صيانة) مدخلة، مش الصيانة ملهاش مستند
  const lastDocumentNumber = useMemo(() => {
    for (const e of data.entries) {
      if (e.documentNumber && e.documentNumber.trim()) return e.documentNumber.trim();
    }
    return null;
  }, [data.entries]);

  // الرقم المقترح للحركة الجديدة: آخر رقم + 1 لو كان رقمياً، وإلا نفس الرقم
  const suggestedDocumentNumber = useMemo(() => {
    if (!lastDocumentNumber) return '';
    const n = parseInt(lastDocumentNumber, 10);
    return !isNaN(n) ? String(n + 1) : lastDocumentNumber;
  }, [lastDocumentNumber]);

  // شهر ملاحظة الصيانة الحالي (YYYY-MM) — تخطي الملاحظات والفحص محصورين في نفس الشهر ده بس
  const maintenanceNoteMonth = dateInputValue(new Date()).slice(0, 7);

  // رقم مستند الصيانة التالي: آخر رقم مستند معروض + 1، مع تخطي ملاحظات التسلسل المتصلة في نفس الشهر بس
  const nextMaintenanceDocumentNumber = useMemo(
    () => nextDocumentNumberAfter(lastDocumentNumber, data.sequenceDocumentNotes, undefined, maintenanceNoteMonth),
    [lastDocumentNumber, data.sequenceDocumentNotes, maintenanceNoteMonth],
  );

  // ===== فحص تسلسل المستندات =====
  // الحساب من الحركات الموجودة بس (قراءة فقط) — من غير أي تعديل على البيانات أو النظام
  const defaultSequenceMonth = useMemo(() => {
    let latest = '';
    for (const entry of data.entries) {
      const date = typeof entry.date === 'string' ? entry.date : '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date > latest) latest = date;
    }
    return latest ? latest.slice(0, 7) : dateInputValue(new Date()).slice(0, 7);
  }, [data.entries]);
  const activeSequenceMonth = /^\d{4}-\d{2}$/.test(sequenceMonth) ? sequenceMonth : defaultSequenceMonth;
  // فحص التسلسل لشهر معيّن — دالة مشتركة بين صفحة فحص التسلسل (activeSequenceMonth) وبادج الشريط العلوي (شهر تاريخ التسجيل)
  const buildSequenceCheck = useCallback((month: string) => {
    // فرق أكبر من كده بين رقم ورقم = مستند بعيد عن تسلسل الشهر (ما يوسعش النطاق)
    const outlierGap = 30;
    const byNumber = new Map<number, { raw: string; date: string; dates: string[]; entries: FuelEntry[] }>();
    for (const entry of data.entries) {
      const raw = (entry.documentNumber || '').trim();
      const digits = raw.replace(/[^\d]/g, '');
      if (!digits) continue;
      const date = typeof entry.date === 'string' ? entry.date : '';
      if (!date.startsWith(month)) continue;
      const number = parseInt(digits, 10);
      if (!Number.isFinite(number)) continue;
      const existing = byNumber.get(number);
      if (existing) {
        existing.entries.push(entry);
        if (!existing.dates.includes(date)) existing.dates.push(date);
      } else {
        byNumber.set(number, { raw, date, dates: [date], entries: [entry] });
      }
    }
    const notes = data.sequenceDocumentNotes || {};
    // أرقام ملاحظات تسلسل نفس الشهر — بتوسّع نطاق التسلسل وتظهر في فلتر الملاحظات حتى لو بعد آخر رقم مدخل
    const notedNumbers = new Set<number>();
    for (const key of Object.keys(notes)) {
      const separator = key.lastIndexOf('_');
      if (separator < 0) continue;
      if (key.slice(0, separator) !== month) continue;
      const noteDigits = key.slice(separator + 1);
      if (/^\d+$/.test(noteDigits)) notedNumbers.add(parseInt(noteDigits, 10));
    }
    const numbers = [...byNumber.keys()].sort((a, b) => a - b);
    if (numbers.length === 0 && notedNumbers.size === 0) {
      return { empty: true, rows: [] as SequenceRow[], outliers: [], rangeFrom: 0, rangeTo: 0, enteredCount: 0, missingCount: 0, duplicateCount: 0, notedCount: 0, totalCount: 0 };
    }
    // تقسيم الأرقام لمجموعات متصلة، وأكبر مجموعة (بعدد الحركات) هي تسلسل الشهر
    const groups: number[][] = [];
    let currentGroup: number[] = [];
    for (const number of numbers) {
      if (currentGroup.length > 0 && number - currentGroup[currentGroup.length - 1] > outlierGap) {
        groups.push(currentGroup);
        currentGroup = [];
      }
      currentGroup.push(number);
    }
    if (currentGroup.length > 0) groups.push(currentGroup);
    let mainGroup = groups.length > 0 ? groups[0] : [];
    let mainWeight = -1;
    for (const group of groups) {
      const weight = group.reduce((sum, number) => sum + (byNumber.get(number)?.entries.length || 0), 0);
      if (weight > mainWeight) { mainWeight = weight; mainGroup = group; }
    }
    const mainSet = new Set(mainGroup);
    // النطاق: أول/آخر رقم مدخل، ويمتد ليشمل أقل/أعلى رقم عليه ملاحظة في نفس الشهر
    let rangeFrom = mainGroup.length > 0 ? mainGroup[0] : Infinity;
    let rangeTo = mainGroup.length > 0 ? mainGroup[mainGroup.length - 1] : -Infinity;
    for (const notedNumber of notedNumbers) {
      if (notedNumber < rangeFrom) rangeFrom = notedNumber;
      if (notedNumber > rangeTo) rangeTo = notedNumber;
    }
    const rows: SequenceRow[] = [];
    for (let number = rangeTo; number >= rangeFrom; number -= 1) {
      const info = mainSet.has(number) ? byNumber.get(number) : undefined;
      if (!info) {
        // الرقم الناقص: لو مفسّر بملاحظة (صيانة/ملغي) يبقى صف رمادي مش ناقص
        const note = notes[sequenceNoteKey(month, number)];
        if (note) {
          rows.push({ number, raw: String(number), status: 'noted', dates: [], count: 0, entry: null, entries: [], noteKind: note.kind, noteText: note.note, noteLines: note.lines || [] });
        } else {
          rows.push({ number, raw: String(number), status: 'missing', dates: [], count: 0, entry: null, entries: [], noteKind: null, noteText: '', noteLines: [] });
        }
      } else {
        rows.push({
          number,
          raw: info.raw,
          status: info.entries.length > 1 ? 'duplicate' : 'entered',
          dates: info.dates,
          count: info.entries.length,
          entry: info.entries[0],
          entries: info.entries,
          noteKind: null,
          noteText: '',
          noteLines: [],
        });
      }
    }
    const outliers = numbers.filter((number) => !mainSet.has(number)).map((number) => {
      const info = byNumber.get(number);
      return { number, raw: info?.raw || String(number), date: info?.date || '', count: info?.entries.length || 0 };
    });
    const enteredCount = mainGroup.length;
    const totalCount = rangeTo - rangeFrom + 1;
    const missingCount = rows.filter((row) => row.status === 'missing').length;
    const notedCount = rows.filter((row) => row.status === 'noted').length;
    return {
      empty: false,
      rows,
      outliers,
      rangeFrom,
      rangeTo,
      enteredCount,
      totalCount,
      missingCount,
      notedCount,
      duplicateCount: rows.filter((row) => row.status === 'duplicate').length,
    };
  }, [data.entries, data.sequenceDocumentNotes]);
  const sequenceCheck = useMemo(() => buildSequenceCheck(activeSequenceMonth), [buildSequenceCheck, activeSequenceMonth]);
  const sequenceVisibleRows = useMemo(() => {
    if (sequenceCheck.empty) return [];
    if (sequenceFilter === 'missing') return sequenceCheck.rows.filter((row) => row.status === 'missing');
    if (sequenceFilter === 'noted') return sequenceCheck.rows.filter((row) => row.status === 'noted');
    if (sequenceFilter === 'duplicate') return sequenceCheck.rows.filter((row) => row.status === 'duplicate');
    return sequenceCheck.rows;
  }, [sequenceCheck, sequenceFilter]);
  // الصفوف الناقصة الظاهرة (للتحديد الجماعي) + هل كلها محددة
  const sequenceVisibleMissingRows = useMemo(
    () => (sequenceCheck.empty ? [] : sequenceCheck.rows.filter((row) => row.status === 'missing')),
    [sequenceCheck],
  );
  const sequenceAllVisibleSelected = sequenceVisibleMissingRows.length > 0
    && sequenceVisibleMissingRows.every((row) => sequenceSelected.has(row.number));

  // ===== بادج "ناقص من غير ملاحظة" في شريط الإدخال =====
  // نفس مصدر فحص التسلسل ونفس تخزين الملاحظات، لكن شهره مستقل عن شهر صفحة فحص التسلسل:
  // شهر البادج = شهر تاريخ التسجيل المكتوب (يدوي/ذكي/النموذج الكامل)، ولو التاريخ فاضي أو مش مكتمل
  // يرجع لشهر آخر رقم مستند الظاهر في الشريط العلوي (عشان تشوف الناقص قبل ما تكتب التاريخ)
  const sequenceBadgeDateDraft = entryMode === 'full'
    ? entryForm.date
    : expenseInputMode === 'smart'
      ? (sbDateDraft !== null ? sbDateDraft : entryForm.date)
      : (quickDateDraft || entryForm.date);
  const sequenceBadgeDraftMonth = useMemo(() => {
    const iso = parseEntryDateInput(sequenceBadgeDateDraft);
    return iso ? iso.slice(0, 7) : null;
  }, [sequenceBadgeDateDraft]);
  // شهر آخر رقم مستند معروض في الشريط (شهر حركة الرقم نفسه)
  const lastDocumentMonth = useMemo(() => {
    for (const entry of data.entries) {
      if (entry.documentNumber && entry.documentNumber.trim()) {
        const date = typeof entry.date === 'string' ? entry.date : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date.slice(0, 7);
      }
    }
    return null;
  }, [data.entries]);
  const sequenceBadgeMonth = sequenceBadgeDraftMonth || lastDocumentMonth || defaultSequenceMonth;
  const sequenceBadgeCheck = useMemo(() => buildSequenceCheck(sequenceBadgeMonth), [buildSequenceCheck, sequenceBadgeMonth]);
  const sequenceLastNumberNumeric = useMemo(() => {
    const parsed = parseInt((lastDocumentNumber || '').trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }, [lastDocumentNumber]);
  const sequenceBadgeRows = useMemo(() => {
    if (sequenceBadgeCheck.empty) return [] as SequenceRow[];
    return sequenceBadgeCheck.rows
      .filter((row) => row.status === 'missing' && (sequenceLastNumberNumeric === null || row.number <= sequenceLastNumberNumeric))
      .slice()
      .sort((a, b) => a.number - b.number);
  }, [sequenceBadgeCheck, sequenceLastNumberNumeric]);

  const addSuggestion = useCallback((kind: 'driver'|'route', name: string) => {
    const trimmed = name.trim();
    if (!trimmed || !canEditFleet) return;
    setData(prev => {
      const field = kind === 'driver' ? 'customDriverNames' : 'customRouteNames';
      const hidField = kind === 'driver' ? 'hiddenDriverNames' : 'hiddenRouteNames';
      const existing = prev[field] || [];
      const hidden = prev[hidField] || [];
      const normNew = normalizeAr(trimmed);
      if (existing.some(s => normalizeAr(s) === normNew)) return prev;
      const newHidden = hidden.filter(s => normalizeAr(s) !== normNew);
      return { ...prev, [field]: [...existing, trimmed], [hidField]: newHidden };
    });
  }, [canEditFleet]);

  const hideSuggestion = useCallback((kind: 'driver'|'route', name: string) => {
    if (!canEditFleet) return;
    const hidField = kind === 'driver' ? 'hiddenDriverNames' : 'hiddenRouteNames';
    setData(prev => {
      const hidden = prev[hidField] || [];
      const normNew = normalizeAr(name.trim());
      if (hidden.some(s => normalizeAr(s) === normNew)) return prev;
      return { ...prev, [hidField]: [...hidden, name.trim()] };
    });
  }, [canEditFleet]);

  const restoreSuggestion = useCallback((kind: 'driver'|'route', name: string) => {
    if (!canEditFleet) return;
    const hidField = kind === 'driver' ? 'hiddenDriverNames' : 'hiddenRouteNames';
    setData(prev => {
      const hidden = prev[hidField] || [];
      const normNew = normalizeAr(name.trim());
      return { ...prev, [hidField]: hidden.filter(s => normalizeAr(s) !== normNew) };
    });
  }, [canEditFleet]);

  // عدّ مرات استخدام الاسم في الحركات (مطبع: همزات/ة-ه/ي-ى/مسافات)
  const nameUsageCount = useCallback((kind: 'driver'|'route', name: string) => {
    const key = normalizeAr(name);
    if (!key) return 0;
    return data.entries.reduce((count, entry) => {
      const value = kind === 'driver' ? entry.driver : entry.route;
      return value && normalizeAr(value) === key ? count + 1 : count;
    }, 0);
  }, [data.entries]);

  // حذف/دمج في القائمة فقط: يُخفي الأسماء من قائمة السائقين/خطوط السير بدون أي مساس بالحركات
  const hideNames = useCallback((kind: 'driver'|'route', names: string[]) => {
    if (!canEditFleet || !names.length) return;
    const hidField = kind === 'driver' ? 'hiddenDriverNames' : 'hiddenRouteNames';
    const cusField = kind === 'driver' ? 'customDriverNames' : 'customRouteNames';
    const targets = names.map(n => ({ raw: n.trim(), key: normalizeAr(n) })).filter(t => t.key);
    setData(prev => {
      const hidden = (prev[hidField] || []).slice();
      targets.forEach(t => { if (!hidden.some(s => normalizeAr(s) === t.key)) hidden.push(t.raw); });
      const custom = (prev[cusField] || []).filter(s => !targets.some(t => t.key === normalizeAr(s)));
      return { ...prev, [hidField]: hidden, [cusField]: custom };
    });
  }, [canEditFleet]);

  // استرجاع أسماء أُخفيت سابقًا إلى القائمة
  const unhideNames = useCallback((kind: 'driver'|'route', names: string[]) => {
    if (!canEditFleet || !names.length) return;
    const hidField = kind === 'driver' ? 'hiddenDriverNames' : 'hiddenRouteNames';
    const keys = names.map(n => normalizeAr(n));
    setData(prev => ({ ...prev, [hidField]: (prev[hidField] || []).filter(s => !keys.includes(normalizeAr(s))) }));
  }, [canEditFleet]);

  // فتح معاينة حذف اسم (مع تحذير عدد الحركات لو مستخدم)
  const openDeleteSuggestion = useCallback((kind: 'driver'|'route', name: string) => {
    setSuggestDeletePreview({ kind, names: [{ name, usage: nameUsageCount(kind, name) }], unused: false });
  }, [nameUsageCount]);

  // فتح معاينة حذف كل الأسماء غير المستخدمة
  const openDeleteUnused = useCallback((kind: 'driver'|'route', names: string[]) => {
    if (!names.length) return;
    setSuggestDeletePreview({ kind, names: names.map(name => ({ name, usage: 0 })), unused: true });
  }, []);

  // تنفيذ الحذف (من القائمة فقط)
  const confirmDeleteSuggest = useCallback(() => {
    if (!suggestDeletePreview || !canEditFleet) return;
    const { kind, names } = suggestDeletePreview;
    hideNames(kind, names.map(n => n.name));
    setSuggestDeletePreview(null);
    setNotice(`تم حذف ${names.length} ${names.length > 1 ? 'أسماء' : 'اسم'} من القائمة`);
    setNoticeIsError(false);
  }, [suggestDeletePreview, canEditFleet, hideNames]);

  // تنفيذ دمج المكرر: يبقى اسم واحد من كل مجموعة وتُشال الباقي من القائمة فقط
  const confirmMergeSuggest = useCallback(() => {
    if (!suggestMergePreview || !canEditFleet) return;
    const { kind, groups, keep } = suggestMergePreview;
    const toKeep: string[] = [];
    const toHide: string[] = [];
    groups.forEach(g => {
      const chosen = keep[g.key] || g.variants[0];
      toKeep.push(chosen);
      g.variants.filter(v => v !== chosen).forEach(v => toHide.push(v));
    });
    unhideNames(kind, toKeep);
    hideNames(kind, toHide);
    setSuggestMergePreview(null);
    setNotice(`تم دمج ${toHide.length} ${toHide.length > 1 ? 'نسخ مكررة' : 'نسخة مكررة'} في القائمة`);
    setNoticeIsError(false);
  }, [suggestMergePreview, canEditFleet, hideNames, unhideNames]);

  const openAddManagerDialog = () => {
    if (!canManageUsers) return;
    setEditingManager(null);
    setManagerDraft({ username: '', password: '', employeeName: '' });
    setShowManagerDialog(true);
  };

  const openEditManagerDialog = (manager: FleetManager) => {
    if (!canManageUsers) return;
    setEditingManager(manager);
    setManagerDraft({ username: manager.username, password: '', employeeName: manager.employeeName });
    setShowManagerDialog(true);
  };

  const saveManager = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManageUsers) return;
    setIsSavingManager(true);
    setNoticeIsError(false);
    try {
      if (editingManager) {
        await updateManager(editingManager.id, { employeeName: managerDraft.employeeName });
        setNotice('تم تحديث اسم المدير');
      } else {
        await addManager({ username: managerDraft.username, password: managerDraft.password, employeeName: managerDraft.employeeName });
        setNotice('تمت إضافة المدير وإنشاء حسابه السحابي بنجاح');
      }
      setShowManagerDialog(false);
    } catch (saveManagerError) {
      setNoticeIsError(true);
      setNotice(saveManagerError instanceof Error ? saveManagerError.message : 'تعذر حفظ بيانات المدير.');
    } finally {
      setIsSavingManager(false);
    }
  };

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setChangePwError('');
    if (!changePwDraft.newPw || changePwDraft.newPw.length < 6) {
      setChangePwError('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.');
      return;
    }
    if (changePwDraft.newPw !== changePwDraft.confirm) {
      setChangePwError('كلمة المرور الجديدة وتأكيدها غير متطابقين.');
      return;
    }
    if (currentUser.role !== 'manager' || !currentUser.username) return;
    setIsSavingChangePw(true);
    try {
      const result = await changeManagerPassword(currentUser.username, changePwDraft.current, changePwDraft.newPw);
      if (result.status === 'wrong-current') {
        setChangePwError('كلمة المرور الحالية غير صحيحة.');
      } else if (result.status === 'error') {
        setChangePwError(result.message);
      } else {
        setChangePwSuccess(true);
        setChangePwDraft({ current: '', newPw: '', confirm: '' });
      }
    } finally {
      setIsSavingChangePw(false);
    }
  };

  const toggleManagerActive = async (manager: FleetManager) => {
    try {
      await setManagerActive(manager.id, !manager.active);
      setNotice(manager.active ? 'تم إيقاف المدير؛ لن يستطيع الدخول أو الكتابة بعد تحديث الصفحة أو إعادة الدخول.' : 'تم إعادة تفعيل المدير.');
    } catch (toggleManagerError) {
      setNoticeIsError(true);
      setNotice(toggleManagerError instanceof Error ? toggleManagerError.message : 'تعذر تحديث حالة المدير.');
    }
  };

  const handleDeleteManager = async (manager: FleetManager) => {
    if (!canManageUsers) return;
    if (!window.confirm(`حذف المدير "${manager.employeeName}" (${manager.username}) من القائمة والصلاحيات؟ لن تُحذف حركاته. حساب Firebase يبقى موجودًا ولكن بلا صلاحية كتابة.`)) return;
    setDeletingManagerId(manager.id);
    try {
      await deleteManagerFromCloud(manager.id);
      setNotice(`تم حذف المدير ${manager.employeeName} من القائمة والصلاحيات. ملاحظة: لإعادة إنشاء نفس اسم المستخدم لاحقًا، يجب حذف حسابه من Firebase Console أولًا.`);
    } catch (deleteErr) {
      setNoticeIsError(true);
      setNotice(deleteErr instanceof Error ? deleteErr.message : 'تعذر حذف المدير.');
    } finally {
      setDeletingManagerId(null);
    }
  };

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    // لا نرسل لـ Firestore إلا بعد توفر توكن Firebase صالح واكتمال تحميل البيانات (ready)
    if (!canEditFleet || !firebaseAuthTokenReady || cloudSyncState !== 'ready') return;
    const nextFingerprint = fleetDataFingerprint(data);
    const previousFingerprint = lastSyncedFleetFingerprintRef.current;
    if (previousFingerprint === nextFingerprint) return;
    void saveFleetDataWithConflictCheck(data).then((result) => {
      if (result.status === 'saved') {
        lastSyncedFleetFingerprintRef.current = nextFingerprint;
        latestFleetSyncTimeRef.current = new Date().toISOString();
        cloudFleetFingerprintRef.current = result.newFingerprint;
      } else if (result.status === 'conflict') {
        // سحب هادئ: لو نسخة هذا الجهاز مطابقة لآخر نسخة تمت مزامنتها
        // (يعني مفيش تعديل محلي بعد آخر مزامنة) → نسحب نسخة السحابة الأحدث
        // بهدوء ونكمل الحفظ، بدون إيقاف الحفظ السحابي.
        // التعارض الإيقافي فقط لو فيه تعديلات محلية فعلية مختلفة عن السحابة.
        const hasLocalDivergence = lastSyncedFleetFingerprintRef.current !== null
          && fleetDataFingerprint(latestFleetDataRef.current) !== lastSyncedFleetFingerprintRef.current;
        if (!hasLocalDivergence) {
          void (async () => {
            try {
              const cloudData = await readCloudFleetDataStrict<FleetData>();
              if (!cloudData) throw new Error('لم يتم العثور على نسخة حديثة من البيانات في السحابة.');
              const resolvedData = normalizeFleetData(cloudData);
              lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(resolvedData);
              cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData);
              latestFleetSyncTimeRef.current = new Date().toISOString();
              setCloudSyncState('ready');
              setData(resolvedData);
            } catch (pullError) {
              console.error('Could not silently pull newer cloud data', pullError);
              setCloudSyncState('conflict');
              setConflictRemoteFleetTime(result.remoteUpdatedAt ?? null);
              setNoticeIsError(true);
              setNotice(conflictNoticeText(result.remoteUpdatedAt, latestFleetSyncTimeRef.current, 'البيانات'));
            }
          })();
          return;
        }
        // تعارض حقيقي: تعديلات محلية مختلفة عن السحابة — وقف الحفظ السحابي حمايةً للبيانات
        setConflictRemoteFleetTime(result.remoteUpdatedAt ?? null);
        setCloudSyncState('conflict');
        setNoticeIsError(true);
        setNotice(conflictNoticeText(result.remoteUpdatedAt, latestFleetSyncTimeRef.current, 'البيانات'));
      } else {
        console.error('Could not save fleet data to the cloud', result.error);
        setNoticeIsError(true);
        setNotice('تم حفظ البيانات محليًا، لكن تعذرت مزامنتها.');
      }
    });
  }, [canEditFleet, firebaseAuthTokenReady, cloudSyncState, data]);

  useEffect(() => {
    try {
      localStorage.setItem(ROUTE_STORAGE_KEY, JSON.stringify(routeEntries));
    } catch (error) {
      console.error('Failed to save daily route records locally', error);
      setNoticeIsError(true);
      setNotice('تعذر حفظ سجلات خط السير على هذا الجهاز');
    }
    if (isFirebaseConfigured && firebaseAuthTokenReady && routesSyncState === 'ready' && canEditFleet) {
      void saveRouteEntriesWithConflictCheck(routeEntries).then((result) => {
        if (result.status === 'saved') {
          latestRouteSyncTimeRef.current = new Date().toISOString();
          cloudRoutesFingerprintRef.current = result.newFingerprint;
        } else if (result.status === 'conflict') {
          // سحب هادئ: مفيش تعديل محلي على خطوط السير بعد آخر مزامنة → نأخذ نسخة السحابة ونكمل
          const localFingerprint = cloudDocFingerprint({ records: latestRouteEntriesRef.current });
          const lastSyncedRoutesFingerprint = cloudRoutesFingerprintRef.current;
          if (lastSyncedRoutesFingerprint === null || localFingerprint === lastSyncedRoutesFingerprint) {
            void readCloudRouteEntries<RouteEntry>().then((cloudRoutes) => {
              if (cloudRoutes) {
                setRouteEntries(cloudRoutes.filter(isRouteEntry));
                cloudRoutesFingerprintRef.current = cloudDocFingerprint({ records: cloudRoutes });
                latestRouteSyncTimeRef.current = new Date().toISOString();
                setRoutesSyncState('ready');
              } else {
                setRoutesSyncState('conflict');
                setConflictRemoteRoutesTime(result.remoteUpdatedAt ?? null);
                setNoticeIsError(true);
                setNotice(conflictNoticeText(result.remoteUpdatedAt, latestRouteSyncTimeRef.current, 'خطوط السير'));
              }
            }).catch((pullError) => {
              console.error('Could not silently pull newer route records', pullError);
              setRoutesSyncState('conflict');
              setConflictRemoteRoutesTime(result.remoteUpdatedAt ?? null);
              setNoticeIsError(true);
              setNotice(conflictNoticeText(result.remoteUpdatedAt, latestRouteSyncTimeRef.current, 'خطوط السير'));
            });
            return;
          }
          setConflictRemoteRoutesTime(result.remoteUpdatedAt ?? null);
          setRoutesSyncState('conflict');
          setNoticeIsError(true);
          setNotice(conflictNoticeText(result.remoteUpdatedAt, latestRouteSyncTimeRef.current, 'خطوط السير'));
        } else {
          setRoutesCloudAvailable(false);
          setNoticeIsError(true);
          setNotice('تعذر حفظ خطوط السير في السحابة. ستظل محفوظة على هذا الجهاز.');
        }
      });
    }
  }, [canEditFleet, firebaseAuthTokenReady, routeEntries, routesSyncState]);

  useEffect(() => {
    if (!isFirebaseConfigured) return undefined;
    let cancelled = false;
    readCloudFleetData<FleetData>().then((cloudData) => {
      if (cancelled) return;
      // بصمة النسخة الواصلة من السحابة = مرجع فحص التعارض عند أول كتابة لاحقة
      cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData ?? null);
      latestFleetSyncTimeRef.current = new Date().toISOString();
      // نتبنى نسخة السحابة فقط لو مفيش تعديلات محلية حدثت قبل اكتمال التحميل
      const hasLocalEditsSinceStart = fleetDataFingerprint(latestFleetDataRef.current) !== initialLocalFleetFingerprintRef.current;
      if (cloudData && !hasLocalEditsSinceStart) {
        const resolvedData = normalizeFleetData(cloudData);
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(resolvedData);
        setData(resolvedData);
      }
      // لو فيه تعديلات محلية سبقت الجاهزية: تبقى النسخة المحلية هي الأحدث وتُرفع تلقائيًا أول ما يتوفر التوكن
      setCloudLoaded(true);
      setCloudSyncState('ready');
    }).catch((error) => {
      if (cancelled) return;
      console.error('Could not load fleet data from Firestore', error);
      setCloudLoaded(true); // يتيح للتطبيق الاستمرار محلياً
      setCloudSyncState('load-failed');
      setNoticeIsError(true);
      setNotice('تعذر تحميل البيانات من السحابة. التطبيق يعمل محلياً والحفظ السحابي متوقف. أعد تحميل الصفحة للمحاولة مجدداً.');
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!canManageUsers) {
      setAuditEntries([]);
      setAuditLogError('');
      return undefined;
    }
    return subscribeToFleetAuditLog(
      setAuditEntries,
      (error) => {
        setAuditLogError(error.message);
        setNoticeIsError(true);
        setNotice(`تعذر تحميل سجل العمليات: ${error.message}`);
      },
    );
  }, [canManageUsers]);

  useEffect(() => {
    if (tab !== 'audit' || (canManageUsers && OPERATIONS_LOG_ENABLED)) return;
    setTab('home');
    notifyAccessDenied();
  }, [canManageUsers, tab]);

  useEffect(() => {
    if (data.vehicles.some((vehicle) => vehicle.id === ledgerSummaryVehicleId)) return;
    setLedgerSummaryVehicleId(data.vehicles[0]?.id ?? '');
  }, [data.vehicles, ledgerSummaryVehicleId]);

  useEffect(() => {
    dismissedDeviationNotificationsRef.current = new Set<string>();
    knownNotificationIdsRef.current = new Set<string>();
    hasLoadedNotificationSnapshotRef.current = false;
    setDeviationNotifications([]);
    try {
      const storedIds = JSON.parse(localStorage.getItem(dismissedDeviationNotificationsKey) || '[]') as unknown;
      if (Array.isArray(storedIds)) {
        dismissedDeviationNotificationsRef.current = new Set(storedIds.filter((id): id is string => typeof id === 'string'));
      }
    } catch (error) {
      console.error('Failed to read dismissed deviation notifications', error);
      setNoticeIsError(true);
      setNotice('تعذر تحميل حالة إشعارات الانحرافات المحفوظة على هذا الجهاز.');
    }
    if (!isFirebaseConfigured) return undefined;
    return subscribeToDeviationNotifications((notifications) => {
      const validNotifications = notifications.filter((notification) => (
        notification
        && typeof notification.id === 'string'
        && (isFleetUpdateNotification(notification)
          ? notification.source === 'fuel-entry' && typeof notification.title === 'string' && typeof notification.summary === 'string'
          : typeof notification.vehicleId === 'string' && typeof notification.month === 'string' && typeof notification.deviation === 'number')
      ));
      const isInitialSnapshot = !hasLoadedNotificationSnapshotRef.current;
      hasLoadedNotificationSnapshotRef.current = true;
      const freshNotifications = validNotifications.filter(({ id }) => !knownNotificationIdsRef.current.has(id));
      validNotifications.forEach(({ id }) => knownNotificationIdsRef.current.add(id));
      if (validNotifications.length) {
        setDeviationNotifications((current) => {
          const existingIds = new Set(current.map(({ id }) => id));
          return [...current, ...validNotifications.filter(({ id }) => !existingIds.has(id))];
        });
      }
      if (isInitialSnapshot || !freshNotifications.length || !notificationSoundEnabledRef.current) return;
      const newDeviations = freshNotifications.filter((notification): notification is DeviationNotification => !isFleetUpdateNotification(notification));
      const highestDeviation = Math.max(0, ...newDeviations.map(({ deviation }) => deviation));
      if (highestDeviation <= 100) return;
      const severity = highestDeviation > 250 ? 'danger' : 'warning';
      const audioContext = notificationAudioContextRef.current;
      if (audioContext?.state === 'running') {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = severity === 'danger' ? 880 : 660;
        gain.gain.setValueAtTime(severity === 'danger' ? 0.16 : 0.08, audioContext.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + (severity === 'danger' ? 0.45 : 0.2));
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start();
        oscillator.stop(audioContext.currentTime + (severity === 'danger' ? 0.45 : 0.2));
      }
      if (severity === 'danger' && typeof navigator.vibrate === 'function') navigator.vibrate([250, 120, 250]);
    }, (error) => {
      setNoticeIsError(true);
      setNotice(`تعذر الاتصال بإشعارات الانحرافات للمستخدمين: ${error.message}`);
    });
  }, [dismissedDeviationNotificationsKey]);

  useEffect(() => {
    if (!isFirebaseConfigured) return undefined;
    let cancelled = false;
    readCloudRouteEntries<RouteEntry>().then((cloudRoutes) => {
      if (cancelled) return;
      const hasLocalEditsSinceStart = cloudDocFingerprint({ records: latestRouteEntriesRef.current }) !== initialLocalRoutesFingerprintRef.current;
      if (cloudRoutes && !hasLocalEditsSinceStart) setRouteEntries(cloudRoutes.filter(isRouteEntry));
      cloudRoutesFingerprintRef.current = cloudDocFingerprint(cloudRoutes ? { records: cloudRoutes } : null);
      latestRouteSyncTimeRef.current = new Date().toISOString();
      setRoutesCloudAvailable(true);
      setRoutesCloudLoaded(true);
      setRoutesSyncState('ready');
    }).catch((error) => {
      if (cancelled) return;
      console.error('Could not read daily route records from Firestore', error);
      setRoutesCloudAvailable(false);
      setRoutesCloudLoaded(true);
      setRoutesSyncState('load-failed');
      setNoticeIsError(true);
      setNotice('تعذر الاتصال بسجل خط السير السحابي. ستظهر السجلات المحفوظة على هذا الجهاز فقط.');
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (tab !== 'routes') return undefined;
    if (!isFirebaseConfigured || !firebaseAuth) {
      setGpsLogsError('خدمة Firebase غير مهيأة لتحميل سجلات GPS');
      setIsLoadingGpsLogs(false);
      return undefined;
    }

    let unsubscribeLogs: (() => void) | undefined;
    setGpsLogs([]);
    setGpsLogCursor(null);
    setHasMoreGpsLogs(false);
    setGpsLogsError('');
    setIsLoadingGpsLogs(true);
    const unsubscribeAuth = onAuthStateChanged(firebaseAuth, (user) => {
      unsubscribeLogs?.();
      if (!user) {
        setIsLoadingGpsLogs(false);
        setGpsLogsError('سجّل الدخول إلى Firebase لعرض سجلات GPS');
        return;
      }
      unsubscribeLogs = subscribeToGpsLogs(
        (page) => {
          const firstPageIds = new Set(page.logs.map((log) => log.id));
          setGpsLogs((current) => {
            const olderPages = current.filter((log) => !firstPageIds.has(log.id));
            const logsById = new Map([...page.logs, ...olderPages].map((log) => [log.id, log]));
            return [...logsById.values()].sort((first, second) => second.timestamp.localeCompare(first.timestamp));
          });
          setGpsLogCursor(page.cursor);
          setHasMoreGpsLogs(page.hasMore);
          setIsLoadingGpsLogs(false);
          setGpsLogsError('');
        },
        (error) => {
          console.error('Could not subscribe to GPS logs', error);
          setIsLoadingGpsLogs(false);
          setGpsLogsError(error.message || 'تعذر تحميل سجلات GPS');
        },
      );
    });
    return () => {
      unsubscribeAuth();
      unsubscribeLogs?.();
    };
  }, [tab]);

  useEffect(() => {
    setAllowanceRateDraft(String(fuelAllowanceRate(data)));
  }, [data.allowancePricePerLiter]);

  useEffect(() => {
    setIsRateSummaryExpanded(true);
  }, [selectedVehicleId]);

  useEffect(() => {
    const updateInstallAvailability = () => setIsInstallAvailable(Boolean(getDeferredPrompt()));
    const markInstalled = () => {
      setIsAppInstalled(true);
      setIsInstallAvailable(false);
    };
    const displayMode = window.matchMedia('(display-mode: standalone)');
    const syncDisplayMode = () => {
      if (displayMode.matches) markInstalled();
    };
    window.addEventListener('pwa-install-available', updateInstallAvailability);
    window.addEventListener('pwa-installed', markInstalled);
    displayMode.addEventListener('change', syncDisplayMode);
    return () => {
      window.removeEventListener('pwa-install-available', updateInstallAvailability);
      window.removeEventListener('pwa-installed', markInstalled);
      displayMode.removeEventListener('change', syncDisplayMode);
    };
  }, []);

  const summaries = useMemo(() => data.vehicles.map((vehicle) => {
    const entries = data.entries.filter((entry) => entry.vehicleId === vehicle.id);
    const distance = entries.reduce((total, entry) => total + Math.max(0, entry.currentOdometer - entry.startOdometer), 0);
    const liters = entries.reduce((total, entry) => total + litersForEntry(entry, vehicle), 0);
    const expected = litersForDistance(vehicle, distance);
    const cost = entries.reduce((total, entry) => total + entryTotalCost(entry), 0);
    const deviation = entries.reduce((total, entry) => total + entryDeviation(entry, fuelAllowanceRate(data), litersForEntry(entry, vehicle)), 0);
    const actualLiters = entries.reduce((total, entry) => {
      const rate = entryAllowancePrice(entry, fuelAllowanceRate(data));
      return total + (rate > 0 ? entryFuelCost(entry) / rate : 0);
    }, 0);
    const kmPerLiter = actualLiters > 0 ? distance / actualLiters : 0;
    const lastOdometer = entries.reduce((latest, entry) => Math.max(latest, entry.currentOdometer), vehicle.openingOdometer);
    return { vehicle, entries, distance, liters, expected, deviation, cost, kmPerLiter, lastOdometer };
  }), [data]);

  const filteredSummaries = useMemo(() => {
    const q = vehicleCardSearch.replace(/\s/g, '');
    if (!q) return summaries;
    const norm = (s: string) => s.replace(/\s/g, '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    const nq = norm(q);
    return summaries.filter(({ vehicle }) =>
      norm(vehicle.plate).includes(nq) ||
      norm(vehicle.name).includes(nq) ||
      norm(vehicleTypeLabel(vehicle)).includes(nq)
    );
  }, [summaries, vehicleCardSearch]);

  // حساب القراءة السابقة المقترحة بالتاريخ:
  // آخر currentOdometer لحركة لنفس السيارة بتاريخ <= targetDate (باستثناء excludeId)
  // نفس اليوم: يرتب بـ createdAt ثم currentOdometer
  const getPriorOdometer = (vehicleId: string, targetDate: string | null, excludeId?: string): number => {
    const vehicle = data.vehicles.find(v => v.id === vehicleId);
    const prior = data.entries.filter(
      e => e.vehicleId === vehicleId
        && e.id !== excludeId
        && (targetDate === null || e.date <= targetDate),
    );
    if (prior.length === 0) return vehicle?.openingOdometer ?? 0;
    const best = prior.reduce((b, e) => {
      if (e.date !== b.date) return e.date > b.date ? e : b;
      if (e.createdAt && b.createdAt) return e.createdAt > b.createdAt ? e : b;
      if (e.createdAt && !b.createdAt) return e;
      if (!e.createdAt && b.createdAt) return b;
      return e.currentOdometer > b.currentOdometer ? e : b;
    }, prior[0]);
    return best.currentOdometer;
  };

  const calculateFuelLiters = (vehicleId: string, startOdometer: number, currentOdometer: number) => {
    const vehicle = data.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) return 0;
    return litersForDistance(vehicle, currentOdometer - startOdometer);
  };
  const calculateAllowanceValue = (vehicleId: string, liters: number, rate = fuelAllowanceRate(data)) => {
    return allowanceCost(liters, rate);
  };
  const allowanceValueForEntry = (entry: FuelEntry) => entryAllowanceValue(entry, fuelAllowanceRate(data));

  const totals = summaries.reduce((total, summary) => ({
    distance: total.distance + summary.distance,
    liters: total.liters + summary.liters,
    expected: total.expected + summary.expected,
    deviation: total.deviation + summary.deviation,
    cost: total.cost + summary.cost,
  }), { distance: 0, liters: 0, expected: 0, deviation: 0, cost: 0 });

  const selectedSummary = summaries.find((summary) => summary.vehicle.id === selectedVehicleId);
  const selectedDetailColumnVisibility = { ...defaultDetailColumnVisibility, ...detailColumnVisibility };
  const visibleDetailColumns = detailColumns.filter(({ key }) => selectedDetailColumnVisibility[key] !== false);
  const selectedEntries = data.entries
    .filter((entry) => entry.vehicleId === selectedVehicleId)
    .sort((a, b) => a.date.localeCompare(b.date));
  const selectedRateMovements = selectedEntries.map((entry) => {
    const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
    const price = entryAllowancePrice(entry, fuelAllowanceRate(data));
    const actualLiters = price > 0 ? entryFuelCost(entry) / price : 0;
    return { entry, distance, actualLiters, rate: actualLiters > 0 ? distance / actualLiters : null };
  });
  const selectedRateTotals = selectedRateMovements.reduce((totals, movement) => ({
    distance: totals.distance + movement.distance,
    actualLiters: totals.actualLiters + movement.actualLiters,
  }), { distance: 0, actualLiters: 0 });
  const selectedMovementRates = selectedRateMovements
    .map((movement) => movement.rate)
    .filter((rate): rate is number => rate !== null && Number.isFinite(rate));
  const selectedAverageRate = selectedRateTotals.actualLiters > 0
    ? selectedRateTotals.distance / selectedRateTotals.actualLiters
    : 0;
  const selectedCalculatedBaseDistance = selectedSummary
    ? selectedAverageRate * vehicleFuelRate(selectedSummary.vehicle)
    : 0;
  const selectedBestRate = selectedMovementRates.reduce((best, rate) => Math.max(best, rate), 0);
  const selectedWorstRate = selectedMovementRates.length
    ? selectedMovementRates.reduce((worst, rate) => Math.min(worst, rate), Number.POSITIVE_INFINITY)
    : 0;
  const comparisonToday = new Date();
  const comparisonMonthStart = new Date(comparisonToday.getFullYear(), comparisonToday.getMonth(), 1);
  const lastMonthStart = new Date(comparisonToday.getFullYear(), comparisonToday.getMonth() - 1, 1);
  const monthBeforeLastStart = new Date(comparisonToday.getFullYear(), comparisonToday.getMonth() - 2, 1);
  const lastMonthPeriodStart = dateInputValue(lastMonthStart);
  const lastMonthPeriodEnd = dateInputValue(new Date(comparisonMonthStart.getFullYear(), comparisonMonthStart.getMonth(), 0));
  const monthBeforeLastPeriodStart = dateInputValue(monthBeforeLastStart);
  const monthBeforeLastPeriodEnd = dateInputValue(new Date(lastMonthStart.getFullYear(), lastMonthStart.getMonth(), 0));
  const comparisonMonthLabel = (date: Date) => new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' }).format(date);
  const calculatePeriodFuelRate = (startDate: string, endDate: string) => {
    const monthMovements = selectedRateMovements.filter(({ entry }) => entry.date >= startDate && entry.date <= endDate);
    const totals = monthMovements.reduce((sum, movement) => ({
      distance: sum.distance + movement.distance,
      actualLiters: sum.actualLiters + movement.actualLiters,
    }), { distance: 0, actualLiters: 0 });
    return { ...totals, rate: totals.actualLiters > 0 ? totals.distance / totals.actualLiters : 0 };
  };
  const lastMonthRateSummary = calculatePeriodFuelRate(lastMonthPeriodStart, lastMonthPeriodEnd);
  const monthBeforeLastRateSummary = calculatePeriodFuelRate(monthBeforeLastPeriodStart, monthBeforeLastPeriodEnd);
  const monthlyRateChange = monthBeforeLastRateSummary.rate > 0
    ? ((lastMonthRateSummary.rate - monthBeforeLastRateSummary.rate) / monthBeforeLastRateSummary.rate) * 100
    : null;
  const chartRateMovements = selectedRateMovements
    .filter((movement): movement is typeof movement & { rate: number } => movement.rate !== null && Number.isFinite(movement.rate))
    .slice(-12);
  const chartAverageRate = chartRateMovements.length
    ? chartRateMovements.reduce((total, movement) => total + movement.rate, 0) / chartRateMovements.length
    : 0;
  const chartMaximumRate = Math.max(12, ...chartRateMovements.map(({ rate }) => rate));
  const selectedEntryDetails = selectedEntries.reduce<Array<{
    entry: FuelEntry;
    distance: number;
    expectedLiters: number;
    actualFuelValue: number;
    deviation: number;
    accumulated: number;
    totalCost: number;
  }>>((rows, entry) => {
    const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
    const expectedLiters = selectedSummary ? litersForDistance(selectedSummary.vehicle, distance) : 0;
    const actualFuelValue = entryFuelCost(entry);
    const deviation = entryDeviation(entry, fuelAllowanceRate(data), litersForEntry(entry, selectedSummary?.vehicle));
    const pricePerLiter = entryAllowancePrice(entry, fuelAllowanceRate(data));
    const actualLiters = pricePerLiter > 0
      ? entryFuelCost(entry) / pricePerLiter
      : 0;
    const accumulated = actualLiters > 0
      ? distance / actualLiters
      : 0;
    rows.push({ entry, distance, expectedLiters, actualFuelValue, deviation, accumulated, totalCost: entryTotalCost(entry) });
    return rows;
  }, []);
  const selectedFuelTotals = selectedEntryDetails.reduce((totals, row) => {
    const liters = litersForEntry(row.entry, selectedSummary?.vehicle);
    return {
      allowance: totals.allowance + entryAllowanceValue(row.entry, fuelAllowanceRate(data), liters),
      actual: totals.actual + row.actualFuelValue,
      deviation: totals.deviation + row.deviation,
      actualLiters: totals.actualLiters + (entryAllowancePrice(row.entry, fuelAllowanceRate(data)) > 0
        ? row.actualFuelValue / entryAllowancePrice(row.entry, fuelAllowanceRate(data))
        : 0),
    };
  }, { allowance: 0, actual: 0, deviation: 0, actualLiters: 0 });
  const totalKmPerLiter = selectedFuelTotals.actualLiters > 0
    ? selectedSummary.distance / selectedFuelTotals.actualLiters
    : 0;

  const normalizedLedgerSearchKey = normalizeVehicleSearchKey(search);
  const matchingLedgerVehicleIds = new Set(filterVehicles(search, data.vehicles).map(({ id }) => id));
  const filteredEntries = data.entries
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((entry) => {
      const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
      const matchesVehicle = matchingLedgerVehicleIds.has(entry.vehicleId);
      const searchable = `${entry.documentNumber ?? ''} ${vehicle?.driver ?? ''} ${entry.driver ?? ''} ${entry.note}`;
      return (ledgerFilters.vehicleId === 'all' || entry.vehicleId === ledgerFilters.vehicleId)
        && (!ledgerFilters.from || entry.date >= ledgerFilters.from)
        && (!ledgerFilters.to || entry.date <= ledgerFilters.to)
        && (!normalizedLedgerSearchKey || matchesVehicle || matchesVehicleSearchText(search, searchable));
    });
  const visibleEntryColumns = entryColumns.filter(({ key }) => entryColumnVisibility[key]);
  const latestEntries = data.entries
    .slice()
    .sort((a, b) => {
      const firstTimestamp = Date.parse(a.createdAt || `${a.date}T00:00:00.000Z`);
      const secondTimestamp = Date.parse(b.createdAt || `${b.date}T00:00:00.000Z`);
      return (Number.isFinite(secondTimestamp) ? secondTimestamp : 0) - (Number.isFinite(firstTimestamp) ? firstTimestamp : 0);
    })
    .slice(0, 5);

  const selectLedgerPeriod = (period: LedgerPeriod) => {
    setLedgerPeriod(period);
    if (period === 'month') return;
    setIsLedgerMonthPickerOpen(false);
    setLedgerMonthYear('');
    if (period === 'custom') {
      setLedgerFilters((current) => ({ ...current, from: '', to: '' }));
      return;
    }
    setLedgerFilters((current) => ({ ...current, from: '', to: '' }));
  };

  const selectLedgerMonthYear = (monthYear: string) => {
    const [year, month] = monthYear.split('-').map(Number);
    const monthIndex = month - 1;
    setLedgerMonthYear(monthYear);
    setLedgerPeriod('month');
    setIsLedgerMonthPickerOpen(false);
    setLedgerFilters((current) => ({
      ...current,
      from: dateInputValue(new Date(year, monthIndex, 1)),
      to: dateInputValue(new Date(year, monthIndex + 1, 0)),
    }));
  };

  const resetLedgerFilters = () => {
    setLedgerFilters({ vehicleId: 'all', from: '', to: '', search: '' });
    setLedgerSummaryVehicleId(data.vehicles[0]?.id ?? '');
    setLedgerPeriod('all');
    setLedgerMonthYear('');
    setIsLedgerMonthPickerOpen(false);
  };

  const ledgerEntries = useMemo(() => {
    const matchingVehicles = filterVehicles(ledgerFilters.search, data.vehicles);
    return data.entries
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date))
      .filter((entry) => {
        const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
        const matchesVehicle = matchingVehicles.some((item) => item.id === entry.vehicleId);
        const searchable = `${entry.documentNumber ?? ''} ${vehicle?.driver ?? ''} ${entry.driver ?? ''} ${entry.note}`;
        return entry.vehicleId === ledgerSummaryVehicleId
          && (!ledgerFilters.from || entry.date >= ledgerFilters.from)
          && (!ledgerFilters.to || entry.date <= ledgerFilters.to)
          && (!normalizeVehicleSearchKey(ledgerFilters.search) || matchesVehicle || matchesVehicleSearchText(ledgerFilters.search, searchable));
      });
  }, [data.entries, data.vehicles, ledgerFilters, ledgerSummaryVehicleId]);

  const ledgerTotals = ledgerEntries.reduce((total, entry) => {
    const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
    const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
    return {
      distance: total.distance + distance,
      liters: total.liters + litersForEntry(entry, vehicle),
      expected: total.expected + (vehicle ? litersForDistance(vehicle, distance) : 0),
      deviation: total.deviation + entryDeviation(entry, fuelAllowanceRate(data), litersForEntry(entry, vehicle)),
      cost: total.cost + entryTotalCost(entry),
    };
  }, { distance: 0, liters: 0, expected: 0, deviation: 0, cost: 0 });
  const followupSummaryEntries = useMemo(
    () => data.entries.filter((entry) => entry.date.slice(0, 7) === followupSummaryMonth),
    [data.entries, followupSummaryMonth],
  );
  const followupSummaryTotals = followupSummaryEntries.reduce((total, entry) => {
    const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
    const liters = litersForEntry(entry, vehicle);
    const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
    return {
      distance: total.distance + distance,
      liters: total.liters + liters,
      cost: total.cost + entryTotalCost(entry),
      deviation: total.deviation + entryDeviation(entry, fuelAllowanceRate(data), liters),
    };
  }, { distance: 0, liters: 0, cost: 0, deviation: 0 });
  const ledgerYears = Array.from(new Set([
    ...data.entries.map((entry) => Number(entry.date.slice(0, 4))),
    new Date().getFullYear(),
  ])).filter(Number.isInteger).sort((a, b) => b - a);
  const monthlyVehicleSummaries = useMemo(() => data.vehicles.map((vehicle) => {
    const entries = data.entries.filter((entry) => entry.vehicleId === vehicle.id && entry.date.startsWith(monthlySummaryMonth));
    const expenses = Object.fromEntries(expenseFields.map(({ key }) => [
      key,
      entries.reduce((total, entry) => total + (Number(entry.expenses?.[key]) || 0), 0),
    ])) as ExpenseBreakdown;
    return {
      vehicle,
      entries,
      fuel: entries.reduce((total, entry) => total + entryFuelCost(entry), 0),
      expenses,
      additionalExpenses: sumExpenses(expenses),
      allowance: entries.reduce((total, entry) => total + entryAllowanceValue(entry, fuelAllowanceRate(data), litersForEntry(entry, vehicle)), 0),
      deviation: entries.reduce((total, entry) => total + entryDeviation(entry, fuelAllowanceRate(data), litersForEntry(entry, vehicle)), 0),
      distance: entries.reduce((total, entry) => total + Math.max(0, entry.currentOdometer - entry.startOdometer), 0),
      liters: entries.reduce((total, entry) => total + litersForEntry(entry, vehicle), 0),
      actualLiters: entries.reduce((total, entry) => {
        const rate = entryAllowancePrice(entry, fuelAllowanceRate(data));
        return total + (rate > 0 ? entryFuelCost(entry) / rate : 0);
      }, 0),
    };
  }), [data, monthlySummaryMonth]);
  const monthlySummaryTotals = monthlyVehicleSummaries.reduce((total, summary) => ({
    fuel: total.fuel + summary.fuel,
    expenses: total.expenses + summary.additionalExpenses,
    allowance: total.allowance + summary.allowance,
    deviation: total.deviation + summary.deviation,
    distance: total.distance + summary.distance,
    liters: total.liters + summary.liters,
    actualLiters: total.actualLiters + summary.actualLiters,
  }), { fuel: 0, expenses: 0, allowance: 0, deviation: 0, distance: 0, liters: 0, actualLiters: 0 });
  const deviationSummaries = useMemo(() => data.vehicles.map((vehicle) => {
    const entries = data.entries.filter((entry) => entry.vehicleId === vehicle.id
      && (!selectedDeviationMonths.length || selectedDeviationMonths.some((month) => entry.date.startsWith(month))));
    const deviation = entries.reduce((total, entry) => total + entryDeviation(entry, fuelAllowanceRate(data), litersForEntry(entry, vehicle)), 0);
    return { vehicle, entries, deviation };
  }).filter((summary) => summary.deviation > 250), [data, selectedDeviationMonths]);
  const hiddenDeviationVehicleIds = new Set(data.hiddenDeviationVehicleIds || []);
  const displayedDeviationSummaries = deviationSummaries.filter((summary) => canEditFleet || !hiddenDeviationVehicleIds.has(summary.vehicle.id));
  const visibleDeviationSummaries = displayedDeviationSummaries.filter((summary) => deviationSummaryVehicleId === 'all' || summary.vehicle.id === deviationSummaryVehicleId);
  const visibleDeviationTotal = visibleDeviationSummaries.reduce((total, summary) => total + summary.deviation, 0);
  const driverSettlementDrivers = useMemo(() => [...new Set(data.entries
    .map((entry) => entry.driver?.trim() || data.vehicles.find((vehicle) => vehicle.id === entry.vehicleId)?.driver.trim() || '')
    .filter(Boolean))].sort((left, right) => left.localeCompare(right, 'ar')), [data.entries, data.vehicles]);
  const parsedDriverSettlementFrom = parseDriverSettlementDate(driverSettlementFromDraft);
  const parsedDriverSettlementTo = parseDriverSettlementDate(driverSettlementToDraft);
  const driverSettlementDateInputInvalid = driverSettlementPeriodMode === 'date' && Boolean(
    (driverSettlementFromDraft.trim() && !parsedDriverSettlementFrom)
    || (driverSettlementToDraft.trim() && !parsedDriverSettlementTo),
  );
  const driverSettlementEntries = useMemo(() => data.entries.filter((entry) => {
    if (driverSettlementDateInputInvalid) return false;
    const driver = entry.driver?.trim() || data.vehicles.find((vehicle) => vehicle.id === entry.vehicleId)?.driver.trim() || '';
    if (driver !== driverSettlementDriver) return false;
    if (driverSettlementPeriodMode === 'month') return entry.date.slice(0, 7) === driverSettlementMonth;
    return (!driverSettlementFrom || entry.date >= driverSettlementFrom)
      && (!driverSettlementTo || entry.date <= driverSettlementTo);
  }), [data.entries, data.vehicles, driverSettlementDriver, driverSettlementPeriodMode, driverSettlementMonth, driverSettlementFrom, driverSettlementTo, driverSettlementDateInputInvalid]);
  const driverSettlementTotals = driverSettlementEntries.reduce((totals, entry) => {
    const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
    const liters = litersForEntry(entry, vehicle);
    return {
      distance: totals.distance + Math.max(0, entry.currentOdometer - entry.startOdometer),
      actual: totals.actual + entryFuelCost(entry),
      allowance: totals.allowance + entryAllowanceValue(entry, fuelAllowanceRate(data), liters),
      deviation: totals.deviation + entryDeviation(entry, fuelAllowanceRate(data), liters),
    };
  }, { distance: 0, actual: 0, allowance: 0, deviation: 0 });
  const driverSettlementDateRangeInvalid = driverSettlementPeriodMode === 'date' && (
    driverSettlementDateInputInvalid
    || Boolean(driverSettlementFrom && driverSettlementTo && driverSettlementFrom > driverSettlementTo)
  );
  const availableDeviationMonths = [...new Set(data.entries.map((entry) => entry.date.slice(0, 7)).filter((month) => /^\d{4}-\d{2}$/.test(month)))].sort((left, right) => right.localeCompare(left));
  const deviationMonthLabel = selectedDeviationMonths.length === 0
    ? 'كل الأشهر'
    : selectedDeviationMonths.length === 1
      ? deviationMonthDisplayName(selectedDeviationMonths[0])
      : `${selectedDeviationMonths.length} أشهر محددة`;
  const editingDeviationVehicle = editingDeviationNote
    ? data.vehicles.find((vehicle) => vehicle.id === editingDeviationNote.vehicleId)
    : undefined;
  const unreadNotificationCount = deviationNotifications.filter(({ id }) => !dismissedDeviationNotificationsRef.current.has(id)).length;
  const notificationListItems = useMemo<NotificationListItem[]>(() => {
    const dangerousNotifications = deviationNotifications.filter((notification): notification is DeviationNotification => (
      !isFleetUpdateNotification(notification) && notification.deviation > 250
    ));
    const plates = [...new Set(dangerousNotifications.map(({ plate }) => plate))];
    const groupedNotifications = plates.length > 1
      ? [...dangerousNotifications].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      : [];
    const groupIds = new Set(groupedNotifications.map(({ id }) => id));
    const latestGroupedNotification = groupedNotifications.reduce<DeviationNotification | null>((latest, notification) => (
      !latest || notification.createdAt > latest.createdAt ? notification : latest
    ), null);
    const items: NotificationListItem[] = [];
    let groupAdded = false;
    [...deviationNotifications]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .forEach((notification) => {
        if (groupIds.has(notification.id)) {
          if (!groupAdded && latestGroupedNotification) {
            items.push({
              kind: 'deviation-group',
              id: `group-${groupedNotifications.map(({ id }) => id).sort().join('-')}`,
              notifications: groupedNotifications,
              plates,
              createdAt: latestGroupedNotification.createdAt,
            });
            groupAdded = true;
          }
          return;
        }
        items.push({ kind: 'single', notification });
      });
    return items;
  }, [deviationNotifications]);

  const enableNotificationAlerts = () => {
    const AudioContextConstructor = window.AudioContext;
    try {
      if (AudioContextConstructor && !notificationAudioContextRef.current) {
        notificationAudioContextRef.current = new AudioContextConstructor();
      }
    } catch (error) {
      console.warn('Could not initialize notification audio', error);
    }
    const audioContext = notificationAudioContextRef.current;
    if (audioContext?.state === 'suspended') {
      void audioContext.resume().catch((error: unknown) => {
        console.warn('Could not enable notification audio', error);
      });
    }
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
      notificationSoundEnabledRef.current = true;
      return;
    }
    if (Notification.permission === 'default') {
      void Notification.requestPermission().then((permission) => {
        notificationSoundEnabledRef.current = permission === 'granted';
      }).catch((error: unknown) => {
        console.warn('Could not request notification permission', error);
      });
    }
  };

  const toggleNotificationDetails = (notificationId: string) => {
    setExpandedNotificationIds((current) => {
      const next = new Set(current);
      if (next.has(notificationId)) next.delete(notificationId);
      else next.add(notificationId);
      return next;
    });
  };

  const dismissFleetNotification = (notification: FleetNotification) => {
    const dismissedIds = new Set(dismissedDeviationNotificationsRef.current);
    dismissedIds.add(notification.id);
    dismissedDeviationNotificationsRef.current = dismissedIds;
    try {
      localStorage.setItem(dismissedDeviationNotificationsKey, JSON.stringify([...dismissedIds]));
    } catch (error) {
      console.error('Failed to save dismissed deviation notification', error);
      setNoticeIsError(true);
      setNotice('تعذر حفظ حالة الإشعار؛ قد يظهر مجددًا عند إعادة فتح التطبيق.');
    }
  };

  const markAllFleetNotificationsRead = async () => {
    if (isMarkingAllNotificationsRead || !deviationNotifications.length) return;
    setIsMarkingAllNotificationsRead(true);
    try {
      const unreadNotifications = deviationNotifications.filter(({ id }) => !dismissedDeviationNotificationsRef.current.has(id));
      const dataUpdate = unreadNotifications.find(isFleetUpdateNotification);
      if (dataUpdate) {
        // لو الحالة conflict أو load-failed، أو فيه تعديلات محلية لم تُزامَن بعد → رفض الاستبدال
        const hasPendingLocalChanges = lastSyncedFleetFingerprintRef.current !== null
          && fleetDataFingerprint(latestFleetDataRef.current) !== lastSyncedFleetFingerprintRef.current;
        if (cloudSyncState === 'conflict' || cloudSyncState === 'load-failed' || hasPendingLocalChanges) {
          setNotice('⚠️ لديك تعديلات محلية لم تُزامَن بعد. لا يمكن استبدال البيانات الآن. صدّر نسخة احتياطية JSON أولاً ثم أعد تحميل الصفحة.');
          setNoticeIsError(true);
          return;
        }
        const cloudData = await readCloudFleetDataStrict<FleetData>();
        if (!cloudData) throw new Error('لم يتم العثور على نسخة حديثة من البيانات في السحابة.');
        const refreshedData = normalizeFleetData(cloudData);
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(cloudData);
        cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData);
        latestFleetSyncTimeRef.current = new Date().toISOString();
        setCloudSyncState('ready');
        setData(refreshedData);
      }

      const dismissedIds = new Set(dismissedDeviationNotificationsRef.current);
      unreadNotifications.forEach(({ id }) => dismissedIds.add(id));
      localStorage.setItem(dismissedDeviationNotificationsKey, JSON.stringify([...dismissedIds]));
      dismissedDeviationNotificationsRef.current = dismissedIds;
      setNotice(dataUpdate ? 'تم تحديث البيانات وقراءة كل الإشعارات.' : 'تمت قراءة كل الإشعارات.');
      setNoticeIsError(false);
    } catch (error) {
      console.error('Failed to mark all notifications as read', error);
      setNotice(error instanceof Error ? `تعذر قراءة كل الإشعارات: ${error.message}` : 'تعذر قراءة كل الإشعارات. أعد المحاولة.');
      setNoticeIsError(true);
    } finally {
      setIsMarkingAllNotificationsRead(false);
    }
  };

  const refreshFleetFromNotification = async (notification: FleetUpdateNotification) => {
    setRefreshingNotificationId(notification.id);
    try {
      // لو الحالة conflict أو load-failed، أو فيه تعديلات محلية لم تُزامَن → رفض الاستبدال
      const hasPendingLocalChanges = lastSyncedFleetFingerprintRef.current !== null
        && fleetDataFingerprint(latestFleetDataRef.current) !== lastSyncedFleetFingerprintRef.current;
      if (cloudSyncState === 'conflict' || cloudSyncState === 'load-failed' || hasPendingLocalChanges) {
        setNotice('⚠️ لديك تعديلات محلية لم تُزامَن بعد. لا يمكن استبدال البيانات الآن. صدّر نسخة احتياطية JSON أولاً ثم أعد تحميل الصفحة.');
        setNoticeIsError(true);
        return;
      }
      const cloudData = await readCloudFleetDataStrict<FleetData>();
      if (!cloudData) throw new Error('لم يتم العثور على نسخة حديثة من البيانات في السحابة.');
      const refreshedData = normalizeFleetData(cloudData);
      lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(cloudData);
      cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData);
      latestFleetSyncTimeRef.current = new Date().toISOString();
      setCloudSyncState('ready');
      setData(refreshedData);
      dismissFleetNotification(notification);
      setNotice('تم تحديث البيانات بنجاح.');
      setNoticeIsError(false);
    } catch (error) {
      console.error('Failed to refresh fleet data from notification', error);
      setNotice(error instanceof Error ? `تعذر تحديث البيانات: ${error.message}` : 'تعذر تحديث البيانات. أعد المحاولة.');
      setNoticeIsError(true);
    } finally {
      setRefreshingNotificationId(null);
    }
  };

  const openDeviationNotification = (notification: DeviationNotification) => {
    dismissFleetNotification(notification);
    setSelectedDeviationMonths([notification.month]);
    setDeviationSummaryVehicleId(notification.vehicleId);
    setIsDeviationSummaryPickerOpen(false);
    if (tab === 'overview') {
      setIsFollowupSummaryCollapsed(true);
      setIsLedgerSheetCollapsed(true);
      setIsMonthlySummaryCollapsed(true);
      setIsDeviationSummaryCollapsed(false);
    } else {
      pendingDeviationNavigationRef.current = notification;
      setTab('overview');
    }
  };

  const startEntry = () => {
    if (!canEditFleet) {
      notifyAccessDenied();
      return;
    }
    const savedDraft = readEntryDraft(entryDraftStorageKey);
    if (savedDraft) {
      entryDraftSuppressedRef.current = false;
      setEditingEntryId(null);
      setIsFuelSectionExpanded(false);
      setIsExpenseSectionExpanded(false);
      setExpandedExpenseKey(null);
      setEntryForm({ ...savedDraft.form, date: formatEntryDateInput(savedDraft.form.date) });
      setEntryPlateSearch(savedDraft.entryPlateSearch);
      setFuelAmountDraft(savedDraft.fuelAmountDraft);
      setExpenseAmountDrafts(savedDraft.expenseAmountDrafts);
      setEntryFormError('');
      setEntryDialog(true);
      setNotice('تم استعادة مسودة الحركة السابقة');
      setNoticeIsError(false);
      return;
    }
    entryDraftSuppressedRef.current = false;
    setEditingEntryId(null);
    setIsFuelSectionExpanded(false);
    setFuelAmountDraft('');
    setEntryPlateSearch('');
    setExpenseAmountDrafts(emptyExpenseInputs());
    setExpandedExpenseKey(null);
    setIsExpenseSectionExpanded(false);
    setEntryFormError('');
    setEntryForm({ ...createEmptyEntryForm(), vehicleId: '', driver: '', startOdometer: '', liters: '0.0', pricePerLiter: '0', documentNumber: suggestedDocumentNumber });
    // إعادة ضبط حالة تعديل القراءة السابقة عند فتح نموذج جديد
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    setQuickRouteManuallyEdited(false);
    setQuickDocumentUserEdited(false);
    setEntryDialog(true);
  };

  const startSmartEntry = () => {
    startEntry();
    // فتح صفحة الذكي مباشرة (شريط بيانات الحركة + المصاريف) بدون صفحة الكروت الوسيطة
    setEntryMode('quick');
    setExpenseInputMode('smart');
    quickExpenseSnapshotRef.current = null;
    setQuickActiveCard(null);
    setQuickCellError('');
    setSmartEntryOpen(true);
  };

  const clearEntryForm = (fromSmart = false) => {
    if (editingEntryId) { cancelEdit(); return; }
    entryDraftSuppressedRef.current = false;
    setEntryForm({
      ...createEmptyEntryForm(),
      vehicleId: '',
      driver: '',
      startOdometer: '0',
      liters: '0.0',
      pricePerLiter: '0',
      date: '',
    });
    setEntryDateMissing(false);
    setSbDateError(false);
    setEntryPlateSearch('');
    setFuelAmountDraft('');
    setExpenseAmountDrafts(emptyExpenseInputs());
    setExpandedExpenseKey(null);
    setIsExpenseSectionExpanded(false);
    // إعادة ضبط حالة تعديل القراءة السابقة
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    setQuickRouteManuallyEdited(false);
    setQuickDocumentUserEdited(false);
    if (fromSmart) {
      setSbVehicleDraft('');
      setSbVehicleOpen(false);
      setSbVehicleError(false);
      setSbDriverDraft('');
      setSbDriverOpen(false);
      setSbRouteDraft('');
      setSbRouteOpen(false);
      setSbDateDraft(null);
      setSbDateError(false);
      setQuickCurrentOdometerDraft('');
      setSmartAmountDraft('');
      setSmartTypeQuery('');
      setSmartSelectedType(null);
      setSmartAmountError(false);
      setSmartTypeError(false);
      setSmartTypeOpen(false);
      window.setTimeout(() => sbVehicleRef.current?.focus(), 0);
    }
    setNotice('تم مسح البيانات المدخلة');
    setNoticeIsError(false);
  };

  const selectEntryVehicle = (vehicleId: string, fromSmart = false) => {
    const vehicleSummary = summaries.find((item) => item.vehicle.id === vehicleId);
    if (!vehicleSummary) return;
    // خط السير: من آخر حركة للسيارة
    const vehicleEntries = data.entries.filter(e => e.vehicleId === vehicleId);
    const latestEntry = vehicleEntries.length > 0
      ? vehicleEntries.reduce((best, e) => {
          if (e.date !== best.date) return e.date > best.date ? e : best;
          if (e.createdAt && best.createdAt) return e.createdAt > best.createdAt ? e : best;
          return best;
        }, vehicleEntries[0])
      : null;
    const defaultRoute = latestEntry?.route || '';
    setEntryForm((current) => current.vehicleId === vehicleId ? current : ({
      ...current,
      vehicleId,
      driver: vehicleSummary.vehicle.driver || '',
      route: fromSmart ? (quickRouteManuallyEdited ? current.route : defaultRoute) : current.route,
      startOdometer: String(getPriorOdometer(vehicleId, current.date || null)),
      currentOdometer: '',
      liters: '0.0',
    }));
    // إعادة ضبط حالة تعديل القراءة السابقة عند تغيير السيارة
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    if (fromSmart) setQuickRouteManuallyEdited(false);
  };

  const updateEntryVehicleSearch = (query: string) => {
    const matches = filterVehicles(query, data.vehicles);
    const uniqueMatch = findUniqueVehicleMatch(query, data.vehicles);
    setEntryPlateSearch(query);
    if (!normalizeVehicleSearchKey(query)) {
      setEntryForm((current) => ({ ...current, vehicleId: '', driver: '', startOdometer: '' }));
      return;
    }
    if (uniqueMatch) {
      selectEntryVehicle(uniqueMatch.id);
      return;
    }
    setEntryForm((current) => matches.some(({ id }) => id === current.vehicleId)
      ? current
      : { ...current, vehicleId: '' });
  };

  const calcMaintenanceDropRect = () => {
    const el = maintenanceSectionVehicleSearchRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setMaintenanceDropRect({ top: r.bottom + 4, left: r.left, width: r.width });
  };

  useEffect(() => {
    if (!maintenanceVehicleOpen) return;
    const close = () => setMaintenanceVehicleOpen(false);
    window.addEventListener('scroll', close, { capture: true, passive: true });
    window.addEventListener('resize', close, { passive: true });
    return () => {
      window.removeEventListener('scroll', close, { capture: true });
      window.removeEventListener('resize', close);
    };
  }, [maintenanceVehicleOpen]);

  const updateMaintenanceVehicleSearch = (query: string) => {
    const matches = filterVehicles(query, data.vehicles);
    const uniqueMatch = findUniqueVehicleMatch(query, data.vehicles);
    setMaintenanceVehicleSearch(query);
    setMaintenanceVehicleOpen(true);
    setMaintenanceVehicleHighlight(0);
    setMaintenanceVehicleSelected(false);
    setMaintenanceVehicleError('');
    setMaintenanceForm((current) => {
      if (!normalizeVehicleSearchKey(query)) {
        return current.vehicleId ? { ...current, vehicleId: '' } : current;
      }
      const vehicleId = uniqueMatch?.id
        ?? (matches.some(({ id }) => id === current.vehicleId) ? '' : '');
      return current.vehicleId === vehicleId ? current : { ...current, vehicleId };
    });
  };

  const selectMaintenanceVehicle = (vehicleId: string, plate: string, name: string) => {
    setMaintenanceForm((c) => ({ ...c, vehicleId }));
    setMaintenanceVehicleSearch(plate + ' · ' + name);
    setMaintenanceVehicleOpen(false);
    setMaintenanceVehicleHighlight(0);
    setMaintenanceVehicleSelected(true);
    setMaintenanceVehicleError('');
    setTimeout(() => maintenanceAmountInputRef.current?.focus(), 0);
  };

  const clearMaintenanceVehicle = () => {
    setMaintenanceVehicleSearch('');
    setMaintenanceForm((c) => ({ ...c, vehicleId: '' }));
    setMaintenanceVehicleOpen(false);
    setMaintenanceVehicleHighlight(0);
    setMaintenanceVehicleSelected(false);
    setMaintenanceVehicleError('');
    setTimeout(() => maintenanceSectionVehicleSearchRef.current?.focus(), 0);
  };

  // فتح نافذة الصيانة مع الاحتفاظ بالمسودة الحالية حتى الحفظ أو المسح اليدوي (من الشريط العلوي ومن الإدخال السريع)
  const openMaintenanceDialog = () => {
    if (!canEditFleet) {
      notifyAccessDenied();
      return;
    }
    setMaintenanceDialog(true);
  };

  // فتح/طي قسم الصيانة المطوي داخل الإدخال السريع (يستخدم نفس مسودة الصيانة ومعالجاتها)
  const toggleMaintenanceSection = () => {
    if (!maintenanceSectionOpen) {
      if (!canEditFleet) {
        notifyAccessDenied();
        return;
      }
      // تجهيز خانة رقم مستند الصيانة بالرقم التالي (قابلة للتعديل)
      setMaintenanceForm((current) => ({ ...current, documentNumber: nextMaintenanceDocumentNumber }));
      setMaintenanceSectionOpen(true);
      return;
    }
    setMaintenanceSectionOpen(false);
  };

  useEffect(() => {
    if (maintenanceSectionOpen) maintenanceSectionVehicleSearchRef.current?.focus();
  }, [maintenanceSectionOpen]);

  // مسح يدوي لمسودة الصيانة من داخل النافذة (لا يمس أي بيانات محفوظة)
  const clearMaintenanceDraft = () => {
    setMaintenanceVehicleSearch('');
    setMaintenanceVehicleOpen(false);
    setMaintenanceVehicleHighlight(0);
    setMaintenanceVehicleSelected(false);
    setMaintenanceVehicleError('');
    setMaintenanceForm({ vehicleId: '', amount: '', amountDraft: '', documentNumber: nextMaintenanceDocumentNumber });
    setNotice('');
    setNoticeIsError(false);
  };

  const addMaintenanceAmount = () => {
    const amount = parseSingleAmount(maintenanceForm.amountDraft.trim());
    if (amount === null || amount <= 0) {
      setNotice('أدخل مبلغ صيانة صحيحًا أكبر من صفر');
      setNoticeIsError(true);
      return;
    }
    setMaintenanceForm((current) => ({
      ...current,
      amount: [...splitAmountExpression(current.amount), String(amount)].join('+'),
      amountDraft: '',
    }));
    setNotice('');
    setNoticeIsError(false);
    maintenanceAmountInputRef.current?.focus();
  };

  const removeMaintenanceAmount = (indexToRemove: number) => {
    setMaintenanceForm((current) => ({
      ...current,
      amount: splitAmountExpression(current.amount).filter((_, index) => index !== indexToRemove).join('+'),
    }));
  };

  const saveMaintenance = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (!canEditFleet) return;
    const vehicle = data.vehicles.find((item) => item.id === maintenanceForm.vehicleId);
    const amount = parseAmountExpression(maintenanceForm.amount);
    if (!vehicle) {
      setNotice('اختر سيارة موجودة في قائمة السيارات');
      setNoticeIsError(true);
      return;
    }
    if (maintenanceForm.amountDraft.trim()) {
      setNotice('اضغط «إضافة» لإدخال مبلغ الصيانة قبل الحفظ');
      setNoticeIsError(true);
      return;
    }
    if (amount === null || amount <= 0) {
      setNotice('أدخل مبلغ صيانة صحيحًا أكبر من صفر');
      setNoticeIsError(true);
      return;
    }
    const latestEntry = data.entries
      .filter((entry) => entry.vehicleId === vehicle.id)
      .reduce<FuelEntry | null>((latest, entry) => !latest || entry.date > latest.date ? entry : latest, null);
    if (!latestEntry) {
      setNotice(`لا يوجد سجل سابق لسيارة ${vehicle.name}؛ لم يتم حفظ الصيانة`);
      setNoticeIsError(true);
      setMaintenanceDialog(false);
      return;
    }
    const currentMaintenance = latestEntry.expenses?.maintenance ?? 0;
    const currentExpression = latestEntry.expenseExpressions?.maintenance
      ?? (currentMaintenance ? String(currentMaintenance) : '');
    setData((current) => ({
      ...current,
      entries: current.entries.map((entry) => entry.id === latestEntry.id
        ? {
          ...entry,
          expenses: { ...entry.expenses, maintenance: currentMaintenance + amount },
          expenseExpressions: {
            ...entry.expenseExpressions,
            maintenance: [currentExpression, maintenanceForm.amount].filter(Boolean).join('+'),
          },
        }
        : entry),
    }));
    recordAudit('edit', `صيانة سيارة ${vehicle.plate} - تعبئة ${formatDateArabic(latestEntry.date)}`);
    // المسودة تتمسح فقط بعد نجاح الحفظ؛ الفتح الجديد يبقى فاضي
    setMaintenanceVehicleSearch('');
    setMaintenanceVehicleOpen(false);
    setMaintenanceVehicleHighlight(0);
    setMaintenanceVehicleSelected(false);
    setMaintenanceVehicleError('');
    setMaintenanceForm({ vehicleId: '', amount: '', amountDraft: '', documentNumber: '' });
    setMaintenanceDialog(false);
    setMaintenanceSectionOpen(false);
    setNotice(`تمت إضافة الصيانة إلى آخر سجل لسيارة ${vehicle.name}`);
    setNoticeIsError(false);
  };

  const saveMaintenanceInline = () => {
    if (isSavingMaintenanceInline) return;
    if (!canEditFleet) return;
    const vehicle = data.vehicles.find((item) => item.id === maintenanceForm.vehicleId);
    if (!vehicle) {
      setMaintenanceVehicleError('رقم السيارة غلط، اختر سيارة من القائمة');
      maintenanceSectionVehicleSearchRef.current?.focus();
      return;
    }
    setMaintenanceVehicleError('');
    const draftVal = maintenanceForm.amountDraft.trim() ? (parseSingleAmount(maintenanceForm.amountDraft.trim()) ?? 0) : 0;
    const accumulatedAmount = parseAmountExpression(maintenanceForm.amount) ?? 0;
    const amount = accumulatedAmount + draftVal;
    const effectiveExpression = [maintenanceForm.amount, (maintenanceForm.amountDraft.trim() && draftVal > 0) ? maintenanceForm.amountDraft.trim() : ''].filter(Boolean).join('+') || '';
    if (amount <= 0) {
      setNotice('أدخل مبلغ صيانة صحيحًا أكبر من صفر');
      setNoticeIsError(true);
      return;
    }
    const latestEntry = data.entries
      .filter((entry) => entry.vehicleId === vehicle.id)
      .reduce<FuelEntry | null>((latest, entry) => !latest || entry.date > latest.date ? entry : latest, null);
    if (!latestEntry) {
      setNotice('لا يوجد سجل لهذه السيارة');
      setNoticeIsError(true);
      return;
    }
    setIsSavingMaintenanceInline(true);
    const currentMaintenance = latestEntry.expenses?.maintenance ?? 0;
    const currentExpression = latestEntry.expenseExpressions?.maintenance
      ?? (currentMaintenance ? String(currentMaintenance) : '');
    const savedAmount = effectiveExpression;
    // شهر تسجيل ملاحظة الصيانة = الشهر الحالي (نفس الشهر اللي فحص التسلسل بيتحسب عليه)
    const noteMonth = dateInputValue(new Date()).slice(0, 7);
    // ===== ملاحظة تسلسل الصيانة (شهر يوم الحفظ بس، من غير أي تأثير على الصيانة أو آخر سجل) =====
    // المطابقة رقمية نضيفة على الخانة: النص بعد حذف المسافات من الطرفين لو كله أرقام بس يتقارن بقيمته
    // (0589 = 589)، وأي رموز جوه الرقم زي 58/9 أو 589/1 بتخليه مش رقم نضيف (من غير شيل رموز ولزق أرقام)
    const documentNumberText = (maintenanceForm.documentNumber || '').trim();
    const isCleanDocumentNumber = /^\d+$/.test(documentNumberText);
    const documentNumber = isCleanDocumentNumber ? parseInt(documentNumberText, 10) : NaN;
    // الفحص محصور في حركات نفس الشهر اللي ملاحظة التسلسل هتتسجل فيه بس، وبنفس تعريف الحركة المدخلة في
    // فحص التسلسل (لها رقم مستند في نفس الشهر)، وعلى خانة رقم المستند بس — حركة من شهر تاني ما تمنعش
    const blockingEntry = isCleanDocumentNumber
      ? data.entries.find((entry) => {
          const entryDate = typeof entry.date === 'string' ? entry.date : '';
          if (!entryDate.startsWith(noteMonth)) return false;
          const digits = (entry.documentNumber || '').trim().replace(/[^\d]/g, '');
          return digits !== '' && parseInt(digits, 10) === documentNumber;
        })
      : undefined;
    const documentTakenByEntry = Boolean(blockingEntry);
    const shouldRecordNote = isCleanDocumentNumber && !documentTakenByEntry;
    const existingNoteKey = shouldRecordNote ? sequenceNoteKey(noteMonth, documentNumber) : '';
    const existingNote = existingNoteKey ? data.sequenceDocumentNotes?.[existingNoteKey] : undefined;
    const appendedToExisting = shouldRecordNote && existingNote?.kind === 'maintenance';
    setData((current) => {
      const entries = current.entries.map((entry) => entry.id === latestEntry.id
        ? {
          ...entry,
          expenses: { ...entry.expenses, maintenance: currentMaintenance + amount },
          expenseExpressions: {
            ...entry.expenseExpressions,
            maintenance: [currentExpression, effectiveExpression].filter(Boolean).join('+'),
          },
        }
        : entry);
      if (!shouldRecordNote) return { ...current, entries };
      const notes: SequenceDocumentNotes = { ...(current.sequenceDocumentNotes || {}) };
      const key = sequenceNoteKey(noteMonth, documentNumber);
      const previous = notes[key];
      const previousLines = previous?.kind === 'maintenance' ? (previous.lines || []) : [];
      const lines = [...previousLines, { vehicleId: vehicle.id, vehicleName: vehicle.name, amount }];
      notes[key] = { kind: 'maintenance', note: maintenanceNoteSummary(lines), lines };
      return { ...current, entries, sequenceDocumentNotes: notes };
    });
    recordAudit('edit', `صيانة ${vehicle.plate} - سجل ${formatDateArabic(latestEntry.date)}`);
    if (blockingEntry) {
      setNotice(`تنبيه: الرقم ${numberFormat.format(documentNumber)} مسجل كحركة تعبئة فعلية في ${formatDateArabic(blockingEntry.date)} للسيارة ${sequenceVehicleName(blockingEntry.vehicleId)} بمبلغ ${numberFormat.format(entryTotalCost(blockingEntry))}، فتم حفظ الصيانة من غير تسجيل ملاحظة تسلسل`);
      setNoticeIsError(true);
    } else if (shouldRecordNote) {
      setNotice(`تم إضافة الصيانة بمبلغ ${numberFormat.format(amount)} لآخر سجل سيارة ${vehicle.name}${appendedToExisting ? ` وأُضيف سطر جديد لملاحظة الرقم ${numberFormat.format(documentNumber)}` : ` وتسجيل الرقم ${numberFormat.format(documentNumber)} مفسّر صيانة`}`);
      setNoticeIsError(false);
    } else {
      setNotice(`تم إضافة الصيانة بمبلغ ${numberFormat.format(amount)} لآخر سجل سيارة ${vehicle.name}`);
      setNoticeIsError(false);
    }
    setMaintenanceVehicleSearch('');
    setMaintenanceVehicleOpen(false);
    setMaintenanceVehicleHighlight(0);
    setMaintenanceVehicleSelected(false);
    setMaintenanceVehicleError('');
    // تجهيز خانة رقم المستند: آخر رقم معروض + 1 مع مراعاة ملاحظات التسلسل المتصلة في نفس الشهر (والرقم المسجَّل دلوقتي)
    const nextNumber = nextDocumentNumberAfter(
      lastDocumentNumber,
      data.sequenceDocumentNotes,
      shouldRecordNote ? documentNumber : undefined,
      noteMonth,
    );
    setMaintenanceForm({ vehicleId: '', amount: '', amountDraft: '', documentNumber: nextNumber });
    window.setTimeout(() => {
      setIsSavingMaintenanceInline(false);
      maintenanceSectionVehicleSearchRef.current?.focus();
    }, 300);
  };

  const closeEntryPage = () => {
    setEntryFormError('');
    setEditingEntryId(null);
    setSmartEntryOpen(false);
    // إعادة ضبط حالة تعديل القراءة السابقة عند الإغلاق
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    // رجوع للمسودة لو كانت موجودة
    if (savedDraftBeforeEdit) {
      setEntryForm(savedDraftBeforeEdit);
      setSavedDraftBeforeEdit(null);
    }
    const currentRoute = (window.history.state as FleetHistoryState | null)?.fleetRoute;
    if (currentRoute?.entryPage) {
      window.history.back();
      return;
    }
    setEntryDialog(false);
  };

  const editEntry = (entry: FuelEntry) => {
    if (!canEditFleet) {
      notifyAccessDenied();
      return;
    }
    entryDraftSuppressedRef.current = true;
    setEntryFormError('');
    const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
    // القراءة المتوقعة = آخر currentOdometer لسجل سابق زمنياً لنفس السيارة (باستثناء السجل الحالي)
    const priorEntries = data.entries.filter(
      (item) => item.vehicleId === entry.vehicleId && item.id !== entry.id && item.date <= entry.date,
    );
    // عند التعادل في التاريخ: نفضّل createdAt الأحدث لو موجود، وإلا أعلى currentOdometer
    const priorEntry = priorEntries.length > 0
      ? priorEntries.reduce((best, item) => {
          if (item.date !== best.date) return item.date > best.date ? item : best;
          // نفس التاريخ — رتّب بـ createdAt لو كلاهما موجود
          if (item.createdAt && best.createdAt) {
            return item.createdAt > best.createdAt ? item : best;
          }
          // أحدهما بدون createdAt — نفضّل الموجود createdAt لأنه محفوظ بوضوح
          if (item.createdAt && !best.createdAt) return item;
          if (!item.createdAt && best.createdAt) return best;
          // كلاهما بدون createdAt — أعلى عداد كحد أدنى
          return item.currentOdometer > best.currentOdometer ? item : best;
        }, priorEntries[0])
      : null;
    // يظهر المؤشر فقط لو في سجل سابق واضح، والقراءة المحفوظة مختلفة عن currentOdometer ذلك السجل
    const expectedStartOdometer = priorEntry !== null
      ? priorEntry.currentOdometer
      : null;
    const isManuallySet = expectedStartOdometer !== null && entry.startOdometer !== expectedStartOdometer;
    setEditingEntryId(entry.id);
    setIsFuelSectionExpanded(false);
    setFuelAmountDraft('');
    setExpenseAmountDrafts(emptyExpenseInputs());
    setExpandedExpenseKey(null);
    setIsExpenseSectionExpanded(false);
    // إعادة ضبط حالة تعديل القراءة السابقة
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(isManuallySet);
    setStartOdometerEditError('');
    setEntryForm({
      documentNumber: entry.documentNumber || '',
      vehicleId: entry.vehicleId,
      driver: entry.driver || vehicle?.driver || '',
      startOdometer: String(entry.startOdometer),
      currentOdometer: String(entry.currentOdometer),
      liters: calculateFuelLiters(entry.vehicleId, entry.startOdometer, entry.currentOdometer).toFixed(1),
      pricePerLiter: String(entry.pricePerLiter),
      fuelActualValue: entry.fuelActualExpression ?? String(entryFuelCost(entry)),
      allowanceValue: String(allowanceValueForEntry(entry)),
      date: formatEntryDateInput(entry.date),
      route: entry.route || '',
      note: entry.note || '',
      expenses: Object.fromEntries(expenseFields.map(({ key }) => [key, entry.expenseExpressions?.[key] ?? (entry.expenses?.[key] ? String(entry.expenses[key]) : '')])) as ExpenseInputs,
    });
    setEntryDateMissing(false);
    setSbDateError(false);
    setEntryDialog(true);
  };

  // استدعاء حركة للتعديل مع حفظ المسودة الحالية
  const invokeEntry = (entry: FuelEntry) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    setSavedDraftBeforeEdit(editingEntryId ? null : entryForm);
    // استدعاء للتعديل وأنت في الذكي: نفضل على صفحة الذكي مباشرة (المتطلب 5)
    if (expenseInputMode === 'smart') smartEditInvokeRef.current = true;
    // استدعاء حركة وأنت في الصيانة: نقفل الصيانة ونرجع لوضع الإدخال (المتطلب 7)
    setMaintenanceSectionOpen(false);
    editEntry(entry);
  };

  // استدعاء آخر سجل مدخل للتعديل
  const invokeLastEntry = () => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    if (data.entries.length === 0) { setNotice('لا توجد حركات لاستدعائها'); setNoticeIsError(true); return; }
    if (editingEntryId) {
      const confirmed = window.confirm('في تعديل غير محفوظ. هل تريد تركه والانتقال لآخر سجل؟');
      if (!confirmed) return;
    }
    invokeEntry(data.entries[0]);
  };

  // ===== فحص تسلسل المستندات: الفتح والتنقل والإجراءات =====
  const openSequenceCheck = () => {
    setSequenceFilter('all');
    setSequenceMonth(defaultSequenceMonth);
    setSequenceSelected(new Set());
    setSequenceExpandedDuplicates(new Set());
    setSequenceExpandedNotes(new Set());
    setSequenceCheckOpen(true);
  };
  const shiftSequenceMonth = (delta: number) => {
    setSequenceSelected(new Set());
    setSequenceExpandedDuplicates(new Set());
    setSequenceExpandedNotes(new Set());
    setSequenceMonth((current) => {
      const base = /^\d{4}-\d{2}$/.test(current) ? current : defaultSequenceMonth;
      const [year, month] = base.split('-').map(Number);
      const shifted = new Date(year, month - 1 + delta, 1);
      return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}`;
    });
  };
  // دوسة على رقم مدخل/مكرر: نجيب المستند في سجل التعبئة
  const openSequenceEntry = (entry: FuelEntry) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    setSequenceCheckOpen(false);
    invokeEntry(entry);
  };
  // دوسة إدخال على رقم ناقص: إدخال جديد في الوضع الحالي برقم المستند جاهز والتاريخ فاضي
  const openSequenceNewEntry = (documentNumber: string) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    setSequenceCheckOpen(false);
    entryDraftSuppressedRef.current = true;
    setEditingEntryId(null);
    setMaintenanceSectionOpen(false);
    setIsFuelSectionExpanded(false);
    setIsExpenseSectionExpanded(false);
    setExpandedExpenseKey(null);
    setEntryFormError('');
    setFuelAmountDraft('');
    setEntryPlateSearch('');
    setExpenseAmountDrafts(emptyExpenseInputs());
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    setQuickRouteManuallyEdited(false);
    setQuickDocumentUserEdited(true);
    setEntryDateMissing(false);
    setEntryForm({ ...createEmptyEntryForm(), vehicleId: '', driver: '', startOdometer: '', liters: '0.0', pricePerLiter: '0', documentNumber, date: '' });
    setEntryDialog(true);
    if (expenseInputMode === 'smart') {
      quickExpenseSnapshotRef.current = null;
      setQuickActiveCard(null);
      setQuickCellError('');
      setSbVehicleDraft('');
      setSbVehicleOpen(false);
      setSbVehicleError(false);
      setSbDriverDraft('');
      setSbDriverOpen(false);
      setSbRouteDraft('');
      setSbRouteOpen(false);
      setSbDateDraft(null);
      setSbDateError(false);
      setQuickCurrentOdometerDraft('');
      setSmartAmountDraft('');
      setSmartTypeQuery('');
      setSmartSelectedType(null);
      setSmartAmountError(false);
      setSmartTypeError(false);
      setSmartTypeOpen(false);
      setSmartEntryOpen(true);
    }
  };
  // ===== ملاحظات الأرقام الناقصة (صيانة/ملغي) =====
  // اسم السيارة لعرض تفاصيل الحركات المكررة
  const sequenceVehicleName = (vehicleId: string) => data.vehicles.find((vehicle) => vehicle.id === vehicleId)?.name || '—';
  const sequenceEntryDriver = (entry: FuelEntry) => entry.driver?.trim() || data.vehicles.find((vehicle) => vehicle.id === entry.vehicleId)?.driver?.trim() || '—';
  // فتح محرر الملاحظة لرقم ناقص واحد
  const openSequenceNoteEditor = (row: SequenceRow) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    const existing = data.sequenceDocumentNotes?.[sequenceNoteKey(activeSequenceMonth, row.number)];
    setSequenceNoteTarget({ month: activeSequenceMonth, numbers: [row.number], raws: [row.raw], existing: existing || null });
    setSequenceNoteKindDraft(row.noteKind || 'maintenance');
    setSequenceNoteTextDraft(row.noteText || '');
  };
  // فتح محرر الملاحظة لكل الأرقام المحددة
  const openSequenceBulkNoteEditor = () => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    if (sequenceSelected.size === 0) return;
    const numbers = sequenceVisibleMissingRows.filter((row) => sequenceSelected.has(row.number));
    if (numbers.length === 0) return;
    setSequenceNoteTarget({ month: activeSequenceMonth, numbers: numbers.map((row) => row.number), raws: numbers.map((row) => row.raw), existing: null });
    setSequenceNoteKindDraft('maintenance');
    setSequenceNoteTextDraft('');
  };
  const closeSequenceNoteEditor = () => setSequenceNoteTarget(null);
  // الكتابة في مخزن ملاحظات التسلسل نفسه — نفس الصلاحيات ونفس حماية المزامنة
  const persistSequenceNotes = (month: string, numbers: number[], kind: SequenceNoteKind, note: string, keepLines?: SequenceNoteLine[]) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    if (numbers.length === 0) return;
    setData((prev) => {
      const notes: SequenceDocumentNotes = { ...(prev.sequenceDocumentNotes || {}) };
      for (const number of numbers) {
        notes[sequenceNoteKey(month, number)] = keepLines && keepLines.length > 0
          ? { kind, note, lines: keepLines }
          : { kind, note };
      }
      return { ...prev, sequenceDocumentNotes: notes };
    });
  };
  // حفظ الملاحظة (رقم واحد أو مجموعة) جوه بيانات الموقع لتتزامن وتدخل النسخة الاحتياطية
  const saveSequenceNote = () => {
    const target = sequenceNoteTarget;
    if (!target || !canEditFleet) return;
    const kind = sequenceNoteKindDraft;
    const note = sequenceNoteTextDraft.trim();
    const single = target.numbers.length === 1;
    const keepLines = single && kind === 'maintenance' ? target.existing?.lines : undefined;
    persistSequenceNotes(target.month, target.numbers, kind, note, keepLines);
    setSequenceNoteTarget(null);
    setSequenceSelected(new Set());
  };

  // ===== لوحة "ناقص من غير ملاحظة" السريعة في شريط الإدخال =====
  // كل العمليات على حالة اللوحة ومخزن ملاحظات التسلسل بس — من غير أي مساس بالتسجيل الشغال
  const resetSequenceQuickPanelState = useCallback(() => {
    setSequenceQuickPanelOpen(false);
    setSequenceQuickKind('cancelled');
    setSequenceQuickSelected(new Set());
    setSequenceQuickDrafts({});
    setSequenceQuickBulkNote('');
  }, []);
  const closeSequenceQuickPanel = useCallback(() => {
    resetSequenceQuickPanelState();
    window.setTimeout(() => {
      const back = sequenceQuickReturnFocusRef.current;
      if (back && back.isConnected) { back.focus(); return; }
      sequenceQuickBadgeRef.current?.focus();
    }, 0);
  }, [resetSequenceQuickPanelState]);
  const toggleSequenceQuickPanel = () => {
    if (sequenceQuickPanelOpen) { closeSequenceQuickPanel(); return; }
    if (!canEditFleet) { notifyAccessDenied(); return; }
    // نحفظ مكان التسجيل الحالي قبل ما ينتقل التركيز للبادج — يرجع لمكانه بعد القفل
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== sequenceQuickBadgeRef.current) sequenceQuickReturnFocusRef.current = active;
    resetSequenceQuickPanelState();
    setSequenceQuickPanelOpen(true);
  };
  const toggleSequenceQuickRow = (number: number) => {
    setSequenceQuickSelected((current) => {
      const next = new Set(current);
      if (next.has(number)) next.delete(number); else next.add(number);
      return next;
    });
  };
  const sequenceQuickAllSelected = sequenceBadgeRows.length > 0 && sequenceBadgeRows.every((row) => sequenceQuickSelected.has(row.number));
  const toggleSequenceQuickAll = () => {
    setSequenceQuickSelected((current) => {
      if (sequenceBadgeRows.length > 0 && sequenceBadgeRows.every((row) => current.has(row.number))) return new Set();
      return new Set(sequenceBadgeRows.map((row) => row.number));
    });
  };
  const setSequenceQuickDraft = (number: number, value: string) => {
    setSequenceQuickDrafts((current) => ({ ...current, [number]: value }));
  };
  // حفظ ملاحظة رقم واحد من اللوحة — نفس الصلاحيات ونفس التخزين ونفس حماية المزامنة
  const saveSequenceQuickRow = (number: number) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    const note = (sequenceQuickDrafts[number] || '').trim();
    persistSequenceNotes(sequenceBadgeMonth, [number], sequenceQuickKind, note);
    setSequenceQuickSelected((current) => { const next = new Set(current); next.delete(number); return next; });
    setSequenceQuickDrafts((current) => { const next = { ...current }; delete next[number]; return next; });
  };
  // حفظ ملاحظة واحدة لكل الأرقام المحددة (أو كل الناقص لو مفيش تحديد) — ملاحظة للكل
  const saveSequenceQuickBulk = () => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    const note = sequenceQuickBulkNote.trim();
    if (!note) return;
    const targetRows = sequenceQuickSelected.size > 0
      ? sequenceBadgeRows.filter((row) => sequenceQuickSelected.has(row.number))
      : sequenceBadgeRows;
    if (targetRows.length === 0) return;
    persistSequenceNotes(sequenceBadgeMonth, targetRows.map((row) => row.number), sequenceQuickKind, note);
    setSequenceQuickSelected(new Set());
    setSequenceQuickDrafts({});
    setSequenceQuickBulkNote('');
  };
  // اللوحة تقفل لوحدها لما ميبقاش فيه ناقص من غير ملاحظة (بعد حفظ الأرقام) والتركيز يرجع لمكانه
  useEffect(() => {
    if (sequenceQuickPanelOpen && sequenceBadgeRows.length === 0) closeSequenceQuickPanel();
  }, [sequenceQuickPanelOpen, sequenceBadgeRows.length, closeSequenceQuickPanel]);
  // Esc يقفل اللوحة ويرجع التركيز لمكانه، والنقر بره يقفلها
  useEffect(() => {
    if (!sequenceQuickPanelOpen) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeSequenceQuickPanel();
    };
    const closeOnOutsideClick = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (sequenceQuickBadgeRef.current?.contains(target)) return;
      if (sequenceQuickPanelRef.current?.contains(target)) return;
      closeSequenceQuickPanel();
    };
    document.addEventListener('keydown', closeOnEscape);
    document.addEventListener('pointerdown', closeOnOutsideClick);
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('pointerdown', closeOnOutsideClick);
    };
  }, [sequenceQuickPanelOpen, closeSequenceQuickPanel]);
  // حذف الملاحظة: الرقم يرجع ناقص تاني
  const deleteSequenceNote = (number: number) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    const month = activeSequenceMonth;
    setData((prev) => {
      const notes: SequenceDocumentNotes = { ...(prev.sequenceDocumentNotes || {}) };
      delete notes[sequenceNoteKey(month, number)];
      return { ...prev, sequenceDocumentNotes: notes };
    });
  };
  // حذف سطر سيارة من ملاحظة الصيانة، ولو اتحذف آخر سطر الرقم يرجع ناقص
  const deleteSequenceNoteLine = (number: number, index: number) => {
    if (!canEditFleet) { notifyAccessDenied(); return; }
    const month = activeSequenceMonth;
    setData((prev) => {
      const notes: SequenceDocumentNotes = { ...(prev.sequenceDocumentNotes || {}) };
      const key = sequenceNoteKey(month, number);
      const current = notes[key];
      if (!current) return prev;
      const lines = (current.lines || []).filter((_, lineIndex) => lineIndex !== index);
      if (lines.length === 0) delete notes[key];
      else notes[key] = { ...current, note: maintenanceNoteSummary(lines), lines };
      return { ...prev, sequenceDocumentNotes: notes };
    });
  };
  // فتح/قفل قائمة سيارات ملاحظة الصيانة
  const toggleSequenceNoteExpanded = (number: number) => {
    setSequenceExpandedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(number)) next.delete(number); else next.add(number);
      return next;
    });
  };
  // التحديد الجماعي في فلتر الناقص
  const toggleSequenceRowSelection = (number: number) => {
    setSequenceSelected((prev) => {
      const next = new Set(prev);
      if (next.has(number)) next.delete(number); else next.add(number);
      return next;
    });
  };
  const toggleAllSequenceVisible = () => {
    setSequenceSelected((prev) => {
      if (sequenceAllVisibleSelected) {
        const next = new Set(prev);
        for (const row of sequenceVisibleMissingRows) next.delete(row.number);
        return next;
      }
      const next = new Set(prev);
      for (const row of sequenceVisibleMissingRows) next.add(row.number);
      return next;
    });
  };
  // فتح/قفل تفاصيل المكرر
  const toggleSequenceDuplicate = (number: number) => {
    setSequenceExpandedDuplicates((prev) => {
      const next = new Set(prev);
      if (next.has(number)) next.delete(number); else next.add(number);
      return next;
    });
  };

  // إلغاء التعديل والرجوع للمسودة أو حركة جديدة
  const cancelEdit = () => {
    setEditingEntryId(null);
    setEntryFormError('');
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    if (savedDraftBeforeEdit) {
      setEntryForm(savedDraftBeforeEdit);
      setSavedDraftBeforeEdit(null);
    } else {
      setEntryForm(f => ({ ...createEmptyEntryForm(), documentNumber: f.documentNumber }));
      setSavedDraftBeforeEdit(null);
    }
    setFuelAmountDraft('');
    setExpenseAmountDrafts(emptyExpenseInputs());
    setExpandedExpenseKey(null);
    setIsExpenseSectionExpanded(false);
    window.setTimeout(() => {
      if (expenseInputMode === 'smart') sbVehicleRef.current?.focus();
      else quickVehicleInputRef.current?.focus();
    }, 0);
  };

  // بحث برقم المستند
  const searchByDocNumber = (query: string) => {
    const q = query.trim().replace(/^0+/, '') || '0';
    const results = data.entries.filter(e => {
      const doc = (e.documentNumber || '').trim().replace(/^0+/, '') || '0';
      return doc === q;
    });
    if (results.length === 0) {
      setDocSearchError('لا يوجد مستند برقم ' + query.trim());
      setDocSearchResults([]);
    } else if (results.length === 1) {
      setDocSearchOpen(false);
      setDocSearchQuery('');
      setDocSearchError('');
      setDocSearchResults([]);
      if (editingEntryId) {
        const confirmed = window.confirm('في تعديل غير محفوظ. هل تريد تركه؟');
        if (!confirmed) return;
      }
      invokeEntry(results[0]);
    } else {
      setDocSearchResults(results);
      setDocSearchHighlight(0);
      setDocSearchError('');
    }
  };

  const flashAddedAmount = (target: string) => {
    if (amountFlashTimeoutRef.current !== null) window.clearTimeout(amountFlashTimeoutRef.current);
    setRecentlyAddedAmount({ target, token: ++amountFlashTokenRef.current });
    amountFlashTimeoutRef.current = window.setTimeout(() => {
      setRecentlyAddedAmount(null);
      amountFlashTimeoutRef.current = null;
    }, 1200);
  };

  const addFuelAmount = () => {
    const amount = parseSingleAmount(fuelAmountDraft.trim());
    if (amount === null || !fuelAmountDraft.trim()) {
      setNotice('أدخل مبلغًا واحدًا صحيحًا ثم اضغط إضافة');
      return;
    }
    setEntryForm((current) => ({ ...current, fuelActualValue: [...splitAmountExpression(current.fuelActualValue), String(amount)].join('+') }));
    flashAddedAmount(`fuel:${splitAmountExpression(entryForm.fuelActualValue).length}`);
    setFuelAmountDraft('');
    setNotice('');
  };

  const removeFuelAmount = (indexToRemove: number) => {
    setEntryForm((current) => ({ ...current, fuelActualValue: splitAmountExpression(current.fuelActualValue).filter((_, index) => index !== indexToRemove).join('+') }));
  };

  const addExpenseAmount = (key: keyof ExpenseBreakdown) => {
    const draft = expenseAmountDrafts[key].trim();
    const amount = parseSingleAmount(draft);
    if (amount === null || !draft) {
      setNotice('أدخل مبلغًا واحدًا صحيحًا ثم اضغط إضافة');
      return;
    }
    setEntryForm((current) => ({
      ...current,
      expenses: { ...current.expenses, [key]: [...splitAmountExpression(current.expenses[key]), String(amount)].join('+') },
    }));
    flashAddedAmount(`expense:${key}:${splitAmountExpression(entryForm.expenses[key]).length}`);
    setExpenseAmountDrafts((current) => ({ ...current, [key]: '' }));
    setNotice('');
  };

  const removeExpenseAmount = (key: keyof ExpenseBreakdown, indexToRemove: number) => {
    setEntryForm((current) => {
      const newExpenses = { ...current.expenses, [key]: splitAmountExpression(current.expenses[key]).filter((_, index) => index !== indexToRemove).join('+') };
      // تحديث snapshot ليكون متزامنًا مع الحالة الجديدة
      quickExpenseSnapshotRef.current = { ...newExpenses };
      return { ...current, expenses: newExpenses };
    });
  };

  const saveVehicle = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canEditFleet) return;
    const vehicle: Vehicle = {
      id: editingVehicleId || `v${Date.now()}`,
      name: vehicleForm.name.trim(),
      vehicleType: vehicleForm.vehicleType,
      plate: vehicleForm.plate.trim(),
      driver: vehicleForm.driver.trim(),
      openingOdometer: Number(vehicleForm.openingOdometer),
      kmPerLiter: Number(vehicleForm.kmPerLiter) > 0 ? 105 / Number(vehicleForm.kmPerLiter) : 5.25,
      fuelLitersPer105Km: Number(vehicleForm.kmPerLiter),
      fuelDistanceBaseKm: Number(vehicleForm.distanceBaseKm) > 0 ? Number(vehicleForm.distanceBaseKm) : 105,
    };
    setData((current) => ({ ...current, vehicles: editingVehicleId ? current.vehicles.map((item) => item.id === editingVehicleId ? vehicle : item) : [...current.vehicles, vehicle] }));
    if (editingVehicleId) recordAudit('edit', `السيارة ${vehicle.plate} (${vehicle.name})`);
    setVehicleDialog(false);
    setEditingVehicleId(null);
    setVehicleForm({ name: '', vehicleType: 'dmax', plate: '', driver: '', openingOdometer: '', kmPerLiter: '20', distanceBaseKm: '105' });
    setNotice(editingVehicleId ? 'تم تحديث بيانات السيارة' : 'تمت إضافة السيارة');
  };

  const openVehicleEditor = (vehicle: Vehicle) => {
    if (!canEditFleet) {
      notifyAccessDenied();
      return;
    }
    setEditingVehicleId(vehicle.id);
    setVehicleForm({ name: vehicle.name, vehicleType: vehicle.vehicleType || inferVehicleType(vehicle.name) || 'dmax', plate: vehicle.plate, driver: vehicle.driver, openingOdometer: String(vehicle.openingOdometer), kmPerLiter: String(vehicleFuelRate(vehicle)), distanceBaseKm: String(vehicleDistanceBase(vehicle)) });
    setVehicleDialog(true);
  };

  const downloadVehicleTemplate = () => {
    const rows = [
      ['رقم اللوحة', 'اسم السيارة', 'اسم السائق', 'بداية العداد', 'معدل الاستهلاك (كم/لتر)'],
      ...data.vehicles.map((vehicle) => [vehicle.plate, vehicle.name, vehicle.driver, vehicle.openingOdometer, vehicle.kmPerLiter]),
    ];
    const csv = `\uFEFF${rows.map((row) => row.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'قالب-سيارات-الشركة.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importVehicleTemplate = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!canEditFleet) return;
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    setIsImportingVehicles(true);
    try {
      const rows = parseCsvRows(await file.text());
      if (rows.length < 2) throw new Error('القالب لا يحتوي على صفوف سيارات.');

      const headers = rows[0].map((value) => value.trim());
      const requiredHeaders = ['رقم اللوحة', 'اسم السيارة', 'اسم السائق', 'بداية العداد', 'معدل الاستهلاك (كم/لتر)'];
      const missingHeaders = requiredHeaders.filter((header) => !headers.includes(header));
      if (missingHeaders.length) throw new Error(`القالب غير مطابق. الأعمدة الناقصة: ${missingHeaders.join('، ')}`);

      const column = (header: string) => headers.indexOf(header);
      const imported: Array<Omit<Vehicle, 'id'>> = [];
      const seenPlates = new Set<string>();
      const rowErrors: string[] = [];
      rows.slice(1).forEach((row, index) => {
        const plate = (row[column('رقم اللوحة')] || '').trim();
        const name = (row[column('اسم السيارة')] || '').trim();
        const driver = (row[column('اسم السائق')] || '').trim();
        const openingOdometerText = (row[column('بداية العداد')] || '').trim();
        const kmPerLiterText = (row[column('معدل الاستهلاك (كم/لتر)')] || '').trim();
        const openingOdometer = parseTemplateNumber(openingOdometerText);
        const kmPerLiter = parseTemplateNumber(kmPerLiterText);
        if (!plate && !name && !row.some((value) => value.trim())) return;

        const errors: string[] = [];
        if (!plate) errors.push('رقم اللوحة مطلوب');
        if (!name) errors.push('اسم السيارة مطلوب');
        if (!openingOdometerText || !Number.isFinite(openingOdometer) || openingOdometer < 0) errors.push('بداية العداد يجب أن تكون رقمًا غير سالب');
        if (!kmPerLiterText || !Number.isFinite(kmPerLiter) || kmPerLiter <= 0) errors.push('معدل الاستهلاك يجب أن يكون أكبر من صفر');
        if (errors.length) {
          rowErrors.push(`صف ${index + 2}: ${errors.join('، ')}`);
          return;
        }
        const normalizedPlate = plate.toLocaleLowerCase('ar-EG');
        if (seenPlates.has(normalizedPlate)) {
          rowErrors.push(`صف ${index + 2}: رقم اللوحة مكرر داخل الملف`);
          return;
        }
        seenPlates.add(normalizedPlate);
        imported.push({
          plate,
          name,
          driver,
          openingOdometer,
          kmPerLiter,
          fuelLitersPer105Km: 105 / kmPerLiter,
          fuelDistanceBaseKm: 105,
        });
      });

      if (rowErrors.length) throw new Error(`تعذر استيراد السيارات بسبب الأخطاء التالية:\n${rowErrors.join('\n')}`);
      if (!imported.length) throw new Error('لا توجد سيارات صالحة للاستيراد.');

      const existingPlates = new Set(data.vehicles.map((vehicle) => vehicle.plate.trim().toLocaleLowerCase('ar-EG')));
      const addedCount = imported.filter((vehicle) => !existingPlates.has(vehicle.plate.trim().toLocaleLowerCase('ar-EG'))).length;
      const updatedCount = imported.length - addedCount;
      setData((current) => {
        const vehicles = [...current.vehicles];
        imported.forEach((vehicle, index) => {
          const matchIndex = vehicles.findIndex((item) => item.plate.trim().toLocaleLowerCase('ar-EG') === vehicle.plate.trim().toLocaleLowerCase('ar-EG'));
          if (matchIndex >= 0) vehicles[matchIndex] = { ...vehicles[matchIndex], ...vehicle };
          else vehicles.push({ id: `v${Date.now()}-${index}`, ...vehicle, vehicleType: inferVehicleType(vehicle.name) });
        });
        return { ...current, vehicles };
      });
      setNotice(`تم استيراد ${imported.length} سيارة: إضافة ${addedCount} وتحديث ${updatedCount}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر استيراد الملف.');
    } finally {
      setIsImportingVehicles(false);
      input.value = '';
    }
  };

  const downloadAllVehicleTemplate = async (monthKey: string | null = null) => {
    if (data.vehicles.length === 0) {
      setNotice('أضف سيارة واحدة على الأقل قبل تنزيل القالب.');
      setNoticeIsError(true);
      return;
    }
    if (monthKey && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      throw new Error('اختيار شهر غير صالح للتنزيل.');
    }
    const templateEntries = monthKey
      ? data.entries.filter((entry) => entry.date.slice(0, 7) === monthKey)
      : data.entries;
    if (monthKey && templateEntries.length === 0) {
      setNoticeIsError(true);
      setNotice(`لا توجد حركات مسجلة في الشهر المختار (${monthKey}).`);
      return;
    }
    setIsDownloadingTemplate(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      if (!ExcelJS) {
        throw new Error('تعذر تحميل مكتبة Excel. تحقق من اتصال الإنترنت.');
      }
      const normalizedPlates = data.vehicles.map((vehicle) => vehicle.plate.trim().toLocaleLowerCase('ar-EG'));
      if (new Set(normalizedPlates).size !== normalizedPlates.length) {
        throw new Error('لا يمكن إنشاء القائمة المنسدلة لوجود أرقام لوحات مكررة. صحح أرقام اللوحات أولًا.');
      }
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'مراقبة سيارات شركة أبو غالي';
      workbook.subject = 'قالب بيانات ومصروفات جميع السيارات';
      workbook.calcProperties.fullCalcOnLoad = true;

      const vehicleSheet = workbook.addWorksheet('بيانات السيارات', { views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 1 }] });
      const vehicleHeaders = ['معرف السيارة', 'اللوحة', 'اسم السيارة', 'السائق', 'بداية العداد', 'معدل الاستهلاك (كم/لتر)', 'القراءة السابقة الافتراضية'];
      vehicleSheet.columns = [24, 20, 26, 24, 18, 24, 26].map((width) => ({ width }));
      vehicleSheet.addRow(vehicleHeaders);
      data.vehicles.forEach((vehicle) => {
        const latestReading = summaries.find((summary) => summary.vehicle.id === vehicle.id)?.lastOdometer ?? vehicle.openingOdometer;
        vehicleSheet.addRow([
          vehicle.id, vehicle.plate, vehicle.name, vehicle.driver, vehicle.openingOdometer, vehicle.kmPerLiter, latestReading,
        ]);
      });
      const vehicleHeader = vehicleSheet.getRow(1);
      vehicleHeader.height = 34;
      vehicleHeader.eachCell((cell) => {
        cell.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B64' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
      for (let rowNumber = 2; rowNumber <= vehicleSheet.rowCount; rowNumber += 1) {
        [4, 5, 6].forEach((columnNumber) => {
          const cell = vehicleSheet.getRow(rowNumber).getCell(columnNumber);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
          cell.border = { top: { style: 'thin', color: { argb: 'FFB38F00' } }, bottom: { style: 'thin', color: { argb: 'FFB38F00' } }, left: { style: 'thin', color: { argb: 'FFB38F00' } }, right: { style: 'thin', color: { argb: 'FFB38F00' } } };
        });
      }
      [1, 2, 3].forEach((columnNumber) => {
        const column = vehicleSheet.getColumn(columnNumber);
        column.hidden = true;
        column.width = 0.01;
      });
    vehicleSheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: data.vehicles.length + 1, column: vehicleHeaders.length } };
    workbook.definedNames.add(`'بيانات السيارات'!$B$2:$B$${data.vehicles.length + 1}`, 'VehiclePlates');

    const entryHeaders = [
      'معرف السيارة', 'اللوحة', 'معرف الحركة', 'رقم المستند', 'التاريخ', 'السائق', 'المسار',
      'قراءة سابقة', 'قراءة حالية', 'التموين الفعلي',
      ...expenseFields.map((field) => compactExpenseHeaders[field.key]), 'ملاحظات',
    ];
    const entryInputColumns = new Set([4, 5, 6, 7, 9]);
    for (let columnNumber = 10; columnNumber <= entryHeaders.length; columnNumber += 1) {
      entryInputColumns.add(columnNumber);
    }
    const entryColumnWidths = [24, 20, 25, 18, 16, 22, 24, 18, 18, 24, ...expenseFields.map(() => 18), 28];
    const usedVehicleSheetNames = new Set(['بيانات السيارات'.toLocaleLowerCase('ar-EG')]);
    data.vehicles.forEach((vehicle) => {
      const entrySheet = workbook.addWorksheet(createVehicleWorksheetName(vehicle.plate, usedVehicleSheetNames), {
        views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 4, xSplit: 3 }],
      });
      entrySheet.columns = entryColumnWidths.map((width) => ({ width }));
      entrySheet.mergeCells(1, 1, 1, entryHeaders.length);
      entrySheet.getCell(1, 1).value = `سجل السيارة - ${vehicle.plate} - ${vehicle.name}`;
      entrySheet.getCell(1, 1).font = { name: 'Arial', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
      entrySheet.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B64' } };
      entrySheet.getCell(1, 1).alignment = { horizontal: 'center', vertical: 'middle' };
      entrySheet.getRow(1).height = 34;
      entrySheet.addRow(['معرف السيارة', vehicle.id, 'رقم اللوحة', vehicle.plate, 'اسم السيارة', vehicle.name]);
      entrySheet.addRow(['معدل الاستهلاك (كم/لتر)', vehicle.kmPerLiter, 'بداية العداد', vehicle.openingOdometer, 'القراءة السابقة الافتراضية', summaries.find((summary) => summary.vehicle.id === vehicle.id)?.lastOdometer ?? vehicle.openingOdometer]);
      entrySheet.mergeCells(3, 7, 3, entryHeaders.length);
      entrySheet.getCell(3, 7).value = 'الورقة خاصة بهذه السيارة. اختر رقم اللوحة في صف جديد، وسيظهر معرّف السيارة والعداد السابق تلقائيًا.';
      entrySheet.getCell(3, 7).font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF52675E' } };
      entrySheet.getCell(3, 7).alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
      entrySheet.getRow(3).height = 28;
      entrySheet.addRow(entryHeaders);
      const entryHeader = entrySheet.getRow(4);
      entryHeader.height = 42;
      entryHeader.eachCell((cell) => {
        cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF247C73' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
      const vehicleEntries = templateEntries
        .filter((entry) => entry.vehicleId === vehicle.id)
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date));
      vehicleEntries.forEach((entry) => {
        entrySheet.addRow([
          vehicle.id, vehicle.plate, entry.id, entry.documentNumber || '', new Date(`${entry.date}T00:00:00`),
          entry.driver || vehicle.driver, entry.route || '', entry.startOdometer, entry.currentOdometer,
          entryFuelCost(entry), ...expenseFields.map((field) => entry.expenses?.[field.key] || 0), entry.note || '',
        ]);
      });
      for (let index = 0; index < 10; index += 1) entrySheet.addRow([null, vehicle.plate]);
      for (let rowNumber = 5; rowNumber <= entrySheet.rowCount; rowNumber += 1) {
        const row = entrySheet.getRow(rowNumber);
        row.getCell(2).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: ['=VehiclePlates'],
          showErrorMessage: true,
          errorTitle: 'رقم لوحة غير موجود',
          error: 'اختر رقم لوحة من السيارات المسجلة في ورقة بيانات السيارات.',
          showInputMessage: true,
          promptTitle: 'اختيار السيارة',
          prompt: 'سيظهر معرّف السيارة والعداد السابق تلقائيًا.',
        };
        if (row.getCell(3).value === null || row.getCell(3).value === undefined) {
          row.getCell(1).value = {
            formula: `IF(B${rowNumber}="","",IFERROR(INDEX('بيانات السيارات'!$A$2:$A$${data.vehicles.length + 1},MATCH(B${rowNumber},'بيانات السيارات'!$B$2:$B$${data.vehicles.length + 1},0)),""))`,
          };
          const previousRowsEnd = rowNumber - 1;
          const previousReadingFormula = previousRowsEnd >= 5
            ? `IFERROR(LOOKUP(2,1/(($B$5:B${previousRowsEnd}=B${rowNumber})*($I$5:I${previousRowsEnd}<>"")),$I$5:I${previousRowsEnd}),VLOOKUP(B${rowNumber},'بيانات السيارات'!$B$2:$G$${data.vehicles.length + 1},6,FALSE))`
            : `VLOOKUP(B${rowNumber},'بيانات السيارات'!$B$2:$G$${data.vehicles.length + 1},6,FALSE)`;
          row.getCell(8).value = { formula: `IF(B${rowNumber}="","",IFERROR(${previousReadingFormula},""))` };
        }
        entryInputColumns.forEach((columnNumber) => {
          const cell = row.getCell(columnNumber);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
          cell.border = { top: { style: 'thin', color: { argb: 'FFB38F00' } }, bottom: { style: 'thin', color: { argb: 'FFB38F00' } }, left: { style: 'thin', color: { argb: 'FFB38F00' } }, right: { style: 'thin', color: { argb: 'FFB38F00' } } };
        });
      }
      [1, 2, 3].forEach((columnNumber) => {
        const column = entrySheet.getColumn(columnNumber);
        column.hidden = true;
        column.width = 0.01;
      });
      entrySheet.getColumn(5).numFmt = 'yyyy-mm-dd';
      entrySheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: entrySheet.rowCount, column: entryHeaders.length } };
    });
    const buffer = await workbook.xlsx.writeBuffer();
    const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = monthKey ? `قالب-جميع-السيارات-${monthKey}.xlsx` : 'قالب-جميع-السيارات.xlsx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setNoticeIsError(true);
      setNotice(error instanceof Error ? error.message : 'تعذر تنزيل قالب جميع السيارات.');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const openAllTemplateDownloadDialog = () => {
    const currentYearText = String(new Date().getFullYear());
    setAllTemplateScope('month');
    setAllTemplateMonthIndex(new Date().getMonth());
    setAllTemplateYear(allTemplateYears.includes(currentYearText) ? currentYearText : allTemplateYears[0] ?? currentYearText);
    setIsAllTemplateDownloadOpen(true);
  };

  const runAllVehicleTemplateDownload = () => {
    const monthKey = allTemplateScope === 'month' && /^\d{4}$/.test(allTemplateYear)
      ? `${allTemplateYear}-${String(allTemplateMonthIndex + 1).padStart(2, '0')}`
      : null;
    setIsAllTemplateDownloadOpen(false);
    void downloadAllVehicleTemplate(monthKey).catch((error: unknown) => {
      setNoticeIsError(true);
      setNotice(error instanceof Error ? `تعذر تنزيل قالب جميع السيارات: ${error.message}` : 'تعذر تنزيل قالب جميع السيارات.');
    });
  };

  const importAllVehicleTemplate = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!canEditFleet) return;
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setIsImportingAllVehicleData(true);
    setNoticeIsError(false);
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error('قالب جميع السيارات يجب أن يكون بصيغة Excel (.xlsx).');
      const ExcelJS = (await import('exceljs')).default;
      if (!ExcelJS) {
        throw new Error('تعذر تحميل مكتبة Excel. تحقق من اتصال الإنترنت.');
      }
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await file.arrayBuffer());
      const vehicleSheet = workbook.getWorksheet('بيانات السيارات');
      if (!vehicleSheet) throw new Error('لم أجد ورقة «بيانات السيارات» في الملف.');

      const excelCellToString = (value: any): string => {
        if (value === null || value === undefined) return '';
        if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
        if (typeof value === 'object') {
          if ('result' in value) return excelCellToString(value.result);
          if ('richText' in value) return value.richText.map((part: any) => part.text).join('');
          if ('text' in value) return String(value.text ?? '');
          return '';
        }
        return String(value);
      };

      const worksheetToRows = (worksheet: any) => {
        const rows: string[][] = [];
        worksheet.eachRow({ includeEmpty: true }, (row: any) => {
          rows.push(Array.from({ length: worksheet.columnCount }, (_, index) => excelCellToString(row.getCell(index + 1).value)));
        });
        return rows;
      };

      const vehicleRows = worksheetToRows(vehicleSheet);
      const vehicleHeaders = normalizeTemplateHeaders(vehicleRows[0] || []);
      const requiredVehicleHeaders = ['رقم اللوحة', 'اسم السيارة', 'اسم السائق', 'بداية العداد', 'معدل الاستهلاك (كم/لتر)'];
      const missingVehicleHeaders = requiredVehicleHeaders.filter((header) => !vehicleHeaders.includes(header));
      if (missingVehicleHeaders.length) throw new Error(`أعمدة بيانات السيارات الناقصة: ${missingVehicleHeaders.join('، ')}`);
      const requiredEntryHeaders = [
        'رقم اللوحة', 'معرف الحركة', 'التاريخ', 'اسم السائق', 'خط السير',
        'القراءة السابقة', 'القراءة الحالية', 'مصروف الوقود الفعلي (جنيه)', 'التفصيل',
        ...expenseFields.map((field) => `${field.label} (جنيه)`),
      ];

      const normalizePlate = (plate: string) => plate.trim().toLocaleLowerCase('ar-EG');
      const vehiclesByPlate = new Map(data.vehicles.map((vehicle) => [normalizePlate(vehicle.plate), vehicle]));
      const importedVehicles = new Map<string, Vehicle>();
      const seenVehicleIds = new Set<string>();
      for (const [index, row] of vehicleRows.slice(1).entries()) {
        const value = (header: string) => (row[vehicleHeaders.indexOf(header)] || '').trim();
        const plate = value('رقم اللوحة');
        if (!plate && !row.some((cell) => cell.trim())) continue;
        const lineNumber = index + 2;
        const existing = vehiclesByPlate.get(normalizePlate(plate));
        if (!existing) {
          throw new Error(`ورقة السيارات، صف ${lineNumber}: رقم اللوحة غير موجود`);
        }
        if (seenVehicleIds.has(existing.id)) {
          throw new Error(`ورقة السيارات، صف ${lineNumber}: رقم اللوحة مكرر`);
        }
        seenVehicleIds.add(existing.id);
        const name = value('اسم السيارة');
        const driver = value('اسم السائق');
        const openingText = value('بداية العداد');
        const rateText = value('معدل الاستهلاك (كم/لتر)');
        const openingOdometer = parseTemplateNumber(openingText);
        const kmPerLiter = parseTemplateNumber(rateText);
        const errors: string[] = [];
        if (!name) errors.push('اسم السيارة مطلوب');
        if (!openingText || !Number.isFinite(openingOdometer) || openingOdometer < 0) errors.push('بداية العداد غير صحيحة');
        if (!rateText || !Number.isFinite(kmPerLiter) || kmPerLiter <= 0) errors.push('معدل الاستهلاك يجب أن يكون أكبر من صفر');
        if (errors.length) {
          throw new Error(`ورقة السيارات، صف ${lineNumber}: ${errors.join('، ')}`);
        }
        importedVehicles.set(existing.id, {
          ...existing, plate, name, driver, openingOdometer, kmPerLiter,
        });
      }
      const missingVehicle = data.vehicles.find((vehicle) => !importedVehicles.has(vehicle.id));
      if (missingVehicle) throw new Error(`القالب لا يحتوي على بيانات السيارة ذات اللوحة ${missingVehicle.plate}`);

      const existingEntriesById = new Map(data.entries.map((entry) => [entry.id, entry]));
      const seenEntryIds = new Set<string>();
      const importedEntries: FuelEntry[] = [];
      let skippedRows = 0;
      const vehicleSheets = workbook.worksheets.filter((sheet) => sheet !== vehicleSheet);
      const seenSheetVehicleIds = new Set<string>();
      for (const sheet of vehicleSheets) {
        const rows = worksheetToRows(sheet);
        const metadata = rows[1] || [];
        const plate = metadata[3]?.trim() || '';
        const existingVehicle = vehiclesByPlate.get(normalizePlate(plate));
        const vehicleId = existingVehicle?.id || '';
        const vehicle = vehicleId ? importedVehicles.get(vehicleId) : undefined;
        if (normalizeTemplateHeader(metadata[2] || '') !== 'رقم اللوحة' || !plate || !vehicle || !existingVehicle) {
          throw new Error(`ورقة «${sheet.name}»: رقم اللوحة غير صحيح أو لا يطابق ورقة بيانات السيارات`);
        }
        if (seenSheetVehicleIds.has(vehicleId)) {
          throw new Error(`ورقة «${sheet.name}»: يوجد أكثر من ورقة للسيارة نفسها`);
        }
        seenSheetVehicleIds.add(vehicleId);

        const entryHeaderIndex = rows.findIndex((row) => {
          const headers = normalizeTemplateHeaders(row);
          return headers.includes('معرف الحركة') && headers.includes('التاريخ');
        });
        if (entryHeaderIndex < 0) {
          throw new Error(`ورقة «${sheet.name}»: لم أجد عناوين سجل الحركات`);
        }
        const entryHeaders = normalizeTemplateHeaders(rows[entryHeaderIndex]);
        const missingEntryHeaders = requiredEntryHeaders.filter((header) => !entryHeaders.includes(header));
        if (missingEntryHeaders.length) {
          throw new Error(`ورقة «${sheet.name}»: الأعمدة الناقصة ${missingEntryHeaders.join('، ')}`);
        }
        const column = (header: string) => entryHeaders.indexOf(header);
        for (const [index, row] of rows.slice(entryHeaderIndex + 1).entries()) {
          const value = (header: string) => (row[column(header)] || '').trim();
          const dateText = value('التاريخ');
          const startText = value('القراءة السابقة');
          const currentText = value('القراءة الحالية');
          const hasMovementData = [
            'معرف الحركة', 'رقم المستند', 'التاريخ', 'اسم السائق', 'خط السير', 'القراءة السابقة',
            'القراءة الحالية', 'مصروف الوقود الفعلي (جنيه)', 'التفصيل',
            ...expenseFields.map((field) => `${field.label} (جنيه)`),
          ].some((header) => value(header) !== '');
          if (!hasMovementData) continue;
          if (!dateText || !startText || !currentText) {
            skippedRows += 1;
            continue;
          }
          const lineNumber = index + entryHeaderIndex + 2;
          const rowVehicleId = vehicleId;
          const rowVehicle = vehicle;
          const rowPlate = value('رقم اللوحة');
          const errors: string[] = [];
          if (rowPlate && normalizePlate(rowPlate) !== normalizePlate(rowVehicle.plate)) errors.push('رقم اللوحة لا تطابق هذه الورقة');
          const date = normalizeTemplateDate(dateText);
          if (!date) errors.push('التاريخ غير صحيح');
          const start = parseTemplateNumber(startText);
          const current = parseTemplateNumber(currentText);
          if (!Number.isFinite(start) || start < 0) errors.push('القراءة السابقة غير صحيحة');
          if (!Number.isFinite(current) || current < 0 || current < start) errors.push('القراءة الحالية يجب أن تكون أكبر من أو تساوي القراءة السابقة');
          const fuelText = value('مصروف الوقود الفعلي (جنيه)');
          const actualFuelValue = fuelText ? parseTemplateNumber(fuelText) : 0;
          if (!Number.isFinite(actualFuelValue) || actualFuelValue < 0) errors.push('مصروف الوقود غير صحيح');
          const expenses = {} as ExpenseBreakdown;
          expenseFields.forEach((field) => {
            const rawAmount = value(`${field.label} (جنيه)`);
            const amount = rawAmount ? parseTemplateNumber(rawAmount) : 0;
            if (!Number.isFinite(amount) || amount < 0) errors.push(`${field.label} غير صحيح`);
            else expenses[field.key] = Math.round(amount);
          });
          const suppliedId = value('معرف الحركة');
          const oldEntry = suppliedId ? existingEntriesById.get(suppliedId) : undefined;
          if (oldEntry && oldEntry.vehicleId !== rowVehicleId) errors.push('معرف الحركة تابع لسيارة أخرى');
          if (!value('رقم المستند') && !oldEntry?.documentNumber) errors.push('رقم المستند مطلوب');
          if (suppliedId && seenEntryIds.has(suppliedId)) errors.push('معرف الحركة مكرر داخل الملف');
          if (errors.length) {
            throw new Error(`ورقة «${sheet.name}»، صف ${lineNumber}: ${errors.join('، ')}`);
          }
          if (suppliedId) seenEntryIds.add(suppliedId);
          const id = oldEntry ? suppliedId : `e${Date.now()}-${lineNumber}-${rowVehicleId}`;
          const liters = litersForDistance(rowVehicle, current - start);
          const allowancePricePerLiter = oldEntry?.allowancePricePerLiter ?? fuelAllowanceRate(data);
          importedEntries.push({
            id, vehicleId: rowVehicleId, date: date || '', startOdometer: start, currentOdometer: current, liters,
            allowancePricePerLiter,
            pricePerLiter: liters > 0 ? actualFuelValue / liters : 0, fuelActualValue: actualFuelValue,
            driver: value('اسم السائق'), route: value('خط السير'),
            allowanceValue: allowanceCost(liters, allowancePricePerLiter), expenses, note: value('التفصيل'),
            documentNumber: value('رقم المستند') || oldEntry?.documentNumber || '',
          });
        }
      }
      const missingVehicleSheet = data.vehicles.find((vehicle) => !seenSheetVehicleIds.has(vehicle.id));
      if (missingVehicleSheet) throw new Error(`القالب لا يحتوي على ورقة مستقلة للسيارة ذات اللوحة ${missingVehicleSheet.plate}`);

      const importedById = new Map(importedEntries.map((entry) => [entry.id, entry]));
      const currentEntryIds = new Set(data.entries.map((entry) => entry.id));
      const entries = data.entries.map((entry) => importedById.get(entry.id) || entry);
      importedEntries.forEach((entry) => { if (!currentEntryIds.has(entry.id)) entries.push(entry); });
      const nextData: FleetData = {
        ...data,
        vehicles: data.vehicles.map((vehicle) => importedVehicles.get(vehicle.id) || vehicle),
        entries,
      };
      const previousLocalData = localStorage.getItem(STORAGE_KEY);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextData));
      try {
        const result = await saveFleetDataWithConflictCheck(nextData);
        if (result.status === 'conflict') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          setCloudSyncState('conflict');
          setConflictRemoteFleetTime(result.remoteUpdatedAt ?? null);
          throw new Error('يوجد نسخة أحدث للبيانات على السحابة من جهاز آخر ونسختك مختلفة عنها. لم يتم الاستيراد ولم تُمس السحابة. صدّر نسخة احتياطية JSON ثم أعد تحميل الصفحة لاسترجاع النسخة الأحدث ثم حاول مجدداً.');
        }
        if (result.status === 'network-error') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          throw new Error(`فشل حفظ الاستيراد في السحابة ولم تُعتمد التغييرات: ${result.error instanceof Error ? result.error.message : 'خطأ غير معروف'}`);
        }
        cloudFleetFingerprintRef.current = result.newFingerprint;
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(nextData);
        latestFleetSyncTimeRef.current = new Date().toISOString();
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('يوجد نسخة أحدث'))) {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
        }
        throw error;
      }
      setData(nextData);
      setNoticeIsError(false);
      setNotice(`تم استيراد ${importedVehicles.size} سيارة و${importedEntries.length} حركة. تم تخطي ${skippedRows} صفوف غير مكتملة. تم ربط كل حركة بمعرف السيارة ورقم لوحتها.`);
    } catch (error) {
      setNoticeIsError(true);
      setNotice(error instanceof Error ? error.message : 'تعذر استيراد ملف جميع السيارات.');
    } finally {
      setIsImportingAllVehicleData(false);
      input.value = '';
    }
  };

  const downloadSelectedVehicleTemplate = async () => {
    if (!selectedSummary) return;
    console.info('Exporting Single Vehicle Template');
    setIsDownloadingTemplate(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      if (!ExcelJS) {
        setNoticeIsError(true);
        setNotice('تعذر تحميل مكتبة Excel. تحقق من اتصال الإنترنت.');
        return;
      }
      const workbook = new ExcelJS.Workbook();
    workbook.creator = 'مراقبة سيارات شركة أبو غالي';
    workbook.subject = `قالب مصروفات السيارة ${selectedSummary.vehicle.plate}`;
    workbook.calcProperties.fullCalcOnLoad = true;
    const info = workbook.addWorksheet('بيانات السيارة', { views: [{ rightToLeft: true, showGridLines: false }] });
    info.columns = Array.from({ length: 6 }, () => ({ width: 22 }));
    info.mergeCells('A1:F1');
    info.getCell('A1').value = `قالب مصروفات السيارة - ${selectedSummary.vehicle.plate}`;
    info.getCell('A1').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
    info.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B64' } };
    info.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    info.getRow(1).height = 34;
    const infoRows: Array<[string, string | number, string, string | number, string, string | number]> = [
      ['اللوحة', selectedSummary.vehicle.plate, 'اسم السيارة', selectedSummary.vehicle.name, 'السائق', selectedSummary.vehicle.driver],
      ['بداية العداد', selectedSummary.vehicle.openingOdometer, 'معدل الاستهلاك (كم/لتر)', selectedSummary.vehicle.kmPerLiter, 'سعر التموين (جنيه/لتر)', fuelAllowanceRate(data)],
    ];
    infoRows.forEach((values, rowIndex) => {
      const row = info.getRow(rowIndex + 3);
      values.forEach((value, columnIndex) => {
        const cell = row.getCell(columnIndex + 1);
        cell.value = value;
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = { top: { style: 'thin', color: { argb: 'FFBAC8C3' } }, bottom: { style: 'thin', color: { argb: 'FFBAC8C3' } }, left: { style: 'thin', color: { argb: 'FFBAC8C3' } }, right: { style: 'thin', color: { argb: 'FFBAC8C3' } } };
        if (columnIndex % 2 === 0) {
          cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF304A41' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5EEE8' } };
        } else {
          cell.font = { name: 'Arial', size: 11, color: { argb: 'FF172C32' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F9F6' } };
        }
      });
      row.height = 25;
    });
    info.mergeCells('A6:F6');
    info.getCell('A6').value = 'أدخل البيانات في الخانات الملونة بصفحة سجل السيارة. الأعمدة المحسوبة تتحدث تلقائيًا عند فتح الملف في Excel.';
    info.getCell('A6').font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF64766D' } };
    info.getCell('A6').alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
    info.getRow(6).height = 30;

    const sheet = workbook.addWorksheet('سجل السيارة', { views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 4, xSplit: 3 }] });
    const headers = [
      'معرف الحركة', 'رقم اللوحة', 'اسم السيارة', 'رقم المستند', 'التاريخ', 'اسم السائق', 'خط السير',
      'القراءة السابقة', 'القراءة الحالية', 'مصروف الوقود الفعلي (جنيه)',
      ...expenseFields.map((field) => `${field.label} (جنيه)`), 'التفصيل',
    ];
    const hiddenColumns = new Set([1, 2, 3, 10, 11, 12, 14, 15, headers.length]);
    const inputColumns = new Set([4, 5, 6, 7, 8, 9, 13, 16 + expenseFields.length]);
    expenseFields.forEach((_, index) => inputColumns.add(16 + index));
    sheet.columns = [12, 17, 22, 18, 15, 20, 25, 17, 17, 15, 20, 24, 24, 20, 19, ...expenseFields.map(() => 17), 26, 26]
      .map((width, index) => ({ width, hidden: hiddenColumns.has(index + 1) }));
    const headerRow = sheet.addRow(headers);
    headerRow.height = 42;
    headerRow.eachCell((cell) => {
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF247C73' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = { top: { style: 'thin', color: { argb: 'FFB7C7C1' } }, bottom: { style: 'thin', color: { argb: 'FFB7C7C1' } }, left: { style: 'thin', color: { argb: 'FFB7C7C1' } }, right: { style: 'thin', color: { argb: 'FFB7C7C1' } } };
    });

    const movementRows = selectedEntries;
    const rowCount = Math.max(movementRows.length, 40);
    for (let index = 0; index < rowCount; index += 1) {
      const entry = movementRows[index];
      const rowNumber = index + 5;
      const expenses = entry?.expenses || {};
      const values: any[] = [
        entry?.id || '', selectedSummary.vehicle.plate, selectedSummary.vehicle.name,
        entry?.documentNumber || '', entry ? new Date(`${entry.date}T00:00:00`) : null,
        entry?.driver || selectedSummary.vehicle.driver, entry?.route || '',
        entry?.startOdometer ?? (index === 0 ? selectedSummary.lastOdometer : null), entry?.currentOdometer ?? null,
        { formula: `IF(OR(H${rowNumber}="",I${rowNumber}=""),"",MAX(0,I${rowNumber}-H${rowNumber}))` },
        { formula: `IF(OR(J${rowNumber}="",'بيانات السيارة'!$D$4<=0),"",J${rowNumber}/'بيانات السيارة'!$D$4)` },
        { formula: `IF(K${rowNumber}="","",ROUND(K${rowNumber}*'بيانات السيارة'!$F$4,0))` },
        entry ? entryFuelCost(entry) : null,
        { formula: `IF(M${rowNumber}="","",M${rowNumber}-L${rowNumber})` },
        { formula: `IF(N${rowNumber}="","",SUM($N$5:N${rowNumber}))` },
        ...expenseFields.map((field) => entry ? Math.round(expenses[field.key] || 0) : null),
        entry?.note || '',
        { formula: `IF(COUNTA(M${rowNumber},P${rowNumber}:AA${rowNumber})=0,"",ROUND(SUM(M${rowNumber},P${rowNumber}:AA${rowNumber}),0))` },
      ];
      const row = sheet.addRow(values);
      row.height = 25;
      row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
        cell.font = { name: 'Arial', size: 10, color: { argb: 'FF263A34' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = { bottom: { style: 'hair', color: { argb: 'FFD7E0DA' } }, left: { style: 'hair', color: { argb: 'FFE0E6E1' } }, right: { style: 'hair', color: { argb: 'FFE0E6E1' } } };
        const calculated = [10, 11, 12, 14, 15, headers.length].includes(columnNumber);
        if (inputColumns.has(columnNumber)) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
          cell.border = { top: { style: 'thin', color: { argb: 'FFB38F00' } }, bottom: { style: 'thin', color: { argb: 'FFB38F00' } }, left: { style: 'thin', color: { argb: 'FFB38F00' } }, right: { style: 'thin', color: { argb: 'FFB38F00' } } };
        } else if (calculated) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7EEE9' } };
        }
        if (columnNumber === 5) cell.numFmt = 'yyyy-mm-dd';
        if ([12, 13, 14, 15, headers.length].includes(columnNumber)) cell.numFmt = '#,##0 "جنيه"';
        if ([8, 9, 10].includes(columnNumber)) cell.numFmt = '#,##0';
        if (columnNumber === 11) cell.numFmt = '0.0';
      });
    }
    for (let rowNumber = 5; rowNumber <= sheet.rowCount; rowNumber += 1) {
      inputColumns.forEach((columnNumber) => {
        const cell = sheet.getRow(rowNumber).getCell(columnNumber);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        cell.border = { top: { style: 'thin', color: { argb: 'FFB38F00' } }, bottom: { style: 'thin', color: { argb: 'FFB38F00' } }, left: { style: 'thin', color: { argb: 'FFB38F00' } }, right: { style: 'thin', color: { argb: 'FFB38F00' } } };
      });
    }
    hiddenColumns.forEach((columnNumber) => {
      const column = sheet.getColumn(columnNumber);
      column.hidden = true;
      column.width = 0.01;
    });
    [1, 2, 3].forEach((columnNumber) => {
      const column = sheet.getColumn(columnNumber);
      column.hidden = true;
      column.width = 0.01;
    });
    sheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: headers.length } };
    sheet.getColumn(5).numFmt = 'yyyy-mm-dd';

    const buffer = await workbook.xlsx.writeBuffer();
    const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `سجل السيارة ${selectedSummary.vehicle.plate.replace(/[\\/:*?"<>|\s]+/g, '-')}.xlsx`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setNoticeIsError(true);
      setNotice(error instanceof Error ? error.message : 'تعذر تنزيل قالب السيارة.');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const importSelectedVehicleTemplate = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!canEditFleet) return;
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || !selectedSummary) return;
    const vehicle = selectedSummary.vehicle;
    setIsImportingVehicleHistory(true);
    try {
      let rows: string[][];
      let vehicleInfoRows: string[][] | undefined;
      if (/\.xlsx$/i.test(file.name)) {
        const ExcelJS = (await import('exceljs')).default;
        if (!ExcelJS) {
          throw new Error('تعذر تحميل مكتبة Excel. تحقق من اتصال الإنترنت.');
        }
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await file.arrayBuffer());
        const infoSheet = workbook.getWorksheet('بيانات السيارة');
        const worksheet = workbook.getWorksheet('سجل السيارة');
        if (!worksheet) throw new Error('لم أجد ورقة سجل السيارة داخل ملف Excel.');

        const excelCellToString = (value: any): string => {
          if (value === null || value === undefined) return '';
          if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
          if (typeof value === 'object') {
            if ('result' in value) return excelCellToString(value.result);
            if ('richText' in value) return value.richText.map((part: any) => part.text).join('');
            if ('text' in value) return String(value.text ?? '');
            return '';
          }
          return String(value);
        };

        const worksheetToRows = (worksheet: any) => {
          const rows: string[][] = [];
          worksheet.eachRow({ includeEmpty: true }, (row: any) => {
            rows.push(Array.from({ length: worksheet.columnCount }, (_, index) => excelCellToString(row.getCell(index + 1).value)));
          });
          return rows;
        };

        rows = worksheetToRows(worksheet);
        if (infoSheet) vehicleInfoRows = worksheetToRows(infoSheet);
      } else {
        rows = parseCsvRows(await file.text());
      }
      const headerRowIndex = rows.findIndex((row) => {
        const normalized = normalizeTemplateHeaders(row);
        return normalized.includes('معرف الحركة')
          && normalized.includes('رقم اللوحة')
          && normalized.includes('التاريخ');
      });
      if (headerRowIndex < 0) throw new Error('لم أجد صف عناوين قالب الحركات.');
      const headers = normalizeTemplateHeaders(rows[headerRowIndex]);
      const required = [
        'معرف الحركة', 'رقم اللوحة', 'التاريخ', 'اسم السائق', 'خط السير',
        'القراءة السابقة', 'القراءة الحالية', 'مصروف الوقود الفعلي (جنيه)', 'التفصيل',
        ...expenseFields.map((field) => `${field.label} (جنيه)`),
      ];
      const missing = required.filter((header) => !headers.includes(header));
      if (missing.length) throw new Error(`القالب غير مطابق. الأعمدة الناقصة: ${missing.join('، ')}`);
      const column = (header: string) => headers.indexOf(header);
      const oldEntries = data.entries.filter((entry) => entry.vehicleId === vehicle.id);
      const oldIds = new Set(oldEntries.map((entry) => entry.id));
      const seenIds = new Set<string>();
      const usedIds = new Set(data.entries.map((entry) => entry.id));
      const imported: FuelEntry[] = [];
      const errors: string[] = [];
      let skippedRows = 0;
      let importedVehicle = vehicle;

      if (vehicleInfoRows) {
        const info = vehicleInfoRows[2] || [];
        const settings = vehicleInfoRows[3] || [];
        const rowErrors: string[] = [];
        if (normalizeTemplateHeader(info[0] || '') !== 'رقم اللوحة' || info[2]?.trim() !== 'اسم السيارة' || normalizeTemplateHeader(info[4] || '') !== 'اسم السائق'
          || settings[0]?.trim() !== 'بداية العداد' || settings[2]?.trim() !== 'معدل الاستهلاك (كم/لتر)') {
          rowErrors.push('ورقة بيانات السيارة لا تطابق القالب المعتمد');
        }
        const importedPlate = (info[1] || '').trim();
        const importedName = (info[3] || '').trim();
        const openingOdometerText = (settings[1] || '').trim();
        const kmPerLiterText = (settings[3] || '').trim();
        const openingOdometer = parseTemplateNumber(openingOdometerText);
        const kmPerLiter = parseTemplateNumber(kmPerLiterText);
        if (importedPlate.toLocaleLowerCase('ar-EG') !== vehicle.plate.trim().toLocaleLowerCase('ar-EG')) {
          rowErrors.push(`رقم اللوحة يجب أن يطابق السيارة المحددة (${vehicle.plate})`);
        }
        if (!importedName) rowErrors.push('اسم السيارة مطلوب في ورقة بيانات السيارة');
        if (!openingOdometerText || !Number.isFinite(openingOdometer) || openingOdometer < 0) rowErrors.push('بداية العداد يجب أن تكون رقمًا صحيحًا غير سالب');
        if (!kmPerLiterText || !Number.isFinite(kmPerLiter) || kmPerLiter <= 0) rowErrors.push('معدل الاستهلاك يجب أن يكون أكبر من صفر');
        if (rowErrors.length) throw new Error(`خطأ في بيانات السيارة: ${rowErrors.join('، ')}`);
        importedVehicle = {
          ...vehicle,
          plate: importedPlate,
          name: importedName,
          driver: (info[5] || '').trim(),
          openingOdometer,
          kmPerLiter,
        };
      }

      rows.slice(headerRowIndex + 1).forEach((row, index) => {
        const value = (header: string) => (row[column(header)] || '').trim();
        const editableHeaders = [
          'معرف الحركة', 'رقم المستند', 'التاريخ', 'اسم السائق', 'خط السير',
          'القراءة السابقة', 'القراءة الحالية', 'مصروف الوقود الفعلي (جنيه)', 'التفصيل',
          ...expenseFields.map((field) => `${field.label} (جنيه)`),
        ];
        const hasMovement = editableHeaders.some((header) => value(header) !== '');
        if (!hasMovement) return;
        const lineNumber = index + headerRowIndex + 2;
        const rawDate = value('التاريخ');
        const startText = value('القراءة السابقة');
        const currentText = value('القراءة الحالية');
        if (!rawDate || !startText || !currentText) {
          skippedRows += 1;
          return;
        }
        const rowPlate = value('رقم اللوحة').toLocaleLowerCase('ar-EG');
        const start = parseTemplateNumber(startText);
        const current = parseTemplateNumber(currentText);
        const actualFuelText = value('مصروف الوقود الفعلي (جنيه)');
        const actualFuelValue = actualFuelText ? parseTemplateNumber(actualFuelText) : 0;
        const rowErrors: string[] = [];
        if (rowPlate !== vehicle.plate.trim().toLocaleLowerCase('ar-EG')) rowErrors.push('رقم اللوحة لا يطابق السيارة المحددة');
        const date = normalizeTemplateDate(rawDate);
        if (!date) rowErrors.push('التاريخ غير صحيح (استخدم YYYY-MM-DD أو DD/MM/YYYY)');
        if (!Number.isFinite(start) || start < 0) rowErrors.push('القراءة السابقة غير صحيحة');
        if (!Number.isFinite(current) || current < 0 || current < start) rowErrors.push('القراءة الحالية يجب أن تكون أكبر من أو تساوي القراءة السابقة');
        if (!Number.isFinite(actualFuelValue) || actualFuelValue < 0) rowErrors.push('مصروف الوقود الفعلي غير صحيح');
        const expenses = {} as ExpenseBreakdown;
        expenseFields.forEach((field) => {
          const rawAmount = value(`${field.label} (جنيه)`);
          const amount = rawAmount ? parseTemplateNumber(rawAmount) : 0;
          if (!Number.isFinite(amount) || amount < 0) rowErrors.push(`${field.label} غير صحيح`);
          else expenses[field.key] = Math.round(amount);
        });
        if (rowErrors.length) {
          errors.push(`صف ${lineNumber}: ${rowErrors.join('، ')}`);
          return;
        }
        const suppliedId = value('معرف الحركة');
        const previousEntry = suppliedId ? oldEntries.find((entry) => entry.id === suppliedId) : undefined;
        if (!value('رقم المستند') && !previousEntry?.documentNumber) {
          errors.push(`صف ${lineNumber}: رقم المستند مطلوب`);
          return;
        }
        if (suppliedId && seenIds.has(suppliedId)) {
          errors.push(`صف ${lineNumber}: معرف الحركة مكرر`);
          return;
        }
        if (suppliedId) seenIds.add(suppliedId);
        let id = suppliedId && oldIds.has(suppliedId) ? suppliedId : `e${Date.now()}-${lineNumber}`;
        let uniqueSuffix = 1;
        while (!oldIds.has(id) && usedIds.has(id)) {
          id = `e${Date.now()}-${lineNumber}-${uniqueSuffix}`;
          uniqueSuffix += 1;
        }
        usedIds.add(id);
        const liters = calculateFuelLiters(vehicle.id, start, current);
        const allowancePricePerLiter = previousEntry?.allowancePricePerLiter ?? fuelAllowanceRate(data);
        imported.push({
          id, vehicleId: vehicle.id, date, startOdometer: start, currentOdometer: current,
          allowancePricePerLiter,
          liters, pricePerLiter: liters > 0 ? actualFuelValue / liters : 0, fuelActualValue: actualFuelValue,
          driver: value('اسم السائق'), route: value('خط السير'), allowanceValue: allowanceCost(liters, allowancePricePerLiter),
          expenses, note: value('التفصيل'), documentNumber: value('رقم المستند') || previousEntry?.documentNumber || '',
        });
      });

      if (errors.length) throw new Error(`تعذر الاستيراد بسبب أخطاء في البيانات:\n${errors.join('\n')}`);
      if (!imported.length && !vehicleInfoRows) throw new Error(`لم يتم العثور على حركات مكتملة للاستيراد.${skippedRows ? ` تم تخطي ${skippedRows} صفوف غير مكتملة.` : ''}`);
      const updatedCount = imported.filter((entry) => oldIds.has(entry.id)).length;
      const addedCount = imported.length - updatedCount;
      const importedById = new Map(imported.map((entry) => [entry.id, entry]));
      const existingIds = new Set(data.entries.map((entry) => entry.id));
      const entries = data.entries.map((entry) => importedById.get(entry.id) || entry);
      imported.forEach((entry) => { if (!existingIds.has(entry.id)) entries.push(entry); });
      const nextData: FleetData = {
        ...data,
        vehicles: data.vehicles.map((item) => item.id === vehicle.id ? importedVehicle : item),
        entries,
      };
      const previousLocalData = localStorage.getItem(STORAGE_KEY);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextData));
      try {
        const result = await saveFleetDataWithConflictCheck(nextData);
        if (result.status === 'conflict') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          setCloudSyncState('conflict');
          setConflictRemoteFleetTime(result.remoteUpdatedAt ?? null);
          throw new Error('يوجد نسخة أحدث للبيانات على السحابة من جهاز آخر ونسختك مختلفة عنها. لم يتم الاستيراد ولم تُمس السحابة. صدّر نسخة احتياطية JSON ثم أعد تحميل الصفحة لاسترجاع النسخة الأحدث ثم حاول مجدداً.');
        }
        if (result.status === 'network-error') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          throw new Error(`فشل حفظ الاستيراد في السحابة ولم تُعتمد التغييرات: ${result.error instanceof Error ? result.error.message : 'خطأ غير معروف'}`);
        }
        cloudFleetFingerprintRef.current = result.newFingerprint;
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(nextData);
        latestFleetSyncTimeRef.current = new Date().toISOString();
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('يوجد نسخة أحدث'))) {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
        }
        throw error;
      }
      setData(nextData);
      const movementNotice = imported.length
        ? `تحديث ${updatedCount} حركة وإضافة ${addedCount}`
        : 'لا توجد حركات جديدة للاستيراد';
      const skippedNotice = skippedRows ? ` تم تخطي ${skippedRows} صفوف غير مكتملة.` : '';
      setNotice(`تم استيراد بيانات ${vehicle.plate}: ${movementNotice}.${skippedNotice} ظهرت البيانات المكتملة في الملخصات والتقارير وسجل السيارة.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر استيراد سجل السيارة.');
    } finally {
      setIsImportingVehicleHistory(false);
      input.value = '';
    }
  };

  const openDeviationNoteEditor = (vehicleId: string) => {
    if (!canEditFleet || selectedDeviationMonths.length !== 1) return;
    const month = selectedDeviationMonths[0];
    setDeviationNoteDraft(deviationNotes[month]?.[vehicleId]?.text ?? '');
    setEditingDeviationNote({ vehicleId, month });
  };

  const toggleDeviationVehicleVisibility = (vehicleId: string) => {
    if (!canEditFleet) return;
    const isHidden = (latestFleetDataRef.current.hiddenDeviationVehicleIds || []).includes(vehicleId);
    setData((current) => {
      const hiddenVehicleIds = new Set(current.hiddenDeviationVehicleIds || []);
      if (hiddenVehicleIds.has(vehicleId)) hiddenVehicleIds.delete(vehicleId);
      else hiddenVehicleIds.add(vehicleId);
      return { ...current, hiddenDeviationVehicleIds: [...hiddenVehicleIds] };
    });
    setNotice(isHidden ? 'تم إظهار انحراف السيارة للمستخدمين' : 'تم إخفاء انحراف السيارة عن المستخدمين');
    setNoticeIsError(false);
  };

  const saveDeviationNote = () => {
    if (!editingDeviationNote || !canEditFleet) return;
    const { vehicleId, month } = editingDeviationNote;
    const text = deviationNoteDraft.trim();
    const nextMonthNotes = { ...deviationNotes[month] };
    if (text) {
      nextMonthNotes[vehicleId] = {
        text,
        createdAt: nextMonthNotes[vehicleId]?.createdAt ?? new Date().toISOString(),
      };
    } else {
      delete nextMonthNotes[vehicleId];
    }
    const nextNotes = { ...deviationNotes };
    if (Object.keys(nextMonthNotes).length) nextNotes[month] = nextMonthNotes;
    else delete nextNotes[month];
    try {
      localStorage.setItem(DEVIATION_NOTES_STORAGE_KEY, JSON.stringify(nextNotes));
      setDeviationNotes(nextNotes);
      setEditingDeviationNote(null);
      setDeviationNoteDraft('');
      setNotice('تم حفظ ملاحظة الانحراف');
      setNoticeIsError(false);
    } catch (error) {
      console.error('Failed to save monthly deviation note', error);
      setNotice('تعذر حفظ ملاحظة الانحراف على هذا الجهاز.');
      setNoticeIsError(true);
    }
  };

  const saveEntry = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canEditFleet) return;
    setEntryFormError('');
    if (!entryForm.date.trim()) {
      setEntryFormError('اكتب التاريخ الأول');
      setEntryDateMissing(true);
      if (entryMode === 'full') {
        window.setTimeout(() => { entryDateTextRef.current?.focus(); entryDateTextRef.current?.select(); }, 0);
      } else if (expenseInputMode === 'smart') {
        window.setTimeout(() => { sbDateRef.current?.focus(); sbDateRef.current?.select(); }, 0);
      } else {
        openCard('date');
        setQuickCellError('اكتب التاريخ الأول');
        window.setTimeout(() => { quickEditorInputRef.current?.focus(); quickEditorInputRef.current?.select(); }, 0);
      }
      return;
    }
    if (!entryForm.vehicleId || !data.vehicles.some((vehicle) => vehicle.id === entryForm.vehicleId)) {
      setEntryFormError('اختر سيارة من القائمة قبل حفظ الحركة');
      return;
    }
    const documentNumber = entryForm.documentNumber.trim();
    if (!documentNumber) {
      setEntryFormError('رقم المستند مطلوب قبل حفظ حركة التعبئة');
      return;
    }
    const entryDate = parseEntryDateInput(entryForm.date);
    if (!entryDate) {
      setEntryFormError('أدخل تاريخًا صحيحًا بصيغة يوم/شهر/سنة، مثل 18/11/2026');
      setEntryDateMissing(true);
      return;
    }
    if (fuelAmountDraft.trim() || (Object.values(expenseAmountDrafts) as string[]).some((amount) => amount.trim())) {
      setEntryFormError('اضغط «إضافة» بجوار كل مبلغ لإدخاله في الإجمالي قبل الحفظ');
      return;
    }
    if (maintenanceSectionOpen && (parseAmountExpression(maintenanceForm.amount) ?? 0) > 0) {
      setEntryFormError('الصيانة لسه ما اتحفظتش، اضغط حفظ صيانة أولا');
      return;
    }
    if (!entryForm.fuelActualValue.trim()) {
      setEntryFormError('أضف مبلغ مصروف الوقود قبل الحفظ');
      return;
    }
    const start = Number(entryForm.startOdometer);
    const current = Number(entryForm.currentOdometer);
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(current) || current < 0) {
      setEntryFormError(startOdometerManuallySet
        ? 'القراءة السابقة المعدّلة يدويًا لا يجوز أن تكون سالبة'
        : 'أدخل قراءتي عداد صحيحتين غير سالبتين');
      return;
    }
    if (current < start) {
      setEntryFormError(startOdometerManuallySet
        ? 'القراءة السابقة المعدّلة يدويًا أكبر من القراءة الحالية — راجع القيمة قبل الحفظ'
        : 'العداد الحالي يجب أن يكون أكبر من أو يساوي بداية العداد');
      return;
    }
    // فرق كبير (> 5000 كم): يطلب تأكيد بالسابقة والحالية والفرق قبل الحفظ
    if (current - start > ODOMETER_REVIEW_LIMIT_KM && !pendingLargeDiffSave) {
      setPendingLargeDiffSave({ start, current, diff: current - start });
      return;
    }
    const fuelActualValue = parseAmountExpression(entryForm.fuelActualValue);
    const parsedExpenses = Object.fromEntries(expenseFields.map(({ key }) => [key, parseAmountExpression(entryForm.expenses[key])])) as Record<keyof ExpenseBreakdown, number | null>;
    if (fuelActualValue === null || Object.values(parsedExpenses).some((amount) => amount === null)) {
      setEntryFormError('راجع المبالغ المضافة وتأكد من صحتها');
      return;
    }
    const calculatedLiters = calculateFuelLiters(entryForm.vehicleId, start, current);
    const previousEntry = editingEntryId ? data.entries.find((item) => item.id === editingEntryId) : undefined;
    const allowancePricePerLiter = previousEntry?.allowancePricePerLiter ?? fuelAllowanceRate(data);
    const entry: FuelEntry = {
      id: editingEntryId || `e${Date.now()}`,
      createdAt: previousEntry?.createdAt ?? new Date().toISOString(),
      documentNumber,
      vehicleId: entryForm.vehicleId,
      date: entryDate,
      startOdometer: start,
      currentOdometer: current,
      liters: calculatedLiters,
      allowancePricePerLiter,
      pricePerLiter: calculatedLiters > 0 ? fuelActualValue / calculatedLiters : 0,
      fuelActualValue,
      fuelActualExpression: entryForm.fuelActualValue.trim(),
      driver: entryForm.driver.trim(),
      allowanceValue: allowanceCost(calculatedLiters, allowancePricePerLiter),
      route: entryForm.route.trim(),
      expenses: Object.fromEntries(expenseFields.map(({ key }) => [key, parsedExpenses[key] ?? 0])) as ExpenseBreakdown,
      expenseExpressions: Object.fromEntries(expenseFields.map(({ key }) => [key, entryForm.expenses[key].trim()])),
      note: entryForm.note.trim(),
    };
    const entryMonth = entry.date.slice(0, 7);
    const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
    const previousMonthlyDeviation = !editingEntryId
      ? data.entries
        .filter((item) => item.vehicleId === entry.vehicleId && item.date.startsWith(entryMonth))
        .reduce((total, item) => total + entryDeviation(item, fuelAllowanceRate(data), litersForEntry(item, vehicle)), 0)
      : 0;
    const nextMonthlyDeviation = previousMonthlyDeviation + entryDeviation(entry, fuelAllowanceRate(data), calculatedLiters);
    const crossedWarningThreshold = previousMonthlyDeviation <= 100 && nextMonthlyDeviation > 100;
    const crossedDangerThreshold = previousMonthlyDeviation <= 250 && nextMonthlyDeviation > 250;
    const newDeviationNotification = !editingEntryId && (crossedWarningThreshold || crossedDangerThreshold) && vehicle
      ? {
        id: encodeURIComponent(`${entryMonth}_${entry.vehicleId}_${entry.id}`),
        vehicleId: vehicle.id,
        plate: vehicle.plate,
        month: entryMonth,
        deviation: nextMonthlyDeviation,
        createdAt: new Date().toISOString(),
      } satisfies DeviationNotification
      : null;
    if (!editingEntryId) {
      try {
        localStorage.removeItem(entryDraftStorageKey);
      } catch (error) {
        console.error('Failed to clear the saved entry draft', error);
        setEntryFormError('تعذر مسح المسودة المحفوظة. لم يتم حفظ الحركة');
        return;
      }
    }
    const nextData: FleetData = {
      ...data,
      entries: editingEntryId
        ? data.entries.map((item) => item.id === editingEntryId ? entry : item)
        : [entry, ...data.entries],
    };
    setData(nextData);
    if (!editingEntryId) {
      entryDraftSuppressedRef.current = true;
      setEntryForm({ ...createEmptyEntryForm(), vehicleId: '', driver: '', startOdometer: '', liters: '0.0', pricePerLiter: '0' });
      setEntryDateMissing(false);
      setSbDateError(false);
      setEntryPlateSearch('');
      setQuickRouteManuallyEdited(false);
      setQuickDocumentUserEdited(false);
      setQuickSaveCount(n => n + 1);
      // رقم المستند التالي دائماً بعد نجاح الحفظ (حتى لو عُدِّل يدوياً)
      {
        const savedDoc = entry.documentNumber;
        const nextDoc = savedDoc ? (() => { const n = parseInt(savedDoc, 10); return !isNaN(n) ? String(n + 1) : savedDoc; })() : suggestedDocumentNumber;
        // في الإدخال الذكي: الخانة تفضى، وتتعبى آخر رقم + 1 عند الوقوف عليها
        const smartQuickMode = entryMode === 'quick' && expenseInputMode === 'smart';
        setEntryForm(f => ({ ...f, documentNumber: smartQuickMode ? '' : nextDoc }));
        setQuickDocumentUserEdited(false);
      }
      setFuelAmountDraft('');
      setExpenseAmountDrafts(emptyExpenseInputs());
      setIsFuelSectionExpanded(false);
      setIsExpenseSectionExpanded(false);
      setExpandedExpenseKey(null);
      setRecentlyAddedAmount(null);
    }
    if (editingEntryId) closeEntryPage();
    setEntryFormError('');
    setNotice(editingEntryId ? `تم تعديل مستند ${documentNumber}` : 'تم حفظ الحركة بنجاح');
    setNoticeIsError(false);
    if (editingEntryId) {
      setSavedDraftBeforeEdit(null);
      recordAudit('edit', `تعبئة ${entry.documentNumber} للسيارة ${vehicle?.plate ?? ''} بتاريخ ${formatDateArabic(entry.date)}`);
    }
    if (newDeviationNotification && isFirebaseConfigured) {
      // الحفظ السحابي يتم عبر useEffect المحمي — نرسل الإشعار فقط
      void publishDeviationNotification(newDeviationNotification)
        .catch((error: unknown) => {
          console.error('Failed to publish fuel deviation notification', error);
          setNoticeIsError(true);
          setNotice(`تم حفظ التعبئة، لكن تعذر إرسال إشعار الانحراف: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
        });
    }
  };

  const confirmDeleteEntry = () => {
    if (!canEditFleet) return;
    if (!pendingDeleteEntry || deleteConfirmationText.trim() !== 'موافق') return;
    setData((current) => ({ ...current, entries: current.entries.filter((entry) => entry.id !== pendingDeleteEntry.id) }));
    const deletedVehicle = data.vehicles.find((vehicle) => vehicle.id === pendingDeleteEntry.vehicleId);
    recordAudit('delete', `تعبئة ${pendingDeleteEntry.documentNumber} للسيارة ${deletedVehicle?.plate ?? ''} بتاريخ ${formatDateArabic(pendingDeleteEntry.date)}`);
    setPendingDeleteEntry(null);
    setDeleteConfirmationText('');
    setNotice('تم حذف سجل التعبئة');
  };

  const openDeleteConfirmation = (entry: FuelEntry) => {
    if (!canEditFleet) return;
    setPendingDeleteEntry(entry);
    setDeleteConfirmationText('');
  };

  const cancelDeleteConfirmation = () => {
    setPendingDeleteEntry(null);
    setDeleteConfirmationText('');
  };

  const clearAllEntries = async () => {
    if (!isAdminUser || !firebaseAuthTokenReady || !isClearEntriesPasswordValid || !cloudLoaded || isClearingAllEntries) return;
    if (clearEntriesMode === 'month' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(clearEntriesMonth)) return;
    if (!isFirebaseConfigured || !firestore) {
      setNoticeIsError(true);
      setNotice('تعذر مسح الحركات من Firestore لأن الاتصال غير مُعد.');
      return;
    }
    const currentData = latestFleetDataRef.current;
    const entriesToDelete = clearEntriesMode === 'all'
      ? currentData.entries
      : currentData.entries.filter((entry) => entry.date.slice(0, 7) === clearEntriesMonth);
    if (entriesToDelete.length === 0) {
      setIsClearEntriesConfirmationOpen(false);
      setClearEntriesConfirmationPassword('');
      setIsClearEntriesMonthPickerOpen(false);
      setNoticeIsError(false);
      setNotice(clearEntriesMode === 'all' ? 'لا توجد حركات لمسحها.' : 'لا توجد حركات مسجلة في الشهر المحدد.');
      return;
    }

    setIsClearingAllEntries(true);
    const deletedIds = new Set(entriesToDelete.map((entry) => entry.id));
    const nextData: FleetData = {
      ...currentData,
      entries: currentData.entries.filter((entry) => !deletedIds.has(entry.id)),
    };
    let previousLocalData: string | null = null;
    let localDataUpdated = false;
    try {
      previousLocalData = localStorage.getItem(STORAGE_KEY);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextData));
      localDataUpdated = true;
      const result = await saveFleetDataWithConflictCheck(nextData);
      if (result.status === 'conflict') {
        if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, previousLocalData);
        setCloudSyncState('conflict');
        setConflictRemoteFleetTime(result.remoteUpdatedAt ?? null);
        setNoticeIsError(true);
        setNotice('⚠️ يوجد نسخة أحدث للبيانات على السحابة من جهاز آخر ونسختك مختلفة عنها. لم يتم المسح ولم تُمس السحابة. صدّر نسخة احتياطية JSON ثم أعد تحميل الصفحة لاسترجاع النسخة الأحدث.');
        return;
      }
      if (result.status === 'network-error') {
        throw result.error instanceof Error ? result.error : new Error(String(result.error));
      }
      cloudFleetFingerprintRef.current = result.newFingerprint;
      lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(nextData);
      latestFleetSyncTimeRef.current = new Date().toISOString();
      setData(nextData);
      setPendingDeleteEntry(null);
      setDeleteConfirmationText('');
      setIsClearEntriesConfirmationOpen(false);
      setClearEntriesConfirmationPassword('');
      setIsClearEntriesMonthPickerOpen(false);
      recordAudit(
        'delete',
        clearEntriesMode === 'all'
          ? `مسح جميع سجلات التعبئة (${entriesToDelete.length} حركة)`
          : `مسح سجلات التعبئة لشهر ${deviationMonthDisplayName(clearEntriesMonth)} (${entriesToDelete.length} حركة)`,
      );
      setNotice(clearEntriesMode === 'all'
        ? 'تم مسح كل الحركات مع الاحتفاظ ببيانات السيارات وإعدادات السعر'
        : `تم مسح ${entriesToDelete.length} حركة لشهر ${deviationMonthDisplayName(clearEntriesMonth)} مع الاحتفاظ بباقي الحركات والسيارات وإعدادات السعر`);
      setNoticeIsError(false);
    } catch (error) {
      console.error('Could not clear all fuel entries', error);
      if (localDataUpdated) {
        try {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
        } catch (rollbackError) {
          console.error('Could not restore local fleet data after failed entry deletion', rollbackError);
        }
      }
      setNoticeIsError(true);
      setNotice(`تعذر مسح الحركات من السحابة: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    } finally {
      setIsClearingAllEntries(false);
    }
  };

  const exportExcel = async () => {
    setIsExportingExcel(true);
    try {
    const rows = [
      ['رقم المستند', 'التاريخ', 'اسم السائق', 'خط السير', 'القراءة السابقة', 'القراءة الحالية', 'الفجوة كم', 'عدد اللترات', 'قيمة التموين وفقًا للتر (جنيه)', 'قيمة التموين الفعلية (جنيه)', 'الانحراف (جنيه)', 'كم/لتر', ...expenseFields.map((field) => `${field.label} (جنيه)`), 'إجمالي مصاريف السيارة (جنيه)', 'رقم اللوحة', 'ملاحظات'],
      ...filteredEntries.map((entry) => {
        const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
        const liters = litersForEntry(entry, vehicle);
        const allowanceValue = entryAllowanceValue(entry, fuelAllowanceRate(data), liters);
        const deviation = entryDeviation(entry, fuelAllowanceRate(data), liters);
        const accumulated = data.entries
          .filter((item) => item.vehicleId === entry.vehicleId && item.date <= entry.date)
          .reduce((sum, item) => sum + entryDeviation(item, fuelAllowanceRate(data)), 0);
        return [entry.documentNumber || '', entry.date, entry.driver || vehicle?.driver || '', entry.route || '', entry.startOdometer, entry.currentOdometer, Math.max(0, entry.currentOdometer - entry.startOdometer), liters, allowanceValue, entryFuelCost(entry), deviation, accumulated, ...expenseFields.map((field) => Math.round(entry.expenses?.[field.key] || 0)), entryTotalCost(entry), vehicle?.plate || '', entry.note];
      }),
    ];
    const financialSummary = filteredEntries.reduce((summary, entry) => {
      const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
      const liters = litersForEntry(entry, vehicle);
      return {
        fuel: summary.fuel + entryFuelCost(entry),
        other: summary.other + sumExpenses(entry.expenses),
        total: summary.total + entryTotalCost(entry),
        deviation: summary.deviation + entryDeviation(entry, fuelAllowanceRate(data), liters),
      };
    }, { fuel: 0, other: 0, total: 0, deviation: 0 });
    const ExcelJS = (await import('exceljs')).default;
    if (!ExcelJS) {
      setNoticeIsError(true);
      setNotice('تعذر تحميل مكتبة Excel. تحقق من اتصال الإنترنت.');
      return;
    }
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('سجل التعبئة', { views: [{ rightToLeft: true }] });
    const lastColumn = String.fromCharCode(64 + rows[0].length);
    worksheet.mergeCells(`A1:${lastColumn}1`);
    worksheet.getCell('A1').value = 'ملخص سجل مصروفات السيارات';
    worksheet.getCell('A1').font = { name: 'Arial', size: 18, bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7E2033' } };
    worksheet.getRow(1).height = 32;

    worksheet.mergeCells(`A2:${lastColumn}2`);
    worksheet.getCell('A2').value = `تاريخ التصدير: ${new Date().toLocaleDateString('ar-EG')} | عدد الحركات: ${filteredEntries.length}`;
    worksheet.getCell('A2').font = { name: 'Arial', size: 11, italic: true, color: { argb: 'FF5D4A4D' } };
    worksheet.getCell('A2').alignment = { horizontal: 'center' };

    const summaryLabels = worksheet.addRow(['إجمالي التموين', 'إجمالي باقي المصاريف', 'إجمالي المصاريف', 'إجمالي الانحراف']);
    const summaryValues = worksheet.addRow([financialSummary.fuel, financialSummary.other, financialSummary.total, financialSummary.deviation]);
    [summaryLabels, summaryValues].forEach((row) => {
      row.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF263744' } };
      row.alignment = { horizontal: 'center', vertical: 'middle' };
    });
    summaryLabels.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9D7A5' } };
    summaryValues.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E5' } };
    summaryValues.eachCell((cell) => { cell.numFmt = '#,##0.00 "جنيه"'; });
    summaryLabels.height = 23;
    summaryValues.height = 26;
    worksheet.addRow([]);
    const headerRow = worksheet.addRow(rows[0]);
    headerRow.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17466E' } };
    headerRow.height = 30;
    rows.slice(1).forEach((row) => worksheet.addRow(row));
    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber >= 7 && rowNumber % 2 === 1) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F9FB' } };
      if (rowNumber >= 6) row.alignment = { vertical: 'middle', horizontal: 'right' };
      if (rowNumber >= 6) row.font = { name: 'Arial', size: 10, color: { argb: 'FF263744' } };
    });
    headerRow.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: 6 }];
    worksheet.autoFilter = { from: `A6`, to: `${lastColumn}${rows.length + 5}` };
    worksheet.columns.forEach((column, index) => { column.width = index === 0 ? 14 : index === 1 ? 22 : 18; });
    worksheet.getRow(5).height = 8;
    const buffer = await workbook.xlsx.writeBuffer();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    link.download = 'سجل-مصروفات-السيارات.xlsx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (error) {
      setNoticeIsError(true);
      setNotice(error instanceof Error ? error.message : 'تعذر تصدير سجل مصروفات السيارات.');
    } finally {
      setIsExportingExcel(false);
    }
  };

  const installApp = async () => {
    if (window.matchMedia('(display-mode: standalone)').matches) {
      setIsAppInstalled(true);
      setNotice('التطبيق مثبت بالفعل على هذا الجهاز');
      return;
    }
    const availablePrompt = getDeferredPrompt();
    if (!availablePrompt) {
      setNotice('افتح قائمة Chrome ثم اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»');
      return;
    }
    try {
      await availablePrompt.prompt();
      const choice = await availablePrompt.userChoice;
      setNotice(choice.outcome === 'accepted' ? 'جاري تثبيت التطبيق...' : 'تم إلغاء التثبيت');
    } catch (error) {
      console.error('Install prompt error', error);
      setNotice('تعذر فتح نافذة التثبيت. أعد المحاولة.');
    } finally {
      clearDeferredPrompt();
      setIsInstallAvailable(false);
    }
  };

  const updateSystem = async () => {
    try {
      setNotice('جاري تطبيق التحديث...');
      await applyUpdate();
    } catch {
      setNotice('تعذر تطبيق التحديث. أعد المحاولة.');
    }
  };

  const handleUpdateNow = async () => {
    try {
      setNotice('جاري تطبيق التحديث...');
      await applyUpdate();
    } catch {
      setNotice('تعذر تطبيق التحديث. أعد المحاولة.');
    }
  };

  const handleUpdateLater = () => {
    setUpdateAvailable(false);
    setNotice('يمكنك التحديث لاحقاً من زر "تحديث النظام"');
  };

  const saveAllowanceRate = () => {
    if (!canEditFleet) return;
    const rate = Number(allowanceRateDraft);
    if (!Number.isFinite(rate) || rate <= 0) {
      setNotice('أدخل سعرًا صحيحًا أكبر من صفر');
      return;
    }
    setData((current) => ({ ...current, allowancePricePerLiter: rate }));
    recordAudit('edit', 'سعر التموين المعتمد');
    setAllowanceRateDraft(rate.toFixed(2));
    setIsRateEditorOpen(false);
    setNotice('تم تحديث سعر التموين لجميع السيارات');
  };

  const entryVehicle = data.vehicles.find((vehicle) => vehicle.id === entryForm.vehicleId);
  const editingEntryAllowancePrice = editingEntryId
    ? data.entries.find((entry) => entry.id === editingEntryId)?.allowancePricePerLiter ?? fuelAllowanceRate(data)
    : fuelAllowanceRate(data);
  const entryDistance = Math.max(0, Number(entryForm.currentOdometer) - Number(entryForm.startOdometer));
  const enteredOdometer = entryForm.currentOdometer.trim() ? Number(entryForm.currentOdometer) : null;
  const entryOdometerSummary = enteredOdometer !== null && Number.isFinite(enteredOdometer)
    ? `العداد: ${numberFormat.format(enteredOdometer)} كم${entryDistance > 0 ? ` · الفجوة: ${numberFormat.format(entryDistance)} كم` : ''}`
    : null;
  // --- فحص القراءة الحالية مقابل السابقة (لحظي، مشترك بين الذكي واليدوي والنموذج الكامل) ---
  // الحساب بيأخذ المسودة الحية قبل التثبيت عشان الإنذار يظهر أثناء الكتابة مش بس عند التثبيت
  const ODOMETER_REVIEW_LIMIT_KM = 5000;
  const liveCurrentOdometer = (() => {
    // والمسودة نشطة (المستخدم بيحرر/بيمسح): الفاضي معناه فاضي — ما يرجعش للقيمة القديمة
    if (odometerDraftActive) {
      const draft = (quickCurrentOdometerDraft || '').trim();
      return draft && Number.isFinite(Number(draft)) ? Number(draft) : null;
    }
    const draft = (quickCurrentOdometerDraft || '').trim();
    if (draft && Number.isFinite(Number(draft))) return Number(draft);
    return enteredOdometer;
  })();
  const priorOdometerValue = entryForm.startOdometer.trim() && Number.isFinite(Number(entryForm.startOdometer)) ? Number(entryForm.startOdometer) : null;
  const odometerReadingState = (() => {
    if (liveCurrentOdometer === null || priorOdometerValue === null) return null;
    const diff = liveCurrentOdometer - priorOdometerValue;
    if (diff < 0) return { kind: 'negative' as const, diff };
    if (diff > ODOMETER_REVIEW_LIMIT_KM) return { kind: 'large' as const, diff };
    return null;
  })();
  const odometerAlertText = odometerReadingState === null ? ''
    : odometerReadingState.kind === 'negative'
      ? `الحالية أقل من السابقة — الفرق ${numberFormat.format(odometerReadingState.diff)} كم. راجع القراءة`
      : `فرق كبير: ${numberFormat.format(odometerReadingState.diff)} كم أكتر من ${numberFormat.format(ODOMETER_REVIEW_LIMIT_KM)} — راجع القراءة`;
  const fuelActualValuePreview = parseAmountExpression(entryForm.fuelActualValue);
  const expenseAmountPreviews = Object.fromEntries(expenseFields.map(({ key }) => [key, parseAmountExpression(entryForm.expenses[key])])) as Record<keyof ExpenseBreakdown, number | null>;
  const entryExpenseTotal = Math.round(Object.values(expenseAmountPreviews).reduce<number>((sum, amount) => sum + (amount ?? 0), 0));
  const hasInvalidAmount = fuelActualValuePreview === null || Object.values(expenseAmountPreviews).some((amount) => amount === null);
  const hasUnaddedAmounts = Boolean(fuelAmountDraft.trim() || (Object.values(expenseAmountDrafts) as string[]).some((amount) => amount.trim()));
  const defaultEntryDriver = data.vehicles.find((vehicle) => vehicle.id === entryForm.vehicleId)?.driver ?? '';
  const hasEnteredEntryData = Boolean(
    entryForm.documentNumber.trim()
    || entryForm.currentOdometer.trim()
    || entryForm.route.trim()
    || entryForm.note.trim()
    || entryForm.fuelActualValue.trim()
    || Object.values(entryForm.expenses).some((amount) => amount.trim())
    || (Object.values(expenseAmountDrafts) as string[]).some((amount) => amount.trim())
    || fuelAmountDraft.trim()
    || entryPlateSearch.trim()
    || entryForm.date.trim()
    || entryForm.driver !== defaultEntryDriver
  );
  const entryCostPreview = Math.round((fuelActualValuePreview ?? 0) + Object.values(expenseAmountPreviews).reduce<number>((sum, amount) => sum + (amount ?? 0), 0));
  const navigationTiles = fleetSections.filter(({ key }) => key !== 'audit' || (canManageUsers && OPERATIONS_LOG_ENABLED));
  const homeTileOrder = ['overview', 'vehicles', 'entries', 'audit', 'routes'];
  const homeNavigationTiles = navigationTiles
    .filter(({ key }) => currentUser.role !== 'viewer' || key !== 'entries')
    .sort((first, second) => homeTileOrder.indexOf(first.key) - homeTileOrder.indexOf(second.key));
  const openSection = navigationTiles.find((section) => section.key === tab)
    || (tab === 'users' ? fleetHomeActions[0] : undefined);
  const navigateToSection = (key: typeof fleetSections[number]['key']) => {
    if (key === 'audit' && (!canManageUsers || !OPERATIONS_LOG_ENABLED)) {
      notifyAccessDenied();
      setIsQuickNavOpen(false);
      return;
    }
    if (!canAccessEntries && key === 'entries') {
      notifyAccessDenied();
      setIsQuickNavOpen(false);
      return;
    }
    setTab(key);
    setSelectedVehicleId(null);
    setIsQuickNavOpen(false);
  };
  const normalizedVehicleSearch = normalizeVehicleSearchText(entryPlateSearch);
  const filteredEntryVehicles = filterVehicles(entryPlateSearch, data.vehicles);
  const normalizedMaintenanceSearch = normalizeVehicleSearchText(maintenanceVehicleSearch);
  const filteredMaintenanceVehicles = filterVehicles(maintenanceVehicleSearch, data.vehicles);
  const maintenanceDropdownVehicles = filteredMaintenanceVehicles;
  const entryDropdownVehicles = filteredEntryVehicles;
  const visibleMaintenanceVehicleId = maintenanceDropdownVehicles.some(({ id }) => id === maintenanceForm.vehicleId) ? maintenanceForm.vehicleId : '';
  const visibleEntryVehicleId = entryDropdownVehicles.some(({ id }) => id === entryForm.vehicleId) ? entryForm.vehicleId : '';
  // نتائج بحث السيارة في محرر كارت السيارة (إدخال سريع)
  const qcVehicleMatches = filterVehicles(quickVehicleSearch, data.vehicles);

  return (
    <main className={`fleet-app fleet-font-${fontSizeKey}${themeKey === 'dark-premium' ? ' fleet-theme-dark' : ''}${themeKey === 'warm-luxury' ? ' fleet-theme-warm' : ''}${selectedSummary ? ' fleet-app-detail' : ''}${tab === 'home' ? ' fleet-app-home' : ''}${tab === 'overview' ? ' fleet-app-overview' : ''}`} dir="rtl" style={{ '--teal': theme.accent, '--theme-heading': theme.heading, '--ink': theme.ink, '--muted': theme.inkMuted, '--line': theme.line, '--surface': theme.surface, '--surface-soft': theme.soft, '--app-background': theme.background, '--accent-dark': theme.accentDark, '--accent-soft': theme.accentSoft, '--font-heading': theme.fontHeading } as React.CSSProperties}>
      {updateAvailable && <div className="fleet-update-banner" role="alert">
        <span className="fleet-update-icon" aria-hidden="true">🔄</span>
        <div className="fleet-update-text">
          <strong>يوجد تحديث جديد</strong>
          <small>نسخة أحدث من التطبيق جاهزة للتثبيت</small>
        </div>
        <div className="fleet-update-actions">
          <button type="button" className="fleet-update-btn fleet-update-now" onClick={() => void handleUpdateNow()}>تحديث الآن</button>
          <button type="button" className="fleet-update-btn fleet-update-later" onClick={handleUpdateLater}>لاحقاً</button>
        </div>
      </div>}
      {tab === 'home' && <header className="fleet-header">
        <div className="fleet-quick-nav-anchor" ref={quickNavRef}>
          <button className="fleet-brand fleet-brand-button" type="button" aria-expanded={window.matchMedia('(min-width: 769px)').matches ? isQuickNavOpen : undefined} aria-haspopup={window.matchMedia('(min-width: 769px)').matches ? 'menu' : undefined} onClick={() => { if (window.matchMedia('(min-width: 769px)').matches) setIsQuickNavOpen((open) => !open); }} aria-label="Abou Ghaly Muraqabat">
            <span className="fleet-brand-mark"><img src="/icon-speedometer.svg" alt="" /></span>
            <span className="fleet-brand-copy"><strong>Abou Ghaly</strong><small>Muraqabat</small></span>
          </button>
          {isQuickNavOpen && <nav className="fleet-quick-nav" aria-label="اختيار القسم" role="menu">
            <button type="button" className="is-active" role="menuitem" onClick={() => { setTab('home'); setSelectedVehicleId(null); setIsQuickNavOpen(false); }}><Home aria-hidden="true" /><span>الرئيسية</span></button>
            {navigationTiles.map(({ key, label, Icon }) => <button key={key} type="button" role="menuitem" onClick={() => navigateToSection(key)}><Icon aria-hidden="true" /><span>{label}</span></button>)}
            {canManageUsers && <button type="button" role="menuitem" onClick={() => { setTab('users'); setSelectedVehicleId(null); setIsQuickNavOpen(false); }}><Settings aria-hidden="true" /><span>إدارة الزوار</span></button>}
          </nav>}
        </div>
        <div className="fleet-header-actions">
          <div className="fleet-notification-anchor">
            <button
              className="fleet-notification-button"
              type="button"
              title="الإشعارات"
              aria-label={unreadNotificationCount ? `الإشعارات، ${unreadNotificationCount} جديد` : 'الإشعارات'}
              aria-expanded={isDeviationNotificationPanelOpen}
              aria-haspopup="dialog"
              onClick={() => {
                enableNotificationAlerts();
                setIsDeviationNotificationPanelOpen((open) => !open);
              }}
            >
              <Bell aria-hidden="true" />
            </button>
            {unreadNotificationCount > 0 && <span className="fleet-notification-count">{unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}</span>}
            {isDeviationNotificationPanelOpen && <section className="fleet-notification-panel" role="dialog" aria-label="الإشعارات">
              <div className="fleet-notification-panel-heading">
                <strong>الإشعارات</strong>
                {unreadNotificationCount > 0 && <button className="fleet-notification-read-all" type="button" disabled={isMarkingAllNotificationsRead || refreshingNotificationId !== null} onClick={() => void markAllFleetNotificationsRead()}>
                  <CheckCheck size={15} aria-hidden="true" />
                  <span>{isMarkingAllNotificationsRead ? 'جارٍ القراءة...' : 'قراءة الكل'}</span>
                </button>}
                <span>{unreadNotificationCount ? `${unreadNotificationCount} جديد` : deviationNotifications.length ? `${deviationNotifications.length} في السجل` : 'لا توجد إشعارات جديدة'}</span>
              </div>
              {notificationListItems.length ? <div className="fleet-notification-list">
                {notificationListItems.map((item) => {
                  if (item.kind === 'deviation-group') {
                    const isRead = item.notifications.every(({ id }) => dismissedDeviationNotificationsRef.current.has(id));
                    const isExpanded = expandedNotificationIds.has(item.id);
                    return <article
                      key={item.id}
                      className={`fleet-notification-item is-deviation ${isRead ? 'is-read' : ''} ${isExpanded ? 'is-expanded' : ''}`}
                    >
                      <button
                        className="fleet-notification-item-header"
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleNotificationDetails(item.id)}
                      >
                        <span className="fleet-notification-item-icon"><Bell size={14} aria-hidden="true" /></span>
                        <strong>{item.plates.length} سيارات فيها انحراف كبير</strong>
                        <ChevronDown className="fleet-notification-chevron" size={16} aria-hidden="true" />
                      </button>
                      {isExpanded && <div className="fleet-notification-item-details">
                        {item.notifications.map((notification) => (
                          <div className="fleet-notification-detail" key={notification.id}>
                            <div className="fleet-notification-detail-copy">
                              <strong>سيارة <b className="fleet-notification-plate">{notification.plate}</b></strong>
                              <span>انحراف {notification.deviation.toLocaleString('ar-EG')} جنيه · {notification.month}</span>
                              <small className="fleet-notification-timestamp">{formatNotificationTimestamp(notification.createdAt)}</small>
                            </div>
                            <button className="fleet-notification-item-action" type="button" onClick={() => {
                              dismissFleetNotification(notification);
                              setIsDeviationNotificationPanelOpen(false);
                              openDeviationNotification(notification);
                            }}>عرض التفاصيل</button>
                          </div>
                        ))}
                        <small className="fleet-notification-timestamp fleet-notification-group-timestamp">{formatNotificationTimestamp(item.createdAt)}</small>
                      </div>}
                    </article>;
                  }
                  const { notification } = item;
                  const isRead = dismissedDeviationNotificationsRef.current.has(notification.id);
                  const isExpanded = expandedNotificationIds.has(notification.id);
                  const fleetUpdateSummaryParts = isFleetUpdateNotification(notification)
                    ? notification.summary.match(/^(.*السيارة\s+)(.+?)(\s+بتاريخ.*)$/)
                    : null;
                  return <article
                    key={notification.id}
                    className={`fleet-notification-item ${isFleetUpdateNotification(notification) ? 'is-data-update' : 'is-deviation'} ${isRead ? 'is-read' : ''} ${isExpanded ? 'is-expanded' : ''}`}
                  >
                    <button
                      className="fleet-notification-item-header"
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleNotificationDetails(notification.id)}
                    >
                      <span className="fleet-notification-item-icon">{refreshingNotificationId === notification.id ? <RefreshCw size={14} aria-hidden="true" /> : <Bell size={14} aria-hidden="true" />}</span>
                      <strong>{isFleetUpdateNotification(notification) ? notification.title.replace(/\u00e2\u20ac\u201d/g, '—') : notification.deviation > 250 ? `انحراف خطر — السيارة ${notification.plate}` : `تحذير انحراف — السيارة ${notification.plate}`}</strong>
                      <ChevronDown className="fleet-notification-chevron" size={16} aria-hidden="true" />
                    </button>
                    {isExpanded && <div className="fleet-notification-item-details">
                      {isFleetUpdateNotification(notification)
                        ? <div className="fleet-notification-detail-copy">
                          <span>{fleetUpdateSummaryParts
                            ? <>{fleetUpdateSummaryParts[1]}<b className="fleet-notification-plate">{fleetUpdateSummaryParts[2]}</b>{fleetUpdateSummaryParts[3]}</>
                            : notification.summary}</span>
                          <small className="fleet-notification-timestamp">{formatNotificationTimestamp(notification.createdAt)}</small>
                        </div>
                        : <div className="fleet-notification-detail-copy">
                          <strong>سيارة <b className="fleet-notification-plate">{notification.plate}</b></strong>
                          <span>انحراف {notification.deviation.toLocaleString('ar-EG')} جنيه · {notification.month}</span>
                          <small className="fleet-notification-timestamp">{formatNotificationTimestamp(notification.createdAt)}</small>
                        </div>}
                      <button
                        className="fleet-notification-item-action"
                        type="button"
                        disabled={refreshingNotificationId === notification.id || isMarkingAllNotificationsRead}
                        onClick={() => {
                          if (isFleetUpdateNotification(notification)) {
                            void refreshFleetFromNotification(notification);
                            return;
                          }
                          setIsDeviationNotificationPanelOpen(false);
                          openDeviationNotification(notification);
                        }}
                      >
                        {refreshingNotificationId === notification.id ? 'جاري التحديث...' : isFleetUpdateNotification(notification) ? 'تحديث البيانات' : 'عرض التفاصيل'}
                      </button>
                    </div>}
                  </article>;
                })}
              </div> : <p className="fleet-notification-empty">ستظهر هنا إشعارات تحديث البيانات والانحرافات الجديدة.</p>}
            </section>}
          </div>
          {currentUser.isGuest && <span className="fleet-user-greeting">مرحباً، {currentUser.guestName}</span>}
          <span className="fleet-mobile-user" title={currentUser.employeeName || currentUser.guestName || currentUser.username}>
            {currentUser.employeeName || currentUser.guestName || currentUser.username}
          </span>
          <button className="fleet-live" type="button" title="متابعة مباشرة" aria-label="متابعة مباشرة"><i /><Activity aria-hidden="true" /></button>
          <div className="fleet-header-desktop-actions">
            <div className="fleet-theme-dropdown-anchor">
              <button className="fleet-header-icon-button fleet-header-theme" type="button" aria-expanded={isThemePickerOpen} onClick={() => setIsThemePickerOpen((open) => !open)} title="ألوان التطبيق" aria-label="ألوان التطبيق"><Palette aria-hidden="true" /></button>
              {isThemePickerOpen && <div className="fleet-theme-picker" role="group" aria-label="إعدادات المظهر">{renderThemeOptions()}{renderFontSizePicker()}</div>}
            </div>
            {currentUser.role === 'admin' && <button className="fleet-header-icon-button fleet-header-users" type="button" title="إدارة المستخدمين" aria-label="إدارة المستخدمين" onClick={() => setTab('users')}><Users aria-hidden="true" /></button>}
            {currentUser.role === 'manager' && <button className="fleet-header-icon-button fleet-header-changepw" type="button" title="تغيير كلمة المرور" aria-label="تغيير كلمة المرور" onClick={() => { setChangePwDraft({ current: '', newPw: '', confirm: '' }); setChangePwError(''); setChangePwSuccess(false); setShowChangePasswordDialog(true); }}><KeyRound aria-hidden="true" /></button>}
            <button className="fleet-header-icon-button fleet-header-update" type="button" title="تحديث النظام" aria-label="تحديث النظام" onClick={() => void updateSystem()}><RefreshCw aria-hidden="true" /></button>
            {(isInstallAvailable || isAppInstalled) && <button className="fleet-header-icon-button fleet-header-install" type="button" title={isAppInstalled ? 'التطبيق مثبت' : 'تثبيت التطبيق'} aria-label={isAppInstalled ? 'التطبيق مثبت' : 'تثبيت التطبيق'} onClick={installApp} disabled={isAppInstalled}><Download aria-hidden="true" /></button>}
            {onLogout && <button className="fleet-header-icon-button fleet-header-logout" type="button" title="تسجيل الخروج" aria-label="تسجيل الخروج" onClick={onLogout}><LogOut aria-hidden="true" /></button>}
          </div>
          <div className="fleet-mobile-actions" ref={mobileActionsRef}>
            <button
              className="fleet-mobile-actions-toggle"
              type="button"
              aria-label="المزيد من الخيارات"
              aria-expanded={isMobileActionsOpen}
              aria-haspopup="menu"
              onClick={() => setIsMobileActionsOpen((open) => !open)}
            ><MoreVertical aria-hidden="true" /></button>
            {isMobileActionsOpen && <div className="fleet-mobile-actions-menu" role="menu" aria-label="خيارات التطبيق">
              <div className="fleet-mobile-theme-anchor">
                <button type="button" role="menuitem" aria-expanded={isThemePickerOpen} onClick={() => setIsThemePickerOpen((open) => !open)}><Palette aria-hidden="true" /><span>ألوان التطبيق</span></button>
                {isThemePickerOpen && <div className="fleet-theme-picker" role="group" aria-label="إعدادات المظهر">{renderThemeOptions()}{renderFontSizePicker()}</div>}
              </div>
              {currentUser.role === 'admin' && <button type="button" role="menuitem" onClick={() => { setTab('users'); setIsMobileActionsOpen(false); }}><Users aria-hidden="true" /><span>إدارة المستخدمين</span></button>}
              {currentUser.role === 'manager' && <button type="button" role="menuitem" onClick={() => { setChangePwDraft({ current: '', newPw: '', confirm: '' }); setChangePwError(''); setChangePwSuccess(false); setShowChangePasswordDialog(true); setIsMobileActionsOpen(false); }}><KeyRound aria-hidden="true" /><span>تغيير كلمة المرور</span></button>}
              <button type="button" role="menuitem" onClick={() => { void updateSystem(); setIsMobileActionsOpen(false); }}><RefreshCw aria-hidden="true" /><span>تحديث النظام</span></button>
              {(isInstallAvailable || isAppInstalled) && <button type="button" role="menuitem" disabled={isAppInstalled} onClick={() => { void installApp(); setIsMobileActionsOpen(false); }}><Download aria-hidden="true" /><span>{isAppInstalled ? 'التطبيق مثبت' : 'تثبيت التطبيق'}</span></button>}
              {onLogout && <button type="button" role="menuitem" className="is-logout" onClick={() => { setIsMobileActionsOpen(false); onLogout(); }}><LogOut aria-hidden="true" /><span>تسجيل الخروج</span></button>}
            </div>}
          </div>
        </div>
      </header>}

      {tab === 'home' ? <><div className="fleet-home-hero"><img className="fleet-home-logo" src="/logo.png" alt="شعار أبو غالي" onError={(event) => { const img = event.currentTarget; img.style.display = 'none'; }} /></div><nav className={`fleet-tabs fleet-tabs-home${currentUser.role === 'viewer' ? ' fleet-tabs-home-viewer' : ''}`} aria-label="أقسام متابعة السيارات">
        {homeNavigationTiles.map(({ key, label, description, Icon }) => (
          <button key={key} type="button" className={`fleet-home-section fleet-home-section-${key}`} onClick={() => {
            setTab(key);
            if (key !== 'vehicles') setSelectedVehicleId(null);
          }}>
            <span className="fleet-tab-icon">{key === 'routes' ? <img className="fleet-gps-nav-icon" src="/gps-icon.png" alt="" /> : <Icon aria-hidden="true" strokeWidth={1.8} />}</span>
            <span className="fleet-tab-copy"><strong>{label}</strong></span>
          </button>
        ))}
      </nav></> : openSection ? <nav className={`fleet-section-bar fleet-section-bar-${openSection.key}`} aria-label={`قسم ${openSection.label}`}>
        <div className="fleet-section-bar-center" dir="rtl">
          <button type="button" className="fleet-section-title-button" onClick={() => { setTab('home'); setSelectedVehicleId(null); }}>{openSection.label}</button>
          <button type="button" className="fleet-section-back-button" onClick={() => { setTab('home'); setSelectedVehicleId(null); }} aria-label="رجوع"><ArrowRight size={20} aria-hidden="true" /></button>
        </div>
      </nav> : null}
      {notice && <button className={`fleet-notice${noticeIsError ? ' is-error'  : ''}`} type="button" onClick={() => { setNotice(''); setNoticeIsError(false); }}>{notice}<span>×</span></button>}
      {currentUser.role !== 'viewer' && isFirebaseConfigured && !firebaseAuthTokenReady && !firebaseAuthFailed && !isSyncWaitTimedOut && <div className="fleet-sync-status" role="status">⏳ جارٍ الاتصال بالمزامنة السحابية. التسجيل يعمل محليًا الآن وستتم مزامنة أحدث نسخة تلقائيًا بعد اكتمال الاتصال.</div>}
      {currentUser.role !== 'viewer' && isFirebaseConfigured && !firebaseAuthTokenReady && !firebaseAuthFailed && isSyncWaitTimedOut && <div className="fleet-sync-status is-delayed" role="status">المزامنة السحابية متأخرة أكثر من 10 ثوانٍ؛ التسجيل يعمل محليًا. تحقق من الاتصال بالإنترنت ثم اضغط إعادة المحاولة.{onRetryFirebaseAuth && <button type="button" className="fleet-sync-retry" onClick={onRetryFirebaseAuth}>إعادة المحاولة</button>}</div>}
      {currentUser.role !== 'viewer' && firebaseAuthFailed && <div className="fleet-sync-status is-error" role="alert">تعذر تسجيل الدخول السحابي: الحفظ يعمل محليًا فقط ولن تتم المزامنة. أعد تحميل الصفحة أو سجّل الدخول مرة أخرى للمحاولة.{onRetryFirebaseAuth && <button type="button" className="fleet-sync-retry" onClick={onRetryFirebaseAuth}>إعادة المحاولة</button>}</div>}
      {(cloudSyncState === 'conflict' || routesSyncState === 'conflict') && <div className="fleet-conflict-banner" role="alert">
        <span>⚠️ توقف الحفظ السحابي — يوجد تحديث أحدث من جهاز آخر ونسخة هذا الجهاز مختلفة عنه. بياناتك المحلية محفوظة ولم تُمسح، والسحابة لم تُكتب فوقها.{cloudSyncState === 'conflict' && ` آخر تحديث سحابي للبيانات: ${conflictRemoteFleetTime ? formatNotificationTimestamp(conflictRemoteFleetTime) : 'غير معروف'}؛ آخر مزامنة على هذا الجهاز: ${latestFleetSyncTimeRef.current ? formatNotificationTimestamp(latestFleetSyncTimeRef.current) : 'لم تتم'}.`}{routesSyncState === 'conflict' && ` آخر تحديث سحابي لخطوط السير: ${conflictRemoteRoutesTime ? formatNotificationTimestamp(conflictRemoteRoutesTime) : 'غير معروف'}؛ آخر مزامنة على هذا الجهاز: ${latestRouteSyncTimeRef.current ? formatNotificationTimestamp(latestRouteSyncTimeRef.current) : 'لم تتم'}.`}</span>
        <button type="button" className="fleet-conflict-export" onClick={exportLocalDataAsJson}>تصدير نسخة احتياطية JSON</button>
        <span className="fleet-conflict-hint">لاسترجاع النسخة السحابية: صدّر نسخة احتياطية أولاً ثم أعد تحميل الصفحة.</span>
      </div>}

      {tab === 'users' && currentUser.role === 'admin' && <section className="fleet-section fleet-user-management">
        {!canManageUsers && <div className="fleet-user-permission-note" role="status">إدارة المستخدمين مستنية اكتمال المزامنة السحابية؛ القوائم والأزرار هتتفعل تلقائيًا أول ما الاتصال يجهز من غير تحديث الصفحة.</div>}
        <div className="fleet-section-heading">
          <div><span className="fleet-overline">إدارة المستخدمين</span><h2>الأدمن والمديرون والزوار</h2></div>
          <button type="button" className="fleet-button fleet-button-primary" disabled={!canManageUsers} onClick={openAddManagerDialog}>إضافة مدير</button>
          <button type="button" className="fleet-button fleet-button-primary" disabled={!canManageUsers} onClick={() => { setGuestDraft({ password: '', employeeName: '' }); setEditingGuest(null); setShowGuestDialog(true); }}>إضافة زائر</button>
          <button type="button" className="fleet-link-button" onClick={() => setTab('home')}>العودة للرئيسية</button>
        </div>
        <div className="fleet-user-table-wrap"><table className="fleet-table fleet-user-table">
          <thead><tr><th>الدور</th><th>اسم المستخدم</th><th>اسم الموظف</th><th>كلمة المرور</th><th>الحالة</th><th>إجراءات</th></tr></thead>
          <tbody>
            {adminAccounts.map((username) => <tr key={`admin-row-${username}`}>
              <td><strong>أدمن</strong></td>
              <td><strong dir="ltr">{username}</strong></td>
              <td>—</td>
              <td><strong dir="ltr" aria-label="كلمة المرور مخفية">••••••</strong></td>
              <td><span className="fleet-user-status is-active">نشط</span></td>
              <td>—</td>
            </tr>)}
            {managers.map((manager) => <tr key={manager.id}>
              <td><strong>مدير</strong></td>
              <td><strong dir="ltr">{manager.username}</strong></td>
              <td><strong>{manager.employeeName}</strong></td>
              <td><strong dir="ltr" aria-label="كلمة المرور مخفية">••••••</strong></td>
              <td><button type="button" className={`fleet-user-status${manager.active ? ' is-active' : ''}`} disabled={!canManageUsers} onClick={() => void toggleManagerActive(manager)}>{manager.active ? 'نشط' : 'موقوف'}</button></td>
              <td className="fleet-user-actions">
                <button type="button" className="fleet-row-action fleet-row-action-edit fleet-icon-action" disabled={!canManageUsers} aria-label={`تعديل المدير ${manager.employeeName}`} title="تعديل المدير" onClick={() => openEditManagerDialog(manager)}><Pencil size={15} aria-hidden="true" /></button>
                <button type="button" className="fleet-row-action fleet-row-action-delete fleet-icon-action" disabled={!canManageUsers || deletingManagerId === manager.id} aria-label={`حذف المدير ${manager.employeeName}`} title="حذف المدير" onClick={() => void handleDeleteManager(manager)}><Trash2 size={15} aria-hidden="true" /></button>
              </td>
            </tr>)}
            {guests.map((guest) => <tr key={guest.id}>
              <td><strong>زائر</strong></td>
              <td>—</td>
              <td><strong>{guest.employeeName}</strong></td>
              <td><strong dir="ltr" aria-label="كلمة المرور مخفية">••••••</strong></td>
            <td><button type="button" className={`fleet-user-status${guest.active ? ' is-active' : ''}`} disabled={!canManageUsers} onClick={() => void toggleGuestActive(guest)}>{guest.active ? 'نشط' : 'موقوف'}</button></td>
            <td className="fleet-user-actions">
              <button type="button" className="fleet-row-action fleet-row-action-edit fleet-icon-action" disabled={!canManageUsers} aria-label={`تعديل الزائر ${guest.employeeName}`} title="تعديل الزائر" onClick={() => { setEditingGuest(guest); setGuestDraft({ password: '', employeeName: guest.employeeName }); setShowGuestDialog(true); }}><Pencil size={15} aria-hidden="true" /></button>
              <button type="button" className="fleet-row-action fleet-row-action-delete fleet-icon-action" disabled={!canManageUsers} aria-label={`حذف الزائر ${guest.employeeName}`} title="حذف الزائر" onClick={() => void deleteGuest(guest)}><Trash2 size={15} aria-hidden="true" /></button>
            </td>
          </tr>)}</tbody>
        </table></div>
        {guests.length === 0 && managers.length === 0 && <p className="fleet-empty-state">لا يوجد زوار أو مديرون مسجلون حتى الآن.</p>}
        <p className="fleet-user-storage-note">تُحفظ القوائم في Firestore وتُحدّث تلقائياً على الأجهزة المتصلة. المدير يسجّل ويعدّل الحركات والسيارات وخطوط السير ولا يصل إدارة المستخدمين أو المسح الشامل.</p>
        {showGuestDialog && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !isSavingGuest && setShowGuestDialog(false)}>
          <form className="fleet-modal" onSubmit={saveGuest} role="dialog" aria-modal="true" aria-labelledby="guest-editor-title">
            <div className="fleet-modal-title">
              <div><span className="fleet-overline">بيانات الزائر</span><h2 id="guest-editor-title">{editingGuest ? 'تعديل بيانات الزائر' : 'إضافة زائر'}</h2></div>
              <button type="button" aria-label="إغلاق" disabled={isSavingGuest} onClick={() => setShowGuestDialog(false)}>×</button>
            </div>
            <label>كلمة المرور<input required={!editingGuest || !editingGuest.passwordHash} type="password" autoComplete="new-password" maxLength={72} placeholder={editingGuest?.passwordHash ? 'اتركها فارغة للاحتفاظ بكلمة المرور الحالية' : 'أدخل كلمة المرور'} value={guestDraft.password} onChange={(event) => setGuestDraft({ ...guestDraft, password: event.target.value })} /></label>
            <label>اسم الموظف<input required type="text" autoComplete="off" maxLength={80} value={guestDraft.employeeName} onChange={(event) => setGuestDraft({ ...guestDraft, employeeName: event.target.value })} /></label>
            <div className="fleet-user-edit-actions">
              <button className="fleet-button fleet-button-primary" type="submit" disabled={isSavingGuest}>{isSavingGuest ? 'جارٍ الحفظ...' : editingGuest ? 'حفظ التعديل' : 'حفظ الزائر'}</button>
              <button className="fleet-button fleet-button-light" type="button" disabled={isSavingGuest} onClick={() => setShowGuestDialog(false)}>إلغاء</button>
            </div>
          </form>
        </div>}
        {showManagerDialog && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !isSavingManager && setShowManagerDialog(false)}>
          <form className="fleet-modal" onSubmit={saveManager} role="dialog" aria-modal="true" aria-labelledby="manager-editor-title">
            <div className="fleet-modal-title">
              <div><span className="fleet-overline">بيانات المدير</span><h2 id="manager-editor-title">{editingManager ? 'تعديل بيانات المدير' : 'إضافة مدير'}</h2></div>
              <button type="button" aria-label="إغلاق" disabled={isSavingManager} onClick={() => setShowManagerDialog(false)}>×</button>
            </div>
            <label>اسم الموظف<input required type="text" autoComplete="off" maxLength={80} value={managerDraft.employeeName} onChange={(event) => setManagerDraft({ ...managerDraft, employeeName: event.target.value })} /></label>
            <label>اسم المستخدم<input required disabled={Boolean(editingManager)} type="text" dir="ltr" autoComplete="off" maxLength={40} placeholder="مثال: manager1" value={managerDraft.username} onChange={(event) => setManagerDraft({ ...managerDraft, username: event.target.value })} /></label>
            {!editingManager && <label>كلمة المرور<input required type="password" autoComplete="new-password" maxLength={72} placeholder="أدخل كلمة المرور" value={managerDraft.password} onChange={(event) => setManagerDraft({ ...managerDraft, password: event.target.value })} /></label>}
            {editingManager && <p className="fleet-user-storage-note">كلمة المرور تُضبط عند إنشاء المدير فقط ولا تُغيَّر من هذه النافذة، مع بقاء الاسم والحالة قابلَين للتعديل.</p>}
            <div className="fleet-user-edit-actions">
              <button className="fleet-button fleet-button-primary" type="submit" disabled={isSavingManager}>{isSavingManager ? 'جارٍ الحفظ...' : editingManager ? 'حفظ التعديل' : 'حفظ المدير'}</button>
              <button className="fleet-button fleet-button-light" type="button" disabled={isSavingManager} onClick={() => setShowManagerDialog(false)}>إلغاء</button>
            </div>
          </form>
        </div>}
      </section>}

      {/* نافذة تغيير كلمة مرور المدير -- تظهر فوق أي تبويب */}
      {showChangePasswordDialog && currentUser.role === 'manager' && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !isSavingChangePw && setShowChangePasswordDialog(false)}>
        <form className="fleet-modal" onSubmit={handleChangePassword} role="dialog" aria-modal="true" aria-labelledby="changepw-title">
          <div className="fleet-modal-title">
            <div><span className="fleet-overline">حساب المدير</span><h2 id="changepw-title">تغيير كلمة المرور</h2></div>
            <button type="button" aria-label="إغلاق" disabled={isSavingChangePw} onClick={() => setShowChangePasswordDialog(false)}>×</button>
          </div>
          {changePwSuccess
            ? <><p className="fleet-changepw-success">✅ تم تغيير كلمة المرور بنجاح. ستُستخدم الجديدة في الدخول التالي.</p>
                <div className="fleet-user-edit-actions"><button className="fleet-button fleet-button-light" type="button" onClick={() => setShowChangePasswordDialog(false)}>إغلاق</button></div></>
            : <>
              {changePwError && <div className="fleet-user-permission-note" role="alert" style={{ color: 'var(--danger, #c0392b)' }}>{changePwError}</div>}
              <label>كلمة المرور الحالية<input required type="password" autoComplete="current-password" maxLength={72} value={changePwDraft.current} onChange={(e) => { setChangePwDraft({ ...changePwDraft, current: e.target.value }); setChangePwError(''); }} /></label>
              <label>كلمة المرور الجديدة<input required type="password" autoComplete="new-password" maxLength={72} minLength={6} placeholder="6 أحرف على الأقل" value={changePwDraft.newPw} onChange={(e) => { setChangePwDraft({ ...changePwDraft, newPw: e.target.value }); setChangePwError(''); }} /></label>
              <label>تأكيد كلمة المرور الجديدة<input required type="password" autoComplete="new-password" maxLength={72} value={changePwDraft.confirm} onChange={(e) => { setChangePwDraft({ ...changePwDraft, confirm: e.target.value }); setChangePwError(''); }} /></label>
              <div className="fleet-user-edit-actions">
                <button className="fleet-button fleet-button-primary" type="submit" disabled={isSavingChangePw}>{isSavingChangePw ? 'جارٍ التغيير...' : 'تغيير كلمة المرور'}</button>
                <button className="fleet-button fleet-button-light" type="button" disabled={isSavingChangePw} onClick={() => setShowChangePasswordDialog(false)}>إلغاء</button>
              </div>
            </>}
        </form>
      </div>}

      {tab === 'audit' && canManageUsers && OPERATIONS_LOG_ENABLED && <section className="fleet-section fleet-audit-section">
        <div className="fleet-section-heading">
          <div><span className="fleet-overline">سجل التعديلات والحذف</span><h2>سجل العمليات</h2><p>أحدث 100 عملية تعديل أو حذف مسجلة.</p></div>
          <button type="button" className="fleet-link-button" onClick={() => setTab('home')}>العودة للرئيسية</button>
          {auditEntries.length > 0 && <button type="button" className="fleet-button fleet-button-danger" onClick={() => {
            setClearAuditLogConfirmationPassword('');
            setIsClearAuditLogConfirmOpen(true);
          }} disabled={isClearingAuditLog || !cloudLoaded}>{isClearingAuditLog ? 'جارٍ المسح...' : 'مسح السجل بالكامل'}</button>}
        </div>
        {auditLogError
          ? <div className="fleet-user-permission-note" role="alert">تعذر تحميل سجل العمليات: {auditLogError}</div>
          : auditEntries.length
            ? <div className="fleet-user-table-wrap"><table className="fleet-table fleet-user-table fleet-audit-table">
              <thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>العملية</th><th>العنصر</th></tr></thead>
              <tbody>{auditEntries.map((entry) => <tr key={entry.id}>
                <td>{new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.createdAt))}</td>
                <td><strong>{entry.actorName}</strong>{entry.actorEmail && <small className="fleet-audit-email" dir="ltr">{entry.actorEmail}</small>}</td>
                <td><span className={`fleet-audit-action is-${entry.action}`}>{entry.action === 'edit' ? 'تعديل' : 'حذف'}</span></td>
                <td>{entry.itemName}</td>
              </tr>)}</tbody>
            </table></div>
            : <p className="fleet-empty-state">لا توجد عمليات مسجلة حتى الآن.</p>}
      </section>}

      {tab === 'routes' && <section className="fleet-section route-tracking-section">
        <div className="route-section-heading">
          <div><span className="fleet-overline">بيان حركة السيارات</span><h2>خط سير السيارات اليومي</h2></div>
          <div className="route-section-count"><strong>{numberFormat.format(savedRouteVehicleCount)} / {numberFormat.format(routeBoardVehicles.length)}</strong><span>سيارة محفوظة في هذا اليوم</span></div>
        </div>
        {!routesCloudLoaded
          ? <div className="route-storage-status" role="status">جاري تحميل سجلات خطوط السير...</div>
          : (!routesCloudAvailable || !isFirebaseConfigured) && <div className="route-storage-status" role="status">{routesCloudAvailable ? 'السجلات محفوظة على هذا الجهاز فقط؛ المزامنة السحابية غير مفعلة.' : 'تعذر الاتصال بسجل خط السير السحابي؛ السجلات الحالية محفوظة على هذا الجهاز فقط.'}</div>}
        {!canEditFleet && <div className="fleet-user-permission-note">يمكنك مشاهدة سجلات خط السير. التعديل والإضافة متاحان للمسؤول فقط.</div>}

        <section className="route-daily-sheet" aria-label="كشف خطوط السير">
          <div className="route-daily-toolbar">
            <div><span className="fleet-overline">بيان اليوم</span><h3>حركة السيارات المسجلة</h3></div>
            {canEditFleet && <button type="button" className="fleet-button fleet-button-primary route-add-vehicle-button" onClick={() => setDailyStatementOpenSignal((n) => n + 1)}><Plus size={16} aria-hidden="true" /> إضافة سيارة للبيان</button>}
            <label className="route-date-filter">
              <span>تاريخ البيان</span>
              <div className="entry-date-input-wrap route-date-input-wrap">
                <input type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="يوم/شهر/سنة" autoComplete="off" value={routeDateFilterDraft} aria-label="تاريخ البيان، يوم شهر سنة" onChange={(event) => {
                  const value = event.target.value;
                  const parsedDate = parseDriverSettlementDate(value);
                  setRouteDateFilterDraft(value);
                  if (parsedDate) setRouteDateFilter(parsedDate);
                }} onBlur={() => {
                  const parsedDate = parseDriverSettlementDate(routeDateFilterDraft);
                  if (parsedDate) setRouteDateFilterDraft(formatEntryDateInput(parsedDate));
                }} />
                <button type="button" className="entry-date-picker-button" aria-label="اختيار تاريخ البيان من التقويم" title="اختيار تاريخ البيان من التقويم" onClick={() => {
                  const picker = routeDatePickerRef.current;
                  if (!picker) return;
                  if (typeof picker.showPicker === 'function') picker.showPicker();
                  else {
                    picker.focus();
                    picker.click();
                  }
                }}><CalendarDays size={18} aria-hidden="true" /></button>
                <input ref={routeDatePickerRef} className="entry-date-native-picker" type="date" aria-label="تقويم تاريخ البيان" tabIndex={-1} value={routeDateFilter} onChange={(event) => {
                  if (!event.target.value) return;
                  setRouteDateFilter(event.target.value);
                  setRouteDateFilterDraft(formatEntryDateInput(event.target.value));
                }} />
              </div>
            </label>
          </div>
          {routeDateFilterInvalid && <p className="route-date-error" role="alert">أدخل تاريخًا صحيحًا بصيغة يوم/شهر/سنة.</p>}
          <DailyStatementBoard canEdit={canEditFleet} dateLabel={formatDateArabic(routeDateFilter)} openSignal={dailyStatementOpenSignal} notify={(message, isError) => { setNoticeIsError(isError); setNotice(message); }} />
        </section>
        {false && routeVehicleDialog && canEditFleet && <div className="fleet-modal-backdrop route-vehicle-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setRouteVehicleDialog(null)}>
          <form className="fleet-modal route-vehicle-modal" onSubmit={saveRouteVehicleMetadata} role="dialog" aria-modal="true" aria-labelledby="route-vehicle-dialog-title">
            <div className="fleet-modal-title">
              <div><span className="fleet-overline">بيان حركة السيارات</span><h2 id="route-vehicle-dialog-title">{routeVehicleDialog.vehicleId ? 'تعديل سيارة في البيان' : 'إضافة سيارة للبيان'}</h2></div>
              <button type="button" aria-label="إغلاق" onClick={() => setRouteVehicleDialog(null)}>×</button>
            </div>
            <p className="route-vehicle-modal-note">التعديلات هنا خاصة ببيان الحركة اليومي ولا تغيّر سجل السيارات في بقية التطبيق.</p>
            <label>رقم السيارة<input autoFocus required maxLength={80} value={routeVehicleDialog.plate} onChange={(event) => setRouteVehicleDialog((current) => current ? { ...current, plate: event.target.value } : current)} /></label>
            <label>الوصف / المنطقة<input required maxLength={100} value={routeVehicleDialog.name} onChange={(event) => setRouteVehicleDialog((current) => current ? { ...current, name: event.target.value } : current)} placeholder="مثال: دمياط" /></label>
            {routeVehicleDialogError && <p className="route-vehicle-modal-error" role="alert">{routeVehicleDialogError}</p>}
            <div className="fleet-user-edit-actions">
              <button className="fleet-button fleet-button-primary" type="submit">{routeVehicleDialog.vehicleId ? 'حفظ التعديل' : 'إضافة للبيان'}</button>
              <button className="fleet-button fleet-button-light" type="button" onClick={() => setRouteVehicleDialog(null)}>إلغاء</button>
            </div>
          </form>
        </div>}
        <section className="route-daily-sheet" aria-label="سجلات GPS">
          <div className="route-daily-toolbar">
            <div><span className="fleet-overline">سجلات الموقع</span><h3>سجلات GPS</h3></div>
            <span className="entries-pagination-status">{numberFormat.format(gpsLogs.length)} سجل محمّل</span>
          </div>
          {isLoadingGpsLogs
            ? <div className="route-storage-status" role="status">جاري تحميل أحدث سجلات GPS...</div>
            : gpsLogsError
              ? <div className="route-storage-status" role="alert">{gpsLogsError}</div>
              : gpsLogs.length === 0
                ? <div className="fleet-empty-state route-empty-state"><MapPinned aria-hidden="true" /><strong>لا توجد سجلات GPS</strong></div>
                : <div className="fleet-table-wrap route-table-wrap">
                  <table className="fleet-table route-table">
                    <thead><tr><th>التاريخ والوقت</th><th>السائق</th><th>السيارة</th><th>الموقع</th><th>الإحداثيات</th><th>الدقة</th></tr></thead>
                    <tbody>{gpsLogs.map((log) => {
                      const vehicle = data.vehicles.find((item) => item.id === log.vehicleId);
                      return <tr key={log.id}>
                        <td>{new Intl.DateTimeFormat('ar-EG', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(log.timestamp))}</td>
                        <td>{log.driver}</td>
                        <td>{vehicle?.plate || '—'}</td>
                        <td>{log.note || '—'}</td>
                        <td dir="ltr">{log.latitude.toFixed(6)}, {log.longitude.toFixed(6)}</td>
                        <td>{log.accuracy === undefined ? '—' : `${Math.round(log.accuracy)} م`}</td>
                      </tr>;
                    })}</tbody>
                  </table>
                </div>}
          {!isLoadingGpsLogs && hasMoreGpsLogs && <div className="route-load-more">
            <button className="fleet-button fleet-button-light" type="button" onClick={() => void loadOlderGpsLogs()} disabled={isLoadingMoreGpsLogs}>
              {isLoadingMoreGpsLogs ? 'جاري تحميل السجلات...' : 'تحميل المزيد'}
            </button>
          </div>}
        </section>
      </section>}

      {tab === 'overview' && <>
        <section className={`ledger-sheet ledger-report-sheet ledger-summary-block${isFollowupSummaryCollapsed ? ' is-collapsed' : ''}`} aria-label="ملخص أداء كشف المتابعة">
          <div
            className={`ledger-titlebar ledger-report-titlebar ledger-summary-titlebar${isFollowupSummaryCollapsed ? ' is-collapsed' : ''}`}
            onClick={() => setIsFollowupSummaryCollapsed((collapsed) => !collapsed)}
          >
            <div className="ledger-sheet-title">
              <span>{`ملخص الأداء · ${new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' }).format(new Date(`${followupSummaryMonth}-01T00:00:00`))}`}</span>
              <button type="button" className="ledger-sheet-toggle" aria-expanded={!isFollowupSummaryCollapsed} aria-controls="ledger-followup-summary-content" onClick={(event) => { event.stopPropagation(); setIsFollowupSummaryCollapsed((collapsed) => !collapsed); }}>
                <strong>صورة سريعة للمتابعة</strong><ChevronDown aria-hidden="true" />
              </button>
            </div>
            <span className="ledger-period">{numberFormat.format(followupSummaryEntries.length)} حركة مسجلة</span>
          </div>
          {!isFollowupSummaryCollapsed && <>
            <div className="ledger-summary-heading-controls">
              <MonthYearPicker
                selectedMonth={followupSummaryMonth}
                onSelectMonth={(monthYear) => {
                  setFollowupSummaryMonth(monthYear);
                  setIsFollowupSummaryMonthPickerOpen(false);
                }}
                ariaLabel="اختيار شهر وسنة ملخص المتابعة"
                isOpen={isFollowupSummaryMonthPickerOpen}
                onOpenChange={setIsFollowupSummaryMonthPickerOpen}
                isActive
                className="ledger-summary-month-picker"
                portalStyle={monthPickerPortalStyle}
              />
            </div>
            <div id="ledger-followup-summary-content" className="ledger-summary ledger-expanded-content">
            <div><span>عدد الحركات المسجلة</span><strong>{numberFormat.format(followupSummaryEntries.length)}</strong><small>ضمن الشهر المحدد</small></div>
            <div><span>المسافة الكلية</span><strong>{numberFormat.format(followupSummaryTotals.distance)} <small>كم</small></strong><small>ضمن الشهر المحدد</small></div>
            <div><span>الوقود المصروف</span><strong>{numberFormat.format(followupSummaryTotals.liters)} <small>لتر</small></strong><small>ضمن الشهر المحدد</small></div>
            <div><span>إجمالي المصروف</span><strong>{currencyFormat.format(followupSummaryTotals.cost)}</strong><small>وقود ومصاريف إضافية</small></div>
            <div><span>انحراف التموين</span><strong className={deviationClass(followupSummaryTotals.deviation)}>{currencyFormat.format(followupSummaryTotals.deviation)}</strong><small>مقارنة بالسعر المعتمد</small></div>
            </div>
          </>}
        </section>

        <section className="ledger-sheet ledger-report-sheet" onDoubleClick={() => setIsLedgerSheetCollapsed((collapsed) => !collapsed)}>
          <div className={`ledger-titlebar ledger-report-titlebar${isLedgerSheetCollapsed ? ' is-collapsed' : ''}`}>
            <div className="ledger-sheet-title">
              <span>سجل التشغيل والوقود</span>
              <button type="button" className="ledger-sheet-toggle" aria-expanded={!isLedgerSheetCollapsed} aria-controls="ledger-sheet-content" onClick={() => setIsLedgerSheetCollapsed((collapsed) => !collapsed)}>
                <strong>كشف متابعة مصروفات سيارات الشركة</strong><ChevronDown aria-hidden="true" />
              </button>
            </div>
            <span className="ledger-period">{ledgerEntries.length} حركة مسجلة</span>
          </div>
          {!isLedgerSheetCollapsed && <div id="ledger-sheet-content" className="ledger-expanded-content">
            <section className="ledger-filters" aria-label="فلترة كشف الوقود">
              <div className="ledger-filters-heading"><h2>فلترة سجل الوقود</h2></div>
              <div className="ledger-period-controls" role="group" aria-label="الفترة الزمنية لسجل الوقود">
                <button type="button" data-period="all" className={ledgerPeriod === 'all' ? 'is-active' : ''} aria-pressed={ledgerPeriod === 'all'} onClick={() => selectLedgerPeriod('all')}>كل السجلات</button>
                <MonthYearPicker
                  selectedMonth={ledgerPeriod === 'month' ? ledgerMonthYear : null}
                  onSelectMonth={selectLedgerMonthYear}
                  ariaLabel="اختيار الشهر والسنة"
                  isOpen={isLedgerMonthPickerOpen}
                  onOpenChange={setIsLedgerMonthPickerOpen}
                  isActive={ledgerPeriod === 'month'}
                  portalStyle={monthPickerPortalStyle}
                />
                <button type="button" data-period="custom" className={ledgerPeriod === 'custom' ? 'is-active' : ''} aria-pressed={ledgerPeriod === 'custom'} onClick={() => selectLedgerPeriod('custom')}>تاريخ معين</button>
                <button className="ledger-filter-reset" type="button" onClick={resetLedgerFilters}><RefreshCw size={14} aria-hidden="true" /> إعادة تعيين</button>
              </div>
              <div className={`ledger-filter-grid${ledgerPeriod === 'custom' ? ' ledger-filter-grid-custom' : ''}`}>
                <label className="ledger-filter-vehicle"><span>السيارة</span><select required value={ledgerSummaryVehicleId} disabled={!data.vehicles.length} onChange={(event) => setLedgerSummaryVehicleId(event.target.value)} aria-label="اختر سيارة لكشف المتابعة"><option value="" disabled>{data.vehicles.length ? 'اختر سيارة' : 'لا توجد سيارات'}</option>{data.vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.name}</option>)}</select></label>
                {ledgerPeriod === 'custom' && <>
                  <div className="ledger-filter-date-range" role="group" aria-label="نطاق التاريخ">
                    <label><span>بداية الفترة</span><input type="text" inputMode="numeric" dir="ltr" placeholder="يوم/شهر/سنة" aria-label="بداية الفترة، يوم شهر سنة" value={ledgerFromDateDraft} onChange={(event) => {
                      const value = event.target.value;
                      setLedgerFromDateDraft(value);
                      const parsedDate = parseDateFilter(value);
                      if (parsedDate !== null) setLedgerFilters((current) => ({ ...current, from: parsedDate }));
                    }} /></label>
                    <label><span>نهاية الفترة</span><input type="text" inputMode="numeric" dir="ltr" placeholder="يوم/شهر/سنة" aria-label="نهاية الفترة، يوم شهر سنة" value={ledgerToDateDraft} onChange={(event) => {
                      const value = event.target.value;
                      setLedgerToDateDraft(value);
                      const parsedDate = parseDateFilter(value);
                      if (parsedDate !== null) setLedgerFilters((current) => ({ ...current, to: parsedDate }));
                    }} /></label>
                  </div>
                </>}
                <label className="ledger-filter-search"><span>بحث في السجل</span><input type="search" value={ledgerFilters.search} onChange={(event) => {
                  const query = event.target.value;
                  setLedgerFilters((current) => ({ ...current, search: query }));
                  const uniqueMatch = findUniqueVehicleMatch(query, data.vehicles);
                  if (uniqueMatch) setLedgerSummaryVehicleId(uniqueMatch.id);
                }} placeholder="رقم المستند أو السيارة أو اللوحة" /></label>
              </div>
            </section>
            <div className="fleet-table-wrap">
              <table className="fleet-table ledger-table">
                <thead><tr><th>م</th><th>رقم المستند</th><th>رقم السيارة</th><th>السائق</th><th>تاريخ التعبئة</th><th>بداية العداد</th><th>قراءة العداد</th><th>الفجوة (كم)</th><th>الوقود المتوقع</th><th>الوقود المصروف</th><th>انحراف التموين (جنيه)</th><th>إجمالي المصروف</th></tr></thead>
                <tbody>{ledgerEntries.map((entry, index) => {
                  const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
                  const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
                  const expected = vehicle ? litersForDistance(vehicle, distance) : 0;
                  const liters = litersForEntry(entry, vehicle);
                  const deviation = entryDeviation(entry, fuelAllowanceRate(data), liters);
                  return <tr key={entry.id} className="fleet-vehicle-tone" style={vehicleToneStyle(entry.vehicleId, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
                    <td className="ledger-index">{numberFormat.format(index + 1)}</td>
                    <td>{entry.documentNumber || '—'}</td>
                    <td className="ledger-plate">{vehicle ? <button type="button" className="ledger-vehicle-link" onClick={() => { setSelectedVehicleId(vehicle.id); setTab('vehicles'); }}>{vehicle.plate}</button> : '—'}</td>
                    <td>{entry.driver || vehicle?.driver || '—'}</td>
                    <td>{formatDateArabic(entry.date)}</td>
                    <td>{numberFormat.format(entry.startOdometer)}</td>
                    <td>{numberFormat.format(entry.currentOdometer)}</td>
                    <td>{numberFormat.format(distance)} كم</td>
                    <td>{numberFormat.format(expected)} لتر</td>
                    <td>{numberFormat.format(liters)} لتر</td>
                    <td className={deviationClass(deviation)}>{currencyFormat.format(deviation)}</td>
                    <td>{currencyFormat.format(entryTotalCost(entry))}</td>
                  </tr>;
                })}</tbody>
                <tfoot><tr><th colSpan={6}>إجمالي الكشف</th><th>{numberFormat.format(ledgerTotals.distance)} كم</th><th>{numberFormat.format(ledgerTotals.expected)} لتر</th><th>{numberFormat.format(ledgerTotals.liters)} لتر</th><th className={deviationClass(ledgerTotals.deviation)}>{currencyFormat.format(ledgerTotals.deviation)}</th><th>{currencyFormat.format(ledgerTotals.cost)}</th></tr></tfoot>
              </table>
            </div>
            <div className="ledger-note">الفجوة = القراءة الحالية − القراءة السابقة. انحراف التموين = مصروف الوقود الفعلي − قيمة التموين المعتمدة.</div>
          </div>}
        </section>

        <section className="ledger-sheet monthly-summary-sheet" aria-label="الملخص الشهري لمصروفات السيارات" onDoubleClick={() => setIsMonthlySummaryCollapsed((collapsed) => !collapsed)}>
          <div className={`ledger-titlebar monthly-summary-titlebar${isMonthlySummaryCollapsed ? ' is-collapsed' : ''}`}>
            <div className="monthly-summary-title">
              <button type="button" className="monthly-summary-toggle" aria-expanded={!isMonthlySummaryCollapsed} aria-controls="monthly-summary-content" onClick={() => setIsMonthlySummaryCollapsed((collapsed) => !collapsed)}>
                <span>ملخص شهري</span><ChevronDown aria-hidden="true" />
              </button>
              <span>تجميع مصروفات السيارات حسب الشهر</span>
            </div>
            <div className="monthly-summary-controls">
              <span className="ledger-period">{numberFormat.format(monthlyVehicleSummaries.reduce((count, summary) => count + summary.entries.length, 0))} حركة</span>
              {!isMonthlySummaryCollapsed && <MonthYearPicker
                selectedMonth={monthlySummaryMonth}
                isOpen={isMonthlySummaryPickerOpen}
                onOpenChange={setIsMonthlySummaryPickerOpen}
                onSelectMonth={(selectedMonth) => {
                  monthlySummaryMonthSelectedRef.current = true;
                  setMonthlySummaryMonth(selectedMonth);
                  setDeviationSummaryVehicleId('all');
                  setIsMonthlySummaryPickerOpen(false);
                }}
                ariaLabel="اختيار شهر الملخص"
                portalStyle={monthPickerPortalStyle}
              />}
            </div>
          </div>
          {!isMonthlySummaryCollapsed && <div id="monthly-summary-content" className="ledger-expanded-content">
            <div className="fleet-table-wrap monthly-summary-table-wrap">
              <table className="fleet-table ledger-table monthly-summary-table">
                <thead><tr><th title="رقم السيارة">رقم السيارة</th><th title="إجمالي التموين الفعلي">التموين الفعلي</th><th title="إجمالي المصروفات الإضافية">المصروفات الإضافية</th><th title="إجمالي مصروفات السيارة">إجمالي المصروفات</th><th title="إجمالي قيمة التموين المقررة">التموين المقرر</th><th title="إجمالي الانحراف">الانحراف</th><th title="إجمالي كم/لتر">كم/لتر</th></tr></thead>
                <tbody>{monthlyVehicleSummaries.map((summary) => (
                  <tr key={summary.vehicle.id} className="fleet-vehicle-tone" style={vehicleToneStyle(summary.vehicle.id, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
                    <td className="ledger-plate"><button type="button" className="ledger-vehicle-link" onClick={() => { setSelectedVehicleId(summary.vehicle.id); setTab('vehicles'); }}>{summary.vehicle.plate}</button></td>
                    <td>{currencyFormat.format(summary.fuel)}</td>
                    <td>{currencyFormat.format(summary.additionalExpenses)}</td>
                    <td className="monthly-summary-total">{currencyFormat.format(summary.fuel + summary.additionalExpenses)}</td>
                    <td>{currencyFormat.format(Math.round(summary.allowance))}</td>
                    <td className={deviationClass(summary.deviation)}>{currencyFormat.format(Math.round(summary.deviation))}</td>
                    <td>{rateFormat.format(summary.actualLiters > 0 ? summary.distance / summary.actualLiters : 0)}</td>
                  </tr>
                ))}</tbody>
                <tfoot><tr><th>الإجمالي</th><th>{currencyFormat.format(monthlySummaryTotals.fuel)}</th><th>{currencyFormat.format(monthlySummaryTotals.expenses)}</th><th>{currencyFormat.format(monthlySummaryTotals.fuel + monthlySummaryTotals.expenses)}</th><th>{currencyFormat.format(Math.round(monthlySummaryTotals.allowance))}</th><th className={deviationClass(monthlySummaryTotals.deviation)}>{currencyFormat.format(Math.round(monthlySummaryTotals.deviation))}</th><th>{rateFormat.format(monthlySummaryTotals.actualLiters > 0 ? monthlySummaryTotals.distance / monthlySummaryTotals.actualLiters : 0)}</th></tr></tfoot>
              </table>
            </div>
            {monthlyVehicleSummaries.every((summary) => summary.entries.length === 0) && <p className="fleet-empty-state">لا توجد مصروفات مسجلة في هذا الشهر.</p>}
          </div>}
        </section>

        <section className="ledger-sheet deviation-summary-sheet" aria-label="ملخص الانحرافات الشهرية" onDoubleClick={() => setIsDeviationSummaryCollapsed((collapsed) => !collapsed)}>
          <div className={`ledger-titlebar monthly-summary-titlebar deviation-summary-titlebar${isDeviationSummaryCollapsed ? ' is-collapsed' : ''}`}>
            <div className="monthly-summary-title">
              <button type="button" className="monthly-summary-toggle" aria-expanded={!isDeviationSummaryCollapsed} aria-controls="deviation-summary-content" onClick={() => setIsDeviationSummaryCollapsed((collapsed) => !collapsed)}>
                <span>ملخص الانحرافات</span><ChevronDown aria-hidden="true" />
              </button>
              <span>السيارات التي تجاوز انحرافها الإجمالي 250 خلال الفترة المختارة</span>
            </div>
            <div className="monthly-summary-controls deviation-summary-controls">
              <div className="deviation-summary-period-controls">
                <span className="ledger-period deviation-summary-count">{numberFormat.format(displayedDeviationSummaries.length)} سيارة</span>
              {!isDeviationSummaryCollapsed && <div className="deviation-month-picker deviation-month-multiselect">
                <button
                  type="button"
                  className="ledger-month-select is-active"
                  aria-label="اختيار شهور ملخص الانحرافات"
                  aria-haspopup="dialog"
                  aria-expanded={isDeviationSummaryPickerOpen}
                  onClick={() => setIsDeviationSummaryPickerOpen((open) => !open)}
                >
                  {deviationMonthLabel}
                </button>
                {isDeviationSummaryPickerOpen && createPortal(
                  <div
                    className={`deviation-month-modal-backdrop${themeKey === 'dark-premium' ? ' fleet-theme-dark' : themeKey === 'warm-luxury' ? ' fleet-theme-warm' : ''}`}
                    dir="rtl"
                    style={{ '--ink': theme.ink, '--surface': theme.surface, '--line': theme.line, '--accent': theme.accent, '--fleet-font-scale': fontSizeKey === 'small' ? '.88' : fontSizeKey === 'large' ? '1.12' : '1' } as React.CSSProperties}
                    role="presentation"
                    onMouseDown={(event) => event.target === event.currentTarget && setIsDeviationSummaryPickerOpen(false)}
                  >
                    <div className="deviation-month-multiselect-panel" role="dialog" aria-modal="true" aria-labelledby="deviation-month-picker-title">
                      <div className="deviation-month-multiselect-heading">
                        <div>
                          <h2 id="deviation-month-picker-title">اختيار الشهور</h2>
                          <p>اختر حتى 3 أشهر لعرض إجمالي الانحرافات</p>
                        </div>
                        <button type="button" onClick={() => { setSelectedDeviationMonths([]); setDeviationSummaryVehicleId('all'); }}>كل الأشهر</button>
                      </div>
                      <div className="deviation-month-options">
                        {availableDeviationMonths.map((month) => (
                          <label key={month} className={`deviation-month-option${selectedDeviationMonths.includes(month) ? ' is-selected' : ''}`}>
                            <input
                              type="checkbox"
                              checked={selectedDeviationMonths.includes(month)}
                              disabled={!selectedDeviationMonths.includes(month) && selectedDeviationMonths.length >= 3}
                              onChange={(event) => {
                                setSelectedDeviationMonths((current) => {
                                  const next = event.target.checked
                                    ? current.length < 3 ? [...current, month] : current
                                    : current.filter((selected) => selected !== month);
                                  return next.sort((left, right) => right.localeCompare(left));
                                });
                                setDeviationSummaryVehicleId('all');
                              }}
                            />
                            <span>{deviationMonthDisplayName(month)}</span>
                          </label>
                        ))}
                        {availableDeviationMonths.length === 0 && <span className="deviation-month-empty">لا توجد أشهر مسجلة.</span>}
                      </div>
                      <div className="deviation-month-modal-actions">
                        <span>{selectedDeviationMonths.length ? `${selectedDeviationMonths.length} من 3 أشهر` : 'كل الأشهر محددة'}</span>
                        <button type="button" className="deviation-month-confirm" onClick={() => setIsDeviationSummaryPickerOpen(false)}>تم</button>
                      </div>
                    </div>
                  </div>,
                  document.body,
                )}
              </div>}
              </div>
              {!isDeviationSummaryCollapsed && <label className="deviation-summary-filter deviation-summary-vehicle-filter"><span>السيارة</span>
                <select value={deviationSummaryVehicleId} onChange={(event) => setDeviationSummaryVehicleId(event.target.value)} aria-label="تصفية ملخص الانحرافات حسب السيارة">
                  <option value="all">كل السيارات المتجاوزة</option>
                  {displayedDeviationSummaries.map(({ vehicle }) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate}</option>)}
                </select>
              </label>}
            </div>
          </div>
          {!isDeviationSummaryCollapsed && <div id="deviation-summary-content" className="ledger-expanded-content">
            {visibleDeviationSummaries.length > 0 ? <div className="fleet-table-wrap deviation-summary-table-wrap">
              <table className={`fleet-table ledger-table deviation-summary-table${selectedDeviationMonths.length > 0 ? ' has-notes' : ''}`}>
                <thead><tr><th>رقم السيارة</th><th>عدد الحركات</th><th>إجمالي الانحراف</th>{selectedDeviationMonths.length > 0 && <th>ملاحظات</th>}</tr></thead>
                <tbody>{visibleDeviationSummaries.map((summary) => {
                  const matchingNotes = selectedDeviationMonths.flatMap((month) => {
                    const note = deviationNotes[month]?.[summary.vehicle.id];
                    return note ? [{ month, note }] : [];
                  });
                  const isHiddenFromUsers = hiddenDeviationVehicleIds.has(summary.vehicle.id);
                  return <tr key={summary.vehicle.id} className={`fleet-vehicle-tone${isHiddenFromUsers ? ' is-hidden-from-users' : ''}`} style={vehicleToneStyle(summary.vehicle.id, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
                    <td className="ledger-plate">
                      <button type="button" className="ledger-vehicle-link" onClick={() => { setSelectedVehicleId(summary.vehicle.id); setTab('vehicles'); }}>{summary.vehicle.plate}</button>
                      {canEditFleet && <div className="deviation-visibility-control">
                        {isHiddenFromUsers && <span className="deviation-hidden-label">مخفي للمستخدمين</span>}
                        <button type="button" className="deviation-visibility-toggle" aria-label={`${isHiddenFromUsers ? 'إظهار' : 'إخفاء'} انحراف السيارة ${summary.vehicle.plate} ${isHiddenFromUsers ? 'للمستخدمين' : 'عن المستخدمين'}`} onClick={() => toggleDeviationVehicleVisibility(summary.vehicle.id)}>{isHiddenFromUsers ? 'إظهار' : 'إخفاء'}</button>
                      </div>}
                    </td>
                    <td>{numberFormat.format(summary.entries.length)}</td>
                    <td className="ledger-warning deviation-summary-amount">{currencyFormat.format(Math.round(summary.deviation))}</td>
                    {selectedDeviationMonths.length > 0 && <td className="deviation-note-cell">
                      <div className="deviation-note-content">
                        {matchingNotes.length > 0
                          ? matchingNotes.map(({ month, note }) => <div className="deviation-month-note" key={month}>
                            {selectedDeviationMonths.length > 1 && <strong>{new Intl.DateTimeFormat('ar-EG', { month: 'short', year: 'numeric' }).format(new Date(`${month}-01T00:00:00`))}</strong>}
                            <span>{note.text}</span>
                            <small>{new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium' }).format(new Date(note.createdAt))}</small>
                          </div>)
                          : <span className="deviation-note-pending">الانحراف قيد المراجعة والفحص</span>}
                        {canEditFleet && selectedDeviationMonths.length === 1 && <button type="button" className="deviation-note-edit" onClick={() => openDeviationNoteEditor(summary.vehicle.id)}>{matchingNotes.length ? 'تعديل' : 'إضافة ملاحظة'}</button>}
                      </div>
                    </td>}
                  </tr>;
                })}</tbody>
                <tfoot><tr><th colSpan={2}>إجمالي الانحراف للسيارات المعروضة</th><th className="ledger-warning">{currencyFormat.format(Math.round(visibleDeviationTotal))}</th>{selectedDeviationMonths.length > 0 && <th />}</tr></tfoot>
              </table>
            </div> : <p className="fleet-empty-state">{deviationSummaries.length === 0 ? 'لا توجد سيارات تجاوز انحرافها الإجمالي 250 في هذا الشهر.' : displayedDeviationSummaries.length === 0 ? 'لا توجد انحرافات ظاهرة للمستخدمين في هذه الفترة.' : 'لا توجد نتائج للسيارة المحددة.'}</p>}
          </div>}
        </section>
      </>}

      {tab === 'vehicles' && <section className={`fleet-section${selectedSummary ? ' fleet-detail-page' : ''}`}>
        {currentUser.role === 'admin' && <section className={`fleet-global-rate fleet-rate-compact fleet-rate-collapsible${isRateCardExpanded ? ' is-expanded' : ' is-collapsed'}`} aria-label="سعر التموين الموحد">
          <button type="button" className="fleet-rate-collapse-toggle" aria-expanded={isRateCardExpanded} onClick={(event) => {
            if (event.detail === 0 || event.detail > 1) setIsRateCardExpanded((expanded) => !expanded);
          }}>
            <span>سعر اللتر المعتمد</span><strong>{rateFormat.format(fuelAllowanceRate(data))} <small>جنيه / لتر</small></strong><ChevronDown aria-hidden="true" />
          </button>
          {isRateCardExpanded && <>
            <div><strong>سعر اللتر المعتمد</strong><span>يُطبق تلقائيًا على حسابات جميع السيارات</span></div>
            {canEditFleet
              ? !isRateEditorOpen
                ? <button type="button" className="fleet-rate-value" onClick={() => setIsRateEditorOpen(true)}>{rateFormat.format(fuelAllowanceRate(data))} <small>جنيه / لتر</small><b>تغيير</b></button>
                : <div className="fleet-rate-editor"><label><input aria-label="سعر التموين المعتمد بالجنيه لكل لتر" type="number" min="0.01" step="0.01" value={allowanceRateDraft} onChange={(event) => setAllowanceRateDraft(event.target.value)} /><span>جنيه / لتر</span></label><button type="button" onClick={saveAllowanceRate}>حفظ</button><button type="button" className="fleet-rate-cancel" onClick={() => setIsRateEditorOpen(false)}>إلغاء</button></div>
              : <div className="fleet-rate-value" aria-label="سعر اللتر المعتمد للقراءة فقط">{rateFormat.format(fuelAllowanceRate(data))} <small>جنيه / لتر</small></div>}
          </>}
        </section>}
        {selectedSummary ? <>
          <div className="fleet-section-heading fleet-detail-heading">
            <div className="fleet-detail-vehicle-info">
              <span className="fleet-detail-vehicle-icon"><CarFront aria-hidden="true" /></span>
              <div className="fleet-detail-vehicle-copy">
                <h2>{selectedSummary.vehicle.name}</h2>
                <span className="fleet-overline">{selectedSummary.vehicle.plate} · {vehicleTypeLabel(selectedSummary.vehicle)}</span>
              </div>
              <div className="fleet-detail-vehicle-controls">
                <label className="fleet-detail-vehicle-switcher">
                  <span>التبديل إلى سيارة</span>
                  <select
                    aria-label="التبديل إلى سيارة أخرى"
                    value={selectedSummary.vehicle.id}
                    onChange={(event) => setSelectedVehicleId(event.target.value)}
                  >
                    {data.vehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicleTypeLabel(vehicle)}</option>
                    ))}
                  </select>
                </label>
                <button className="fleet-detail-all-vehicles" type="button" onClick={() => setSelectedVehicleId(null)}>
                  <CarFront size={16} aria-hidden="true" />
                  <span>عرض كل السيارات</span>
                </button>
              </div>
            </div>
            {canEditFleet && <div className="fleet-detail-actions">
              <button className="fleet-button fleet-button-light fleet-icon-action fleet-detail-action-edit" type="button" title="تعديل السيارة" aria-label="تعديل السيارة" onClick={() => openVehicleEditor(selectedSummary.vehicle)}><Car size={15} aria-hidden="true" /></button>
              <button className="fleet-button fleet-button-light fleet-icon-action fleet-detail-action-download" type="button" title="تنزيل قالب السيارة" aria-label="تنزيل قالب السيارة" onClick={() => void downloadSelectedVehicleTemplate().catch((error: unknown) => setNotice(error instanceof Error ? `تعذر إنشاء قالب السيارة: ${error.message}` : 'تعذر إنشاء قالب السيارة.'))}><Download size={15} aria-hidden="true" /></button>
              <button className="fleet-button fleet-button-light fleet-icon-action fleet-detail-action-upload" type="button" title="استيراد بيانات السيارة" aria-label="استيراد بيانات السيارة" disabled={isImportingVehicleHistory} onClick={() => vehicleHistoryImportRef.current?.click()}><Upload size={15} aria-hidden="true" /></button>
              <input ref={vehicleHistoryImportRef} className="fleet-file-input" type="file" accept=".xlsx,.csv" aria-label="اختر قالب السيارة للاستيراد" onChange={importSelectedVehicleTemplate} />
              <button className="fleet-button fleet-button-primary fleet-icon-action fleet-detail-action-entry" type="button" title="تسجيل تعبئة" aria-label="تسجيل تعبئة" onClick={startEntry}><Plus size={17} aria-hidden="true" /></button>
            </div>}
          </div>
          <section className={`fleet-rate-summary${isRateSummaryExpanded ? ' is-expanded' : ' is-collapsed'}`} aria-label="ملخص المعدلات">
            <button type="button" className="fleet-rate-summary-toggle" aria-expanded={isRateSummaryExpanded} onClick={() => setIsRateSummaryExpanded((expanded) => !expanded)}>
              <span><Gauge aria-hidden="true" /> ً📊 ملخص المعدلات <small className="fleet-rate-summary-count">عدد الحركات: {numberFormat.format(selectedEntries.length)}</small></span>
              <ChevronDown aria-hidden="true" />
            </button>
            {isRateSummaryExpanded && <div className="fleet-rate-summary-content">
            <div className="fleet-rate-summary-grid">
              <article className="fleet-rate-summary-card">
                <Gauge aria-hidden="true" />
                <span>متوسط الاستهلاك</span>
                <strong>{rateFormat.format(selectedAverageRate)} <small>كم/لتر</small></strong>
              </article>
              <article className="fleet-rate-summary-card is-best">
                <TrendingUp aria-hidden="true" />
                <span>أفضل استهلاك</span>
                <strong>{rateFormat.format(selectedBestRate)} <small>كم/لتر</small></strong>
              </article>
              <article className="fleet-rate-summary-card is-worst">
                <TrendingDown aria-hidden="true" />
                <span>أسوأ استهلاك</span>
                <strong>{rateFormat.format(selectedWorstRate)} <small>كم/لتر</small></strong>
              </article>
              <article className="fleet-rate-summary-card">
                <MapPinned aria-hidden="true" />
                <span>إجمالي المسافة</span>
                <strong>{numberFormat.format(selectedRateTotals.distance)} <small>كم</small></strong>
              </article>
              <article className="fleet-rate-summary-card">
                <Fuel aria-hidden="true" />
                <span>إجمالي الوقود (لتر)</span>
                <strong>{numberFormat.format(selectedRateTotals.actualLiters)}</strong>
              </article>
              <article className="fleet-rate-summary-card">
                <Calculator aria-hidden="true" />
                <span>مسافة الأساس</span>
                <strong>{numberFormat.format(selectedCalculatedBaseDistance)} <small>كم</small></strong>
              </article>
            </div>
            <div className="fleet-rate-summary-insights">
              <section className="fleet-rate-chart-panel" aria-label="معدل الاستهلاك خلال آخر الحركات">
                <h4>معدل الاستهلاك خلال آخر 12 حركة</h4>
                {chartRateMovements.length
                  ? <div className="fleet-rate-chart" role="img" aria-label={`معدلات الاستهلاك لآخر ${chartRateMovements.length} حركات`}>
                    {chartRateMovements.map(({ entry, rate }) => (
                      <div className="fleet-rate-chart-item" key={entry.id} title={`${formatDateArabic(entry.date)}: ${rateFormat.format(rate)} كم/لتر`}>
                        <span className="fleet-rate-chart-value">{rateFormat.format(rate)}</span>
                        <span
                          className={`fleet-rate-chart-bar ${rate > chartAverageRate ? 'is-good' : 'is-poor'}`}
                          style={{ '--rate-bar-height': `${Math.max(4, (rate / chartMaximumRate) * 100)}%` } as React.CSSProperties}
                        />
                        <span className="fleet-rate-chart-date">{entry.date.slice(5)}</span>
                      </div>
                    ))}
                  </div>
                  : <p className="fleet-rate-chart-empty">لا توجد حركات لها معدل استهلاك في هذه السيارة.</p>}
              </section>
              <section className="fleet-rate-month-comparison" aria-label="مقارنة معدل الاستهلاك الشهري">
                <h4>الشهر الماضي ({comparisonMonthLabel(lastMonthStart)}) vs الشهر الأسبق ({comparisonMonthLabel(monthBeforeLastStart)})</h4>
                <div className="fleet-rate-month-values">
                  <div><span>الشهر الماضي · كامل</span><strong>{rateFormat.format(lastMonthRateSummary.rate)} <small>كم/لتر</small></strong></div>
                  <div><span>الشهر الأسبق · كامل</span><strong>{rateFormat.format(monthBeforeLastRateSummary.rate)} <small>كم/لتر</small></strong></div>
                </div>
                <p className={lastMonthRateSummary.rate === 0 ? 'is-unavailable' : monthlyRateChange === null ? 'is-unavailable' : monthlyRateChange > 0 ? 'is-improved' : monthlyRateChange < 0 ? 'is-declined' : 'is-unchanged'}>
                  {lastMonthRateSummary.rate === 0
                    ? 'لا توجد حركات مسجلة للشهر الماضي'
                    : monthlyRateChange === null
                    ? 'لا توجد بيانات كافية للمقارنة'
                    : monthlyRateChange > 0
                      ? `تحسن ${rateFormat.format(monthlyRateChange)}٪`
                      : monthlyRateChange < 0
                        ? `تدهور ${rateFormat.format(Math.abs(monthlyRateChange))}٪`
                        : 'لا يوجد تغير عن الشهر الأسبق'}
                </p>
              </section>
            </div>
            </div>}
          </section>
          {canEditFleet && <div className="fleet-detail-column-tools">
            {canEditFleet && <button className="fleet-button entries-smart-btn fleet-icon-button" type="button" aria-label="إدخال ذكي" title="إدخال ذكي" onClick={() => startSmartEntry()}><Sparkles size={16} aria-hidden="true" />إدخال ذكي</button>}
          <div className="entries-column-picker">
              <button type="button" className="fleet-button fleet-button-light entries-column-toggle" aria-expanded={isDetailColumnsPanelOpen} onClick={() => setIsDetailColumnsPanelOpen((open) => !open)}>
                <span aria-hidden="true">✓</span> الأعمدة
              </button>
              {isDetailColumnsPanelOpen && <>
                <button type="button" className="entries-column-backdrop" aria-label="إغلاق قائمة الأعمدة" onClick={() => setIsDetailColumnsPanelOpen(false)} />
                <div className="entries-column-panel" role="dialog" aria-modal="true" aria-label={`أعمدة تفاصيل ${selectedSummary.vehicle.name}`}>
                <div className="entries-column-header">
                  <strong>الأعمدة الظاهرة</strong>
                  <button type="button" aria-label="إغلاق قائمة الأعمدة" onClick={() => setIsDetailColumnsPanelOpen(false)}>×</button>
                </div>
                <div className="entries-column-list">
                  {detailColumns.map(({ key, label }) => <label key={key}>
                    <input type="checkbox" checked={selectedDetailColumnVisibility[key] !== false} onChange={(event) => setDetailColumnVisibility((preferences) => ({
                      ...preferences,
                      [key]: event.target.checked,
                    }))} />
                    {label}
                  </label>)}
                </div>
                <div className="entries-column-bulk-actions">
                  <button type="button" className="entries-column-reset" onClick={() => setDetailColumnVisibility({ ...defaultDetailColumnVisibility })}>إظهار الكل</button>
                  <button type="button" className="entries-column-reset" onClick={() => setDetailColumnVisibility(Object.fromEntries(detailColumns.map(({ key }) => [key, false])) as Record<DetailColumnKey, boolean>)}>إخفاء الكل</button>
                </div>
                </div>
              </>}
            </div>
            <span>إعداد عام لكل السيارات ويُحفظ تلقائيًا</span>
          </div>}
          <div className="fleet-table-wrap fleet-detail-table-wrap">
            <table className="fleet-table ledger-table fleet-detail-ledger">
              <thead><tr>{visibleDetailColumns.map(({ key, label }) => <th key={key} className={`fleet-detail-column-${key.replace(':', '-')}`}>{label}</th>)}{canEditFleet && <th>إجراء</th>}</tr></thead>
              <tbody>{selectedEntryDetails.map(({ entry, distance, actualFuelValue, deviation, accumulated, totalCost }) => {
                const liters = litersForEntry(entry, selectedSummary.vehicle);
                const values = new Map<DetailColumnKey, React.ReactNode>([
                  ['documentNumber', entry.documentNumber || '—'],
                  ['date', formatDateArabic(entry.date)],
                  ['driver', entry.driver || selectedSummary.vehicle.driver || '—'],
                  ['route', entry.route || '—'],
                  ['startOdometer', numberFormat.format(entry.startOdometer)],
                  ['currentOdometer', numberFormat.format(entry.currentOdometer)],
                  ['distance', `${numberFormat.format(distance)} كم`],
                  ['liters', `${numberFormat.format(liters)} لتر`],
                  ['allowance', numberFormat.format(Math.round(entryAllowanceValue(entry, fuelAllowanceRate(data), liters)))],
                  ['actual', numberFormat.format(Math.round(actualFuelValue))],
                  ['deviation', <span className={deviationClass(deviation)}>{numberFormat.format(Math.round(deviation))}</span>],
                  ['rate', <span className={accumulated > 200 ? 'ledger-warning' : 'ledger-ok'}>{rateFormat.format(accumulated)}</span>],
                  ...expenseFields.map((field) => [`expense:${field.key}`, numberFormat.format(entry.expenses?.[field.key] || 0)] as const),
                  ['totalCost', <>{numberFormat.format(Math.round(totalCost))}{entry.note ? <small className="ledger-row-note">{entry.note}</small> : null}</>],
                ]);
                  const cardKey = `detail:${entry.id}`;
                  const isCardExpanded = expandedMovementCards.has(cardKey);
                  return <tr key={entry.id} className={`fleet-vehicle-tone${isCardExpanded ? ' is-card-expanded' : ''}`} style={vehicleToneStyle(entry.vehicleId, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
                    <td className="ledger-card-summary">
                      <button type="button" aria-label={`${isCardExpanded ? 'طي' : 'فتح'} تفاصيل حركة ${entry.documentNumber || formatDateArabic(entry.date)}`} aria-expanded={isCardExpanded} onClick={() => setExpandedMovementCards((current) => {
                        const next = new Set(current);
                        if (next.has(cardKey)) next.delete(cardKey);
                        else next.add(cardKey);
                        return next;
                      })}>
                        <span className="ledger-card-document">مستند {entry.documentNumber || '—'}</span>
                        <span className={`ledger-card-deviation ${deviationClass(deviation)}`}>الانحراف: {currencyFormat.format(deviation)}</span>
                        <ChevronDown aria-hidden="true" />
                      </button>
                    </td>
                    {visibleDetailColumns.map(({ key }) => <td key={key} data-label={detailColumns.find((column) => column.key === key)?.label} className={`fleet-detail-cell-${key.replace(':', '-')}`}>{values.get(key)}</td>)}
                    {canEditFleet && <td className="ledger-actions" data-label="إجراء"><button type="button" className="entry-edit-button fleet-icon-action" aria-label="تعديل حركة الوقود" title="تعديل" onClick={() => editEntry(entry)}><Pencil size={15} aria-hidden="true" /><span className="fleet-movement-action-label">تعديل</span></button><button type="button" className="entry-delete-button fleet-icon-action" aria-label="حذف حركة الوقود" title="حذف" onClick={() => openDeleteConfirmation(entry)}><Trash2 size={15} aria-hidden="true" /><span className="fleet-movement-action-label">حذف</span></button></td>}
                  </tr>;
              })}</tbody>
              {selectedEntries.length > 0 && <tfoot><tr>{visibleDetailColumns.map(({ key }) => {
                const totalByColumn = new Map<DetailColumnKey, React.ReactNode>([
                  ['distance', `${numberFormat.format(selectedSummary.distance)} كم`],
                  ['liters', `${numberFormat.format(selectedSummary.liters)} لتر`],
                  ['allowance', numberFormat.format(Math.round(selectedFuelTotals.allowance))],
                  ['actual', numberFormat.format(Math.round(selectedFuelTotals.actual))],
                  ['deviation', numberFormat.format(Math.round(selectedFuelTotals.deviation))],
                  ['rate', rateFormat.format(totalKmPerLiter)],
                  ...expenseFields.map((field) => [`expense:${field.key}`, numberFormat.format(selectedEntries.reduce((sum, entry) => sum + (entry.expenses?.[field.key] || 0), 0))] as const),
                  ['totalCost', numberFormat.format(Math.round(selectedSummary.cost))],
                ]);
                const labelColumn = visibleDetailColumns.find(({ key: visibleKey }) => ['documentNumber', 'date', 'driver', 'route', 'startOdometer', 'currentOdometer'].includes(visibleKey))?.key || visibleDetailColumns[0]?.key;
                return <th key={key}>{key === labelColumn && <strong>إجمالي السيارة</strong>}{totalByColumn.get(key) && <div>{totalByColumn.get(key)}</div>}</th>;
              })}{canEditFleet && <th />}</tr></tfoot>}
            </table>
            {selectedEntries.length > 0 && <div className="fleet-detail-mobile-total" aria-label="إجمالي السيارة">
              <strong>إجمالي السيارة</strong>
              <span>المسافة<strong>{numberFormat.format(selectedSummary.distance)} كم</strong></span>
              <span>الوقود<strong>{numberFormat.format(selectedSummary.liters)} لتر</strong></span>
              <span>التموين المقرر<strong>{numberFormat.format(selectedFuelTotals.allowance)} جنيه</strong></span>
              <span>التموين الفعلي<strong>{numberFormat.format(selectedFuelTotals.actual)} جنيه</strong></span>
              <span>الانحراف<strong>{numberFormat.format(selectedFuelTotals.deviation)} جنيه</strong></span>
              <span>المعدل الحقيقي<strong>{rateFormat.format(totalKmPerLiter)} كم/لتر</strong></span>
              <span>إجمالي التكلفة<strong>{numberFormat.format(selectedSummary.cost)} جنيه</strong></span>
            </div>}
            {selectedEntries.length === 0 && <p className="fleet-empty-state">لا توجد مصروفات مسجلة لهذه السيارة بعد.</p>}
          </div>
        </> : <>
          <div className="fleet-section-heading fleet-vehicles-heading">
            <div><h2>سيارات الشراكة</h2></div>
            <div className="fleet-vehicle-search-wrap">
              <Search size={15} className="fleet-vehicle-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="fleet-vehicle-search-input"
                value={vehicleCardSearch}
                onChange={(e) => setVehicleCardSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') setVehicleCardSearch(''); if (e.key === 'Enter') e.preventDefault(); }}
                placeholder="ابحث برقم السيارة"
                aria-label="ابحث برقم السيارة"
                autoComplete="off"
              />
              {vehicleCardSearch && <button type="button" className="fleet-vehicle-search-clear" aria-label="مسح البحث" onClick={() => setVehicleCardSearch('')}>×</button>}
            </div>
            {canEditFleet && <div className="fleet-vehicle-actions">
              <button className="fleet-button fleet-button-light fleet-vehicle-action-icon fleet-download-vehicle-action" type="button" title="تنزيل قالب جميع السيارات" aria-label="تنزيل قالب جميع السيارات" onClick={openAllTemplateDownloadDialog}><Download size={15} strokeWidth={2} aria-hidden="true" /></button>
                <button className="fleet-button fleet-button-light fleet-vehicle-action-icon fleet-import-vehicle-action" type="button" title={isImportingAllVehicleData ? 'جاري استيراد السيارات' : 'استيراد جميع السيارات'} aria-label={isImportingAllVehicleData ? 'جاري استيراد السيارات' : 'استيراد جميع السيارات'} disabled={isImportingAllVehicleData} onClick={() => allVehiclesImportRef.current?.click()}>{isImportingAllVehicleData ? <RefreshCw size={15} strokeWidth={2} aria-hidden="true" /> : <Upload size={15} strokeWidth={2} aria-hidden="true" />}</button>
                <input ref={allVehiclesImportRef} className="fleet-file-input" type="file" accept=".xlsx" aria-label="اختر قالب جميع السيارات للاستيراد" onChange={importAllVehicleTemplate} />
              <button className="fleet-button fleet-button-primary fleet-vehicle-action-icon fleet-add-vehicle-action" type="button" title="إضافة سيارة" aria-label="إضافة سيارة" onClick={() => setVehicleDialog(true)}><CarFront size={15} strokeWidth={2} aria-hidden="true" /><Plus className="fleet-add-vehicle-plus" size={11} strokeWidth={3} aria-hidden="true" /></button>
            </div>}
          </div>
          {canEditFleet && <div className="fleet-vehicle-type-colors" aria-label="ألوان أنواع السيارات">
            <span className="fleet-vehicle-type-colors-title">ألوان أنواع السيارات</span>
            <div className="fleet-vehicle-type-color-options">
              {vehicleTypeOptions.map(({ value, label }) => <label className="fleet-vehicle-type-color-option" key={value}>
                <input
                  type="color"
                  aria-label={`تغيير لون ${label}`}
                  value={normalizeVehicleTypeColors(data.vehicleTypeColors)[value]}
                  onChange={(event) => setData((current) => ({
                    ...current,
                    vehicleTypeColors: {
                      ...normalizeVehicleTypeColors(current.vehicleTypeColors),
                      [value]: event.target.value,
                    },
                  }))}
                />
                <span>{label}</span>
              </label>)}
            </div>
            <small>تظهر الألوان المحددة على السيارات لجميع المستخدمين، وتُحفظ تلقائيًا.</small>
          </div>}
          <div className="fleet-vehicle-grid">{filteredSummaries.length === 0 && vehicleCardSearch.replace(/\s/g, '') ? <p className="fleet-vehicle-no-results">لا توجد سيارة مطابقة للبحث</p> : filteredSummaries.map((summary) => {
            const { vehicle, lastOdometer, entries, distance, liters, expected, deviation, cost, kmPerLiter } = summary;
            const vehicleIndex = data.vehicles.findIndex((item) => item.id === vehicle.id);
            const VehicleIcon = [CarFront, Truck, BusFront, CarTaxiFront, Car][Math.max(0, vehicleIndex) % 5];
            const isExpanded = expandedVehicleCardId === vehicle.id;
            return <article
              className={`fleet-vehicle fleet-vehicle-card fleet-vehicle-tone${isExpanded ? ' is-expanded' : ''}`}
              style={vehicleToneStyle(vehicle.id, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}
              key={vehicle.id}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('button, input, select, textarea, a, label')) return;
                setExpandedVehicleCardId((current) => current === vehicle.id ? null : vehicle.id);
              }}
            >
              <div className="fleet-vehicle-summary-row">
                <button type="button" className="fleet-vehicle-summary-toggle" aria-label={`افتح تفاصيل السيارة ${vehicle.plate} بالنقر مرتين`} onClick={(event) => event.stopPropagation()} onDoubleClick={() => setSelectedVehicleId(vehicle.id)}>
                  <span className="fleet-car-icon"><VehicleIcon size={25} strokeWidth={2.1} aria-hidden="true" /></span>
                  <span className="fleet-vehicle-summary-copy"><strong>{vehicle.plate}</strong><small>{vehicle.name}</small></span>
                </button>
                {canEditFleet && <button type="button" className="fleet-vehicle-edit-icon" aria-label={`تعديل السيارة ${vehicle.name}`} title="تعديل السيارة" onClick={() => openVehicleEditor(vehicle)}><Settings size={14} strokeWidth={2.2} aria-hidden="true" /></button>}
                <span className="fleet-vehicle-summary-spacer" />
                {Math.abs(deviation) >= 0.5 && <span className={`fleet-gap ${deviation > 250 ? 'gap-high' : deviation < 0 ? 'gap-low' : 'gap-normal'}`}>الانحراف: {currencyFormat.format(deviation)}</span>}
              </div>
              {isExpanded && <div className="fleet-vehicle-expanded" id={`vehicle-card-details-${vehicle.id}`}>
                <div className="fleet-vehicle-data"><span>السائق<strong>{vehicle.driver || 'غير محدد'}</strong></span><span>معدل اللترات<strong>{numberFormat.format(vehicleFuelRate(vehicle))} لتر / {numberFormat.format(vehicleDistanceBase(vehicle))} كم</strong></span><span>العداد الحالي<strong>{numberFormat.format(lastOdometer)} كم</strong></span><span className="fleet-fixed-reading">{canEditFleet ? <label>القراءة السابقة<input type="number" min="0" value={openingOdometerDrafts[vehicle.id] ?? String(vehicle.openingOdometer)} aria-label={`القراءة السابقة لـ ${vehicle.name}`} onChange={(event) => setOpeningOdometerDrafts((current) => ({ ...current, [vehicle.id]: event.target.value }))} /><button type="button" onClick={() => saveOpeningOdometer(vehicle, entries.length)}>حفظ القراءة</button></label> : <>القراءة السابقة<strong>{numberFormat.format(vehicle.openingOdometer)} كم</strong></>}</span><span>المسافة المسجلة<strong>{numberFormat.format(distance)} كم</strong></span><span>كم/لتر الإجمالي<strong>{rateFormat.format(kmPerLiter)}</strong></span><span>إجمالي الانحراف<strong className={`fleet-gap${deviation > 250 ? ' gap-high' : deviation < 0 ? ' gap-low' : ''}`}>{currencyFormat.format(deviation)}</strong></span><span>إجمالي التكلفة<strong>{currencyFormat.format(cost)}</strong></span></div>
                <div className="fleet-card-actions"><button type="button" className="fleet-open-details" onClick={() => setSelectedVehicleId(vehicle.id)}>عرض تفاصيل السيارة <ArrowRight size={14} aria-hidden="true" /></button></div>
              </div>}
            </article>;
          })}</div>
        </>}
      </section>}

      {tab === 'entries' && canAccessEntries && <section className="fleet-section fleet-entry-screen">
        <div className="fleet-section-heading entries-page-heading"><div><span className="fleet-overline">حركات الوقود والمصروفات</span><div className="entries-page-title"><h2>سجل التعبئة</h2>{isAdminUser && <button type="button" className="fleet-clear-entries-heading" aria-label="مسح الحركات" title="مسح الحركات" disabled={data.entries.length === 0 || !cloudLoaded || isClearingAllEntries} onClick={() => {
          setClearEntriesConfirmationPassword('');
          setClearEntriesMode('all');
          setClearEntriesMonth(dateInputValue(new Date()).slice(0, 7));
          setIsClearEntriesMonthPickerOpen(false);
          setIsClearEntriesConfirmationOpen(true);
        }}><Trash2 size={14} aria-hidden="true" /></button>}</div></div><span className="entries-count">عرض آخر {latestEntries.length} من {data.entries.length} حركة</span></div>
        <div className="doc-summary-card">
          <div className="doc-summary-item">
            <span className="doc-summary-label">آخر رقم مستند</span>
            <div className="doc-summary-invoke-row">
              {canEditFleet && lastDocumentNumber
                ? <button type="button" className="doc-summary-invoke-btn" title="استدعاء آخر سجل للتعديل" onClick={invokeLastEntry}><strong className="doc-summary-value">{lastDocumentNumber}</strong></button>
                : <strong className="doc-summary-value">{lastDocumentNumber || '—'}</strong>}
              {canEditFleet && !entryDialog && <div className="doc-search-wrap" ref={docSearchSummaryRef}>
                <button type="button" className="doc-search-open-btn" title="بحث برقم المستند" aria-label="بحث برقم المستند"
                  onClick={()=>{if(docSearchOpen){setDocSearchOpen(false);setDocSearchQuery('');setDocSearchError('');setDocSearchResults([]);}else{setDocSearchOpen(true);setDocSearchQuery('');setDocSearchError('');setDocSearchResults([]);window.setTimeout(()=>docSearchInputRef.current?.focus(),0);}}}
                ><Search size={13} aria-hidden="true"/></button>
                {docSearchOpen && <div className="doc-search-box" onKeyDown={e=>{if(e.key==='Escape'){setDocSearchOpen(false);setDocSearchQuery('');setDocSearchResults([]);setDocSearchError('');}}}>
                    <input ref={docSearchInputRef} type="text" className="doc-search-input" value={docSearchQuery} placeholder="رقم المستند" aria-label="ابحث برقم المستند"
                      autoFocus
                      onChange={e=>{setDocSearchQuery(e.target.value);setDocSearchError('');setDocSearchResults([]);}}
                      onKeyDown={e=>{
                        if(e.key==='Enter'){e.preventDefault();if(docSearchQuery.trim())searchByDocNumber(docSearchQuery);}
                        else if(e.key==='ArrowDown'){e.preventDefault();setDocSearchHighlight(h=>Math.min(h+1,docSearchResults.length-1));}
                        else if(e.key==='ArrowUp'){e.preventDefault();setDocSearchHighlight(h=>Math.max(h-1,0));}
                      }}
                    />
                    {docSearchError && <div className="doc-search-error">{docSearchError}</div>}
                    {docSearchResults.length > 0 && <div className="doc-search-results">
                      {docSearchResults.map((e,i)=>{
                        const v=data.vehicles.find(x=>x.id===e.vehicleId);
                        const total=entryTotalCost(e);
                        return <button type="button" key={e.id} className={['doc-search-result-item',i===docSearchHighlight?'is-highlighted':''].filter(Boolean).join(' ')}
                          onMouseEnter={()=>setDocSearchHighlight(i)}
                          onClick={()=>{setDocSearchOpen(false);setDocSearchQuery('');setDocSearchResults([]);setDocSearchError('');invokeEntry(e);}}>
                          <span className="doc-result-doc">{e.documentNumber}</span>
                          <span className="doc-result-date">{formatEntryDateInput(e.date)}</span>
                          <span className="doc-result-plate">{v?.plate||'—'}</span>
                          <span className="doc-result-driver">{e.driver||'—'}</span>
                          <span className="doc-result-total">{currencyFormat.format(total)}</span>
                        </button>;
                      })}
                    </div>}
                  </div>}
              </div>}
              {canEditFleet && <button type="button" className="doc-sequence-open-btn" title="فحص تسلسل المستندات" aria-label="فحص تسلسل المستندات" onClick={openSequenceCheck}><ListOrdered size={14} aria-hidden="true" /></button>}
            </div>
          </div>
          <div className="doc-summary-item"><span className="doc-summary-label">المستند السابق</span><strong className="doc-summary-value">{data.entries[1]?.documentNumber || '—'}</strong></div>
        </div>
        <div className="entries-actions">
          {canEditFleet && <>
            <button className="fleet-button fleet-button-primary fleet-icon-button" type="button" aria-label="تسجيل تعبئة" title="تسجيل تعبئة" onClick={() => startEntry()}><Fuel size={19} aria-hidden="true" /></button>
          </>}
          <button className="fleet-button fleet-button-light fleet-icon-button driver-settlement-open" type="button" aria-label="تصفية عهدة سائق" title="تصفية عهدة سائق" onClick={() => {
            setDriverSettlementDriver(driverSettlementDrivers[0] || '');
            setDriverSettlementFromDraft(formatEntryDateInput(driverSettlementFrom));
            setDriverSettlementToDraft(formatEntryDateInput(driverSettlementTo));
            setIsDriverSettlementOpen(true);
          }}><ClipboardList size={18} aria-hidden="true" /></button>
          <button className="fleet-button fleet-button-light fleet-icon-button" type="button" aria-label="تصدير Excel" title="تصدير Excel" onClick={() => void exportExcel()}><svg className="excel-export-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.75h9l5 5v13.5H5z" fill="#fff" stroke="#217346" strokeWidth="1.5" strokeLinejoin="round" /><path d="M14 2.75v5h5" fill="#d9f0e2" stroke="#217346" strokeWidth="1.5" strokeLinejoin="round" /><path d="M2 8h11v12H2z" rx="1.5" fill="#217346" /><path d="m5 11 5 6m0-6-5 6" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" /></svg></button>
          <div className="entries-column-picker">
            <button
              className="fleet-button fleet-button-light entries-column-toggle"
              type="button"
              aria-expanded={isEntryColumnsPanelOpen}
              aria-haspopup="dialog"
              onClick={() => setIsEntryColumnsPanelOpen((open) => !open)}
            >
              <Settings size={16} aria-hidden="true" /> الأعمدة
            </button>
            {isEntryColumnsPanelOpen && <>
              <button type="button" className="entries-column-backdrop" aria-label="إغلاق قائمة الأعمدة" onClick={() => setIsEntryColumnsPanelOpen(false)} />
              <div className="entries-column-panel" role="dialog" aria-modal="true" aria-label="إظهار وإخفاء أعمدة سجل التعبئة">
              <div className="entries-column-header">
                <strong>الأعمدة الظاهرة</strong>
                <button type="button" aria-label="إغلاق قائمة الأعمدة" onClick={() => setIsEntryColumnsPanelOpen(false)}>×</button>
              </div>
              <div className="entries-column-list">
                {entryColumns.map(({ key, label }) => <label key={key}>
                  <input
                    type="checkbox"
                    checked={entryColumnVisibility[key]}
                    onChange={(event) => setEntryColumnVisibility((current) => ({ ...current, [key]: event.target.checked }))}
                  />
                  <span>{label}</span>
                </label>)}
              </div>
              <div className="entries-column-bulk-actions">
                <button type="button" className="entries-column-reset" onClick={() => setEntryColumnVisibility(defaultEntryColumnVisibility)}>إظهار الكل</button>
                <button type="button" className="entries-column-reset" onClick={() => setEntryColumnVisibility(Object.fromEntries(entryColumns.map(({ key }) => [key, false])) as Record<EntryColumnKey, boolean>)}>إخفاء الكل</button>
              </div>
              </div>
            </>}
          </div>
        </div>
        <div className="fleet-table-wrap"><table className="fleet-table fleet-entry-table" style={{ '--entries-table-min-width': `${Math.max(520, visibleEntryColumns.length * 115 + (canEditFleet ? 100 : 0))}px` } as React.CSSProperties}><thead><tr>{visibleEntryColumns.map(({ key, label }) => <th key={key}>{label}</th>)}{canEditFleet && <th>إجراء</th>}</tr></thead><tbody>
          {latestEntries.map((entry) => {
            const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
            const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
            const expected = vehicle ? litersForDistance(vehicle, distance) : 0;
            const liters = litersForEntry(entry, vehicle);
            const deviation = entryDeviation(entry, fuelAllowanceRate(data), liters);
            const cells: Record<EntryColumnKey, React.ReactNode> = {
              date: formatDateArabic(entry.date),
              documentNumber: entry.documentNumber || '—',
              vehicle: <><strong>{vehicle?.name || 'سيارة محذوفة'}</strong><small>{vehicle?.plate}</small></>,
              startOdometer: numberFormat.format(entry.startOdometer),
              currentOdometer: numberFormat.format(entry.currentOdometer),
              distance: `${numberFormat.format(distance)} كم`,
              expectedFuel: `${numberFormat.format(expected)} لتر`,
              fuel: `${numberFormat.format(liters)} لتر`,
              deviation: <td className={deviationClass(deviation)}>{currencyFormat.format(deviation)}</td>,
              totalCost: currencyFormat.format(entryTotalCost(entry)),
            };
            const cardKey = `entry:${entry.id}`;
            const isCardExpanded = expandedMovementCards.has(cardKey);
            return <tr key={entry.id} className={`fleet-vehicle-tone${isCardExpanded ? ' is-card-expanded' : ''}`} style={vehicleToneStyle(entry.vehicleId, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
              <td className="ledger-card-summary">
                <button type="button" aria-label={`${isCardExpanded ? 'طي' : 'فتح'} تفاصيل حركة ${entry.documentNumber || formatDateArabic(entry.date)}`} aria-expanded={isCardExpanded} onClick={() => setExpandedMovementCards((current) => {
                  const next = new Set(current);
                  if (next.has(cardKey)) next.delete(cardKey);
                  else next.add(cardKey);
                  return next;
                })}>
                  <span className="ledger-card-document">مستند {entry.documentNumber || '—'}</span>
                  <span className={`ledger-card-deviation ${deviationClass(deviation)}`}>الانحراف: {currencyFormat.format(deviation)}</span>
                  <ChevronDown aria-hidden="true" />
                </button>
              </td>
              {visibleEntryColumns.map(({ key }) => key === 'deviation'
                ? <React.Fragment key={key}>{React.cloneElement(cells[key] as React.ReactElement, { 'data-label': entryColumns.find((column) => column.key === key)?.label })}</React.Fragment>
                : <td key={key} data-label={entryColumns.find((column) => column.key === key)?.label}>{cells[key]}</td>)}
              {canEditFleet && <td className="ledger-actions" data-label="إجراء"><button type="button" className="entry-edit-button fleet-icon-action" aria-label="تعديل حركة الوقود" title="تعديل" onClick={() => editEntry(entry)}><Pencil size={15} aria-hidden="true" /><span className="fleet-movement-action-label">تعديل</span></button><button type="button" className="entry-delete-button fleet-icon-action" aria-label="حذف حركة الوقود" title="حذف" onClick={() => openDeleteConfirmation(entry)}><Trash2 size={15} aria-hidden="true" /><span className="fleet-movement-action-label">حذف</span></button></td>}
            </tr>;
          })}
          {latestEntries.length === 0 && <tr><td colSpan={visibleEntryColumns.length + (canEditFleet ? 1 : 0)} className="entries-pagination-empty">لا توجد حركات مسجلة.</td></tr>}
        </tbody></table></div>
      </section>}

      {sequenceCheckOpen && <section className="fleet-seq-page" aria-label="فحص تسلسل المستندات">
        <div className="fleet-seq-modal">
          <header className="fleet-seq-header">
            <div className="fleet-seq-title-group">
              <span className="fleet-seq-title-icon"><ListOrdered size={20} aria-hidden="true" /></span>
              <div className="fleet-seq-title-copy">
                <h2>فحص تسلسل المستندات</h2>
                <p>التحقق من اكتمال أرقام مستندات التعبئة حسب الشهر</p>
              </div>
            </div>
            <div className="fleet-seq-header-controls">
              <div className="fleet-seq-month">
                <button type="button" className="fleet-seq-month-nav" aria-label="الشهر السابق" onClick={() => shiftSequenceMonth(-1)}><ChevronRight size={16} aria-hidden="true" /></button>
                <span className="fleet-seq-month-label"><CalendarDays size={14} aria-hidden="true" />{deviationMonthDisplayName(activeSequenceMonth)}</span>
                <button type="button" className="fleet-seq-month-nav" aria-label="الشهر التالي" onClick={() => shiftSequenceMonth(1)}><ChevronLeft size={16} aria-hidden="true" /></button>
              </div>
              <button type="button" className="fleet-seq-back" aria-label="رجوع إلى سجل التعبئة" title="رجوع" onClick={() => setSequenceCheckOpen(false)}><ArrowRight size={18} aria-hidden="true" /></button>
            </div>
          </header>

          {sequenceCheck.empty
            ? <div className="fleet-seq-empty"><FileText size={26} aria-hidden="true" /><span>لا توجد مستندات في الشهر ده</span></div>
            : <>
              <div className="fleet-seq-summary">
                <div className="fleet-seq-summary-item fleet-seq-summary-item--range">
                  <span className="fleet-seq-summary-label">النطاق</span>
                  <strong className="fleet-seq-summary-value">من {numberFormat.format(sequenceCheck.rangeFrom)} إلى {numberFormat.format(sequenceCheck.rangeTo)}</strong>
                </div>
                <div className="fleet-seq-summary-item is-entered">
                  <span className="fleet-seq-summary-label">مدخل</span>
                  <strong className="fleet-seq-summary-value">{numberFormat.format(sequenceCheck.enteredCount)}</strong>
                </div>
                <div className="fleet-seq-summary-item is-missing">
                  <span className="fleet-seq-summary-label">ناقص</span>
                  <strong className="fleet-seq-summary-value">{numberFormat.format(sequenceCheck.missingCount)}</strong>
                </div>
                <div className="fleet-seq-summary-item is-noted">
                  <span className="fleet-seq-summary-label">مفسّر</span>
                  <strong className="fleet-seq-summary-value">{numberFormat.format(sequenceCheck.notedCount)}</strong>
                </div>
                <div className="fleet-seq-summary-item is-duplicate">
                  <span className="fleet-seq-summary-label">مكرر</span>
                  <strong className="fleet-seq-summary-value">{numberFormat.format(sequenceCheck.duplicateCount)}</strong>
                </div>
              </div>

              <div className="fleet-seq-filters">
                <div className="fleet-seq-order-note">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>مرتبة من الأحدث إلى الأقدم ({numberFormat.format(sequenceCheck.rangeFrom)} ← {numberFormat.format(sequenceCheck.rangeTo)})</span>
                </div>
                <div className="fleet-seq-filter-chips">
                  <button type="button" className={sequenceFilter === 'all' ? 'is-active' : ''} onClick={() => setSequenceFilter('all')}>الكل <span className="fleet-seq-chip-count">{numberFormat.format(sequenceCheck.totalCount)}</span></button>
                  <button type="button" className={sequenceFilter === 'missing' ? 'is-missing is-active' : 'is-missing'} onClick={() => setSequenceFilter('missing')}>الناقص فقط <span className="fleet-seq-chip-count">{numberFormat.format(sequenceCheck.missingCount)}</span></button>
                  <button type="button" className={sequenceFilter === 'noted' ? 'is-noted is-active' : 'is-noted'} onClick={() => setSequenceFilter('noted')}>ملاحظات <span className="fleet-seq-chip-count">{numberFormat.format(sequenceCheck.notedCount)}</span></button>
                  <button type="button" className={sequenceFilter === 'duplicate' ? 'is-duplicate is-active' : 'is-duplicate'} onClick={() => setSequenceFilter('duplicate')}>المكرر فقط <span className="fleet-seq-chip-count">{numberFormat.format(sequenceCheck.duplicateCount)}</span></button>
                </div>
              </div>

              {canEditFleet && sequenceFilter === 'missing' && sequenceVisibleMissingRows.length > 0 && <div className="fleet-seq-bulk-bar">
                <label className="fleet-seq-bulk-selectall">
                  <input type="checkbox" checked={sequenceAllVisibleSelected} onChange={toggleAllSequenceVisible} aria-label="تحديد كل الأرقام الناقصة الظاهرة" />
                  <span>تحديد الكل الظاهر</span>
                </label>
                <span className="fleet-seq-bulk-count">محدد {numberFormat.format(sequenceSelected.size)} رقم</span>
                <button type="button" className="fleet-seq-bulk-note-btn" disabled={sequenceSelected.size === 0} onClick={openSequenceBulkNoteEditor}><Pencil size={13} aria-hidden="true" />ملاحظة للكل</button>
              </div>}

              <div className="fleet-seq-body">
                <div className="fleet-seq-rows">
                  {sequenceVisibleRows.map((row) => {
                    if (row.status === 'missing') {
                      return <div className="fleet-seq-row is-missing" key={row.number}>
                        {canEditFleet && <input type="checkbox" className="fleet-seq-select" checked={sequenceSelected.has(row.number)} onChange={() => toggleSequenceRowSelection(row.number)} aria-label={`تحديد الرقم ${row.raw}`} />}
                        <span className="fleet-seq-badge"><AlertCircle size={12} aria-hidden="true" />ناقص</span>
                        <strong className="fleet-seq-number">{row.raw}</strong>
                        {canEditFleet && <span className="fleet-seq-row-actions">
                          <button type="button" className="fleet-seq-note-btn" onClick={() => openSequenceNoteEditor(row)}><Pencil size={12} aria-hidden="true" />ملاحظة</button>
                          <button type="button" className="fleet-seq-enter-btn" onClick={() => openSequenceNewEntry(row.raw)}>إدخال</button>
                        </span>}
                      </div>;
                    }
                    if (row.status === 'noted') {
                      const noteLines = row.noteLines;
                      // ملاحظة صيانة فيها أسطر سيارات: الصف يبان مرة واحدة بعدد السيارات ودوسه يفتح القائمة
                      if (row.noteKind === 'maintenance' && noteLines.length > 0) {
                        const noteExpanded = sequenceExpandedNotes.has(row.number);
                        const noteTotal = noteLines.reduce((sum, line) => sum + line.amount, 0);
                        return <div className={`fleet-seq-dup fleet-seq-note-group${noteExpanded ? ' is-open' : ''}`} key={row.number}>
                          <button type="button" className="fleet-seq-row is-noted" onClick={() => toggleSequenceNoteExpanded(row.number)} aria-expanded={noteExpanded}>
                            <span className="fleet-seq-badge is-noted"><Check size={12} aria-hidden="true" />مفسّر</span>
                            <span className="fleet-seq-row-note">صيانة · {numberFormat.format(noteLines.length)} سيارة</span>
                            <strong className="fleet-seq-number">{row.raw}</strong>
                            <ChevronDown className={`fleet-seq-dup-caret${noteExpanded ? ' is-open' : ''}`} size={15} aria-hidden="true" />
                          </button>
                          {noteExpanded && <div className="fleet-seq-dup-details">
                            {noteLines.map((line, index) => (
                              <div className="fleet-seq-note-line" key={`${line.vehicleId || line.vehicleName}-${index}`}>
                                <span className="fleet-seq-dup-index">{numberFormat.format(index + 1)}</span>
                                <span className="fleet-seq-dup-text">{line.vehicleName || '—'}</span>
                                <span className="fleet-seq-dup-amount">{numberFormat.format(line.amount)}</span>
                                {canEditFleet && <button type="button" className="fleet-seq-note-delete" title="حذف السطر" aria-label={`حذف ${line.vehicleName}`} onClick={() => deleteSequenceNoteLine(row.number, index)}><Trash2 size={12} aria-hidden="true" /></button>}
                              </div>
                            ))}
                            <div className="fleet-seq-note-total"><span>إجمالي المستند</span><strong>{numberFormat.format(noteTotal)}</strong></div>
                          </div>}
                        </div>;
                      }
                      return <div className="fleet-seq-row is-noted" key={row.number}>
                        <span className="fleet-seq-badge is-noted"><Check size={12} aria-hidden="true" />مفسّر</span>
                        <span className="fleet-seq-row-note">{sequenceNoteKindLabel(row.noteKind)}{row.noteText ? ` · ${row.noteText}` : ''}</span>
                        <strong className="fleet-seq-number">{row.raw}</strong>
                        {canEditFleet && <span className="fleet-seq-row-actions">
                          <button type="button" className="fleet-seq-note-edit" title="تعديل الملاحظة" aria-label="تعديل الملاحظة" onClick={() => openSequenceNoteEditor(row)}><Pencil size={12} aria-hidden="true" /></button>
                          <button type="button" className="fleet-seq-note-delete" title="حذف الملاحظة" aria-label="حذف الملاحظة" onClick={() => deleteSequenceNote(row.number)}><Trash2 size={12} aria-hidden="true" /></button>
                        </span>}
                      </div>;
                    }
                    const isDuplicate = row.status === 'duplicate';
                    if (isDuplicate) {
                      const expanded = sequenceExpandedDuplicates.has(row.number);
                      return <div className={`fleet-seq-dup${expanded ? ' is-open' : ''}`} key={row.number}>
                        <button type="button" className="fleet-seq-row is-duplicate" onClick={() => toggleSequenceDuplicate(row.number)} aria-expanded={expanded}>
                          <span className="fleet-seq-badge is-duplicate"><Copy size={12} aria-hidden="true" />مكرر</span>
                          <span className="fleet-seq-row-note">مكرر {numberFormat.format(row.count)} مرات · {row.dates.map((date) => formatEntryDateInput(date)).join(' · ')}</span>
                          <strong className="fleet-seq-number">{row.raw}</strong>
                          <ChevronDown className={`fleet-seq-dup-caret${expanded ? ' is-open' : ''}`} size={15} aria-hidden="true" />
                        </button>
                        {expanded && <div className="fleet-seq-dup-details">
                          {row.entries.map((entry, index) => {
                            const detail = <>
                              <span className="fleet-seq-dup-index">{numberFormat.format(index + 1)}</span>
                              <span className="fleet-seq-dup-date">{formatEntryDateInput(entry.date)}</span>
                              <span className="fleet-seq-dup-text">{sequenceVehicleName(entry.vehicleId)}</span>
                              <span className="fleet-seq-dup-text">{sequenceEntryDriver(entry)}</span>
                              <span className="fleet-seq-dup-text">{entry.route?.trim() || '—'}</span>
                              <span className="fleet-seq-dup-amount">{numberFormat.format(entryTotalCost(entry))}</span>
                            </>;
                            return canEditFleet
                              ? <button type="button" className="fleet-seq-dup-entry" key={entry.id} onClick={() => openSequenceEntry(entry)}>{detail}</button>
                              : <div className="fleet-seq-dup-entry" key={entry.id}>{detail}</div>;
                          })}
                        </div>}
                      </div>;
                    }
                    const rowContent = <>
                      <span className="fleet-seq-badge"><Check size={12} aria-hidden="true" />مدخل</span>
                      <span className="fleet-seq-row-date">{formatEntryDateInput(row.dates[0] || '')}</span>
                      <strong className="fleet-seq-number">{row.raw}</strong>
                      <FileText className="fleet-seq-doc-icon" size={14} aria-hidden="true" />
                    </>;
                    return canEditFleet
                      ? <button type="button" className="fleet-seq-row is-entered" key={row.number} onClick={() => row.entry && openSequenceEntry(row.entry)}>{rowContent}</button>
                      : <div className="fleet-seq-row is-entered" key={row.number}>{rowContent}</div>;
                  })}
                  {sequenceVisibleRows.length === 0 && <div className="fleet-seq-rows-empty">لا توجد صفوف مطابقة للفلتر</div>}
                </div>

                {sequenceCheck.outliers.length > 0 && <div className="fleet-seq-outliers">
                  <div className="fleet-seq-outliers-title">مستندات خارج التسلسل ({numberFormat.format(sequenceCheck.outliers.length)})</div>
                  <div className="fleet-seq-outliers-list">
                    {sequenceCheck.outliers.map((outlier) => <div className="fleet-seq-outlier" key={outlier.number}>
                      <strong>{outlier.raw}</strong>
                      <span>{outlier.date ? formatEntryDateInput(outlier.date) : '—'}</span>
                    </div>)}
                  </div>
                </div>}
              </div>
            </>}

          {sequenceNoteTarget && <div className="fleet-seq-note-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && closeSequenceNoteEditor()}>
            <form className="fleet-seq-note-modal" role="dialog" aria-modal="true" aria-label="ملاحظة رقم مستند" onSubmit={(event) => { event.preventDefault(); saveSequenceNote(); }}>
              <div className="fleet-seq-note-title">
                {sequenceNoteTarget.numbers.length === 1
                  ? <>ملاحظة الرقم <strong>{sequenceNoteTarget.raws[0]}</strong></>
                  : <>ملاحظة <strong>{numberFormat.format(sequenceNoteTarget.numbers.length)}</strong> رقم</>}
              </div>
              <div className="fleet-seq-note-kinds">
                <button type="button" className={sequenceNoteKindDraft === 'maintenance' ? 'is-active' : ''} onClick={() => setSequenceNoteKindDraft('maintenance')}><Wrench size={13} aria-hidden="true" />صيانة</button>
                <button type="button" className={sequenceNoteKindDraft === 'cancelled' ? 'is-active' : ''} onClick={() => setSequenceNoteKindDraft('cancelled')}><X size={13} aria-hidden="true" />ملغي</button>
              </div>
              <textarea className="fleet-seq-note-input" value={sequenceNoteTextDraft} onChange={(event) => setSequenceNoteTextDraft(event.target.value)} placeholder="اكتب ملاحظة (اختياري)" rows={2} />
              <div className="fleet-seq-note-actions">
                <button type="submit" className="fleet-seq-note-save"><Save size={14} aria-hidden="true" />حفظ</button>
                <button type="button" className="fleet-seq-note-cancel" onClick={closeSequenceNoteEditor}>إلغاء</button>
              </div>
            </form>
          </div>}
        </div>
      </section>}

      <footer className="fleet-footer"><div className="floating-text"><span><strong style={{ color: '#e67e22' }}>مراقبة</strong> <strong style={{ color: '#2980b9' }}>سيارات</strong> <strong style={{ color: '#27ae60' }}>شركة</strong> <strong style={{ color: '#c0392b' }}>أبو غالي</strong></span></div></footer>

      {!entryDialog && <nav className="fleet-mobile-nav" aria-label="التنقل الرئيسي">
        {[
          { key: 'home' as const, label: 'الرئيسية', Icon: Home },
          { key: 'overview' as const, label: 'نظرة عامة', Icon: LayoutDashboard },
          { key: 'vehicles' as const, label: 'السيارات', Icon: Car },
          { key: 'entries' as const, label: 'التعبئة', Icon: Fuel },
          { key: 'routes' as const, label: 'GPS', Icon: MapPinned },
        ].map(({ key, Icon }) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'is-active' : ''}
            aria-current={tab === key ? 'page' : undefined}
            aria-label={key === 'overview' ? 'نظرة عامة' : key === 'home' ? 'الرئيسية' : key === 'vehicles' ? 'السيارات' : key === 'routes' ? 'GPS' : 'سجل التعبئة'}
            title={key === 'overview' ? 'نظرة عامة' : key === 'home' ? 'الرئيسية' : key === 'vehicles' ? 'السيارات' : key === 'routes' ? 'GPS' : 'سجل التعبئة'}
            onClick={() => {
              if (key === 'entries' && !canAccessEntries) {
                notifyAccessDenied();
                return;
              }
              setTab(key);
              if (key !== 'vehicles') setSelectedVehicleId(null);
              setIsQuickNavOpen(false);
            }}
          >
            <Icon aria-hidden="true" />
          </button>
        ))}
      </nav>}

      {editingDeviationNote && editingDeviationVehicle && <div className="deviation-note-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setEditingDeviationNote(null)}>
        <form className="deviation-note-modal" role="dialog" aria-modal="true" aria-labelledby="deviation-note-title" onSubmit={(event) => { event.preventDefault(); saveDeviationNote(); }}>
          <div className="fleet-modal-title">
            <div><span className="fleet-overline">ملاحظة شهرية · {editingDeviationNote.month}</span><h2 id="deviation-note-title">ملاحظة الانحراف</h2></div>
            <button type="button" aria-label="إغلاق" onClick={() => setEditingDeviationNote(null)}>×</button>
          </div>
          <dl className="deviation-note-vehicle">
            <div><dt>السيارة</dt><dd>{editingDeviationVehicle.name}</dd></div>
            <div><dt>رقم اللوحة</dt><dd>{editingDeviationVehicle.plate}</dd></div>
            <div><dt>السائق</dt><dd>{editingDeviationVehicle.driver || 'غير محدد'}</dd></div>
          </dl>
          <label className="deviation-note-input">الملاحظة
            <textarea autoFocus rows={5} value={deviationNoteDraft} onChange={(event) => setDeviationNoteDraft(event.target.value)} placeholder="اكتب ملاحظة هذا الشهر..." />
          </label>
          {deviationNotes[editingDeviationNote.month]?.[editingDeviationNote.vehicleId] && <p className="deviation-note-created">
            تاريخ الإنشاء: {new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(deviationNotes[editingDeviationNote.month][editingDeviationNote.vehicleId].createdAt))}
          </p>}
          <div className="deviation-note-actions">
            <button type="button" className="fleet-button" onClick={() => setEditingDeviationNote(null)}>إلغاء</button>
            <button type="submit" className="fleet-button fleet-button-primary">حفظ الملاحظة</button>
          </div>
        </form>
      </div>}

      {vehicleDialog && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setVehicleDialog(false)}><form className="fleet-modal" onSubmit={saveVehicle}><div className="fleet-modal-title"><div><span className="fleet-overline">بيانات المركبة</span><h2>{editingVehicleId ? 'تعديل بيانات السيارة' : 'إضافة سيارة'}</h2></div><button type="button" aria-label="إغلاق" onClick={() => { setVehicleDialog(false); setEditingVehicleId(null); }}>×</button></div><label>نوع السيارة<select required value={vehicleForm.vehicleType} onChange={(event) => { if (isVehicleType(event.target.value)) setVehicleForm({ ...vehicleForm, vehicleType: event.target.value }); }}>{vehicleTypeOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label><label>اسم السيارة<input required value={vehicleForm.name} onChange={(event) => setVehicleForm({ ...vehicleForm, name: event.target.value })} placeholder="مثال: تويوتا هايلوكس" /></label><label>رقم اللوحة<input required value={vehicleForm.plate} onChange={(event) => setVehicleForm({ ...vehicleForm, plate: event.target.value })} /></label><label>اسم السائق<input value={vehicleForm.driver} onChange={(event) => setVehicleForm({ ...vehicleForm, driver: event.target.value })} /></label><div className="fleet-form-row"><label>بداية العداد<input required type="number" min="0" value={vehicleForm.openingOdometer} onChange={(event) => setVehicleForm({ ...vehicleForm, openingOdometer: event.target.value })} /></label><label>اللترات المحددة<input required type="number" min="0.1" step="0.1" value={vehicleForm.kmPerLiter} onChange={(event) => setVehicleForm({ ...vehicleForm, kmPerLiter: event.target.value })} /></label></div><div className="fleet-form-row"><label>مسافة الأساس بالكيلومتر<input required type="number" min="1" step="1" value={vehicleForm.distanceBaseKm} onChange={(event) => setVehicleForm({ ...vehicleForm, distanceBaseKm: event.target.value })} /></label><span className="fleet-rate-help">المعادلة: الفجوة · مسافة الأساس × اللترات</span></div><button className="fleet-button fleet-button-primary fleet-submit" type="submit">{editingVehicleId ? 'حفظ التعديل' : 'حفظ السيارة'}</button></form></div>}

      {maintenanceDialog && <div className="fleet-modal-backdrop maintenance-modal-backdrop" role="presentation">
        <form className="fleet-modal maintenance-modal" onSubmit={saveMaintenance}>
          <div className="fleet-modal-title"><div><span className="fleet-overline">مصروف مستقل</span><h2>إضافة صيانة</h2></div><div className="maintenance-title-actions"><button type="button" className="maintenance-clear-draft-btn" onClick={clearMaintenanceDraft}>مسح</button><button type="button" aria-label="إغلاق" onClick={() => setMaintenanceDialog(false)}>×</button></div></div>
          <label>السيارة<input type="search" value={maintenanceVehicleSearch} onChange={(event) => updateMaintenanceVehicleSearch(event.target.value)} placeholder="ابحث بالاسم أو رقم اللوحة" /><select required value={visibleMaintenanceVehicleId} onChange={(event) => setMaintenanceForm((current) => ({ ...current, vehicleId: event.target.value }))}>
            {maintenanceDropdownVehicles.length
              ? <>{!visibleMaintenanceVehicleId && <option value="" disabled>{normalizedMaintenanceSearch ? 'اختر سيارة من النتائج' : 'اختر سيارة'}</option>}{maintenanceDropdownVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.name}</option>)}</>
              : <option value="" disabled>{data.vehicles.length ? 'لا توجد سيارات مطابقة' : 'لا توجد سيارات'}</option>}
          </select></label>
          <div className="maintenance-amount-field">
            <label className="entry-field-label" htmlFor="maintenance-amount-input">مبلغ الصيانة بالجنيه</label>
            <div className="entry-amount-total"><span>الإجمالي</span><output aria-live="polite">{numberFormat.format(parseAmountExpression(maintenanceForm.amount) ?? 0)}</output></div>
            <div className="entry-amount-entry"><input id="maintenance-amount-input" dir="ltr" type="text" inputMode="decimal" value={maintenanceForm.amountDraft} onChange={(event) => setMaintenanceForm((current) => ({ ...current, amountDraft: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addMaintenanceAmount(); } }} placeholder="أدخل مبلغًا" /><button type="button" className="entry-amount-add" onClick={addMaintenanceAmount}>إضافة</button></div>
            <div className="entry-amount-list" aria-label="مبالغ الصيانة المضافة">{splitAmountExpression(maintenanceForm.amount).map((amount, index) => <span className="entry-amount-chip" key={`${amount}-${index}`}><span dir="ltr">{amount}</span><button type="button" aria-label={`حذف مبلغ الصيانة ${amount}`} onClick={() => removeMaintenanceAmount(index)}>×</button></span>)}</div>
          </div>
          <p className="maintenance-entry-help">سيُضاف المبلغ إلى بند الصيانة في آخر سجل للسيارة المختارة.</p>
          <button className="fleet-button fleet-button-primary fleet-submit" type="submit" disabled={!data.vehicles.length}>حفظ الصيانة</button>
        </form>
      </div>}

      {entryDialog && <section className={['fleet-entry-page', qcCardsCollapsed?'qc-cards-collapsed':'', maintenanceSectionOpen?'maintenance-open':'', (!maintenanceSectionOpen && entryMode === 'quick' && expenseInputMode === 'smart' && smartEntryOpen) ? 'qc-smart-mode' : ''].filter(Boolean).join(' ')} aria-label="صفحة تسجيل حركة المصروفات">
        <form className="fleet-modal fleet-entry-modal" noValidate onSubmit={saveEntry} onChange={() => { entryDraftSuppressedRef.current = false; if (entryFormError) setEntryFormError(''); }}>
          {editingEntryId && (() => {
            const editedEntry = data.entries.find(e => e.id === editingEntryId);
            const editedVehicle = data.vehicles.find(v => v.id === entryForm.vehicleId);
            const editDocumentNumber = editedEntry?.documentNumber || entryForm.documentNumber;
            return <div className="entry-edit-bar" role="status">
              <span className="entry-edit-bar-info">
                <span className="entry-edit-bar-part"><span className="entry-edit-bar-key">تعديل مستند</span><bdi dir="ltr" className="entry-edit-bar-value">{editDocumentNumber}</bdi></span>
                {editedVehicle && <span className="entry-edit-bar-part"><span className="entry-edit-bar-key">السيارة</span><bdi dir="ltr" className="entry-edit-bar-value">{editedVehicle.plate}</bdi></span>}
                {entryForm.date && <span className="entry-edit-bar-part"><span className="entry-edit-bar-key">التاريخ</span><bdi dir="ltr" className="entry-edit-bar-value">{entryForm.date}</bdi></span>}
              </span>
              <span className="entry-edit-bar-actions">
                <button type="button" className="entry-edit-save-btn" onClick={(event) => {
                  // نفس مسار زرار الحفظ الأساسي: تثبيت المسودات في الذكي/اليدوي ثم submit واحد للنموذج
                  if (entryMode === 'full') {
                    (event.currentTarget as HTMLElement).closest('form')?.requestSubmit();
                    return;
                  }
                  saveFromQuickTable(event as unknown as React.KeyboardEvent<HTMLDivElement>);
                }}><Save size={15} aria-hidden="true" />حفظ التعديل</button>
                <button type="button" className="entry-edit-cancel-btn" onClick={cancelEdit}>إلغاء التعديل</button>
              </span>
            </div>;
          })()}
          {/* زر التبديل */}
          <div className="entry-mode-toggle">
            <button type="button" className={['entry-mode-smart-btn', !maintenanceSectionOpen && entryMode === 'quick' && expenseInputMode === 'smart' ? 'is-active' : ''].filter(Boolean).join(' ')} onClick={() => { closeQuickEditors(); setSbVehicleDraft(''); setSbVehicleOpen(false); setSbVehicleError(false); if (entryMode !== 'quick') setEntryMode('quick'); setExpenseInputMode('smart'); setSmartFuelEditMode(false); setSmartFuelEditIndex(null); setSmartEntryOpen(true); setMaintenanceSectionOpen(false); }}><Sparkles size={15} aria-hidden="true" />إدخال ذكي</button>
            <button type="button" className={!maintenanceSectionOpen && entryMode === 'quick' && expenseInputMode === 'manual' ? 'is-active' : ''} onClick={() => { closeQuickEditors(); setSbVehicleDraft(''); setSbVehicleOpen(false); setSbVehicleError(false); if (entryMode !== 'quick') setEntryMode('quick'); setExpenseInputMode('manual'); setSmartFuelEditMode(false); setSmartFuelEditIndex(null); setSmartEntryOpen(false); setMaintenanceSectionOpen(false); }}>إدخال يدوي</button>
            <button type="button" className={!maintenanceSectionOpen && entryMode === 'full' ? 'is-active' : ''} onClick={() => {
              if (quickFuelAmountDraft.trim() && !commitQuickFuelAmount()) {
                quickFuelInputRef.current?.focus();
                return;
              }
              if (quickExpenseAmountDraft.trim() && quickExpenseType) {
                if (!commitQuickExpenseAmount()) {
                  quickExpenseAmountInputRef.current?.focus();
                  return;
                }
              } else if (quickExpenseAmountDraft.trim()) {
                setQuickExpenseAmountDraft('');
              }
              setQuickExpensesMenuOpen(false);
              setQuickExpenseType(null);
              setSmartEntryOpen(false);
              setMaintenanceSectionOpen(false);
              setEntryMode('full');
            }}>النموذج الكامل</button>
            {canEditFleet && <button type="button" className="entry-mode-maintenance-btn" onClick={toggleMaintenanceSection} aria-expanded={maintenanceSectionOpen}><Wrench size={15} aria-hidden="true" />صيانة</button>}
            <button type="button" className="entry-mode-home-btn" onClick={closeEntryPage} title="الرئيسية" aria-label="الرئيسية"><Home size={17} aria-hidden="true" /></button>
            <div className="entry-mode-docnum-group" ref={docSearchToolbarRef}>
              {sequenceBadgeRows.length > 0 && <button type="button"
                ref={sequenceQuickBadgeRef}
                className={['entry-mode-seq-badge', sequenceQuickPanelOpen ? 'is-open' : ''].filter(Boolean).join(' ')}
                onPointerDown={() => { const active = document.activeElement; if (active instanceof HTMLElement && active !== sequenceQuickBadgeRef.current) sequenceQuickReturnFocusRef.current = active; }}
                onClick={toggleSequenceQuickPanel}
                aria-expanded={sequenceQuickPanelOpen}
                aria-label={`ناقص ${sequenceBadgeRows.length} من غير ملاحظة`}
                title={`ناقص ${numberFormat.format(sequenceBadgeRows.length)}: ${sequenceBadgeRows.map((row) => row.raw).join('، ')} من غير ملاحظة`}
              >
                <AlertCircle size={15} aria-hidden="true" />
                {/* الأرقام تظهر بس لو الناقص 3 أو أقل (زي ناقص 2: 600، 601)، وأكتر من 3 يعرض العدد بس (زي ناقص 36) — والأرقام كلها تفضل في اللوحة. على التلفون العدد بس دايمًا عبر CSS. */}
                {sequenceBadgeRows.length <= 3
                  ? <><span className="entry-mode-seq-badge-text">ناقص <bdi>{numberFormat.format(sequenceBadgeRows.length)}</bdi><span className="entry-mode-seq-badge-sep" aria-hidden="true">:</span></span><span className="entry-mode-seq-badge-nums" dir="ltr">{sequenceBadgeRows.map((row) => row.raw).join('، ')}</span></>
                  : <span className="entry-mode-seq-badge-text">ناقص <bdi>{numberFormat.format(sequenceBadgeRows.length)}</bdi></span>}
              </button>}
              {canEditFleet && <button type="button"
                className={['entry-mode-docsearch-btn', docSearchOpen ? 'is-open' : ''].filter(Boolean).join(' ')}
                title="بحث برقم المستند" aria-label="بحث برقم المستند"
                onClick={() => { if (docSearchOpen) { resetDocSearch(); } else { setDocSearchOpen(true); setDocSearchQuery(''); setDocSearchError(''); setDocSearchResults([]); window.setTimeout(() => docSearchInputRef.current?.focus(), 0); } }}
              ><Search size={17} aria-hidden="true" /></button>}
              <button type="button"
                className="entry-mode-docnum-badge"
                onClick={() => { resetDocSearch(); invokeLastEntry(); }}
                title="استدعاء آخر سجل للتعديل">
                <span className="entry-mode-docnum-label">آخر رقم مستند</span>
                <strong className="entry-mode-docnum-value">{lastDocumentNumber || '—'}</strong>
              </button>
              {canEditFleet && docSearchOpen && <div className="doc-search-box entry-mode-docsearch-box" onKeyDown={e => { if (e.key === 'Escape') resetDocSearch(); }}>
                <input ref={docSearchInputRef} type="text" className="doc-search-input" value={docSearchQuery} placeholder="رقم المستند" aria-label="ابحث برقم المستند"
                  autoFocus
                  onChange={e => { setDocSearchQuery(e.target.value); setDocSearchError(''); setDocSearchResults([]); }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); if (docSearchQuery.trim()) searchByDocNumber(docSearchQuery); }
                    else if (e.key === 'ArrowDown') { e.preventDefault(); setDocSearchHighlight(h => Math.min(h + 1, docSearchResults.length - 1)); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); setDocSearchHighlight(h => Math.max(h - 1, 0)); }
                  }}
                />
                {docSearchError && <div className="doc-search-error">{docSearchError}</div>}
                {docSearchResults.length > 0 && <div className="doc-search-results">
                  {docSearchResults.map((e, i) => {
                    const v = data.vehicles.find(x => x.id === e.vehicleId);
                    const total = entryTotalCost(e);
                    return <button type="button" key={e.id} className={['doc-search-result-item', i === docSearchHighlight ? 'is-highlighted' : ''].filter(Boolean).join(' ')}
                      onMouseEnter={() => setDocSearchHighlight(i)}
                      onClick={() => { resetDocSearch(); invokeEntry(e); }}>
                      <span className="doc-result-doc">{e.documentNumber}</span>
                      <span className="doc-result-date">{formatEntryDateInput(e.date)}</span>
                      <span className="doc-result-plate">{v?.plate || '—'}</span>
                      <span className="doc-result-driver">{e.driver || '—'}</span>
                      <span className="doc-result-total">{currencyFormat.format(total)}</span>
                    </button>;
                  })}
                </div>}
              </div>}
            </div>
          </div>
          {/* لوحة "ناقص من غير ملاحظة" السريعة: تفتح تحت الشريط من غير ما تلمس التسجيل الشغال */}
          {sequenceQuickPanelOpen && sequenceBadgeRows.length > 0 && <div
            className="entry-mode-seq-panel"
            ref={sequenceQuickPanelRef}
            role="dialog"
            aria-label="ناقص من غير ملاحظة"
            onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }}>
            <div className="entry-mode-seq-panel-head">
              <span className="entry-mode-seq-panel-title">ناقص من غير ملاحظة <small><CalendarDays size={12} aria-hidden="true" />{deviationMonthDisplayName(sequenceBadgeMonth)}</small></span>
              <span className="entry-mode-seq-panel-kinds">
                <button type="button" className={sequenceQuickKind === 'cancelled' ? 'is-active' : ''} onClick={() => setSequenceQuickKind('cancelled')}><X size={12} aria-hidden="true" />ملغي</button>
                <button type="button" className={sequenceQuickKind === 'maintenance' ? 'is-active' : ''} onClick={() => setSequenceQuickKind('maintenance')}><Wrench size={12} aria-hidden="true" />صيانة</button>
              </span>
              <button type="button" className="entry-mode-seq-panel-close" onClick={closeSequenceQuickPanel} aria-label="إغلاق">×</button>
            </div>
            <div className="entry-mode-seq-panel-bulk">
              <button type="button" className={['entry-mode-seq-bulk-select', sequenceQuickAllSelected ? 'is-active' : ''].filter(Boolean).join(' ')} onClick={toggleSequenceQuickAll} aria-pressed={sequenceQuickAllSelected}>{sequenceQuickAllSelected ? 'إلغاء تحديد الكل' : 'تحديد الكل'}</button>
              <input type="text" className="entry-mode-seq-bulk-input" value={sequenceQuickBulkNote} placeholder="ملاحظة للكل — مثال: ملغي" aria-label="ملاحظة للكل"
                onChange={(e) => setSequenceQuickBulkNote(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveSequenceQuickBulk(); } }} />
              <button type="button" className="entry-mode-seq-bulk-save" disabled={!canEditFleet || sequenceQuickSelected.size === 0 || !sequenceQuickBulkNote.trim()} onClick={saveSequenceQuickBulk}><Save size={13} aria-hidden="true" />حفظ {sequenceQuickSelected.size > 0 ? `المحدد (${numberFormat.format(sequenceQuickSelected.size)})` : 'الكل'}</button>
            </div>
            <div className="entry-mode-seq-rows">
              {sequenceBadgeRows.map((row) => <div className="entry-mode-seq-row" key={row.number}>
                <label className="entry-mode-seq-row-select">
                  <input type="checkbox" checked={sequenceQuickSelected.has(row.number)} onChange={() => toggleSequenceQuickRow(row.number)} />
                  <bdi className="entry-mode-seq-row-num">{row.raw}</bdi>
                </label>
                <input type="text" className="entry-mode-seq-row-input" value={sequenceQuickDrafts[row.number] ?? ''} placeholder="ملاحظة" aria-label={`ملاحظة الرقم ${row.raw}`}
                  onChange={(e) => setSequenceQuickDraft(row.number, e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveSequenceQuickRow(row.number); } }} />
                <button type="button" className="entry-mode-seq-row-save" disabled={!canEditFleet || !(sequenceQuickDrafts[row.number] || '').trim()} onClick={() => saveSequenceQuickRow(row.number)}>حفظ</button>
              </div>)}
            </div>
          </div>}
          {/* قسم الصيانة المستقل: عند فتحه يظهر لوحده ويُخفى الإدخال تحته (ذكي/يدوي/نموذج كامل) */}
          {canEditFleet && (
            <section className={['maintenance-inline', maintenanceSectionOpen ? 'is-open' : ''].filter(Boolean).join(' ')} aria-label="إضافة صيانة - مصروف مستقل" onKeyDown={(e) => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); saveMaintenanceInline(); } }}>
                  <div className="maintenance-inline-bar" aria-expanded={maintenanceSectionOpen}>
                    <span className="maintenance-inline-bar-text">إضافة صيانة <small>مصروف مستقل</small></span>
                    <span className="maintenance-inline-bar-actions">
                      <button type="button" className="maintenance-clear-draft-btn maintenance-inline-bar-action" onClick={(event) => { event.stopPropagation(); clearMaintenanceDraft(); }}>مسح</button>
                    </span>
                  </div>
                  <div className="maintenance-inline-body">
                    <div className="maintenance-inline-fields">
                      <div className="maintenance-inline-field maintenance-inline-field--vehicle">
                        <span className="maintenance-inline-label">السيارة</span>
                        <div className="maintenance-inline-vehicle-row" style={{position:'relative'}}>
                          <input
                            ref={maintenanceSectionVehicleSearchRef}
                            type="text"
                            className="maintenance-inline-search maintenance-inline-search--combo"
                            value={maintenanceVehicleSearch}
                            placeholder="ابحث برقم السيارة أو المكان"
                            aria-label="السيارة"
                            aria-expanded={maintenanceVehicleOpen}
                            aria-autocomplete="list"
                            onChange={(e) => updateMaintenanceVehicleSearch(e.target.value)}
                            onFocus={() => { if (!maintenanceVehicleSelected) { calcMaintenanceDropRect(); setMaintenanceVehicleOpen(true); setMaintenanceVehicleHighlight(0); } }}
                            onBlur={() => window.setTimeout(() => setMaintenanceVehicleOpen(false), 200)}
                            onKeyDown={(e) => {
                              const list = filterVehicles(maintenanceVehicleSearch, data.vehicles);
                              if (e.key === 'ArrowDown') { e.preventDefault(); calcMaintenanceDropRect(); setMaintenanceVehicleOpen(true); setMaintenanceVehicleHighlight((h) => Math.min(h + 1, list.length - 1)); }
                              else if (e.key === 'ArrowUp') { e.preventDefault(); setMaintenanceVehicleHighlight((h) => Math.max(h - 1, 0)); }
                              else if (e.key === 'Enter') { e.preventDefault(); if (maintenanceVehicleOpen && list[maintenanceVehicleHighlight]) { const v = list[maintenanceVehicleHighlight]; selectMaintenanceVehicle(v.id, v.plate, v.name); } else if (!maintenanceForm.vehicleId) { setMaintenanceVehicleError('رقم السيارة غلط، اختر سيارة من القائمة'); } }
                              else if (e.key === 'Tab' && maintenanceVehicleOpen && list[maintenanceVehicleHighlight]) { const v = list[maintenanceVehicleHighlight]; selectMaintenanceVehicle(v.id, v.plate, v.name); }
                              else if (e.key === 'Escape') { setMaintenanceVehicleOpen(false); }
                            }}
                          />
                          {maintenanceVehicleSearch && (
                            <button type="button" className="maintenance-inline-combo-clear" aria-label="مسح السيارة" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); clearMaintenanceVehicle(); }}>×</button>
                          )}
                          <button type="button" className="maintenance-inline-combo-arrow" aria-label="فتح قائمة السيارات" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); calcMaintenanceDropRect(); setMaintenanceVehicleOpen((o) => !o); maintenanceSectionVehicleSearchRef.current?.focus(); }}>
                            <ChevronDown size={14} aria-hidden="true" />
                          </button>
                          {maintenanceVehicleOpen && maintenanceDropRect && (
                            <div className="maintenance-inline-combo-drop maintenance-inline-combo-drop--fixed" style={{position:'fixed',top:maintenanceDropRect.top,left:maintenanceDropRect.left,width:maintenanceDropRect.width}}>
                              {filterVehicles(maintenanceVehicleSearch, data.vehicles).length === 0
                                ? <div className="maintenance-inline-combo-empty">{data.vehicles.length ? 'لا توجد سيارات مطابقة' : 'لا توجد سيارات'}</div>
                                : filterVehicles(maintenanceVehicleSearch, data.vehicles).map((v, i) => (
                                  <button
                                    key={v.id}
                                    type="button"
                                    className={['maintenance-inline-combo-item', i === maintenanceVehicleHighlight ? 'is-highlighted' : '', v.id === maintenanceForm.vehicleId ? 'is-selected' : ''].filter(Boolean).join(' ')}
                                    onMouseDown={(e) => { e.preventDefault(); selectMaintenanceVehicle(v.id, v.plate, v.name); }}
                                    onMouseEnter={() => setMaintenanceVehicleHighlight(i)}
                                  >{v.plate} · {v.name}</button>
                                ))
                              }
                            </div>
                          )}
                        </div>
                        {maintenanceVehicleError && <p className="maintenance-vehicle-error" role="alert">{maintenanceVehicleError}</p>}
                      </div>
                      <div className="maintenance-inline-field maintenance-inline-field--amount">
                        <span className="maintenance-inline-label">مبلغ الصيانة بالجنيه</span>
                        <div className="maintenance-inline-amount-row">
                          <div className="entry-amount-entry"><input id="maintenance-inline-amount-input" ref={maintenanceAmountInputRef} dir="ltr" type="text" inputMode="decimal" value={maintenanceForm.amountDraft} onChange={(event) => setMaintenanceForm((current) => ({ ...current, amountDraft: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addMaintenanceAmount(); } }} placeholder="أدخل مبلغًا" /><button type="button" className="entry-amount-add" onClick={addMaintenanceAmount}>إضافة</button></div>
                          <div className="entry-amount-total"><span>الإجمالي</span><output aria-live="polite">{numberFormat.format(parseAmountExpression(maintenanceForm.amount) ?? 0)}</output></div>
                        </div>
                        {splitAmountExpression(maintenanceForm.amount).length > 0 && <div className="entry-amount-list" aria-label="مبالغ الصيانة المضافة">{splitAmountExpression(maintenanceForm.amount).map((amount, index) => <span className="entry-amount-chip" key={`${amount}-${index}`}><span dir="ltr">{amount}</span><button type="button" aria-label={`حذف مبلغ الصيانة ${amount}`} onClick={() => removeMaintenanceAmount(index)}>×</button></span>)}</div>}
                      </div>
                      <div className="maintenance-inline-field maintenance-inline-field--docnum">
                        <span className="maintenance-inline-label">رقم مستند الصيانة</span>
                        <input
                          className="maintenance-inline-docnum-input"
                          dir="ltr"
                          type="text"
                          inputMode="numeric"
                          value={maintenanceForm.documentNumber}
                          placeholder="اتركه فاضي من غير ملاحظة"
                          aria-label="رقم مستند الصيانة"
                          onChange={(event) => setMaintenanceForm((current) => ({ ...current, documentNumber: event.target.value }))}
                        />
                        <small className="maintenance-inline-docnum-help">جاهز بالرقم اللي بعد آخر رقم مستند — يسجل ملاحظة تسلسل صيانة وتحذفه من الناقص</small>
                      </div>
                      <div className="maintenance-inline-field maintenance-inline-field--save">
                        <span className="maintenance-inline-label" aria-hidden="true">&nbsp;</span>
                        <button className="fleet-button fleet-button-primary maintenance-inline-save" type="button" disabled={!data.vehicles.length||isSavingMaintenanceInline} onClick={saveMaintenanceInline}>حفظ صيانة</button>
                      </div>
                    </div>
                    <p className="maintenance-entry-help">سيُضاف المبلغ إلى بند الصيانة في آخر سجل للسيارة المختارة.</p>
                  </div>
                </section>
          )}
          {/* شبكة الكروت */}
          {entryMode === 'quick' && (
            <>
              <div className={['qc-wrapper', qcCardsCollapsed?'qc-cards-collapsed':''].filter(Boolean).join(' ')}>
              {(()=>{
                return(
                  <div className="qc-collapsible-top">
                    <div className="entry-section-title qc-section-title"><span>01</span><div><h3>بيانات العهدة</h3></div></div>
                    <div className="qc-grid">
                      {(()=>{const v=data.vehicles?.find(v=>v.id===entryForm.vehicleId);const ok=!!v;return(<button type="button" className={['qc-card','qc-card--vehicle',quickActiveCard==='vehicle'?'qc-card--active':''].filter(Boolean).join(' ')} style={v?vehicleToneStyle(v.id,data.vehicles,normalizeVehicleTypeColors(data.vehicleTypeColors)):undefined} onClick={()=>openCard('vehicle')}><div className="qc-card-icon"><Car size={18}/></div><div className="qc-card-body"><div className="qc-card-label">السيارة</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?v.plate+' · '+v.name:'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const ok=!!entryForm.documentNumber.trim();return(<button type="button" className={['qc-card',quickActiveCard==='documentNumber'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('documentNumber')}><div className="qc-card-icon"><ClipboardList size={18}/></div><div className="qc-card-body"><div className="qc-card-label">رقم المستند</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?entryForm.documentNumber:'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const ok=!!entryForm.date;return(<button type="button" className={['qc-card',quickActiveCard==='date'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('date')}><div className="qc-card-icon"><CalendarDays size={18}/></div><div className="qc-card-body"><div className="qc-card-label">التاريخ</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?entryForm.date:'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const ok=!!entryForm.driver.trim();return(<button type="button" className={['qc-card',quickActiveCard==='driver'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('driver')}><div className="qc-card-icon"><Truck size={18}/></div><div className="qc-card-body"><div className="qc-card-label">السائق</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?entryForm.driver:'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const ok=!!entryForm.route.trim();return(<button type="button" className={['qc-card',quickActiveCard==='route'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('route')}><div className="qc-card-icon"><MapPinned size={18}/></div><div className="qc-card-body"><div className="qc-card-label">خط السير</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?entryForm.route:'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const ok=!!entryForm.currentOdometer;return(<button type="button" className={['qc-card',quickActiveCard==='currentOdometer'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('currentOdometer')}><div className="qc-card-icon"><Gauge size={18}/></div><div className="qc-card-body"><div className="qc-card-label">القراءة الحالية</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?entryForm.currentOdometer:'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const sl=splitAmountExpression(entryForm.fuelActualValue).filter(s=>s.trim());const tot=parseAmountExpression(entryForm.fuelActualValue);const ok=tot!==null&&tot>0;return(<button type="button" className={['qc-card',quickActiveCard==='fuel'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('fuel')}><div className="qc-card-icon"><Fuel size={18}/></div><div className="qc-card-body"><div className="qc-card-label">مصروف الوقود</div><div className={'qc-card-value'+(ok?'':' qc-card-value--empty')}>{ok?numberFormat.format(tot!)+' ('+sl.length+')'  :'اضغط'}</div></div>{ok&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                      {(()=>{const ev=Object.values(entryForm.expenses);const tot=ev.reduce((s,v)=>s+(parseAmountExpression(v)??0),0);const cnt=ev.filter(v=>v.trim()).length;return(<button type="button" className={['qc-card',quickActiveCard==='expenses'?'qc-card--active':''].filter(Boolean).join(' ')} onClick={()=>openCard('expenses')}><div className="qc-card-icon"><Calculator size={18}/></div><div className="qc-card-body"><div className="qc-card-label">المصاريف</div><div className={'qc-card-value'+(cnt>0?'':' qc-card-value--empty')}>{cnt>0?numberFormat.format(tot)+' ('+cnt+')'  :'اضغط'}</div></div>{cnt>0&&<Check size={12} className="qc-card-check"/>}</button>);})()}
                    </div>{/* /qc-grid */}
                    {(()=>{const start=entryForm.startOdometer;const curr=entryForm.currentOdometer;const dist=(curr&&start&&Number(curr)>=Number(start))?Number(curr)-Number(start):null;return(
                      <div className="qc-info-line">
                        <span>القراءة السابقة: <strong>{entryForm.vehicleId && start ? start : '—'}</strong></span>
                        <span>المسافة: <strong>{dist!==null?dist+' كم':'—'}</strong></span>
                        <span>اللترات: <strong>{(curr&&entryForm.liters)?String(Number(entryForm.liters)):'—'}</strong></span>
                      </div>
                    );})()}
                  </div>
                );
              })()}
              {quickActiveCard&&quickActiveCard==='vehicle'&&(()=>{
                return(
                  <div className="qc-editor qc-vehicle-select">
                    <div className="qc-editor-header"><span className="qc-editor-title">السيارة</span><span className="qc-editor-hint">ابحث برقم اللوحة أو الاسم</span></div>
                    {quickCellError&&<div className="qc-editor-error">{quickCellError}</div>}
                    <div className="qc-editor-row">
                      <input ref={quickEditorInputRef} type="search" className="qc-editor-input" value={quickVehicleSearch} onChange={e=>{setQuickVehicleSearch(e.target.value);setQuickCellError('');}} placeholder="رقم اللوحة أو الاسم"
                        onKeyDown={e=>{
                          if(e.key==='Enter'){e.preventDefault();if(qcVehicleMatches.length===1){selectEntryVehicle(qcVehicleMatches[0].id);setQuickVehicleSearch('');advanceToNextCard('vehicle');}else if(qcVehicleMatches.length===0){setQuickCellError(quickVehicleSearch.trim()?'لا توجد سيارة مطابقة':'اكتب رقم اللوحة أو الاسم');}else{setQuickCellError('اختر سيارة من النتائج');}}
                          else if(e.key==='Escape'){e.preventDefault();setQuickActiveCard(null);setQuickCellError('');}
                        }}/>
                    </div>
                    <div className="qc-vehicle-results qc-vehicle-chips">
                      {qcVehicleMatches.length===0
                        ? <div className="qc-vehicle-empty">{quickVehicleSearch.trim()?'لا توجد سيارات مطابقة للبحث':'اكتب للبحث عن سيارة'}</div>
                        : qcVehicleMatches.map(vehicle=>(
                          <button type="button" key={vehicle.id} className={['qc-vehicle-chip','qc-vehicle-tone',entryForm.vehicleId===vehicle.id?'is-selected':''].filter(Boolean).join(' ')} style={vehicleToneStyle(vehicle.id,data.vehicles,normalizeVehicleTypeColors(data.vehicleTypeColors))} onClick={()=>{selectEntryVehicle(vehicle.id);setQuickVehicleSearch('');setQuickCellError('');advanceToNextCard('vehicle');}}>
                            <span className="qc-vehicle-chip-plate" dir="ltr">{vehicle.plate}</span>
                            <span className="qc-vehicle-chip-name">{vehicle.name}</span>
                          </button>
                        ))}
                    </div>
                  </div>
                );
              })()}
              {quickActiveCard&&quickActiveCard==='date'&&(()=>{
                // حساب شهر التقويم المعروض من المسودة أو من entryForm.date أو النهاردة
                const parsedDraft = parseEntryDateInput(quickDateDraft);
                const parsedEntry = parseEntryDateInput(entryForm.date || '');
                const baseIso = parsedDraft || parsedEntry || '';
                const todayD = new Date();
                const todayYear = todayD.getFullYear();
                const todayMonth = todayD.getMonth()+1;
                const todayDate2 = todayD.getDate();
                const baseYear = baseIso ? parseInt(baseIso.slice(0,4)) : todayYear;
                const baseMonth = baseIso ? parseInt(baseIso.slice(5,7)) : todayMonth;
                const baseDay = baseIso ? parseInt(baseIso.slice(8,10)) : 0;
                const cv = calendarViewMonth || { year: baseYear, month: baseMonth };
                // حساب خلايا الشهر (السبت=0 ... الجمعة=6)
                const daysInMonth = new Date(cv.year, cv.month, 0).getDate();
                const firstDow = new Date(cv.year, cv.month-1, 1).getDay(); // 0=Sun..6=Sat
                const calOffset = (firstDow + 1) % 7; // تحويل لبداية السبت
                const cells: (number|null)[] = Array(calOffset).fill(null).concat(Array.from({length:daysInMonth},(_,i)=>i+1));
                while(cells.length % 7 !== 0) cells.push(null);
                const monthAr = new Intl.DateTimeFormat('ar-EG',{month:'long'}).format(new Date(cv.year,cv.month-1,1));
                const selectedDay = (parsedDraft||parsedEntry) && parseInt((parsedDraft||parsedEntry||'').slice(0,4))===cv.year && parseInt((parsedDraft||parsedEntry||'').slice(5,7))===cv.month ? parseInt((parsedDraft||parsedEntry||'').slice(8,10)) : 0;
                const todayDay = todayYear===cv.year && todayMonth===cv.month ? todayDate2 : 0;
                const dowAr=['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
                const dayName = baseIso ? dowAr[new Date(baseIso).getDay()] : '';
                const pickDay = (d:number) => {
                  const iso = `${cv.year}-${String(cv.month).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
                  const display = `${String(d).padStart(2,'0')}/${String(cv.month).padStart(2,'0')}/${cv.year}`;
                  setQuickDateDraft(display);
                };
                return(
                  <div className="qc-editor qc-date-editor" key="qc-date-editor">
                    <div className="qc-editor-header"><span className="qc-editor-title">التاريخ</span></div>
                    {quickCellError&&<div className="qc-editor-error">{quickCellError}</div>}
                    <div className="qc-date-body">
                      <div className="qc-date-left">
                        <div className="qc-date-input-row">
                          <input ref={quickEditorInputRef} type="text" inputMode="decimal" enterKeyHint="next" className={['qc-editor-input',entryDateMissing?'qc-editor-input--missing':''].filter(Boolean).join(' ')} value={quickDateDraft} onChange={e=>{setQuickDateDraft(e.target.value);if(entryDateMissing)setEntryDateMissing(false);const p=parseEntryDateInput(e.target.value);if(p){const y=parseInt(p.slice(0,4)),m=parseInt(p.slice(5,7));setCalendarViewMonth({year:y,month:m});}}} onFocus={e=>e.currentTarget.select()} placeholder="اكتب التاريخ"
                            onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(commitEditorDraft('date'))advanceToNextCard('date');}else if(e.key==='Escape'){e.preventDefault();setQuickActiveCard(null);setQuickCellError('');}}}/>
                          <button type="button" className="qc-editor-commit" onClick={()=>{if(commitEditorDraft('date'))advanceToNextCard('date');}}>◄ تثبيت وانتقال</button>
                          <button type="button" className="qc-editor-cancel" onClick={()=>{setQuickActiveCard(null);setQuickCellError('');}}>إلغاء</button>
                        </div>
                        {dayName&&<div className="qc-date-dayname"><span>🗓</span> {dayName}</div>}
                      </div>
                      <div className="qc-cal">
                        <div className="qc-cal-head">
                          <button type="button" className="qc-cal-nav" onClick={()=>setCalendarViewMonth(p=>{const c=p||{year:cv.year,month:cv.month};const m=c.month===1?12:c.month-1;const y=c.month===1?c.year-1:c.year;return{year:y,month:m};})}>{'<'}</button>
                          <span className="qc-cal-title">{monthAr} {cv.year}</span>
                          <button type="button" className="qc-cal-nav" onClick={()=>setCalendarViewMonth(p=>{const c=p||{year:cv.year,month:cv.month};const m=c.month===12?1:c.month+1;const y=c.month===12?c.year+1:c.year;return{year:y,month:m};})}>{'>'}</button>
                        </div>
                        <div className="qc-cal-grid">
                          {['السبت','الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة'].map(d=><span key={d} className="qc-cal-dow">{d}</span>)}
                          {cells.map((d,i)=>d===null?<span key={'e'+i} className="qc-cal-empty"/>:<button key={d} type="button" className={['qc-cal-day',d===selectedDay?'is-selected':'',d===todayDay&&d!==selectedDay?'is-today':''].filter(Boolean).join(' ')} onMouseDown={e=>e.preventDefault()} onClick={()=>{pickDay(d);window.setTimeout(()=>quickEditorInputRef.current?.focus(),0);}}>{d}</button>)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
              {quickActiveCard&&['documentNumber','currentOdometer'].includes(quickActiveCard)&&(()=>{
                const lbl:Record<string,string>={documentNumber:'رقم المستند',currentOdometer:'القراءة الحالية'};
                const hint:Record<string,string>={currentOdometer:'≥ '+(entryForm.startOdometer??0)};
                const isO=quickActiveCard==='currentOdometer';
                const numericCard=quickActiveCard==='documentNumber'||isO;
                const dv=isO?quickCurrentOdometerDraft:quickEditorDraft;
                const sd=isO?setQuickCurrentOdometerDraft:setQuickEditorDraft;
                return(
                  <div className={['qc-editor',isO&&odometerReadingState?'is-odometer-alert':''].filter(Boolean).join(' ')} key={quickActiveCard}>
                    <div className="qc-editor-header"><span className="qc-editor-title">{lbl[quickActiveCard]}</span>{hint[quickActiveCard]&&<span className={'qc-editor-hint'+(isO?' qc-editor-hint-strong':'')}>{hint[quickActiveCard]}</span>}</div>
                    {/* الإنذار بيظهر جوه الكارت تحت الخانة (بمكان سطر السابقة) — مفيش رسالة فوق */}
                    {isO&&odometerAlertText
                      ? <div className="qc-strip-prior-odo qc-editor-prior-odo is-odometer-alert" role="alert"><span className="qc-strip-prior-label qc-odometer-alert-text">{odometerAlertText}</span></div>
                      : quickCellError&&<div className="qc-editor-error">{quickCellError}</div>}
                                        <div className="qc-editor-row">
                      <input ref={quickEditorInputRef} type="text" inputMode={numericCard?'numeric':'text'} enterKeyHint="next" className={'qc-editor-input'+(isO?' qc-editor-input--odometer':'')+(isO&&odometerReadingState?' is-odometer-alert':'')} value={dv} onChange={e=>sd(e.target.value)} onFocus={e=>e.currentTarget.select()} placeholder={lbl[quickActiveCard]}
                        onKeyDown={e=>{
                          if(e.key==='Enter'){e.preventDefault();if(commitEditorDraft(quickActiveCard))advanceToNextCard(quickActiveCard);}
                          else if(e.key==='Escape'){e.preventDefault();setQuickActiveCard(null);setQuickCellError('');}
                        }}/>
                      {isO&&odometerAlertText?null:(isO&&entryForm.startOdometer&&Number(entryForm.startOdometer)>0&&(
                        <div className="qc-strip-prior-odo qc-editor-prior-odo">
                          <span className="qc-strip-prior-label">السابقة: {Number(entryForm.startOdometer).toLocaleString('ar-EG')}</span>
                          <button type="button" className="qc-strip-prior-btn" onClick={()=>{sd(String(entryForm.startOdometer));window.setTimeout(()=>{if(commitEditorDraft(quickActiveCard))advanceToNextCard(quickActiveCard);},0);}}>نفس السابقة</button>
                        </div>
                      ))}
                      {!numericCard&&<button type="button" className="qc-editor-commit" onClick={()=>{if(commitEditorDraft(quickActiveCard))advanceToNextCard(quickActiveCard);}}>تثبيت</button>}
                      <button type="button" className="qc-editor-cancel" onClick={()=>{setQuickActiveCard(null);setQuickCellError('');}}>إلغاء</button>
                      {numericCard&&(()=>{const np=makeQuickNumpad({getInput:()=>quickEditorInputRef.current,getValue:()=>dv,setValue:(v)=>sd(v)});return <><QuickNumpad onKey={np.press} onBackspace={np.backspace} onClear={np.clear} onCommit={()=>{if(commitEditorDraft(quickActiveCard))advanceToNextCard(quickActiveCard);}} dotLabel="."/><button type="button" className="qc-editor-commit qc-editor-commit-mobile" onClick={()=>{if(commitEditorDraft(quickActiveCard))advanceToNextCard(quickActiveCard);}}>تثبيت وانتقل</button></>;})()}
                    </div>
                  </div>
                );
              })()}
              {quickActiveCard&&(quickActiveCard==='driver'||quickActiveCard==='route')&&(()=>{
                const kind=quickActiveCard as 'driver'|'route';
                const pool=kind==='driver'?allDrivers:allRoutes;
                const hiddenPool=(kind==='driver'?(data.hiddenDriverNames||[]):(data.hiddenRouteNames||[]));
                const draft=quickEditorDraft;
                const isManage=suggestManageMode===kind;
                const isShowHidden=suggestShowHidden===kind;
                const isAddMode=suggestAddMode===kind;
                const lbl2=kind==='driver'?'السائق':'خط السير';
                const searchPh=kind==='driver'?'ابحث في السائقين...':'ابحث في خطوط السير...';
                // عدّ الاستخدام مرة واحدة لكل حركة بالاسم المطبع (همزات/ة-ه/ي-ى/مسافات)
                const usageMap=new Map<string,number>();
                data.entries.forEach(e=>{const v=kind==='driver'?e.driver:e.route;if(v&&v.trim()){const k=normalizeAr(v);usageMap.set(k,(usageMap.get(k)||0)+1);}});
                const usageOf=(key:string)=>usageMap.get(key)||0;
                // تجميع الأسماء المتطابقة بعد التطبيع (الإسماعيلية = الاسماعيليه …)
                const groupsMap=new Map<string,string[]>();
                pool.forEach(s=>{const k=normalizeAr(s);if(!k)return;const l=groupsMap.get(k);if(l){if(!l.includes(s))l.push(s);}else groupsMap.set(k,[s]);});
                const dupGroups=Array.from(groupsMap.entries()).filter(([,v])=>v.length>1);
                const allRows:{name:string;key:string;groupSize:number;usage:number}[]=[];
                Array.from(groupsMap.entries()).forEach(([key,variants])=>{
                  const usage=usageOf(key);
                  variants.slice().sort((a,b)=>a.localeCompare(b,'ar')).forEach(name=>allRows.push({name,key,groupSize:variants.length,usage}));
                });
                // الترتيب الافتراضي: الأكثر استخدامًا ثم أبجدي
                allRows.sort((a,b)=>b.usage-a.usage||a.name.localeCompare(b.name,'ar'));
                const counts={all:allRows.length,dup:dupGroups.length,unused:allRows.filter(r=>r.usage===0).length};
                const filteredRows=allRows.filter(r=>!draft.trim()||normalizeArabic(r.name).includes(normalizeArabic(draft))).filter(r=>suggestFilter==='dup'?r.groupSize>1:suggestFilter==='unused'?r.usage===0:true);
                const unusedNames=allRows.filter(r=>r.usage===0).map(r=>r.name);
                // وضع الاختيار: نفس قائمة الاقتراحات الموحّدة (اسم واحد لكل مجموعة، الأكثر استخدامًا) — عرض فقط، مش دمج
                const baseSuggestionList=kind==='driver'?driverSuggestionNames:routeSuggestionNames;
                const selectionFiltered=baseSuggestionList.filter(n=>!draft.trim()||normalizeArabic(n).includes(normalizeArabic(draft)));
                const typed=draft.trim();
                const typedKey=typed?normalizeAr(typed):'';
                const existingMatch=typedKey?pool.find(s=>normalizeAr(s)===typedKey):undefined;
                const isNew=!!typed&&!existingMatch;
                const selectSuggestion=(s:string)=>{setQuickEditorDraft(s);setQuickCellError('');if(commitEditorDraft(kind,s)){advanceToNextCard(kind,true);}};
                const toggleAddMode=()=>{setSuggestAddMode(isAddMode?null:kind);setSuggestAddDraft('');setSuggestAddNotice('');setSuggestShowHidden(null);};
                const openManage=()=>{setSuggestManageMode(kind);setSuggestAddMode(null);setSuggestAddDraft('');setSuggestAddNotice('');setSuggestFilter('all');setSuggestShowHidden(null);};
                const backToSelect=()=>{setSuggestManageMode(null);setSuggestShowHidden(null);setSuggestFilter('all');};
                const commitAdd=()=>{
                  const n=suggestAddDraft.trim();
                  if(!n)return;
                  const key=normalizeAr(n);
                  const existing=pool.find(s=>normalizeAr(s)===key);
                  setSuggestAddMode(null);
                  setSuggestAddDraft('');
                  if(existing){setQuickEditorDraft(existing);setSuggestAddNotice('موجود بالفعل — تم اختياره');return;}
                  addSuggestion(kind,n);
                  setSuggestAddNotice('تمت إضافة الاسم للقائمة');
                };
                const commitTyped=()=>{
                  if(!typed)return;
                  if(existingMatch){selectSuggestion(existingMatch);return;}
                  addSuggestion(kind,typed);
                  selectSuggestion(typed);
                };
                const openMergePreview=()=>{
                  if(!dupGroups.length)return;
                  const rawUsage=(name:string)=>{const t=name.trim();return data.entries.reduce((c,e)=>{const v=kind==='driver'?e.driver:e.route;return v&&v.trim()===t?c+1:c;},0);};
                  const keep:Record<string,string>={};
                  dupGroups.forEach(([key,variants])=>{keep[key]=variants.slice().sort((a,b)=>rawUsage(b)-rawUsage(a)||a.localeCompare(b,'ar'))[0];});
                  setSuggestMergePreview({kind,groups:dupGroups.map(([key,variants])=>({key,variants,usage:usageOf(key)})),keep});
                };
                return(
                  <div className="qc-editor qc-suggest-editor" key={quickActiveCard}>
                    <div className="qc-suggest-head">
                      <span className="qc-editor-title">{lbl2}</span>
                      {canEditFleet&&<button type="button" className="qc-smgr-btn" onClick={toggleAddMode} title="إضافة اسم جديد">+ إضافة</button>}
                      <span className="qc-suggest-head-spacer" aria-hidden="true"/>
                      {canEditFleet&&(isManage
                        ?<button type="button" className="qc-smgr-btn qc-smgr-btn--active" onClick={backToSelect} title="رجوع لاختيار الاسم">رجوع للاختيار</button>
                        :<button type="button" className="qc-smgr-btn" onClick={openManage} title="إدارة الأسماء">إدارة</button>)}
                      {canEditFleet&&isManage&&<button type="button" className="qc-suggest-merge-all" onClick={openMergePreview} disabled={!dupGroups.length} title="دمج الأسماء المكررة"><GitMerge size={14}/> دمج المكرر</button>}
                    </div>
                    {quickCellError&&<div className="qc-editor-error">{quickCellError}</div>}
                    {isAddMode&&<div className="qc-suggest-add-row">
                      <input type="text" className="qc-suggest-add-input" value={suggestAddDraft} onChange={e=>{setSuggestAddDraft(e.target.value);if(suggestAddNotice)setSuggestAddNotice('');}} placeholder={`اسم ${lbl2} الجديد`}
                        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commitAdd();}else if(e.key==='Escape'){e.preventDefault();setSuggestAddMode(null);setSuggestAddDraft('');setSuggestAddNotice('');}}}
                        autoFocus/>
                      <button type="button" className="qc-suggest-add-save" onClick={commitAdd} disabled={!suggestAddDraft.trim()}>حفظ</button>
                      <button type="button" className="qc-smgr-btn" onClick={()=>{setSuggestAddMode(null);setSuggestAddDraft('');setSuggestAddNotice('');}}>إلغاء</button>
                    </div>}
                    {suggestAddNotice&&<div className="qc-suggest-notice">{suggestAddNotice}</div>}
                    <div className="qc-editor-row qc-suggest-search-row">
                      <span className="qc-suggest-search-icon" aria-hidden="true"><Search size={15}/></span>
                      <input ref={quickEditorInputRef} type="text" className="qc-editor-input qc-suggest-search" value={draft} onChange={e=>{setQuickEditorDraft(e.target.value);setQuickCellError('');}} onFocus={e=>e.currentTarget.select()} placeholder={searchPh}
                        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commitTyped();}else if(e.key==='Escape'){e.preventDefault();setQuickActiveCard(null);setQuickCellError('');}}}/>
                      {isNew&&<button type="button" className="qc-editor-commit" onClick={commitTyped}>إضافة واختيار</button>}
                      {!isNew&&existingMatch&&<button type="button" className="qc-editor-commit qc-suggest-exists" onClick={()=>selectSuggestion(existingMatch)}>موجود بالفعل</button>}
                      <button type="button" className="qc-editor-cancel" onClick={()=>{setQuickActiveCard(null);setQuickCellError('');setSuggestShowHidden(null);setSuggestAddMode(null);setSuggestAddNotice('');}}>إلغاء</button>
                    </div>
                    {isManage&&<>
                      <div className="qc-suggest-filters" role="group" aria-label="فلترة الأسماء">
                        <button type="button" className={['qc-suggest-filter',suggestFilter==='all'?'is-active':''].join(' ')} onClick={()=>setSuggestFilter('all')}>الكل <span className="qc-suggest-filter-count">{counts.all}</span></button>
                        <button type="button" className={['qc-suggest-filter',suggestFilter==='dup'?'is-active':''].join(' ')} onClick={()=>setSuggestFilter('dup')}>مكرر <span className="qc-suggest-filter-count">{counts.dup}</span></button>
                        <button type="button" className={['qc-suggest-filter',suggestFilter==='unused'?'is-active':''].join(' ')} onClick={()=>setSuggestFilter('unused')}>غير مستخدم <span className="qc-suggest-filter-count">{counts.unused}</span></button>
                        {suggestFilter==='unused'&&canEditFleet&&<button type="button" className="qc-suggest-del-unused" onClick={()=>openDeleteUnused(kind,unusedNames)} disabled={!unusedNames.length}>حذف غير المستخدم</button>}
                        {hiddenPool.length>0&&<button type="button" className="qc-smgr-hidden-btn" onClick={()=>setSuggestShowHidden(isShowHidden?null:kind)}>{isShowHidden?'إخفاء المخفية':'المخفية'} ({hiddenPool.length})</button>}
                      </div>
                      {isShowHidden&&<div className="qc-suggest-hidden-list">{hiddenPool.map(s=>(
                        <button type="button" key={'h-'+s} className="qc-suggest-chip qc-suggest-chip--hidden" onMouseDown={e=>e.preventDefault()} onClick={()=>restoreSuggestion(kind,s)} title="اضغط لاسترجاعها">{s}</button>
                      ))}</div>}
                      <div className="qc-name-grid">
                        {filteredRows.map(r=>(
                          <div key={r.name} className={['qc-name-row',(r.name===typed)?'is-active':''].filter(Boolean).join(' ')}
                            onMouseDown={e=>e.preventDefault()}
                            onClick={()=>selectSuggestion(r.name)}
                            onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();selectSuggestion(r.name);}}}
                            role="button" tabIndex={0}>
                            <span className="qc-name-text" title={r.name}>{r.name}</span>
                            {r.groupSize>1&&<span className="qc-name-dup">مكرر ×{r.groupSize}</span>}
                            <span className={['qc-name-usage',r.usage===0?'is-unused':''].join(' ')}>{r.usage===0?'غير مستخدم':`مستخدم ${r.usage} مرة`}</span>
                            {canEditFleet&&<span className="qc-name-actions">
                              {r.groupSize>1&&<button type="button" className="qc-name-act qc-name-act--merge" onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();openMergePreview();}}>دمج</button>}
                              <button type="button" className="qc-name-act qc-name-act--del" onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();openDeleteSuggestion(kind,r.name);}}>حذف</button>
                            </span>}
                          </div>
                        ))}
                        {!filteredRows.length&&<span className="qc-suggest-new">{suggestFilter==='unused'?'لا توجد أسماء غير مستخدمة':draft.trim()?'لا نتائج مطابقة':'لا توجد أسماء'}</span>}
                        {isNew&&<span className="qc-suggest-new">اسم جديد — اضغط «إضافة واختيار»</span>}
                      </div>
                    </>}
                    {!isManage&&<div className="qc-simple-grid">
                      {selectionFiltered.map(n=>(<button type="button" key={n} className={['qc-simple-row',n===typed?'is-active':''].join(' ')} onMouseDown={e=>e.preventDefault()} onClick={()=>selectSuggestion(n)} title={n}>{n}</button>))}
                      {!selectionFiltered.length&&<span className="qc-suggest-new">{draft.trim()?'لا نتائج مطابقة':'لا توجد أسماء'}</span>}
                      {isNew&&<span className="qc-suggest-new">اسم جديد — اضغط «إضافة واختيار»</span>}
                    </div>}
                  </div>
                );
              })()}
              {quickActiveCard&&quickActiveCard==='fuel'&&(()=>{
                const fuelNp=makeQuickNumpad({getInput:()=>quickFuelInputRef.current,getValue:()=>quickFuelAmountDraft,setValue:setQuickFuelAmountDraft,allowDot:true});
                const fuelHasDraft=quickFuelAmountDraft.trim()!==''&&(parseFloat(quickFuelAmountDraft)||0)>0;
                const goToExpenses=()=>{if(quickFuelAmountDraft.trim())commitQuickFuelAmount();openCard('expenses');};
                return(
                <div className="qc-editor qc-fuel-editor" key="qc-fuel-editor">
                  <div className="qc-editor-header"><span className="qc-editor-title">مصروف الوقود</span><span className="qc-editor-hint">اكتب المبلغ واضغط إضافة</span></div>
                  {quickCellError&&<div className="qc-editor-error">{quickCellError}</div>}
                  <div className="qc-editor-row">
                    <input ref={quickFuelInputRef} type="text" inputMode="decimal" enterKeyHint="next" className="qc-editor-input" value={quickFuelAmountDraft} onChange={e=>{setQuickFuelAmountDraft(e.target.value);setQuickCellError('');}} placeholder="مبلغ بالجنيه"
                      onKeyDown={e=>{
                        if(e.key==='Enter'){e.preventDefault();commitQuickFuelAmount();window.setTimeout(()=>{const el=quickFuelInputRef.current;if(el){el.focus();el.select();}},0);}
                        else if(e.key==='Tab'&&!e.shiftKey){e.preventDefault();if(quickFuelAmountDraft.trim()){commitQuickFuelAmount();}goToExpenses();}
                      }}/>
                    <button type="button" className="qc-editor-cancel" onClick={()=>{setQuickActiveCard(null);setQuickCellError('');}}>إلغاء</button>
                    <div className="qc-fuel-add-mobile">
                      <button type="button" disabled={!fuelHasDraft} onClick={()=>{commitQuickFuelAmount();window.setTimeout(()=>{const el=quickFuelInputRef.current;if(el){el.focus();el.select();}},0);}}>إضافة</button>
                    </div>
                    <QuickNumpad onKey={fuelNp.press} onBackspace={fuelNp.backspace} onClear={fuelNp.clear} onCommit={()=>{commitQuickFuelAmount();window.setTimeout(()=>{const el=quickFuelInputRef.current;if(el){el.focus();el.select();}},0);}} dotLabel="." commitLabel="إضافة" commitDisabled={!fuelHasDraft}/>
                    <button type="button" className="qc-fuel-next-btn" onClick={goToExpenses}>المصاريف ←</button>
                  </div>
                  {(()=>{const slices=splitAmountExpression(entryForm.fuelActualValue);return slices.length?
                    <div className="qc-chips">{slices.map((amount,index)=>(
                      <span className="entry-amount-chip" key={`${amount}-${index}`}><span dir="ltr">{amount}</span><button type="button" aria-label={`حذف مبلغ ${amount} من الوقود`} onClick={()=>removeFuelAmount(index)}>×</button></span>
                    ))}</div>:null;})()}
                </div>
                );
              })()}
              {((quickActiveCard&&quickActiveCard==='expenses')||(expenseInputMode==='smart'&&smartEntryOpen))&&(()=>{
                const allGroups=expenseFields.map(field=>({field,slices:splitAmountExpression(entryForm.expenses[field.key]).filter(s=>s.trim())}));
                const addedGroups=allGroups.filter(g=>g.slices.length>0);
                const grandTotal=Math.round(expenseFields.reduce((s,f)=>s+(parseAmountExpression(entryForm.expenses[f.key])??0),0));
                const amountRows=addedGroups.flatMap(({field,slices})=>slices.map((amt,idx)=>({field,amt,idx})));
                const expNp=makeQuickNumpad({getInput:()=>quickExpenseAmountInputRef.current,getValue:()=>quickExpenseAmountDraft,setValue:setQuickExpenseAmountDraft,allowDot:true});
                return(
                <div className="qc-expense-panel" key="qc-expenses-editor" onKeyDown={e=>{
                  if(e.ctrlKey&&e.key==='Enter'){
                    e.preventDefault();
                    if(expenseInputMode==='smart'&&smartAmountDraft.trim()&&smartSelectedType){commitSmartExpense();}
                    else if(expenseInputMode==='manual'&&quickExpenseAmountDraft.trim()){if(!commitQuickExpenseAmount())return;}
                    const committed=false;
                    const fakeEvent={currentTarget:e.currentTarget}as unknown as React.KeyboardEvent<HTMLDivElement>;
                    saveFromQuickTable(fakeEvent,committed);
                  }
                }}>
                  {expenseInputMode!=='smart'&&(
                  <div className="qc-expense-panel-head">
                    {expenseInputMode==='manual'&&<span className="qc-expense-panel-title-group">
                      <span className="qc-expense-panel-title">المصاريف</span>
                    </span>}
                    <button type="button" className="qc-expense-close" aria-label="إغلاق محرر المصاريف" onClick={()=>{quickExpenseSnapshotRef.current=null;setQuickActiveCard(null);setQuickCellError('');setQcCardsCollapsed(false);setSmartEntryOpen(false);}}>×</button>
                  </div>
                  )}
                  {quickCellError&&<div className="qc-editor-error">{quickCellError}</div>}
                  {expenseInputMode==='manual'&&(
                  <div className="qc-expense-body3">
                    {/* قسم 1: القائمة والإجمالي وتم (يسار) */}
                    <div className="qc-expense-list-section">
                      <div ref={quickExpenseRowsRef} className="qc-expense-list">
                        {amountRows.length===0&&<div className="qc-expense-empty">لا توجد مصاريف</div>}
                        {amountRows.map(({field,amt,idx})=>(
                          <div className="qc-expense-row" key={field.key+'-'+idx} style={{'--exp-color': expenseFields.find(f=>f.key===field.key)?.color} as React.CSSProperties}>
                            <span className="qc-expense-row-label">{field.shortLabel}</span>
                            <span className="qc-expense-row-amt" dir="ltr">{amt}</span>
                            <button type="button" className="qc-expense-row-del" aria-label={'حذف '+amt+' من '+field.shortLabel} onClick={()=>removeExpenseAmount(field.key,idx)}>×</button>
                          </div>
                        ))}
                      </div>
                      <div className="qc-expense-list-footer">
                        <div className="qc-expense-total-line"><span>الإجمالي</span><strong dir="ltr">{numberFormat.format(grandTotal)}</strong></div>
                        <button type="button" className="qc-expense-done-btn" onClick={()=>{quickExpenseSnapshotRef.current=null;setQuickActiveCard(null);setQcCardsCollapsed(false);advanceToNextCard('expenses');}}>تم</button>
                      </div>
                    </div>
                    {/* قسم 2: أنواع المصاريف عمودين بالطول (وسط) */}
                    <div ref={quickExpenseTypesPanelRef} className="qc-expense-types" tabIndex={-1} onKeyDown={e=>{
                      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) {
                        e.preventDefault();
                        handleExpenseArrowKey(e.key as 'ArrowUp'|'ArrowDown'|'ArrowLeft'|'ArrowRight');
                      }
                    }}>
                      {(()=>{
                        // ترتيب العرض: عمود يمين ثم عمود شمال
                        const displayOrder: Array<keyof typeof qcExpenseIcons> = [
                          'mealAllowance','tireExpenses',
                          'tolls','maintenance',
                          'carWash','extra',
                          'transport','traffic',
                          'oilChange','violations',
                          'other',
                        ];
                        const orderedFields=[...displayOrder.map(k=>expenseFields.find(f=>f.key===k)!).filter(Boolean),...expenseFields.filter(f=>!displayOrder.includes(f.key as keyof typeof qcExpenseIcons))];
                        return orderedFields.map(field=>{
                          const ft=parseAmountExpression(entryForm.expenses[field.key]);
                          const slices=splitAmountExpression(entryForm.expenses[field.key]).filter(s=>s.trim());
                          const hasAmt=ft!==null&&slices.length>0;
                          const isSel=field.key===quickExpenseType;
                          const TileIcon=qcExpenseIcons[field.key];
                          return(<button type="button" key={field.key} data-key={field.key} style={{'--exp-color': field.color} as React.CSSProperties} className={['qc-expense-tile2',hasAmt?'has-amount':'',isSel?'is-selected':''].filter(Boolean).join(' ')} onClick={()=>{setQuickExpenseType(field.key);setLastSelectedExpenseType(field.key);setQuickCellError('');window.setTimeout(()=>quickExpenseAmountInputRef.current?.focus(),0);}}>
                            <span className="qc-expense-tile2-icon"><TileIcon size={30} strokeWidth={2.2}/></span>
                            <span className="qc-expense-tile2-label">{field.shortLabel}</span>
                            {hasAmt&&<span className="qc-expense-tile2-badge" dir="ltr">{numberFormat.format(ft!)}</span>}
                          </button>);
                        });
                      })()}
                    </div>
                    {/* قسم 3: الحاسبة (يمين) */}
                    <div className="qc-expense-calc">
                      <div className="qc-expense-calc-label" style={quickExpenseType?({'color': expenseFields.find(f=>f.key===quickExpenseType)?.color} as React.CSSProperties):undefined}>{quickExpenseType?(()=>{const LblIcon=qcExpenseIcons[quickExpenseType];return(<><span className="qc-expense-tile2-icon"><LblIcon size={16} strokeWidth={2}/></span>{expenseFields.find(f=>f.key===quickExpenseType)?.shortLabel}</>);})():'اختر نوعًا'}</div>
                      <div className="qc-expense-input-row">
                        <input ref={quickExpenseAmountInputRef} type="text" inputMode="decimal" enterKeyHint="done" className="qc-expense-amount-input" value={quickExpenseAmountDraft} disabled={!quickExpenseType} placeholder="مبلغ" onChange={e=>{setQuickExpenseAmountDraft(e.target.value);setQuickCellError('');}} onKeyDown={e=>{
                          if(e.key==='Enter'&&!e.ctrlKey){e.preventDefault();commitQuickExpenseAmount();window.setTimeout(()=>quickExpenseAmountInputRef.current?.focus(),0);}
                          else if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();handleExpenseArrowKey(e.key as 'ArrowUp'|'ArrowDown'|'ArrowLeft'|'ArrowRight');}
                        }}/>
                        <div className="qc-expense-add-mobile-wrapper">
                          <button type="button" className="qc-expense-add-mobile" disabled={!quickExpenseType||!quickExpenseAmountDraft.trim()} onClick={()=>{commitQuickExpenseAmount();window.setTimeout(()=>quickExpenseAmountInputRef.current?.focus(),0);}}>إضافة</button>
                        </div>
                      </div>
                      <QuickNumpad onKey={expNp.press} onBackspace={expNp.backspace} onClear={expNp.clear} onCommit={()=>{commitQuickExpenseAmount();window.setTimeout(()=>quickExpenseAmountInputRef.current?.focus(),0);}} dotLabel="." commitLabel="إضافة المبلغ" commitDisabled={!quickExpenseType||!quickExpenseAmountDraft.trim()}/>
                    </div>
                  </div>
                  )}
                  {expenseInputMode==='smart'&&(()=>{
                    const isOther=smartSelectedType==='other';
                    const rawQ=sbVehicleDraft.trim();
                    const toDigits=s=>s.replace(/[\u0660-\u0669]/g,c=>String(c.charCodeAt(0)-0x0660)).replace(/[,. ]/g,'');
                    const normQ=toDigits(rawQ);
                    const isOdoSearch=!sbVehicleAllMode&&normQ.length>=5&&/^\d+$/.test(normQ);
                    const plateMatches=sbVehicleAllMode?data.vehicles:filterVehicles(rawQ,data.vehicles);
                    const odoResults=isOdoSearch?data.vehicles.map(v=>{
                      const last=vehicleLastOdo.get(v.id);if(!last)return null;
                      const lastStr=String(last.odo);
                      const isExact=lastStr===normQ;
                      const isSuffix=!isExact&&lastStr.endsWith(normQ)&&normQ.length<lastStr.length;
                      if(isExact||isSuffix)return{vehicle:v,lastOdo:last.odo,lastDate:last.date,lastDoc:last.docNum,isExact,isSuffix,isOld:false,matchDate:last.date,matchDoc:last.docNum};
                      const oldE=data.entries.filter(e=>e.vehicleId===v.id&&(String(e.currentOdometer)===normQ||String(e.currentOdometer).endsWith(normQ)));
                      if(oldE.length>0){const newest=oldE.reduce((a,b)=>a.date>b.date?a:b);return{vehicle:v,lastOdo:last.odo,lastDate:last.date,lastDoc:last.docNum,isExact:false,isSuffix:false,isOld:true,matchDate:newest.date,matchDoc:newest.documentNumber||''};}
                      return null;
                    }).filter(x=>x!==null):[];
                    const odoExact=odoResults.filter(r=>r.isExact);
                    const odoSuffix=odoResults.filter(r=>r.isSuffix);
                    const odoOld=odoResults.filter(r=>r.isOld);
                    const odoMatchList=[...odoExact,...odoSuffix,...odoOld];
                    const showOdo=isOdoSearch&&odoMatchList.length>0;
                    const nearestList=isOdoSearch&&!showOdo?
                      [...vehicleLastOdo.entries()].map(([vid,info])=>{const v=data.vehicles.find(x=>x.id===vid);return v?{vehicle:v,lastOdo:info.odo,lastDate:info.date,lastDoc:info.docNum,isExact:false,isSuffix:false,isOld:false,matchDate:info.date,matchDoc:info.docNum}:null;}).filter(x=>x!==null)
                      .sort((a,b)=>Math.abs(a.lastOdo-Number(normQ))-Math.abs(b.lastOdo-Number(normQ))).slice(0,5):[];
                    const flatList=[...plateMatches.map(v=>['plate',v.id]),...(showOdo?odoMatchList:nearestList).map(r=>['odo',r.vehicle.id])];
                    const flatLen=flatList.length;
                    const selectItem=(t,vid)=>{selectEntryVehicle(vid,true);setSbVehicleDraft('');setSbVehicleOpen(false);setSbVehicleAllMode(false);setSbVehicleError(false);window.setTimeout(()=>{sbDriverRef.current?.focus();sbDriverRef.current?.select();},0);};
                    return(
                    <div className="qc-smart-body">
                      {/* شريط بيانات الحركة */}
                      {(()=>{
                        const vehicle=data.vehicles.find(v=>v.id===entryForm.vehicleId);
                        const sbVehicleMatches=filterVehicles(sbVehicleDraft,data.vehicles);
                        const sbNorm=(s:string)=>s.trim().replace(/[أإآا]/g,'ا').replace(/[ةه]/g,'ه').replace(/[يى]/g,'ي').replace(/\s+/g,' ').toLowerCase();
                        const sbSorted=(arr:string[],q:string)=>{if(!q)return arr;const nq=sbNorm(q);const m=arr.filter(s=>sbNorm(s).includes(nq));const st=m.filter(s=>sbNorm(s).startsWith(nq));return[...st,...m.filter(s=>!st.includes(s))];}
                        const sbDriverList=sbDriverDraft.length>=1?sbSorted(driverSuggestionNames,sbDriverDraft):driverSuggestionNames;
                        const sbRouteList=sbRouteDraft.length>=1?sbSorted(routeSuggestionNames,sbRouteDraft):routeSuggestionNames;
                        const commitSbDate=()=>{
                          if(sbDateDraft===null){setSbDateError(false);return true;}
                          const raw=sbDateDraft.trim();
                          if(!raw){setEntryForm(c=>({...c,date:''}));setSbDateError(false);setSbDateDraft(null);return true;}
                          const iso=parseEntryDateInput(raw);
                          if(iso){setEntryForm(c=>({...c,date:formatEntryDateInput(iso)}));setSbDateDraft(null);setSbDateError(false);setEntryDateMissing(false);return true;}
                          setSbDateError(true);
                          return false;
                        };
                        const openAllVehicles=()=>{
                          setSbVehicleDraft('');
                          setSbVehicleAllMode(true);
                          setSbVehicleOpen(true);
                          setSbVehicleError(false);
                          const found=entryForm.vehicleId?data.vehicles.findIndex(v=>v.id===entryForm.vehicleId):-1;
                          const h=found>=0?found:0;
                          setSbVehicleHighlight(h);
                          window.setTimeout(()=>{if(sbVehicleDropRef.current){const el=sbVehicleDropRef.current.querySelectorAll('[data-idx]')[h] as HTMLElement|undefined;if(el)el.scrollIntoView({block:'nearest'});}},0);
                        };
                        const vehicleFieldJSX=(
                            <div className="qc-strip-field qc-strip-vehicle-field" style={{position:'relative'}}>
                              <div className="qc-strip-field-label"><Car size={12}/> السيارة</div>
                              <input ref={sbVehicleRef} type="search" className="qc-strip-input" value={sbVehicleDraft||vehicle?.plate||''} placeholder="رقم السيارة أو العداد السابق"
                                onChange={e=>{setSbVehicleAllMode(false);setSbVehicleDraft(e.target.value);setSbVehicleOpen(true);setSbVehicleHighlight(0);setSbVehicleError(false);if(entryForm.vehicleId){setEntryForm(c=>({...c,vehicleId:'',driver:'',route:'',startOdometer:'',currentOdometer:'',liters:'0.0'}));setQuickRouteManuallyEdited(false);}}}
                                onFocus={e=>{setSbVehicleDraft('');setSbVehicleOpen(false);setSbVehicleAllMode(false);setSbVehicleHighlight(0);e.currentTarget.select();}}
                                onClick={()=>openAllVehicles()}
                                onBlur={()=>window.setTimeout(()=>{setSbVehicleOpen(false);setSbVehicleAllMode(false);},200)}
                                onKeyDown={e=>{
                                  const dn='ArrowDown';const up='ArrowUp';const en='Enter';const tb='Tab';const es='Escape';
                                  if(e.key===dn){e.preventDefault();setSbVehicleOpen(true);setSbVehicleHighlight(h=>{const n=h+1>=flatLen?0:h+1;window.setTimeout(()=>{if(sbVehicleDropRef.current){const els=sbVehicleDropRef.current.querySelectorAll('[data-idx]');const el=els[n] as HTMLElement|undefined;if(el)el.scrollIntoView({block:'nearest'});}},0);return n;});}
                                  else if(e.key===up){e.preventDefault();setSbVehicleHighlight(h=>{const n=h-1<0?flatLen-1:h-1;window.setTimeout(()=>{if(sbVehicleDropRef.current){const els=sbVehicleDropRef.current.querySelectorAll('[data-idx]');const el=els[n] as HTMLElement|undefined;if(el)el.scrollIntoView({block:'nearest'});}},0);return n;});}
                                  else if((e.key===en||e.key===tb)&&!e.shiftKey){e.preventDefault();const item=flatList[sbVehicleHighlight];const first=flatLen===1?flatList[0]:null;if(item){const[it,iv]=item;selectItem(it,iv);}else if(first){const[ft,fv]=first;selectItem(ft,fv);}else if(entryForm.vehicleId&&!sbVehicleDraft){setSbVehicleOpen(false);setSbVehicleError(false);window.setTimeout(()=>{sbDriverRef.current?.focus();sbDriverRef.current?.select();},0);}else{setSbVehicleError(true);setSbVehicleOpen(false);}}
                                  else if(e.key===es){setSbVehicleOpen(false);setSbVehicleDraft('');setSbVehicleAllMode(false);setSbVehicleError(false);}
                                }}
                              />
                              {sbVehicleOpen&&(plateMatches.length>0||odoMatchList.length>0||nearestList.length>0)&&(
                                <div ref={sbVehicleDropRef} className="qc-strip-drop qc-strip-odo-drop">
                                  {sbVehicleAllMode&&<div className="qc-odo-section-title">كل السيارات</div>}
                                  {!sbVehicleAllMode&&plateMatches.length>0&&<div className="qc-odo-section-title">سيارات مطابقة</div>}
                                  {plateMatches.map((v,i)=>(
                                    <button type="button" key={'p'+v.id} data-idx={i} className={['qc-strip-drop-item',i===sbVehicleHighlight?'is-highlighted':'',sbVehicleAllMode&&entryForm.vehicleId===v.id?'is-selected':''].filter(Boolean).join(' ')} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setSbVehicleHighlight(i)} onClick={()=>selectItem('plate',v.id)}>
                                      <span dir="ltr" className="qc-odo-plate">{v.plate}</span><span className="qc-odo-sep" aria-hidden="true">·</span><span className="qc-odo-name">{v.name}</span>
                                    </button>
                                  ))}
                                  {!sbVehicleAllMode&&showOdo&&<div className="qc-odo-section-title">مطابق بالعداد</div>}
                                  {!sbVehicleAllMode&&!showOdo&&nearestList.length>0&&<div className="qc-odo-section-title">أقرب سيارات</div>}
                                  {!sbVehicleAllMode&&(showOdo?odoMatchList:nearestList).map((r,i)=>{
                                    const idx=plateMatches.length+i;
                                    const diff=r.lastOdo-Number(normQ);
                                    const badge=r.isExact?'exact':r.isOld?'old':'suffix';
                                    return(
                                    <button type="button" key={'o'+r.vehicle.id} data-idx={idx} className={['qc-strip-drop-item qc-odo-item',idx===sbVehicleHighlight?'is-highlighted':'',badge?'badge-'+badge:''].filter(Boolean).join(' ')} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setSbVehicleHighlight(idx)} onClick={()=>selectItem('odo',r.vehicle.id)}>
                                      <span dir="ltr" className="qc-odo-plate">{r.vehicle.plate}</span>
                                      <span className="qc-odo-sep" aria-hidden="true">·</span>
                                      <span className="qc-odo-name">{r.vehicle.name}</span>
                                      <span dir="ltr" className="qc-odo-read">{numberFormat.format(r.lastOdo)}</span>
                                      {!showOdo&&<span className="qc-odo-diff" dir="ltr">{diff>=0?'+':''}{numberFormat.format(diff)}</span>}
                                      {(r.isExact||r.isSuffix)&&<span className="qc-odo-badge qc-odo-badge--green">آخر قراءة مطابقة</span>}
                                      {r.isOld&&<span className="qc-odo-badge qc-odo-badge--yellow">قراءة قديمة</span>}
                                    </button>
                              );
                                  })}
                                </div>
                              )}
                              {sbVehicleError&&<div className="qc-strip-date-error">رقم السيارة غلط، اختر سيارة من القائمة</div>}
                            </div>
                        );
                        return(
                        <>
                        <div className="entry-section-title qc-section-title"><span>01</span><div><h3>بيانات العهدة</h3></div></div>
                        <div className="qc-smart-strip">
                          <div className="qc-strip-fields">
                            {/* السيارة - بحث العداد */}
                            {vehicleFieldJSX}
                            {/* السائق */}
                            <div className="qc-strip-field" style={{position:'relative'}}>
                              <div className="qc-strip-field-label"><Truck size={12}/> السائق</div>
                              <input ref={sbDriverRef} type="text" className="qc-strip-input" value={sbDriverOpen?sbDriverDraft:entryForm.driver} placeholder="اسم السائق"
                                onChange={e=>{setSbDriverDraft(e.target.value);setSbDriverOpen(true);setSbDriverHighlight(0);}}
                                onFocus={e=>{setSbDriverDraft(entryForm.driver);setSbDriverOpen(true);setSbDriverHighlight(0);e.currentTarget.select();}}
                                onBlur={()=>window.setTimeout(()=>{setSbDriverOpen(false);setSbDriverDraft('');},200)}
                                onKeyDown={e=>{
                                  const list=sbDriverList.slice(0,8);
                                  if(e.key==='ArrowDown'){e.preventDefault();setSbDriverHighlight(h=>h>=list.length-1?0:h+1);setSbDriverOpen(true);}
                                  else if(e.key==='ArrowUp'){e.preventDefault();setSbDriverHighlight(h=>h<=0?list.length-1:h-1);}
                                  else if((e.key==='Enter'||e.key==='Tab')&&!e.shiftKey){e.preventDefault();const s=list[sbDriverHighlight];const val=s||(sbDriverDraft.trim()||entryForm.driver);if(val)setEntryForm(c=>({...c,driver:val}));setSbDriverOpen(false);setSbDriverDraft('');window.setTimeout(()=>{sbRouteRef.current?.focus();sbRouteRef.current?.select();},0);}
                                  else if(e.key==='Escape'){setSbDriverOpen(false);setSbDriverDraft('');}
                                }}
                              />
                              {sbDriverOpen&&sbDriverList.length>0&&(
                                <div ref={sbDriverDropRef} className="qc-strip-drop">
                                  {sbDriverList.slice(0,8).map((s,i)=>(
                                    <button type="button" key={s} data-idx={i} className={['qc-strip-drop-item',i===sbDriverHighlight?'is-highlighted':''].filter(Boolean).join(' ')} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setSbDriverHighlight(i)} onClick={()=>{setEntryForm(c=>({...c,driver:s}));setSbDriverOpen(false);setSbDriverDraft('');}}>
                                      {s}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            {/* خط السير */}
                            <div className="qc-strip-field" style={{position:'relative'}}>
                              <div className="qc-strip-field-label"><MapPinned size={12}/> خط السير</div>
                              <input ref={sbRouteRef} type="text" className="qc-strip-input" value={sbRouteOpen?sbRouteDraft:entryForm.route} placeholder="خط السير"
                                onChange={e=>{setSbRouteDraft(e.target.value);setSbRouteOpen(true);setSbRouteHighlight(0);}}
                                onFocus={e=>{setSbRouteDraft(entryForm.route);setSbRouteOpen(true);setSbRouteHighlight(0);e.currentTarget.select();}}
                                onBlur={()=>window.setTimeout(()=>{setSbRouteOpen(false);setSbRouteDraft('');},200)}
                                onKeyDown={e=>{
                                  const list=sbRouteList.slice(0,8);
                                  if(e.key==='ArrowDown'){e.preventDefault();setSbRouteHighlight(h=>h>=list.length-1?0:h+1);setSbRouteOpen(true);}
                                  else if(e.key==='ArrowUp'){e.preventDefault();setSbRouteHighlight(h=>h<=0?list.length-1:h-1);}
                                  else if((e.key==='Enter'||e.key==='Tab')&&!e.shiftKey){e.preventDefault();const s=list[sbRouteHighlight];const val=s||(sbRouteDraft.trim()||entryForm.route);if(val)setEntryForm(c=>({...c,route:val}));setSbRouteOpen(false);setSbRouteDraft('');window.setTimeout(()=>{sbDateRef.current?.focus();sbDateRef.current?.select();},0);}
                                  else if(e.key==='Escape'){setSbRouteOpen(false);setSbRouteDraft('');}
                                }}
                              />
                              {sbRouteOpen&&sbRouteList.length>0&&(
                                <div ref={sbRouteDropRef} className="qc-strip-drop">
                                  {sbRouteList.slice(0,8).map((s,i)=>(
                                    <button type="button" key={s} data-idx={i} className={['qc-strip-drop-item',i===sbRouteHighlight?'is-highlighted':''].filter(Boolean).join(' ')} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setSbRouteHighlight(i)} onClick={()=>{setEntryForm(c=>({...c,route:s}));setSbRouteOpen(false);setSbRouteDraft('');}}>
                                      {s}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            {/* التاريخ */}
                            <div className="qc-strip-field qc-strip-date-field">
                              <div className="qc-strip-field-label"><CalendarDays size={12}/> التاريخ</div>
                              <input ref={sbDateRef} type="text" className={['qc-strip-input',(sbDateError||entryDateMissing)?'qc-strip-input--error':''].filter(Boolean).join(' ')} value={sbDateDraft!==null?sbDateDraft:entryForm.date} placeholder="اكتب التاريخ"
                                aria-invalid={sbDateError||entryDateMissing||undefined}
                                onChange={e=>{setSbDateDraft(e.target.value);if(sbDateError)setSbDateError(false);if(entryDateMissing)setEntryDateMissing(false);}}
                                onFocus={e=>{setSbDateDraft(sbDateError?(sbDateDraft??''):entryForm.date);e.currentTarget.select();}}
                                onBlur={()=>{const ok=commitSbDate();if(ok)setSbDateDraft(null);}}
                                onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();const ok=commitSbDate();if(ok){setSbDateDraft(null);sbDocRef.current?.focus();}}else if(e.key==='Escape'){setSbDateDraft(null);setSbDateError(false);}else if(e.key==='Tab'){const ok=commitSbDate();if(!ok)e.preventDefault();}}}
                              />
                              {sbDateError&&<div className="qc-strip-date-error">التاريخ مكتوب بطريقة غلط، اكتبه زي 28/12/2026 أو 28/12</div>}
                            </div>
                            {/* رقم المستند */}
                            <div className="qc-strip-field" style={{position:'relative'}}>
                              <div className="qc-strip-field-label"><ClipboardList size={12}/> رقم المستند</div>
                              <input ref={sbDocRef} type="text" className="qc-strip-input" value={entryForm.documentNumber} placeholder="رقم المستند"
                                onChange={e=>{setEntryForm(c=>({...c,documentNumber:e.target.value}));setQuickDocumentUserEdited(true);}}
                                onFocus={()=>{
                                  if(!entryForm.documentNumber.trim() && !editingEntryId && suggestedDocumentNumber){
                                    setEntryForm(c=>({...c,documentNumber:suggestedDocumentNumber}));
                                    setQuickDocumentUserEdited(false);
                                    window.setTimeout(()=>{sbDocRef.current?.select();},0);
                                  }else{
                                    sbDocRef.current?.select();
                                  }
                                }}
                                onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();sbOdoRef.current?.focus();}}}
                              />
                            </div>
                            {/* القراءة الحالية */}
                            <div className={`qc-strip-field${odometerReadingState ? ' is-odometer-alert' : ''}`}>
                              <div className="qc-strip-field-label"><Gauge size={12}/> القراءة الحالية</div>
                              <input ref={sbOdoRef} type="text" inputMode="numeric" className={`qc-strip-input${odometerReadingState ? ' is-odometer-alert' : ''}`} value={odometerDraftActive ? quickCurrentOdometerDraft : (entryForm.currentOdometer || '')} placeholder={entryForm.vehicleId ? (entryForm.startOdometer || 'القراءة') : 'القراءة'}
                                onChange={e=>{setQuickCurrentOdometerDraft(e.target.value);}}
                                onFocus={e=>{setOdometerDraftActive(true);setQuickCurrentOdometerDraft(entryForm.currentOdometer?String(entryForm.currentOdometer):'');e.currentTarget.select();}}
                                onBlur={()=>{commitQuickCurrentOdometer();setOdometerDraftActive(false);}}
                                onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commitQuickCurrentOdometer();smartAmountRef.current?.focus();}else if(e.key==='Tab'&&!e.shiftKey){e.preventDefault();commitQuickCurrentOdometer();window.setTimeout(()=>{smartAmountRef.current?.focus();},0);}else if(e.key==='Escape'){setQuickCurrentOdometerDraft('');}else if(e.key==='='||e.key==='ArrowDown'){e.preventDefault();const p=entryForm.startOdometer;if(p&&Number(p)>0){updateCurrentOdometer(String(p));setQuickCurrentOdometerDraft('');window.setTimeout(()=>{smartAmountRef.current?.focus();smartAmountRef.current?.select();},0);}}}}
                              />
                              {odometerAlertText
                                ? <div className="qc-strip-prior-odo is-odometer-alert" role="alert"><span className="qc-strip-prior-label qc-odometer-alert-text">{odometerAlertText}</span></div>
                                : entryForm.startOdometer&&Number(entryForm.startOdometer)>0&&(
                                <div className="qc-strip-prior-odo">
                                  <span className="qc-strip-prior-label">السابقة: {Number(entryForm.startOdometer).toLocaleString()}</span>
                                  <button type="button" tabIndex={-1} className="qc-strip-prior-btn" onClick={()=>{const p=entryForm.startOdometer;if(p&&Number(p)>0){updateCurrentOdometer(String(p));setQuickCurrentOdometerDraft('');window.setTimeout(()=>{smartAmountRef.current?.focus();smartAmountRef.current?.select();},0);}}}>نفس السابقة</button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div></>);
                      })()}
                      {/* عنوان قسم المصاريف */}
                      <div className="entry-section-title qc-section-title qc-section-title--2"><span>02</span><div><h3>المصاريف</h3></div></div>
                      {/* صف الإدخال */}
                      <div className="qc-smart-input-row">
                        <div className="qc-smart-amount-wrap">
                          <input ref={smartAmountRef} type="text" inputMode="decimal" enterKeyHint="done"
                            aria-label="المبلغ"
                            className={['qc-smart-amount',smartAmountError?'has-error':''].filter(Boolean).join(' ')}
                            value={smartAmountDraft} placeholder="أدخل المبلغ"
                            onChange={e=>{setSmartAmountDraft(e.target.value);setSmartAmountError(false);}}
                            onFocus={e=>e.currentTarget.select()}
                            onKeyDown={e=>{
                              if(e.key==='Escape'&&smartFuelEditMode){e.preventDefault();cancelSmartFuelEdit();return;}
                              if((e.key==='Enter'||e.key==='Tab')&&!e.ctrlKey){
                                e.preventDefault();
                                if(smartFuelEditMode){commitSmartExpense();return;}
                                setSmartTypeOpen(true);
                                setSmartTypeHighlight(0);
                                window.setTimeout(()=>smartTypeInputRef.current?.focus(),0);
                              }
                            }}
                          />
                        </div>
                        <div className="qc-smart-type-wrap">
                          <div className={['qc-smart-type-box',smartTypeError?'has-error':'',smartTypeOpen?'is-open':''].filter(Boolean).join(' ')}>
                            {(()=>{
                              const sel=smartSelectedType;
                              if(sel&&!smartTypeOpen){
                                const isFuel=(sel as string)===SMART_FUEL_KEY;
                                const fld=isFuel?null:expenseFields.find(f=>f.key===sel);
                                const SelIcon=isFuel?Fuel:(fld?qcExpenseIcons[fld.key]:Search);
                                const selColor=isFuel?'#E86A17':(fld?.color??'#E86A17');
                                const selLabel=isFuel?'مصروف الوقود':(fld?.shortLabel??'');
                                return(
                                  <div className="qc-smart-type-selected">
                                    <span className="qc-smart-type-sel-icon" style={{'--exp-color':selColor} as React.CSSProperties}><SelIcon size={14} strokeWidth={2}/></span>
                                    <span className="qc-smart-type-sel-name">{selLabel}</span>
                                    <button type="button" className="qc-smart-type-sel-clear" tabIndex={-1} aria-label="مسح الاختيار"
                                      onMouseDown={e=>e.preventDefault()}
                                      onClick={()=>{setSmartSelectedType(null);setSmartTypeQuery('');setSmartTypeError(false);window.setTimeout(()=>smartTypeInputRef.current?.focus(),0);}}>
                                      <X size={13} aria-hidden="true"/>
                                    </button>
                                  </div>
                                );
                              }
                              return <Search size={15} className="qc-smart-search-icon" aria-hidden="true"/>;
                            })()}
                            <input ref={smartTypeInputRef} type="text"
                              className={['qc-smart-type-input',smartSelectedType&&!smartTypeOpen?'is-hidden':''].filter(Boolean).join(' ')}
                              aria-label="نوع المصروف"
                              placeholder="ابحث أو اختر نوع المصروف"
                              value={smartTypeQuery}
                              onFocus={()=>{setSmartTypeOpen(true);setSmartTypeHighlight(0);}}
                              onBlur={()=>window.setTimeout(()=>setSmartTypeOpen(false),200)}
                              onChange={e=>{
                                const v=e.target.value;
                                setSmartTypeQuery(v);setSmartSelectedType(null);setSmartTypeOpen(true);setSmartTypeHighlight(0);setSmartTypeError(false);
                              }}
                              onKeyDown={e=>{
                                const totalCount=(smartSuggestions.fuelMatch?1:0)+smartSuggestions.expenseMatches.length;
                                if(e.key==='ArrowDown'){
                                  e.preventDefault();
                                  setSmartTypeHighlight(h=>{const n=h>=totalCount-1?0:h+1;window.setTimeout(()=>{const el=smartDropRef.current?.querySelector(`[data-idx="${n}"]`) as HTMLElement|null;el?.scrollIntoView({block:'nearest'});},0);return n;});
                                  setSmartTypeOpen(true);
                                }else if(e.key==='ArrowUp'){
                                  e.preventDefault();
                                  setSmartTypeHighlight(h=>{const n=h<=0?totalCount-1:h-1;window.setTimeout(()=>{const el=smartDropRef.current?.querySelector(`[data-idx="${n}"]`) as HTMLElement|null;el?.scrollIntoView({block:'nearest'});},0);return n;});
                                }else if(e.key==='ArrowRight'){
                                  e.preventDefault();
                                  const rowsPer=Math.ceil(totalCount/2);
                                  setSmartTypeHighlight(h=>{const n=h>=rowsPer?h-rowsPer:h;window.setTimeout(()=>{const el=smartDropRef.current?.querySelector(`[data-idx="${n}"]`) as HTMLElement|null;el?.scrollIntoView({block:'nearest'});},0);return n;});
                                }else if(e.key==='ArrowLeft'){
                                  e.preventDefault();
                                  const rowsPer=Math.ceil(totalCount/2);
                                  setSmartTypeHighlight(h=>{const n=(h<rowsPer&&h+rowsPer<totalCount)?h+rowsPer:h;window.setTimeout(()=>{const el=smartDropRef.current?.querySelector(`[data-idx="${n}"]`) as HTMLElement|null;el?.scrollIntoView({block:'nearest'});},0);return n;});
                                }else if(e.key==='Enter'){
                                  e.preventDefault();
                                  if(smartTypeOpen&&totalCount>0){
                                    if(smartSuggestions.fuelMatch){
                                      if(smartTypeHighlight===0){selectSmartType(SMART_FUEL_KEY);}
                                      else{const f=smartSuggestions.expenseMatches[smartTypeHighlight-1];if(f)selectSmartType(f.key);}
                                    }else{const f=smartSuggestions.expenseMatches[smartTypeHighlight];if(f)selectSmartType(f.key);}
                                  }else if(!smartTypeOpen){setSmartTypeOpen(true);}
                                }else if(e.key==='Escape'){setSmartTypeOpen(false);}
                              }}
                            />
                            <button type="button" className="qc-smart-type-arrow" tabIndex={-1}
                              onClick={()=>{setSmartTypeOpen(o=>!o);setSmartTypeHighlight(0);window.setTimeout(()=>smartTypeInputRef.current?.focus(),0);}}>
                              <ChevronDown size={14} aria-hidden="true"/>
                            </button>
                            {smartTypeOpen&&(()=>{
                              const fuelTotal=parseAmountExpression(entryForm.fuelActualValue);
                              const fuelHasAmt=fuelTotal!==null&&fuelTotal>0;
                              const smartOptions: React.ReactNode[]=[];
                              if(smartSuggestions.fuelMatch){
                                const i=smartOptions.length;
                                smartOptions.push(
                                  <button type="button" key="__fuel__" data-idx={i}
                                    className={['qc-smart-option',i===smartTypeHighlight?'is-highlighted':'',(smartSelectedType as string)===SMART_FUEL_KEY?'is-selected':''].filter(Boolean).join(' ')}
                                    style={{'--exp-color':'#E86A17'} as React.CSSProperties}
                                    onMouseDown={e=>e.preventDefault()}
                                    onClick={()=>selectSmartType(SMART_FUEL_KEY)}>
                                    <span className="qc-smart-option-icon"><Fuel size={15} strokeWidth={2}/></span>
                                    <span className="qc-smart-option-short">مصروف الوقود</span>
                                    {fuelHasAmt&&<span className="qc-smart-option-badge" dir="ltr">{numberFormat.format(fuelTotal!)}</span>}
                                    {(smartSelectedType as string)===SMART_FUEL_KEY&&<Check size={13} className="qc-smart-option-check"/>}
                                  </button>
                                );
                              }
                              smartSuggestions.expenseMatches.forEach((f)=>{
                                const i=smartOptions.length;
                                const Icon=qcExpenseIcons[f.key];
                                const ft=parseAmountExpression(entryForm.expenses[f.key]);
                                const hasAmt=ft!==null&&ft>0;
                                smartOptions.push(
                                  <button type="button" key={f.key} data-idx={i}
                                    className={['qc-smart-option',i===smartTypeHighlight?'is-highlighted':'',smartSelectedType===f.key?'is-selected':''].filter(Boolean).join(' ')}
                                    style={{'--exp-color':f.color} as React.CSSProperties}
                                    onMouseDown={e=>e.preventDefault()}
                                    onClick={()=>selectSmartType(f.key)}>
                                    <span className="qc-smart-option-icon"><Icon size={15} strokeWidth={2}/></span>
                                    <span className="qc-smart-option-short">{f.shortLabel}</span>
                                    {hasAmt&&<span className="qc-smart-option-badge" dir="ltr">{numberFormat.format(ft!)}</span>}
                                    {smartSelectedType===f.key&&<Check size={13} className="qc-smart-option-check"/>}
                                  </button>
                                );
                              });
                              const rowsPer=Math.ceil(smartOptions.length/2);
                              const rightOptions=smartOptions.slice(0,rowsPer);
                              const leftOptions=smartOptions.slice(rowsPer);
                              if(smartOptions.length===0){
                                return(
                                <div ref={smartDropRef} className="qc-smart-dropdown">
                                  <div className="qc-smart-empty">لا توجد نتائج</div>
                                </div>);
                              }
                              return(
                              <div ref={smartDropRef} className="qc-smart-dropdown">
                                <div className="qc-smart-col">{rightOptions}</div>
                                <div className="qc-smart-col">{leftOptions}</div>
                              </div>);
                            })()}
                          </div>
                          {isOther&&smartSelectedType==='other'&&(
                            <input type="text" className="qc-smart-other-input" placeholder="اسم المصروف" value={smartOtherDraft} onChange={e=>setSmartOtherDraft(e.target.value)} autoFocus/>
                          )}
                        </div>
                        <button type="button" className="qc-smart-add-btn" onClick={commitSmartExpense} disabled={!smartAmountDraft.trim()||!smartSelectedType}>
                          <Plus size={18} aria-hidden="true"/>إضافة
                        </button>
                      </div>
                      {/* كارت الوقود */}
                      {(()=>{
                        const fuelSlices=splitAmountExpression(entryForm.fuelActualValue).filter(s=>s.trim());
                        const fuelTotal=parseAmountExpression(entryForm.fuelActualValue)??0;
                        if(!fuelSlices.length) return null;
                        return(
                        <div className={['qc-smart-fuel-card',smartFuelEditMode?'is-editing':''].filter(Boolean).join(' ')}>
                          <span className="qc-smart-fuel-card-icon"><Fuel size={18}/></span>
                          <span className="qc-smart-fuel-card-label">مصروف الوقود</span>
                          <span className="qc-smart-fuel-card-amt" dir="ltr">{numberFormat.format(fuelTotal)}</span>
                          <span className="qc-smart-fuel-chips">
                            {fuelSlices.map((amount,index)=>(
                              <span className={['entry-amount-chip','qc-smart-fuel-chip',smartFuelEditMode&&smartFuelEditIndex===index?'is-editing':''].filter(Boolean).join(' ')} key={`${amount}-${index}`}>
                                <button type="button" className="qc-smart-fuel-chip-amt" title="اضغط لتعديل المبلغ" onClick={()=>startSmartFuelEdit(index,amount)}><span dir="ltr">{amount}</span></button>
                                <button type="button" className="qc-smart-fuel-chip-x" aria-label={`حذف مبلغ ${amount} من الوقود`} onClick={()=>{
                                  if(smartFuelEditMode){setSmartFuelEditMode(false);setSmartFuelEditIndex(null);}
                                  removeFuelAmount(index);
                                }}>×</button>
                              </span>
                            ))}
                          </span>
                          <button type="button" className="qc-smart-fuel-clear-btn" title="حذف كل مبالغ الوقود" onClick={()=>{
                            setEntryForm(c=>({...c,fuelActualValue:''}));
                            setSmartFuelEditMode(false);
                            setSmartFuelEditIndex(null);
                          }}><Trash2 size={13}/> حذف الكل</button>
                        </div>
                        );
                      })()}
                      {/* قائمة البنود + إجمالي + تم */}
                      <div className={['qc-smart-list-area',amountRows.length===0?'is-empty':(amountRows.length>=9?'is-density-high':(amountRows.length>=5?'is-density-mid':''))].filter(Boolean).join(' ')}>
                        <div className="qc-smart-list">
                          <div className="qc-smart-list-title"><span>البنود المضافة</span></div>
                          <div className="qc-smart-rows">
                            {amountRows.length===0&&<div className="qc-expense-empty"><Receipt size={42} strokeWidth={1.4} aria-hidden="true"/><span>لا توجد مصاريف</span></div>}
                            {amountRows.map(({field,amt,idx})=>{
                              const Icon=qcExpenseIcons[field.key];
                              return(
                              <div className="qc-smart-row" key={field.key+'-'+idx} style={{'--exp-color':field.color} as React.CSSProperties}>
                                <span className="qc-smart-row-icon"><Icon size={15} strokeWidth={2}/></span>
                                <span className="qc-smart-row-label">{field.shortLabel}</span>
                                <span className="qc-smart-row-amt" dir="ltr">{amt}</span>
                                <button type="button" className="qc-smart-row-del" aria-label={'حذف '+amt} onClick={()=>removeExpenseAmount(field.key,idx)}><Trash2 size={13}/></button>
                              </div>);
                            })}
                          </div>
                        </div>
                        <div className="qc-smart-summary">
                          <div className="qc-smart-total-label">إجمالي المصاريف</div>
                          <div className="qc-smart-total-value" dir="ltr">{numberFormat.format(grandTotal)}</div>
                          <div className="qc-smart-fuel-row">
                            <span className="qc-smart-fuel-row-label">الوقود</span>
                            <span className="qc-smart-fuel-row-val" dir="ltr">{numberFormat.format((parseAmountExpression(entryForm.fuelActualValue)??0))}</span>
                          </div>
                          <div className="qc-smart-count-label">عدد بنود المصاريف</div>
                          <div className="qc-smart-count-value">{amountRows.length}</div>
                        </div>
                      </div>
                    </div>
                    );
                  })()}
                </div>
                );
              })()}
              <div className="qc-footer">
                <div className="qc-total-badge">
                  <span className="qc-total-badge-label">إجمالي الحركة</span>
                  <strong className="qc-total-badge-value">{(()=>{const ft=parseAmountExpression(entryForm.fuelActualValue)??0;const et=Object.values(entryForm.expenses).reduce((s,v)=>s+(parseAmountExpression(v)??0),0);const g=Math.round(ft+et);return g>0?numberFormat.format(g):'—';})()}</strong>
                </div>
                {!editingEntryId && hasEnteredEntryData && <button type="button" className="entry-clear-button" onClick={()=>clearEntryForm(true)}><RotateCcw size={15} aria-hidden="true" />مسح البيانات</button>}
                <button type="button" className="qc-save-btn" onClick={e=>saveFromQuickTable(e as unknown as React.KeyboardEvent<HTMLDivElement>)}><Save size={22} aria-hidden="true" />{editingEntryId ? 'حفظ التعديل' : 'حفظ الحركة'}</button>
              </div>
            </div>
            </>
          )}
          {/* جدول الإدخال السريع القديم -- مخفي مؤقتًا؛ يظهر فقط في مرحلة لاحقة */}
          {false && entryMode === 'quick' && (
            <div className="quick-table-wrapper" onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) {
                e.preventDefault();
                saveFromQuickTable(e);
                return;
              }

              const target = e.target as HTMLElement;
              const col = target.getAttribute('data-quick-col');
              if (!col) return;

              // التنقل بـ Enter أو Tab
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const colOrder: string[] = ['vehicle', 'documentNumber', 'date', 'driver', 'route', 'currentOdometer', 'fuel', 'expenses'];
                const currentIndex = colOrder.indexOf(col);
                if (currentIndex === -1) return;

                // خلية Vehicle: لو Enter، لازم نختار سيارة
                if (col === 'vehicle' && e.key === 'Enter') {
                  const matches = filterVehicles(quickVehicleSearch, data.vehicles);
                  if (matches.length === 1) {
                    selectEntryVehicle(matches[0].id);
                    setQuickVehicleSearch('');
                    setQuickCellError('');
                    quickDocumentInputRef.current?.focus();
                  } else if (matches.length === 0 && quickVehicleSearch.trim()) {
                    setQuickCellError('لا توجد سيارة بهذا الاسم أو اللوحة');
                  } else if (matches.length > 1) {
                    setQuickCellError('أكتب أكتر عشان نختار سيارة واحدة بس');
                  } else if (!entryForm.vehicleId) {
                    setQuickCellError('اختر سيارة الأول');
                  } else {
                    // في سيارة محددة والبحث فاضي → انتقل
                    quickDocumentInputRef.current?.focus();
                  }
                  return;
                }

                // خلية الوقود: تثبيت المبلغ قبل أي انتقال
                if (col === 'fuel') {
                  const hasFuelDraft = quickFuelAmountDraft.trim() !== '';
                  if (e.shiftKey) {
                    if (hasFuelDraft && !commitQuickFuelAmount()) {
                      quickFuelInputRef.current?.focus();
                      return;
                    }
                    quickCurrentOdometerInputRef.current?.focus();
                    return;
                  }
                  if (hasFuelDraft && !commitQuickFuelAmount()) {
                    quickFuelInputRef.current?.focus();
                    return;
                  }
                  // Enter بمبلغ ناجح: يفضل في الخلية فاضيًا لمبلغ تاني
                  if (hasFuelDraft && e.key === 'Enter') {
                    quickFuelInputRef.current?.focus();
                    return;
                  }
                  // Tab بعد التثبيت، أو Enter/Tab وهي فاضية: الانتقال للمصاريف
                  quickExpensesBtnRef.current?.focus();
                  return;
                }
                // خلية المصاريف: Enter يفتح قائمة الأنواع، وShift+Tab يرجع للوقود
                if (col === 'expenses') {
                  if (e.key === 'Tab' && e.shiftKey) {
                    if (quickFuelAmountDraft.trim() && !commitQuickFuelAmount()) {
                      quickExpensesBtnRef.current?.focus();
                      return;
                    }
                    quickFuelInputRef.current?.focus();
                    return;
                  }
                  if (e.key === 'Enter') {
                    setQuickExpensesMenuOpen(true);
                    setQuickExpenseType(null);
                    setQuickExpenseHighlight(0);
                    window.setTimeout(() => quickExpenseListRef.current?.focus(), 0);
                  }
                  // Tab للمغادرة: آخر خلية، يفضل التركيز هنا
                  return;
                }
                // باقي الخلايا: Enter أو Tab → التالي
                const nextIndex = e.shiftKey ? currentIndex - 1 : currentIndex + 1;
                if (nextIndex >= 0 && nextIndex < colOrder.length) {
                  const nextCol = colOrder[nextIndex];
                  const refMap: Record<string, React.RefObject<HTMLInputElement>> = {
                    vehicle: quickVehicleInputRef,
                    documentNumber: quickDocumentInputRef,
                    date: quickDateInputRef,
                    driver: quickDriverInputRef,
                    route: quickRouteInputRef,
                    currentOdometer: quickCurrentOdometerInputRef,
                    fuel: quickFuelInputRef,
                  };
                  refMap[nextCol]?.current?.focus();
                }
              }
            }}>
              {quickCellError && <div className="quick-table-error">{quickCellError}</div>}
              <div className="quick-table-hint">Tab للخانة اللي بعدها · Enter للتثبيت والانتقال · Ctrl+Enter للحفظ</div>
              <table className="quick-entry-table">
                <colgroup>
                  <col className="qc-vehicle" />
                  <col className="qc-docnum" />
                  <col className="qc-date" />
                  <col className="qc-driver" />
                  <col className="qc-route" />
                  <col className="qc-startodo" />
                  <col className="qc-curodo" />
                  <col className="qc-distance" />
                  <col className="qc-liters" />
                  <col className="qc-fuel" />
                  <col className="qc-expenses" />
                  <col className="qc-total" />
                </colgroup>
                <thead>
                  <tr>
                    <th>السيارة</th>
                    <th>رقم المستند</th>
                    <th>التاريخ</th>
                    <th>السائق</th>
                    <th>خط السير</th>
                    <th>القراءة السابقة</th>
                    <th>القراءة الحالية</th>
                    <th>المسافة</th>
                    <th>اللترات</th>
                    <th>مصروف الوقود</th>
                    <th>المصاريف</th>
                    <th>الإجمالي</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {/* السيارة */}
                    <td>
                      <input
                        data-quick-col="vehicle"
                        ref={quickVehicleInputRef}
                        type="text"
                        value={quickVehicleSearch}
                        onChange={(e) => setQuickVehicleSearch(e.target.value)}
                        onBlur={() => {
                          const matches = filterVehicles(quickVehicleSearch, data.vehicles);
                          if (matches.length === 1) {
                            selectEntryVehicle(matches[0].id);
                            setQuickVehicleSearch('');
                            setQuickCellError('');
                            quickDocumentInputRef.current?.focus();
                          } else if (matches.length === 0 && quickVehicleSearch.trim()) {
                            setQuickCellError('لا توجد سيارة بهذا الاسم أو اللوحة');
                          } else if (matches.length > 1) {
                            setQuickCellError('اختر سيارة من النتائج');
                          }
                        }}
                        placeholder={entryForm.vehicleId ? data.vehicles.find(v => v.id === entryForm.vehicleId)?.plate || '' : 'ابحث...'}
                      />
                    </td>
                    {/* رقم المستند */}
                    <td data-label="رقم المستند">
                      <input
                        data-quick-col="documentNumber"
                        ref={quickDocumentInputRef}
                        type="text"
                        value={entryForm.documentNumber}
                        onChange={(e) => setEntryForm(current => ({ ...current, documentNumber: e.target.value }))}
                      />
                    </td>
                    {/* التاريخ */}
                    <td data-label="التاريخ">
                      <input
                        data-quick-col="date"
                        ref={quickDateInputRef}
                        type="text"
                        value={quickDateDraft || entryForm.date}
                        onFocus={() => setQuickDateDraft(entryForm.date)}
                        onChange={(e) => setQuickDateDraft(e.target.value)}
                        onBlur={() => {
                          const isoDate = parseEntryDateInput(quickDateDraft);
                          if (isoDate) {
                            setEntryForm(current => ({ ...current, date: formatEntryDateInput(isoDate) }));
                            setQuickDateDraft('');
                            setQuickCellError('');
                          } else if (quickDateDraft.trim()) {
                            setQuickCellError('صيغة التاريخ غير صحيحة');
                          } else {
                            setQuickDateDraft('');
                          }
                        }}
                        placeholder=""
                      />
                    </td>
                    {/* السائق */}
                    <td data-label="السائق">
                      <input
                        data-quick-col="driver"
                        ref={quickDriverInputRef}
                        type="text"
                        value={entryForm.driver}
                        onChange={(e) => setEntryForm(current => ({ ...current, driver: e.target.value }))}
                      />
                    </td>
                    {/* خط السير */}
                    <td data-label="خط السير">
                      <input
                        data-quick-col="route"
                        ref={quickRouteInputRef}
                        type="text"
                        value={entryForm.route}
                        onChange={(e) => { setEntryForm(current => ({ ...current, route: e.target.value })); setQuickRouteManuallyEdited(true); }}
                      />
                    </td>
                    {/* القراءة السابقة -- محسوبة */}
                    <td data-label="القراءة السابقة" className="quick-cell-computed">{entryForm.startOdometer || '—'}</td>
                    {/* القراءة الحالية */}
                    <td data-label="القراءة الحالية">
                      <input
                        data-quick-col="currentOdometer"
                        ref={quickCurrentOdometerInputRef}
                        type="text"
                        value={quickCurrentOdometerDraft || entryForm.currentOdometer}
                        onFocus={() => setQuickCurrentOdometerDraft(entryForm.currentOdometer)}
                        onChange={(e) => setQuickCurrentOdometerDraft(e.target.value)}
                        onBlur={() => {
                          const val = quickCurrentOdometerDraft.trim();
                          const curr = Number(val);
                          const start = Number(entryForm.startOdometer);
                          if (!val) {
                            setQuickCurrentOdometerDraft('');
                            return;
                          }
                          if (!Number.isFinite(curr) || curr < 0) {
                            setQuickCellError('أدخل قراءة صحيحة');
                            return;
                          }
                          if (curr < start) {
                            setQuickCellError('القراءة الحالية لا يمكن أن تكون أقل من السابقة');
                            return;
                          }
                          updateCurrentOdometer(val);
                          setQuickCurrentOdometerDraft('');
                          setQuickCellError('');
                        }}
                      />
                    </td>
                    {/* المسافة -- محسوبة */}
                    <td data-label="المسافة" className="quick-cell-computed">
                      {Number.isFinite(Number(entryForm.currentOdometer)) && Number.isFinite(Number(entryForm.startOdometer))
                        ? (Number(entryForm.currentOdometer) - Number(entryForm.startOdometer)).toFixed(0)
                        : '—'}
                    </td>
                    {/* اللترات -- محسوبة */}
                    <td data-label="اللترات" className="quick-cell-computed">{entryForm.liters || '—'}</td>
                    {/* مصروف الوقود -- خانة كتابة مبلغ */}
                    <td data-label="مصروف الوقود">
                      <input
                        data-quick-col="fuel"
                        ref={quickFuelInputRef}
                        type="text"
                        inputMode="decimal"
                        value={quickFuelAmountDraft}
                        onChange={(e) => setQuickFuelAmountDraft(e.target.value)}
                        placeholder="مبلغ"
                      />
                      {(() => {
                        const slices = splitAmountExpression(entryForm.fuelActualValue);
                        const total = parseAmountExpression(entryForm.fuelActualValue);
                        return slices.length > 0 && total !== null
                          ? <span className="quick-cell-total" dir="ltr">{`${numberFormat.format(total)} (${slices.length})`}</span>
                          : null;
                      })()}
                    </td>
                    {/* المصاريف -- زر إضافة وقائمة الأنواع */}
                    <td data-label="المصاريف" className="quick-expense-cell">
                      <button
                        type="button"
                        data-quick-col="expenses"
                        ref={quickExpensesBtnRef}
                        onClick={() => {
                          setQuickExpensesMenuOpen(true);
                          setQuickExpenseType(null);
                          setQuickExpenseHighlight(0);
                          window.setTimeout(() => quickExpenseListRef.current?.focus(), 0);
                        }}
                      >+ مصروف</button>
                      {(() => {
                        const expenseTotals = Object.values(entryForm.expenses).map(v => parseAmountExpression(v) ?? 0);
                        const expenseCount = Object.values(entryForm.expenses).filter(v => v.trim()).length;
                        const expenseTotal = expenseTotals.reduce((sum, val) => sum + val, 0);
                        return expenseCount > 0
                          ? <span className="quick-cell-total" dir="ltr">{`${numberFormat.format(expenseTotal)} (${expenseCount})`}</span>
                          : null;
                      })()}
                      {quickExpensesMenuOpen && (
                        <div
                          className={quickExpenseMenuAbove ? 'quick-expense-panel is-above' : 'quick-expense-panel'}
                          ref={quickExpenseMenuRef}
                          onBlur={(menuEvent) => {
                            if (!menuEvent.currentTarget.contains(menuEvent.relatedTarget as Node | null)) {
                              if (quickExpenseAmountDraft.trim() && quickExpenseType) {
                                if (!commitQuickExpenseAmount()) {
                                  quickExpenseAmountInputRef.current?.focus();
                                  return;
                                }
                              }
                              setQuickExpensesMenuOpen(false);
                              setQuickExpenseType(null);
                            }
                          }}
                        >
                          {/* شبكة الأنواع */}
                          <div
                            className="quick-expense-grid"
                            ref={quickExpenseListRef}
                            tabIndex={-1}
                            role="listbox"
                            onKeyDown={(e) => {
                              const cols = 3;
                              const total = expenseFields.length;
                              const cur = quickExpenseHighlight < 0 ? 0 : quickExpenseHighlight;
                              if (e.key === 'ArrowRight') {
                                e.preventDefault(); e.stopPropagation();
                                setQuickExpenseHighlight((cur - 1 + total) % total);
                              } else if (e.key === 'ArrowLeft') {
                                e.preventDefault(); e.stopPropagation();
                                setQuickExpenseHighlight((cur + 1) % total);
                              } else if (e.key === 'ArrowDown') {
                                e.preventDefault(); e.stopPropagation();
                                setQuickExpenseHighlight((cur + cols) % total);
                              } else if (e.key === 'ArrowUp') {
                                e.preventDefault(); e.stopPropagation();
                                setQuickExpenseHighlight((cur - cols + total) % total);
                              } else if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault(); e.stopPropagation();
                                const field = expenseFields[cur];
                                if (field) {
                                  setQuickExpenseType(field.key);
                                  setQuickExpenseHighlight(cur);
                                  setQuickExpenseAmountDraft('');
                                  window.setTimeout(() => quickExpenseAmountInputRef.current?.focus(), 0);
                                }
                              } else if (e.key === 'Escape') {
                                e.preventDefault(); e.stopPropagation();
                                setQuickExpensesMenuOpen(false);
                                setQuickExpenseHighlight(-1);
                                quickExpensesBtnRef.current?.focus();
                              }
                            }}
                          >
                            {expenseFields.map((field, index) => {
                              const fieldTotal = parseAmountExpression(entryForm.expenses[field.key]);
                              const fieldSlices = splitAmountExpression(entryForm.expenses[field.key]).filter(s => s.trim());
                              const hasAmount = fieldTotal !== null && fieldSlices.length > 0;
                              const isSelected = field.key === quickExpenseType;
                              const isHighlighted = index === quickExpenseHighlight;
                              return (
                                <button
                                  type="button"
                                  key={field.key}
                                  role="option"
                                  aria-selected={isSelected}
                                  className={['quick-expense-tile', isSelected ? 'is-selected' : '', isHighlighted ? 'is-highlighted' : ''].filter(Boolean).join(' ')}
                                  onClick={() => {
                                    setQuickExpenseType(field.key);
                                    setQuickExpenseHighlight(index);
                                    setQuickExpenseAmountDraft('');
                                    window.setTimeout(() => quickExpenseAmountInputRef.current?.focus(), 0);
                                  }}
                                >
                                  <span className="quick-expense-tile-label">{field.label}</span>
                                  {hasAmount && (
                                    <span className="quick-expense-tile-badge" dir="ltr">
                                      {`${numberFormat.format(fieldTotal!)} (${fieldSlices.length})`}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                          {/* صف المبلغ الثابت تحت الشبكة */}
                          <div className="quick-expense-input-row">
                            <span className="quick-expense-input-label">
                              {quickExpenseType ? expenseFields.find(f => f.key === quickExpenseType)?.label : 'اختر نوعًا'}
                            </span>
                            <input
                              ref={quickExpenseAmountInputRef}
                              type="text"
                              inputMode="decimal"
                              value={quickExpenseAmountDraft}
                              disabled={!quickExpenseType}
                              onChange={(e) => setQuickExpenseAmountDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault(); e.stopPropagation();
                                  if (commitQuickExpenseAmount()) {
                                    setQuickExpenseAmountDraft('');
                                    window.setTimeout(() => quickExpenseAmountInputRef.current?.focus(), 0);
                                  }
                                } else if (e.key === 'Escape') {
                                  e.preventDefault(); e.stopPropagation();
                                  setQuickExpenseAmountDraft('');
                                  window.setTimeout(() => quickExpenseListRef.current?.focus(), 0);
                                }
                              }}
                              placeholder="المبلغ"
                              className="quick-expense-amount-input"
                            />
                            <button
                              type="button"
                              className="quick-expense-add-btn"
                              disabled={!quickExpenseType}
                              onClick={() => {
                                if (commitQuickExpenseAmount()) {
                                  setQuickExpenseAmountDraft('');
                                  window.setTimeout(() => quickExpenseAmountInputRef.current?.focus(), 0);
                                }
                              }}
                            >إضافة</button>
                          </div>
                        </div>
                      )}
                    </td>
                    {/* الإجمالي -- محسوب */}
                    <td data-label="الإجمالي" className="quick-cell-computed">
                      {(() => {
                        const fuelTotal = parseAmountExpression(entryForm.fuelActualValue) ?? 0;
                        const expenseTotals = Object.values(entryForm.expenses).map(v => parseAmountExpression(v) ?? 0);
                        const expenseTotal = expenseTotals.reduce((sum, val) => sum + val, 0);
                        const grandTotal = Math.round(fuelTotal + expenseTotal);
                        return grandTotal > 0 ? numberFormat.format(grandTotal) : '—';
                      })()}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          {/* نهاية الجدول القديم المخفي */}
          <div className="entry-form-body" style={{ display: entryMode === 'full' ? 'grid' : 'none' }}>
            <section className="entry-form-section">
              <div className="entry-section-title"><span>01</span><div><h3>بيانات العهدة</h3></div></div>
              <div className="entry-form-grid entry-trip-grid">
                <label className="entry-field entry-vehicle-search-field entry-editable-field"><span>اختيار السيارة</span><input type="search" value={entryPlateSearch} onChange={(event) => updateEntryVehicleSearch(event.target.value)} placeholder="ابحث بالاسم أو رقم اللوحة" /><select required value={visibleEntryVehicleId} onChange={(event) => selectEntryVehicle(event.target.value)}>
                  {entryDropdownVehicles.length
                    ? <>{!visibleEntryVehicleId && <option value="" disabled>{normalizedVehicleSearch ? 'اختر سيارة من النتائج' : 'اختر سيارة'}</option>}{entryDropdownVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.name}</option>)}</>
                    : <option value="" disabled>{data.vehicles.length ? 'لا توجد سيارات مطابقة' : 'لا توجد سيارات'}</option>}
                </select></label>
                <label className="entry-field entry-compact-field entry-editable-field"><span>رقم المستند</span><input required value={entryForm.documentNumber} onChange={(event) => setEntryForm((current) => ({ ...current, documentNumber: event.target.value }))} placeholder="أدخل رقم مستند التعبئة" /><small className="entry-field-help">رقم المستند مطلوب ويمكن البحث به في السجلات</small></label>
                <label className="entry-field entry-date-field entry-editable-field">
                  <span>التاريخ</span>
                  <div className="entry-date-input-wrap">
                    <input ref={entryDateTextRef} required type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="اكتب التاريخ" autoComplete="off" className={entryDateMissing ? 'entry-date-input--missing' : undefined} value={entryForm.date} onChange={(event) => { setEntryForm((current) => ({ ...current, date: event.target.value })); if (entryDateMissing) setEntryDateMissing(false); }} onBlur={() => {
                      const isoDate = parseEntryDateInput(entryForm.date);
                      if (isoDate) setEntryForm((current) => ({ ...current, date: formatEntryDateInput(isoDate) }));
                    }} />
                    <button type="button" className="entry-date-picker-button" aria-label="اختيار التاريخ من التقويم" title="اختيار التاريخ من التقويم" onClick={() => {
                      const picker = entryDatePickerRef.current;
                      if (!picker) return;
                      if (typeof picker.showPicker === 'function') picker.showPicker();
                      else {
                        picker.focus();
                        picker.click();
                      }
                    }}><CalendarDays size={18} aria-hidden="true" /></button>
                    <input ref={entryDatePickerRef} className="entry-date-native-picker" type="date" aria-label="التاريخ من التقويم" tabIndex={-1} value={parseEntryDateInput(entryForm.date) ?? ''} onChange={(event) => {
                      if (event.target.value) setEntryForm((current) => ({ ...current, date: formatEntryDateInput(event.target.value) }));
                    }} />
                  </div>
                  <small className="entry-field-help">أدخل يوم/شهر، وسيُكمل التطبيق السنة الحالية تلقائيًا، أو أدخل السنة كاملة</small>
                </label>
                <label className="entry-field entry-compact-field entry-editable-field"><span>اسم السائق</span><input list="full-driver-options" value={entryForm.driver} onChange={(event) => setEntryForm({ ...entryForm, driver: event.target.value })} autoComplete="off" /></label>
                <datalist id="full-driver-options">{driverSuggestionNames.map((name) => <option key={name} value={name} />)}</datalist>
                <label className="entry-field entry-compact-field entry-editable-field"><span>خط السير</span><input list="full-route-options" value={entryForm.route} onChange={(event) => setEntryForm({ ...entryForm, route: event.target.value })} placeholder="نقطة الانطلاق والوجهة" autoComplete="off" /></label>
                <datalist id="full-route-options">{routeSuggestionNames.map((name) => <option key={name} value={name} />)}</datalist>
              </div>
            </section>

            <section className="entry-form-section entry-fuel-section">
              <button type="button" className="entry-section-title entry-section-toggle" aria-expanded={isFuelSectionExpanded} aria-controls="entry-fuel-content" onClick={() => setIsFuelSectionExpanded((expanded) => !expanded)}>
                <span>02</span><div><h3>العداد والتموين</h3>{!isFuelSectionExpanded && entryOdometerSummary && <small className="entry-section-summary">{entryOdometerSummary}</small>}</div><ChevronDown aria-hidden="true" />
              </button>
              {isFuelSectionExpanded && <div className="entry-form-grid entry-fuel-grid" id="entry-fuel-content">
                <div className="entry-field entry-field-readonly">
                  <span>
                    القراءة السابقة · آخر قراءة
                    {startOdometerManuallySet && !startOdometerEditMode && <span className="entry-start-odometer-badge" aria-label="تم تعديلها يدويًا"> معدّلة يدويًا</span>}
                  </span>
                  <div className="entry-start-odometer-row">
                    <input
                      required
                      type="number"
                      min="0"
                      value={startOdometerEditMode ? startOdometerEditDraft : entryForm.startOdometer}
                      readOnly={!startOdometerEditMode}
                      className={startOdometerEditMode ? 'entry-start-odometer-editable' : undefined}
                      onChange={startOdometerEditMode ? (event) => {
                        setStartOdometerEditDraft(event.target.value);
                        setStartOdometerEditError('');
                      } : undefined}
                    />
                    {!startOdometerEditMode && (
                      <button
                        type="button"
                        className="entry-start-odometer-edit-btn"
                        onClick={() => {
                          startOdometerBeforeEditRef.current = entryForm.startOdometer;
                          setStartOdometerEditDraft(entryForm.startOdometer);
                          setStartOdometerEditError('');
                          setStartOdometerEditMode(true);
                        }}
                      >
                        تعديل
                      </button>
                    )}
                    {startOdometerEditMode && (<>
                      <button
                        type="button"
                        className="entry-start-odometer-confirm-btn"
                        onClick={() => {
                          const val = Number(startOdometerEditDraft);
                          if (!Number.isFinite(val) || val < 0) {
                            setStartOdometerEditError('القراءة السابقة لا يجوز أن تكون سالبة');
                            return;
                          }
                          const currentVal = Number(entryForm.currentOdometer);
                          if (entryForm.currentOdometer && Number.isFinite(currentVal) && val > currentVal) {
                            setStartOdometerEditError('القراءة السابقة أكبر من القراءة الحالية');
                            return;
                          }
                          const newStartOdometer = String(val);
                          setEntryForm((current) => ({
                            ...current,
                            startOdometer: newStartOdometer,
                            liters: calculateFuelLiters(current.vehicleId, val, Number(current.currentOdometer)).toFixed(1),
                          }));
                          setStartOdometerManuallySet(true);
                          setStartOdometerEditMode(false);
                          setStartOdometerEditDraft('');
                          setStartOdometerEditError('');
                        }}
                      >
                        تأكيد
                      </button>
                      <button
                        type="button"
                        className="entry-start-odometer-cancel-btn"
                        onClick={() => {
                          setStartOdometerEditMode(false);
                          setStartOdometerEditDraft('');
                          setStartOdometerEditError('');
                          // الإلغاء يرجع القيمة قبل فتح وضع التعديل
                          setEntryForm((current) => {
                            const restored = startOdometerBeforeEditRef.current;
                            return {
                              ...current,
                              startOdometer: restored,
                              liters: calculateFuelLiters(current.vehicleId, Number(restored), Number(current.currentOdometer)).toFixed(1),
                            };
                          });
                        }}
                      >
                        إلغاء
                      </button>
                    </>)}
                  </div>
                  {startOdometerEditError && <small className="entry-field-error" role="alert">{startOdometerEditError}</small>}
                </div>
                <label className={`entry-field entry-field-primary entry-editable-field${odometerReadingState ? ' is-odometer-alert' : ''}`}><span>القراءة الحالية</span><input required type="number" min="0" value={entryForm.currentOdometer} onChange={(event) => { const currentOdometer = event.target.value; setEntryForm({ ...entryForm, currentOdometer, liters: calculateFuelLiters(entryForm.vehicleId, Number(entryForm.startOdometer), Number(currentOdometer)).toFixed(1) }); }} />{odometerAlertText && <small className="entry-odometer-alert" role="alert">{odometerAlertText}</small>}</label>
                <div className="entry-distance"><span>المسافة</span><strong>{numberFormat.format(entryDistance)} <small>كم</small></strong></div>
                <label className="entry-field entry-field-readonly"><span>التموين الفعلي (لتر)</span><input type="number" min="0" step="0.1" value={entryForm.liters} readOnly /><small className="entry-field-help">يُحسب من فرق العداد ومعدل استهلاك السيارة</small></label>
                <label className="entry-field entry-field-readonly"><span>قيمة التموين وفقًا للتر (جنيه)</span><input type="number" min="0" step="1" value={calculateAllowanceValue(entryForm.vehicleId, calculateFuelLiters(entryForm.vehicleId, Number(entryForm.startOdometer), Number(entryForm.currentOdometer)), editingEntryAllowancePrice)} readOnly /><small className="entry-field-help">{rateFormat.format(editingEntryAllowancePrice)} جنيه لكل لتر لجميع السيارات</small></label>
                <div className="entry-field entry-field-primary entry-editable-field">
                  <label className="entry-field-label" htmlFor="fuel-amount-input">مصروف الوقود الفعلي (جنيه)</label>
                  <div className={`entry-amount-total${fuelActualValuePreview !== null && fuelActualValuePreview > 0 ? ' has-value' : ''}`}><span>الإجمالي</span><output aria-live="polite">{fuelActualValuePreview === null ? '—' : currencyFormat.format(fuelActualValuePreview)}</output></div>
                  <div className="entry-amount-entry"><input id="fuel-amount-input" dir="ltr" type="text" inputMode="decimal" value={fuelAmountDraft} onChange={(event) => setFuelAmountDraft(event.target.value)} onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addFuelAmount();
                      event.currentTarget.focus();
                    } else if (event.key === 'Tab' && !event.shiftKey) {
                      event.preventDefault();
                      const amount = parseSingleAmount(fuelAmountDraft.trim());
                      if (amount === null || !fuelAmountDraft.trim()) {
                        if (fuelAmountDraft.trim()) {
                          addFuelAmount();
                          return;
                        }
                      } else {
                        addFuelAmount();
                      }
                      if (parseSingleAmount(fuelAmountDraft.trim()) !== null || !fuelAmountDraft.trim()) {
                        setIsFuelSectionExpanded(false);
                        setIsExpenseSectionExpanded(true);
                        setTimeout(() => {
                          const firstExpenseInput = document.querySelector(`input[id^="expense-amount-"]`) as HTMLInputElement;
                          firstExpenseInput?.focus();
                        }, 0);
                      }
                    }
                  }} /><button type="button" className="entry-amount-add" onClick={addFuelAmount}>إضافة</button></div>
                  <div className="entry-amount-list" aria-label="المبالغ المضافة لمصروف الوقود">{splitAmountExpression(entryForm.fuelActualValue).length
                    ? splitAmountExpression(entryForm.fuelActualValue).map((amount, index, amounts) => {
                      const isRecentlyAdded = recentlyAddedAmount?.target === `fuel:${index}` && index === amounts.length - 1;
                      return <span className={`entry-amount-chip${isRecentlyAdded ? ' is-recently-added' : ''}`} key={`${amount}-${index}-${isRecentlyAdded ? recentlyAddedAmount.token : ''}`}><span dir="ltr">{amount}</span><button type="button" aria-label={`حذف مبلغ ${amount} من الوقود`} onClick={() => removeFuelAmount(index)}>×</button></span>;
                    })
                    : <span className="entry-amount-empty">لا توجد مبالغ مضافة</span>}</div>
                  {fuelActualValuePreview === null && <small className="entry-field-help" role="alert">راجع المبالغ المضافة</small>}
                </div>
              </div>}
            </section>

            <section className="entry-form-section">
              <button type="button" className="entry-section-title entry-section-toggle" aria-expanded={isExpenseSectionExpanded} aria-controls="entry-expense-content" onClick={() => setIsExpenseSectionExpanded((expanded) => !expanded)}>
                <span>03</span><div><h3>المصاريف الإضافية</h3>{!isExpenseSectionExpanded && entryExpenseTotal > 0 && <small className="entry-section-summary">إجمالي المصاريف: {currencyFormat.format(entryExpenseTotal)}</small>}</div><ChevronDown aria-hidden="true" />
              </button>
              {isExpenseSectionExpanded && <div className="entry-expense-grid" id="entry-expense-content" onKeyDown={(event) => {
                if (event.ctrlKey && event.key === 'Enter') {
                  event.preventDefault();
                  const currentExpenseKey = expandedExpenseKey;
                  if (currentExpenseKey) {
                    const amount = parseSingleAmount(expenseAmountDrafts[currentExpenseKey].trim());
                    if (amount !== null && expenseAmountDrafts[currentExpenseKey].trim()) {
                      addExpenseAmount(currentExpenseKey);
                    }
                  }
                  const form = event.currentTarget.closest('form');
                  if (form) {
                    const button = form.querySelector('button[type="submit"]') as HTMLButtonElement;
                    if (button) {
                      button.click();
                    }
                  }
                }
              }}>{expenseFields.map((field) => {
                const amount = expenseAmountPreviews[field.key];
                const isExpanded = expandedExpenseKey === field.key;
                return <div className={`entry-field entry-expense-item${isExpanded ? ' is-expanded' : ''}`} key={field.key}>
                  <button
                    type="button"
                    className="entry-expense-toggle"
                    aria-expanded={isExpanded}
                    aria-controls={`expense-panel-${field.key}`}
                    onClick={() => setExpandedExpenseKey((current) => current === field.key ? null : field.key)}
                  >
                    <span className="entry-expense-name">{field.label}</span>
                    <span className={`entry-expense-total${amount !== null && amount > 0 ? ' has-value' : ''}`}>{amount === null ? 'مبلغ غير صالح' : numberFormat.format(amount)}</span>
                    <span className="entry-expense-chevron" aria-hidden="true">{isExpanded ? '−' : '+'}</span>
                  </button>
                  {isExpanded && <div className="entry-expense-panel" id={`expense-panel-${field.key}`}>
                    <div className="entry-amount-entry"><input id={`expense-amount-${field.key}`} dir="ltr" type="text" inputMode="decimal" aria-label={`${field.label} بالجنيه`} value={expenseAmountDrafts[field.key]} onChange={(event) => setExpenseAmountDrafts((current) => ({ ...current, [field.key]: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addExpenseAmount(field.key); } }} /><button type="button" className="entry-amount-add" onClick={() => addExpenseAmount(field.key)}>إضافة</button></div>
                    <div className="entry-amount-list" aria-label={`المبالغ المضافة: ${field.label}`}>{splitAmountExpression(entryForm.expenses[field.key]).length
                      ? splitAmountExpression(entryForm.expenses[field.key]).map((part, index, amounts) => {
                        const isRecentlyAdded = recentlyAddedAmount?.target === `expense:${field.key}:${index}` && index === amounts.length - 1;
                        return <span className={`entry-amount-chip${isRecentlyAdded ? ' is-recently-added' : ''}`} key={`${part}-${index}-${isRecentlyAdded ? recentlyAddedAmount.token : ''}`}><span dir="ltr">{part}</span><button type="button" aria-label={`حذف ${part} من ${field.label}`} onClick={() => removeExpenseAmount(field.key, index)}>×</button></span>;
                      })
                      : <span className="entry-amount-empty">لا توجد مبالغ مضافة</span>}</div>
                    {amount === null && <small className="entry-field-help" role="alert">راجع المبالغ المضافة</small>}
                  </div>}
                </div>;
              })}</div>}
            </section>
          </div>
          {/* تحذير القراءة بقت جوه كارت القراءة نفسها — رسايل النموذج التانية فوق زي ما هي */}
          {entryFormError && !odometerReadingState && <p className="entry-form-error" role="alert" aria-live="assertive">{entryFormError}</p>}
          <footer className="entry-form-actions" style={entryMode==='quick'?{display:'none'}:undefined}><div><span>إجمالي الحركة</span><strong>{hasInvalidAmount ? 'راجع المبالغ' : hasUnaddedAmounts ? 'اضغط إضافة أولًا' : currencyFormat.format(entryCostPreview)}</strong></div>{!editingEntryId && hasEnteredEntryData && <button type="button" className="entry-clear-button" onClick={()=>clearEntryForm()}><RotateCcw size={15} aria-hidden="true" />مسح البيانات</button>}<button className="fleet-button fleet-button-primary entry-save-button" type="submit">{editingEntryId ? 'حفظ التعديل' : 'حفظ الحركة'}</button></footer>
        </form>
      </section>}
      {pendingLargeDiffSave && <div className="fleet-confirm-backdrop" role="presentation"><div className="fleet-confirm-dialog odometer-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="odometer-confirm-title"><span className="fleet-confirm-icon">!</span><h2 id="odometer-confirm-title">فرق كبير في القراءة — تأكيد الحفظ</h2><p>القراءة السابقة <strong dir="ltr">{numberFormat.format(pendingLargeDiffSave.start)}</strong> والقراءة الحالية <strong dir="ltr">{numberFormat.format(pendingLargeDiffSave.current)}</strong> والفرق <strong dir="ltr">{numberFormat.format(pendingLargeDiffSave.diff)}</strong> كم — أكتر من {numberFormat.format(ODOMETER_REVIEW_LIMIT_KM)} كم. راجع القراءة أو أكّد الحفظ.</p><div><button type="button" className="fleet-confirm-cancel" onClick={() => {
        // مراجعة القراءة: ترجع التركيز للخانة من غير مسح أي بيانات
        setPendingLargeDiffSave(null);
        if (entryMode === 'full') { window.setTimeout(() => { document.querySelector<HTMLInputElement>('.entry-fuel-grid input[type=number].entry-editable-field input, #entry-fuel-content label.entry-field-primary input')?.focus(); }, 0); }
        else if (expenseInputMode === 'smart') { window.setTimeout(() => { sbOdoRef.current?.focus(); sbOdoRef.current?.select(); }, 0); }
        else { window.setTimeout(() => { openCard('currentOdometer'); quickCurrentOdometerInputRef.current?.focus(); quickCurrentOdometerInputRef.current?.select(); }, 0); }
      }}>مراجعة القراءة</button><button type="button" className="fleet-confirm-ok" onClick={() => { const pending = pendingLargeDiffSave; setPendingLargeDiffSave(null); if (pending) { setEntryForm(f => ({ ...f, currentOdometer: String(pending.current) })); window.setTimeout(() => { const form = document.querySelector<HTMLFormElement>('.fleet-entry-modal'); form?.requestSubmit(); }, 0); } }}>تأكيد الحفظ</button></div></div></div>}
      {pendingDeleteEntry && <div className="fleet-confirm-backdrop" role="presentation"><div className="fleet-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-entry-title"><span className="fleet-confirm-icon">!</span><h2 id="delete-entry-title">تأكيد حذف السجل</h2><p>لحذف حركة التعبئة بتاريخ <strong>{formatDateArabic(pendingDeleteEntry.date)}</strong> اكتب كلمة <strong>موافق</strong> ثم اضغط تأكيد.</p><input className="fleet-confirm-input" aria-label="اكتب موافق للتأكيد" value={deleteConfirmationText} onChange={(event) => setDeleteConfirmationText(event.target.value)} autoFocus placeholder="اكتب: موافق" /><div><button type="button" className="fleet-confirm-cancel" onClick={cancelDeleteConfirmation}>إلغاء</button><button type="button" className="fleet-confirm-ok" disabled={deleteConfirmationText.trim() !== 'موافق'} onClick={confirmDeleteEntry}>تأكيد الحذف</button></div></div></div>}
      {isClearEntriesConfirmationOpen && canEditFleet && <div className="fleet-confirm-backdrop" role="presentation"><div className="fleet-confirm-dialog clear-entries-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="clear-entries-title">
        <span className="fleet-confirm-icon">!</span>
        <h2 id="clear-entries-title">تأكيد مسح الحركات</h2>
        <p>{clearEntriesMode === 'all'
          ? 'سيتم مسح كل الحركات نهائيًا. ستبقى السيارات وإعدادات سعر اللتر كما هي.'
          : 'سيتم مسح الحركات المسجلة في الشهر المحدد فقط، وستبقى الحركات الأخرى والسيارات وإعدادات سعر اللتر كما هي.'}</p>
        <div className="clear-entries-mode-options" role="radiogroup" aria-label="نطاق مسح الحركات">
          <label className={clearEntriesMode === 'all' ? 'is-selected' : ''}>
            <input type="radio" name="clear-entries-mode" value="all" checked={clearEntriesMode === 'all'} onChange={() => setClearEntriesMode('all')} disabled={isClearingAllEntries} />
            <span>مسح كل الحركات</span>
          </label>
          <label className={clearEntriesMode === 'month' ? 'is-selected' : ''}>
            <input type="radio" name="clear-entries-mode" value="month" checked={clearEntriesMode === 'month'} onChange={() => setClearEntriesMode('month')} disabled={isClearingAllEntries} />
            <span>مسح حركات شهر معين</span>
          </label>
        </div>
        {clearEntriesMode === 'month' && <div className="clear-entries-month-field">
          <span>الشهر والسنة</span>
          <MonthYearPicker
            selectedMonth={clearEntriesMonth}
            onSelectMonth={setClearEntriesMonth}
            ariaLabel="اختيار شهر حركات التعبئة المراد مسحها"
            isOpen={isClearEntriesMonthPickerOpen}
            onOpenChange={setIsClearEntriesMonthPickerOpen}
            isActive
            className="clear-entries-month-picker"
            portalStyle={monthPickerPortalStyle}
          />
          <small>{numberFormat.format(data.entries.filter((entry) => entry.date.slice(0, 7) === clearEntriesMonth).length)} حركة في الشهر المحدد</small>
        </div>}
        <label className="clear-entries-password-label" htmlFor="clear-entries-password">اكتب كلمة التأكيد</label>
        <input id="clear-entries-password" className="fleet-confirm-input" type="password" autoComplete="new-password" aria-label="كلمة التأكيد لمسح الحركات" value={clearEntriesConfirmationPassword} onChange={(event) => setClearEntriesConfirmationPassword(event.target.value)} autoFocus placeholder="كلمة التأكيد" disabled={isClearingAllEntries} />
        <div><button type="button" className="fleet-confirm-cancel" disabled={isClearingAllEntries} onClick={() => {
          setIsClearEntriesConfirmationOpen(false);
          setClearEntriesConfirmationPassword('');
          setIsClearEntriesMonthPickerOpen(false);
        }}>إلغاء</button><button type="button" className="fleet-confirm-ok" disabled={isClearingAllEntries || !isClearEntriesPasswordValid || !cloudLoaded || (clearEntriesMode === 'month' && !data.entries.some((entry) => entry.date.slice(0, 7) === clearEntriesMonth))} onClick={() => void clearAllEntries()}>{isClearingAllEntries ? 'جارٍ المسح...' : 'تأكيد المسح'}</button></div>
      </div></div>}
      {suggestMergePreview && canEditFleet && (() => {
        const { kind, groups, keep } = suggestMergePreview;
        const nameLbl = kind === 'driver' ? 'السائقين' : 'خطوط السير';
        const totalRemoved = groups.reduce((sum, g) => sum + g.variants.length - 1, 0);
        return (
          <div className="fleet-confirm-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setSuggestMergePreview(null)}>
            <div className="fleet-confirm-dialog suggest-merge-dialog" role="alertdialog" aria-modal="true" aria-labelledby="suggest-merge-title">
              <span className="fleet-confirm-icon">!</span>
              <h2 id="suggest-merge-title">دمج المكرر في {nameLbl}</h2>
              <p className="suggest-merge-note">الدمج في القائمة فقط: النسخ المكررة تُشال من قائمة {nameLbl}، والحركات القديمة وتقاريرها تفضل زي ما هي من غير أي تعديل.</p>
              <div className="suggest-merge-list">
                {groups.map((g) => {
                  const chosen = keep[g.key] || g.variants[0];
                  return (
                    <div className="suggest-merge-group" key={g.key}>
                      <div className="suggest-merge-group-head">
                        <span className="suggest-merge-group-title">{g.variants.join('  ·  ')}</span>
                        <span className="suggest-merge-group-count">تُشال {g.variants.length - 1} نسخة</span>
                      </div>
                      <div className="suggest-merge-variants" role="radiogroup" aria-label="اختر الاسم الذي سيبقى">
                        {g.variants.map((v) => (
                          <label key={v} className={chosen === v ? 'is-selected' : ''}>
                            <input type="radio" name={`merge-${kind}-${g.key}`} checked={chosen === v} onChange={() => setSuggestMergePreview((p) => p ? { ...p, keep: { ...p.keep, [g.key]: v } } : p)} />
                            <span>{v}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div>
                <button type="button" className="fleet-confirm-cancel" onClick={() => setSuggestMergePreview(null)}>إلغاء</button>
                <button type="button" className="fleet-confirm-ok" onClick={confirmMergeSuggest}>تأكيد الدمج ({totalRemoved})</button>
              </div>
            </div>
          </div>
        );
      })()}
      {suggestDeletePreview && canEditFleet && (() => {
        const { kind, names, unused } = suggestDeletePreview;
        const nameLbl = kind === 'driver' ? 'السائقين' : 'خطوط السير';
        return (
          <div className="fleet-confirm-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setSuggestDeletePreview(null)}>
            <div className="fleet-confirm-dialog suggest-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="suggest-delete-title">
              <span className="fleet-confirm-icon">!</span>
              <h2 id="suggest-delete-title">{unused ? `حذف الأسماء غير المستخدمة من ${nameLbl}` : `تأكيد حذف الاسم من ${nameLbl}`}</h2>
              {unused ? (
                <p>هيتم حذف <strong>{names.length}</strong> اسم غير مستخدم من القائمة فقط، ومش هيتم أي تعديل على الحركات القديمة.</p>
              ) : names[0].usage > 0 ? (
                <>
                  <p>حذف الاسم <strong>«{names[0].name}»</strong> هيشيله من قائمة {nameLbl} بس ومش هيحذف الحركات.</p>
                  <p className="suggest-delete-warn">مستخدم في {names[0].usage} حركة</p>
                </>
              ) : (
                <p>الاسم <strong>«{names[0].name}»</strong> غير مستخدم في أي حركة. حذفه هيشيله من القائمة.</p>
              )}
              {unused && <div className="suggest-delete-chips">{names.map((n) => <span key={n.name} className="suggest-delete-chip">{n.name}</span>)}</div>}
              <div>
                <button type="button" className="fleet-confirm-cancel" onClick={() => setSuggestDeletePreview(null)}>إلغاء</button>
                <button type="button" className="fleet-confirm-ok" onClick={confirmDeleteSuggest}>{unused ? `تأكيد حذف ${names.length}` : 'تأكيد الحذف'}</button>
              </div>
            </div>
          </div>
        );
      })()}
      {isAllTemplateDownloadOpen && canEditFleet && <div className="fleet-confirm-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setIsAllTemplateDownloadOpen(false)}>
        <div className="fleet-confirm-dialog all-template-download-dialog" role="dialog" aria-modal="true" aria-labelledby="all-template-download-title">
          <h2 id="all-template-download-title">تنزيل قالب جميع السيارات</h2>
          <div className="all-template-scope-options" role="radiogroup" aria-label="نطاق تنزيل القالب">
            <label className={allTemplateScope === 'month' ? 'is-selected' : ''}>
              <input type="radio" name="all-template-scope" value="month" checked={allTemplateScope === 'month'} onChange={() => setAllTemplateScope('month')} />
              <span>شهر محدد</span>
            </label>
            <label className={allTemplateScope === 'all' ? 'is-selected' : ''}>
              <input type="radio" name="all-template-scope" value="all" checked={allTemplateScope === 'all'} onChange={() => setAllTemplateScope('all')} />
              <span>كل الحركات</span>
            </label>
          </div>
          {allTemplateScope === 'month' && <div className="all-template-month-fields">
            <label>
              <span>الشهر</span>
              <select value={allTemplateMonthIndex} onChange={(event) => setAllTemplateMonthIndex(Number(event.target.value))} aria-label="شهر تنزيل القالب">
                {monthNames.map((month, index) => <option key={month} value={index}>{month}</option>)}
              </select>
            </label>
            <label>
              <span>السنة</span>
              <select value={allTemplateYear} onChange={(event) => setAllTemplateYear(event.target.value)} aria-label="سنة تنزيل القالب">
                {(allTemplateYears.length > 0 ? allTemplateYears : [allTemplateYear]).map((year) => <option key={year} value={year}>{year}</option>)}
              </select>
            </label>
          </div>}
          <p className="all-template-hint">اختيار «كل الحركات» ينزّل القالب كما هو الآن بكل حركات كل السيارات.</p>
          <div>
            <button type="button" className="fleet-confirm-cancel" onClick={() => setIsAllTemplateDownloadOpen(false)}>إلغاء</button>
            <button type="button" className="fleet-confirm-ok" onClick={runAllVehicleTemplateDownload}>تنزيل</button>
          </div>
        </div>
      </div>}
      {isClearAuditLogConfirmOpen && <div className="fleet-confirm-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setIsClearAuditLogConfirmOpen(false)}>
        <div className="fleet-confirm-dialog clear-audit-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="clear-audit-title">
          <span className="fleet-confirm-icon">!</span>
          <h2 id="clear-audit-title">تأكيد مسح سجل العمليات</h2>
          <p>هل أنت متأكد من مسح كل سجل العمليات؟ لا يمكن التراجع عن هذه الخطوة.</p>
          <label className="clear-entries-password-label" htmlFor="clear-auditlog-password">اكتب كلمة التأكيد</label>
          <input id="clear-auditlog-password" className="fleet-confirm-input" type="password" autoComplete="new-password" aria-label="كلمة التأكيد لمسح سجل العمليات" value={clearAuditLogConfirmationPassword} onChange={(event) => setClearAuditLogConfirmationPassword(event.target.value)} autoFocus placeholder="اكتب: موافق" disabled={isClearingAuditLog} />
          <div><button type="button" className="fleet-confirm-cancel" disabled={isClearingAuditLog} onClick={() => {
            setIsClearAuditLogConfirmOpen(false);
            setClearAuditLogConfirmationPassword('');
          }}>إلغاء</button><button type="button" className="fleet-confirm-ok" disabled={isClearingAuditLog || !isClearAuditLogPasswordValid || !cloudLoaded} onClick={() => void handleClearAuditLog()}>{isClearingAuditLog ? 'جارٍ المسح...' : 'تأكيد المسح'}</button></div>
        </div>
      </div>}
      {isDriverSettlementOpen && <div className="fleet-modal-backdrop driver-settlement-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setIsDriverSettlementOpen(false)}>
        <section className="fleet-modal driver-settlement-modal" role="dialog" aria-modal="true" aria-labelledby="driver-settlement-title">
          <header className="fleet-modal-title">
            <h2 id="driver-settlement-title">تصفية عهدة سواق</h2>
            <button type="button" aria-label="إغلاق تصفية عهدة السائق" onClick={() => setIsDriverSettlementOpen(false)}>×</button>
          </header>
          <div className="driver-settlement-period-toggle" role="group" aria-label="طريقة تحديد فترة التصفية">
            <button type="button" className={driverSettlementPeriodMode === 'month' ? 'is-active' : ''} aria-pressed={driverSettlementPeriodMode === 'month'} onClick={() => {
              setDriverSettlementPeriodMode('month');
              setIsDriverSettlementMonthPickerOpen(false);
            }}>شهر</button>
            <button type="button" className={driverSettlementPeriodMode === 'date' ? 'is-active' : ''} aria-pressed={driverSettlementPeriodMode === 'date'} onClick={() => {
              setDriverSettlementPeriodMode('date');
              setIsDriverSettlementMonthPickerOpen(false);
            }}>تاريخ معين</button>
          </div>
          <div className={`driver-settlement-filters${driverSettlementPeriodMode === 'month' ? ' is-month-mode' : ''}`}>
            <label>السائق
              <select value={driverSettlementDriver} onChange={(event) => setDriverSettlementDriver(event.target.value)} disabled={!driverSettlementDrivers.length}>
                {driverSettlementDrivers.length
                  ? driverSettlementDrivers.map((driver) => <option key={driver} value={driver}>{driver}</option>)
                  : <option value="">لا يوجد سائقون في الحركات</option>}
              </select>
            </label>
            {driverSettlementPeriodMode === 'month' ? <div className="driver-settlement-month-field">
              <span>الشهر</span>
              <MonthYearPicker
                selectedMonth={driverSettlementMonth}
                onSelectMonth={setDriverSettlementMonth}
                ariaLabel="اختيار شهر تصفية عهدة السائق"
                isOpen={isDriverSettlementMonthPickerOpen}
                onOpenChange={setIsDriverSettlementMonthPickerOpen}
                isActive
                className="driver-settlement-month-picker"
                portalStyle={monthPickerPortalStyle}
              />
            </div> : <>
            <label className="driver-settlement-date-field"><span>من تاريخ</span><div className="entry-date-input-wrap driver-settlement-date-wrap">
              <input type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="يوم/شهر/سنة" autoComplete="off" value={driverSettlementFromDraft} aria-label="من تاريخ، يوم شهر سنة" onChange={(event) => {
                const value = event.target.value;
                const parsedDate = parseDriverSettlementDate(value);
                setDriverSettlementFromDraft(value);
                setDriverSettlementFrom(parsedDate || '');
              }} onBlur={() => {
                if (parsedDriverSettlementFrom) setDriverSettlementFromDraft(formatEntryDateInput(parsedDriverSettlementFrom));
              }} />
              <button type="button" className="entry-date-picker-button" aria-label="اختيار تاريخ البداية من التقويم" title="اختيار تاريخ البداية من التقويم" onClick={() => {
                const picker = driverSettlementFromPickerRef.current;
                if (!picker) return;
                if (typeof picker.showPicker === 'function') picker.showPicker();
                else {
                  picker.focus();
                  picker.click();
                }
              }}><CalendarDays size={18} aria-hidden="true" /></button>
              <input ref={driverSettlementFromPickerRef} className="entry-date-native-picker" type="date" aria-label="تقويم تاريخ البداية" tabIndex={-1} value={driverSettlementFrom} onChange={(event) => {
                const value = event.target.value;
                setDriverSettlementFrom(value);
                setDriverSettlementFromDraft(formatEntryDateInput(value));
              }} />
            </div></label>
            <label className="driver-settlement-date-field"><span>إلى تاريخ</span><div className="entry-date-input-wrap driver-settlement-date-wrap">
              <input type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="يوم/شهر/سنة" autoComplete="off" value={driverSettlementToDraft} aria-label="إلى تاريخ، يوم شهر سنة" onChange={(event) => {
                const value = event.target.value;
                const parsedDate = parseDriverSettlementDate(value);
                setDriverSettlementToDraft(value);
                setDriverSettlementTo(parsedDate || '');
              }} onBlur={() => {
                if (parsedDriverSettlementTo) setDriverSettlementToDraft(formatEntryDateInput(parsedDriverSettlementTo));
              }} />
              <button type="button" className="entry-date-picker-button" aria-label="اختيار تاريخ النهاية من التقويم" title="اختيار تاريخ النهاية من التقويم" onClick={() => {
                const picker = driverSettlementToPickerRef.current;
                if (!picker) return;
                if (typeof picker.showPicker === 'function') picker.showPicker();
                else {
                  picker.focus();
                  picker.click();
                }
              }}><CalendarDays size={18} aria-hidden="true" /></button>
              <input ref={driverSettlementToPickerRef} className="entry-date-native-picker" type="date" aria-label="تقويم تاريخ النهاية" tabIndex={-1} value={driverSettlementTo} onChange={(event) => {
                const value = event.target.value;
                setDriverSettlementTo(value);
                setDriverSettlementToDraft(formatEntryDateInput(value));
              }} />
            </div></label>
            </>}
          </div>
          {driverSettlementDateRangeInvalid
            ? <p className="driver-settlement-empty" role="alert">{driverSettlementDateInputInvalid ? 'أدخل تاريخًا صحيحًا بصيغة يوم/شهر/سنة.' : 'تاريخ البداية يجب أن يسبق تاريخ النهاية.'}</p>
            : driverSettlementEntries.length
              ? <>
                <p className="driver-settlement-entry-count">عدد الحركات في الفترة: {numberFormat.format(driverSettlementEntries.length)}</p>
                <div className="driver-settlement-totals">
                  <article><span>إجمالي المسافة</span><strong>{numberFormat.format(driverSettlementTotals.distance)} <small>كم</small></strong></article>
                  <article><span>التموين الفعلي المدفوع</span><strong>{currencyFormat.format(driverSettlementTotals.actual)}</strong></article>
                  <article><span>التموين المقرر</span><strong>{currencyFormat.format(driverSettlementTotals.allowance)}</strong></article>
                  <article><span>الانحراف الإجمالي</span><strong>{currencyFormat.format(driverSettlementTotals.deviation)}</strong></article>
                </div>
              </>
              : <p className="driver-settlement-empty">{driverSettlementDrivers.length ? 'لا توجد حركات للسائق في الفترة المحددة.' : 'لا توجد حركات مسجلة لعرض التصفية.'}</p>}
          <footer className="driver-settlement-actions">
            <button type="button" className="fleet-button fleet-button-primary driver-settlement-close" onClick={() => setIsDriverSettlementOpen(false)}>إغلاق</button>
          </footer>
        </section>
      </div>}
    </main>
  );
};

export default CarFuelPage;
