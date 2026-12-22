import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { onAuthStateChanged } from 'firebase/auth';
import type ExcelJS from 'exceljs';
import { ArrowLeft, Bell, BusFront, CalendarDays, Calculator, Car, CarFront, CarTaxiFront, Check, CheckCheck, ChevronDown, ClipboardList, Download, Fuel, Gauge, Home, LayoutDashboard, LogOut, MapPin, MapPinned, MoreVertical, Pencil, Plus, RefreshCw, RotateCcw, Settings, Trash2, TrendingDown, TrendingUp, Truck, Upload, Wrench } from 'lucide-react';
import { addGuest, deleteGuest as deleteGuestFromCloud, setGuestActive, subscribeToFleetUsers, updateGuest } from '../../services/fleetUserStore';
import type { FleetGuest, FleetUser } from '../../services/fleetUserStore';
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
  { value: 'dmax', label: 'ط¯ظٹظ…ظƒط³' },
  { value: 'chevrolet', label: 'ط´ظپط±' },
  { value: 'bus', label: 'ظ…ظ†ظ‰ ط¨ط§طµ' },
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
  return vehicleTypeOptions.find((option) => option.value === type)?.label || 'ظ†ظˆط¹ ط؛ظٹط± ظ…ط­ط¯ط¯';
};
const inferVehicleType = (name: string): VehicleType | undefined => {
  const normalizedName = name.toLocaleLowerCase('ar');
  if (/ط¯ظٹظ…ظƒط³|ط¯ظٹظ…ط§ظƒط³|d-?max/.test(normalizedName)) return 'dmax';
  if (/ط´ظپط±|ط´ظٹظپط±|ط´ظپط±ظˆظ„ظٹظ‡|chevrolet/.test(normalizedName)) return 'chevrolet';
  if (/ط¨ط§طµ|ط£طھظˆط¨ظٹط³|ط§ظˆطھظˆط¨ظٹط³|bus/.test(normalizedName)) return 'bus';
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
  { key: 'documentNumber', label: 'ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯' },
  { key: 'date', label: 'ط§ظ„طھط§ط±ظٹط®' },
  { key: 'vehicle', label: 'ط§ظ„ط³ظٹط§ط±ط©' },
  { key: 'startOdometer', label: 'ط³ط§ط¨ظ‚ط©' },
  { key: 'currentOdometer', label: 'ط­ط§ظ„ظٹط©' },
  { key: 'distance', label: 'ط§ظ„ظپط¬ظˆط© (ظƒظ…)' },
  { key: 'expectedFuel', label: 'ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظ…طھظˆظ‚ط¹' },
  { key: 'fuel', label: 'ط§ظ„ظ…طµط±ظˆظپ' },
  { key: 'deviation', label: 'ط§ظ†ط­ط±ط§ظپ ط§ظ„طھظ…ظˆظٹظ† (ط¬ظ†ظٹظ‡)' },
  { key: 'totalCost', label: 'ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ' },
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

type FleetData = { vehicles: Vehicle[]; entries: FuelEntry[]; allowancePricePerLiter?: number; vehicleTypeColors?: VehicleTypeColors; hiddenDeviationVehicleIds?: string[] };
const STORAGE_KEY = 'company-fleet-fuel-v1';
const ROUTE_STORAGE_KEY = 'company-fleet-routes-v1';
const DEFAULT_ALLOWANCE_PRICE = 15.75;
const themePresets = {
  'dark-premium': {
    label: 'ط¯ط§ظƒظ†',
    emoji: 'ًںŒ™',
    description: 'ط®ظ„ظپظٹط© ط¯ط§ظƒظ†ط© + ط°ظ‡ط¨ظٹ',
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
    label: 'ط¯ط§ظپط¦',
    emoji: 'âœ¨',
    description: 'ظƒط±ظٹظ…ظٹ + ط¨ظ†ظٹ ط°ظ‡ط¨ظٹ',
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
    label: 'ط¨ط±طھظ‚ط§ظ„ظٹ',
    emoji: 'ًںڑڑ',
    description: 'ط¨ط±طھظ‚ط§ظ„ظٹ ط­ظٹظˆظٹ + ط±ظ…ط§ط¯ظٹ ط«ظ„ط¬ظٹ',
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
const fontSizePresets = { small: 'طµط؛ظٹط±', medium: 'ظ…طھظˆط³ط·', large: 'ظƒط¨ظٹط±' } as const;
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
    { id: 'v1', name: 'طھظˆظٹظˆطھط§ ظ‡ط§ظٹظ„ظˆظƒط³', plate: 'ط± ط³ ط¯ 4821', driver: 'ط£ط­ظ…ط¯ ط§ظ„ط¹طھظٹط¨ظٹ', openingOdometer: 42800, kmPerLiter: 8.5, fuelLitersPer105Km: 20 },
    { id: 'v2', name: 'ظ†ظٹط³ط§ظ† ط¨ط§طھط±ظˆظ„', plate: 'ط± ط³ ط¯ 1936', driver: 'ط®ط§ظ„ط¯ ط§ظ„ط­ط±ط¨ظٹ', openingOdometer: 71650, kmPerLiter: 6.8, fuelLitersPer105Km: 20 },
    { id: 'v3', name: 'ظپظˆط±ط¯ طھط±ط§ظ†ط²ظٹطھ', plate: 'ط± ط³ ط¯ 7054', driver: 'ط³ط§ظ„ظ… ط§ظ„ظ‚ط­ط·ط§ظ†ظٹ', openingOdometer: 25400, kmPerLiter: 9.2, fuelLitersPer105Km: 20 },
  ],
  entries: [
    { id: 'e1', vehicleId: 'v1', date: '2026-09-24', startOdometer: 42800, currentOdometer: 43120, liters: 43, pricePerLiter: 2.18, note: 'ظ…ط­ط·ط© ط·ط±ظٹظ‚ ط§ظ„ظ…ط·ط§ط±' },
    { id: 'e2', vehicleId: 'v2', date: '2026-09-25', startOdometer: 71650, currentOdometer: 72058, liters: 68, pricePerLiter: 2.18, note: 'ظ…ظ‡ظ…ط© ظ…ظٹط¯ط§ظ†ظٹط©' },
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
});
const fleetDataFingerprint = (data: FleetData) => JSON.stringify({
  vehicles: data.vehicles,
  entries: data.entries,
  allowancePricePerLiter: data.allowancePricePerLiter,
  vehicleTypeColors: normalizeVehicleTypeColors(data.vehicleTypeColors),
  hiddenDeviationVehicleIds: data.hiddenDeviationVehicleIds || [],
});
const isFleetUpdateNotification = (notification: FleetNotification): notification is FleetUpdateNotification => notification.kind === 'fleet-update';
const normalizeVehicleSearchText = (value: string) => value
  .toLocaleLowerCase('ar')
  .normalize('NFKC')
  .replace(/[ط£ط¥ط¢ظ±]/g, 'ط§')
  .replace(/ط¤/g, 'ظˆ')
  .replace(/ط¦/g, 'ظٹ')
  .replace(/ط،/g, '')
  .normalize('NFKD')
  .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
  .replace(/[ظ -ظ©]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
  .replace(/[غ°-غ¹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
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
const expenseFields: Array<{ key: keyof ExpenseBreakdown; label: string }> = [
  { key: 'mealAllowance', label: 'ط¨ط¯ظ„ ظˆط¬ط¨ط§طھ' },
  { key: 'extra', label: 'ط¥ط¶ط§ظپظٹ' },
  { key: 'maintenance', label: 'طµظٹط§ظ†ط©' },
  { key: 'tolls', label: 'ظƒط§ط±طھط©' },
  { key: 'traffic', label: 'ظ…ط±ظˆط±' },
  { key: 'violations', label: 'ظ…ط®ط§ظ„ظپط§طھ' },
  { key: 'carWash', label: 'ط؛ط³ظٹظ„ ط³ظٹط§ط±ط©' },
  { key: 'tireExpenses', label: 'ظ…طµط§ط±ظٹظپ ظƒط§ظˆطھط´' },
  { key: 'oilChange', label: 'ط؛ظٹط§ط± ط²ظٹطھ' },
  { key: 'transport', label: 'ظ†ظ‚ظ„ ظˆط§ظ†طھظ‚ط§ظ„' },
  { key: 'other', label: 'ط£ط®ط±ظ‰' },
];
const compactExpenseHeaders: Record<keyof ExpenseBreakdown, string> = {
  mealAllowance: 'ظˆط¬ط¨ط§طھ',
  extra: 'ط¥ط¶ط§ظپظٹ',
  maintenance: 'طµظٹط§ظ†ط©',
  tolls: 'ظƒط§ط±طھط©',
  traffic: 'ظ…ط±ظˆط±',
  violations: 'ظ…ط®ط§ظ„ظپط§طھ',
  carWash: 'ط؛ط³ظٹظ„',
  tireExpenses: 'ظƒط§ظˆطھط´',
  oilChange: 'ط²ظٹطھ',
  transport: 'ظ†ظ‚ظ„',
  other: 'ط£ط®ط±ظ‰',
};
const templateHeaderAliases: Record<string, string> = {
  'ط§ظ„ظ„ظˆط­ط©': 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©',
  'ط§ظ„ط³ظٹط§ط±ط©': 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©',
  'ط§ظ„ط³ط§ط¦ظ‚': 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚',
  'ط®ط· ط³ظٹط±': 'ط®ط· ط§ظ„ط³ظٹط±',
  'ط§ظ„ظ…ط³ط§ط±': 'ط®ط· ط§ظ„ط³ظٹط±',
  'ط³ط§ط¨ظ‚ط©': 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©',
  'ط­ط§ظ„ظٹط©': 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©',
  'ظ‚ط±ط§ط،ط© ط³ط§ط¨ظ‚ط©': 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©',
  'ظ‚ط±ط§ط،ط© ط­ط§ظ„ظٹط©': 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©',
  'طھظ…ظˆظٹظ† ظپط¹ظ„ظٹ': 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
  'ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ': 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
  'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯': 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
  'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ': 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
  'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹط©': 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
  'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹط© (ط¬ظ†ظٹظ‡)': 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
  'ط§ظ„ظ„طھط±ط§طھ': 'ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ (ظ„طھط± - ظ…ط­ط³ظˆط¨)',
  'ط¹ط¯ط¯ ط§ظ„ظ„طھط±ط§طھ': 'ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ (ظ„طھط± - ظ…ط­ط³ظˆط¨)',
  'طھظ…ظˆظٹظ† ظ‚ط±ط§ط،ط©': 'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±ط© (ط¬ظ†ظٹظ‡ - ظ…ط­ط³ظˆط¨ط©)',
  'ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±': 'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±ط© (ط¬ظ†ظٹظ‡ - ظ…ط­ط³ظˆط¨ط©)',
  'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±ط©': 'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±ط© (ط¬ظ†ظٹظ‡ - ظ…ط­ط³ظˆط¨ط©)',
  'ط§ظ„ط§ظ†ط­ط±ط§ظپ': 'ط§ظ„ط§ظ†ط­ط±ط§ظپ (ط¬ظ†ظٹظ‡ - ظ…ط­ط³ظˆط¨)',
  'ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ': 'ط¥ط¬ظ…ط§ظ„ظٹ ظ…طµط§ط±ظٹظپ ط§ظ„ط³ظٹط§ط±ط© (ط¬ظ†ظٹظ‡ - ظ…ط­ط³ظˆط¨)',
  'ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط±ظˆظپ': 'ط¥ط¬ظ…ط§ظ„ظٹ ظ…طµط§ط±ظٹظپ ط§ظ„ط³ظٹط§ط±ط© (ط¬ظ†ظٹظ‡ - ظ…ط­ط³ظˆط¨)',
  'ظ…ظ„ط§ط­ط¸ط§طھ': 'ط§ظ„طھظپطµظٹظ„',
  ...Object.fromEntries(expenseFields.map(({ key, label }) => [
    compactExpenseHeaders[key],
    `${label} (ط¬ظ†ظٹظ‡)`,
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
    const isWorksheetTitle = /^(ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط©|ظ‚ط§ظ„ط¨ ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط©|ظƒط´ظپ ط§ظ„ط­ط±ظƒط©|ظ‚ط§ظ„ط¨|ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©)/i.test(trimmed)
      && /[-â€“â€”]/.test(trimmed);
    if (isWorksheetTitle) return;
    if (seenHeaders.has(trimmed)) return;
    seenHeaders.add(trimmed);
    normalizedHeaders.push(trimmed);
  });

  return normalizedHeaders;
};
const detailColumns: { key: DetailColumnKey; label: string }[] = [
  { key: 'documentNumber', label: 'ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯' },
  { key: 'date', label: 'ط§ظ„طھط§ط±ظٹط®' },
  { key: 'driver', label: 'ط§ظ„ط³ط§ط¦ظ‚' },
  { key: 'route', label: 'ط®ط· ط³ظٹط±' },
  { key: 'startOdometer', label: 'ط³ط§ط¨ظ‚ط©' },
  { key: 'currentOdometer', label: 'ط­ط§ظ„ظٹط©' },
  { key: 'distance', label: 'ط§ظ„ظپط¬ظˆط© (ظƒظ…)' },
  { key: 'liters', label: 'ط¹ط¯ط¯ ط§ظ„ظ„طھط±ط§طھ' },
  { key: 'allowance', label: 'طھظ…ظˆظٹظ† ظ‚ط±ط§ط،ط©' },
  { key: 'actual', label: 'طھظ…ظˆظٹظ† ظپط¹ظ„ظٹ' },
  { key: 'deviation', label: 'ط§ظ„ط§ظ†ط­ط±ط§ظپ' },
  { key: 'rate', label: 'ظƒظ…/ظ„طھط±' },
  ...expenseFields.map(({ key }) => ({ key: `expense:${key}` as const, label: compactExpenseHeaders[key] })),
  { key: 'totalCost', label: 'ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ' },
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
    .replace(/'+$/g, '') || 'ط³ظٹط§ط±ط©';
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

  if (quoted) throw new Error('ظٹظˆط¬ط¯ ط­ظ‚ظ„ ظ†طµظٹ ط¨ط¹ظ„ط§ظ…ط© ط§ظ‚طھط¨ط§ط³ ط؛ظٹط± ظ…ظƒطھظ…ظ„ط© ظپظٹ ط§ظ„ظ…ظ„ظپ.');
  row.push(field);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  return rows;
};

const parseTemplateNumber = (value: string) => {
  const westernDigits = value
    .replace(/[ظ -ظ©]/g, (digit) => String('ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(digit)))
    .replace(/[غ°-غ¹]/g, (digit) => String('غ°غ±غ²غ³غ´غµغ¶غ·غ¸غ¹'.indexOf(digit)))
    .replace(/[ظ¬,طŒ\s]/g, '')
    .replace(/ظ«/g, '.');
  return Number(westernDigits);
};

const normalizeTemplateDate = (value: string): string | null => {
  const normalized = value
    .trim()
    .replace(/[ظ -ظ©]/g, (digit) => String('ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(digit)))
    .replace(/[غ°-غ¹]/g, (digit) => String('غ°غ±غ²غ³غ´غµغ¶غ·غ¸غ¹'.indexOf(digit)));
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
    .replace(/[ظ -ظ©]/g, (digit) => String('ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(digit)))
    .replace(/[غ°-غ¹]/g, (digit) => String('غ°غ±غ²غ³غ´غµغ¶غ·غ¸غ¹'.indexOf(digit)))
    .replace(/ظ«/g, '.')
    .replace(/[ظ¬,طŒ\s]/g, '');
  if (!normalized) return 0;
  const amounts = normalized.split('+');
  if (amounts.some((amount) => !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount))) return null;
  const total = amounts.reduce((sum, amount) => sum + Number(amount), 0);
  return Number.isFinite(total) ? Math.round(total) : null;
};
const parseSingleAmount = (value: string) => value.includes('+') ? null : parseAmountExpression(value);
const splitAmountExpression = (value: string) => value.split('+').map((amount) => amount.trim()).filter(Boolean);

const excelCellToString = (value: ExcelJS.CellValue): string => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  if (typeof value === 'object') {
    if ('result' in value) return excelCellToString(value.result as ExcelJS.CellValue);
    if ('richText' in value) return value.richText.map((part) => part.text).join('');
    if ('text' in value) return String(value.text ?? '');
    return '';
  }
  return String(value);
};

const worksheetToRows = (worksheet: ExcelJS.Worksheet) => {
  const rows: string[][] = [];
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    rows.push(Array.from({ length: worksheet.columnCount }, (_, index) => excelCellToString(row.getCell(index + 1).value)));
  });
  return rows;
};

const fleetSections = [
  { key: 'overview', label: 'ظ†ط¸ط±ط© ط¹ط§ظ…ط©', description: 'ظ…ظ„ط®طµ ط§ظ„ط£ط¯ط§ط، ظˆط§ظ„ط­ط±ظƒط§طھ', Icon: LayoutDashboard },
  { key: 'vehicles', label: 'ظ…ظ†ط¸ظˆظ…ط© ط³ظٹط§ط±ط§طھ ط§ظ„ط´ط±ظƒط©', description: 'ط¨ظٹط§ظ†ط§طھ ظˆظ…طµط±ظˆظپط§طھ ط§ظ„ظ…ط±ظƒط¨ط§طھ', Icon: CarFront },
  { key: 'entries', label: 'ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©', description: 'ط­ط±ظƒط§طھ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظ…ط³ط¬ظ„ط©', Icon: Fuel },
  { key: 'routes', label: 'GPS', description: 'طھط³ط¬ظٹظ„ ظˆظ…طھط§ط¨ط¹ط© طھط­ط±ظƒط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ', Icon: MapPinned },
  { key: 'audit', label: 'ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ', description: 'طھط¹ط¯ظٹظ„ط§طھ ظˆط­ط°ظپ ط§ظ„ط¨ظٹط§ظ†ط§طھ', Icon: ClipboardList },
] as const;
const fleetHomeActions = [
  { key: 'users', label: 'ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±', description: 'ط¥ط¶ط§ظپط© ط§ظ„ط²ظˆط§ط± ظˆطھط­ط¯ظٹط« طµظ„ط§ط­ظٹط§طھ ظ…ط´ط§ظ‡ط¯طھظ‡ظ…', Icon: Settings },
] as const;
type CarFuelPageProps = { onLogout?: () => void; currentUser: FleetUser };
type LedgerPeriod = 'all' | 'month' | 'custom';
type FleetRoute = { tab: 'home' | 'overview' | 'vehicles' | 'entries' | 'routes' | 'users' | 'audit'; selectedVehicleId: string | null; entryPage?: boolean };
type FleetHistoryState = { fleetRoute?: FleetRoute };

const dateInputValue = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const formatEntryDateInput = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
};
const parseEntryDateInput = (value: string): string | null => {
  const trimmed = value.trim();
  // طµظٹط؛ط© DD/MM/YYYY ط£ظˆ DD/MM
  let match = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(trimmed);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3] || new Date().getFullYear());
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  // طµظٹط؛ط© YYYY-MM-DD
  match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return null;
};
const parseDriverSettlementDate = (value: string) => parseEntryDateInput(value
  .replace(/[ظ -ظ©]/g, (digit) => String('ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(digit)))
  .replace(/[غ°-غ¹]/g, (digit) => String('غ°غ±غ²غ³غ´غµغ¶غ·غ¸غ¹'.indexOf(digit))));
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
  placeholder = 'ط§ط®طھط± ط§ظ„ط´ظ‡ط± ظˆط§ظ„ط³ظ†ط©',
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
          ظƒظ„ ط§ظ„ط£ط´ظ‡ط±
        </button>}
        <div className="ledger-month-picker-header">
          <button type="button" aria-label="ط§ظ„ط³ظ†ط© ط§ظ„ط³ط§ط¨ظ‚ط©" onClick={() => setYear((currentYear) => currentYear - 1)}>â€¹</button>
          <strong>{year}</strong>
          <button type="button" aria-label="ط§ظ„ط³ظ†ط© ط§ظ„طھط§ظ„ظٹط©" onClick={() => setYear((currentYear) => currentYear + 1)}>â€؛</button>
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
const CarFuelPage: React.FC<CarFuelPageProps> = ({ onLogout, currentUser }) => {
  const entryDraftStorageKey = `company-fleet-entry-draft-v1-${encodeURIComponent(currentUser.email || currentUser.username)}`;
  const [initialEntryDraft] = useState(() => readEntryDraft(entryDraftStorageKey));
  const entryDraftSuppressedRef = useRef(false);
  const [data, setData] = useState<FleetData>(() => normalizeFleetData(readData()));
  const latestFleetDataRef = useRef(data);
  latestFleetDataRef.current = data;
  const lastSyncedFleetFingerprintRef = useRef<string | null>(null);
  // --- ط­ط§ظ„ط© ط§ظ„ظ…ط²ط§ظ…ظ†ط© ط§ظ„ط³ط­ط§ط¨ظٹط© ---
  // pending: ظ„ظ… ظٹطھظ… ط§ظ„طھط­ظ…ظٹظ„ ط§ظ„ط³ط­ط§ط¨ظٹ ط¨ط¹ط¯ â†’ ط§ظ„ط­ظپط¸ ط§ظ„ط³ط­ط§ط¨ظٹ ظ…ط­ط¸ظˆط±
  // ready: طھظ… ط§ظ„طھط­ظ…ظٹظ„طŒ ط§ظ„ط­ظپط¸ ظ…ط³ظ…ظˆط­
  // load-failed: ظپط´ظ„ ط§ظ„طھط­ظ…ظٹظ„ â†’ ط§ظ„ط­ظپط¸ ظ…ط­ط¸ظˆط± ط­طھظ‰ ط¥ط¹ط§ط¯ط© ط§ظ„طھط­ظ…ظٹظ„ (refresh)
  // conflict: طھط¹ط§ط±ط¶ ظ…ط¹ ظ†ط³ط®ط© ط£ط­ط¯ط« ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© â†’ ط§ظ„ط­ظپط¸ ظ…ط­ط¸ظˆط± ط­طھظ‰ refresh
  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>(isFirebaseConfigured ? 'pending' : 'ready');
  const [routesSyncState, setRoutesSyncState] = useState<CloudSyncState>(isFirebaseConfigured ? 'pending' : 'ready');
  // ط¨طµظ…ط© ط¢ط®ط± ظ†ط³ط®ط© طھظ… طھط­ظ…ظٹظ„ظ‡ط§ ط£ظˆ ط­ظپط¸ظ‡ط§ ط¨ظ†ط¬ط§ط­ ظ…ظ†/ط¥ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© (ظ…ط±ط¬ط¹ ظ„ظ„ظپط­طµ)
  const cloudFleetFingerprintRef = useRef<string | null>(null);
  const cloudRoutesFingerprintRef = useRef<string | null>(null);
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
  const [entryDialog, setEntryDialog] = useState(false);
  const [entryFormError, setEntryFormError] = useState('');
  const entryDatePickerRef = useRef<HTMLInputElement>(null);
  const [maintenanceDialog, setMaintenanceDialog] = useState(false);
  const [maintenanceForm, setMaintenanceForm] = useState({ vehicleId: '', amount: '', amountDraft: '' });
  const [maintenanceVehicleSearch, setMaintenanceVehicleSearch] = useState('');
  const currentEntryDialogRef = useRef(entryDialog);
  currentEntryDialogRef.current = entryDialog;
  const [isFuelSectionExpanded, setIsFuelSectionExpanded] = useState(false);
  const [isExpenseSectionExpanded, setIsExpenseSectionExpanded] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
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
  // --- ط­ط§ظ„ط© طھط¹ط¯ظٹظ„ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ظٹط¯ظˆظٹظ‹ط§ ---
  const [startOdometerEditMode, setStartOdometerEditMode] = useState(false);
  const [startOdometerEditDraft, setStartOdometerEditDraft] = useState('');
  const [startOdometerManuallySet, setStartOdometerManuallySet] = useState(false);
  const [startOdometerEditError, setStartOdometerEditError] = useState('');
  // ط§ظ„ظ‚ظٹظ…ط© ظ‚ط¨ظ„ ظپطھط­ ظˆط¶ط¹ ط§ظ„طھط¹ط¯ظٹظ„ (ظ„ظ„ط¥ظ„ط؛ط§ط،)
  const startOdometerBeforeEditRef = useRef('');
  // -----------------------------------------
  const canManageUsers = currentUser.role === 'admin' && Boolean(firebaseAuth?.currentUser);
  const canEditFleet = currentUser.role === 'admin' && Boolean(firebaseAuth?.currentUser);
  const canAccessEntries = currentUser.role !== 'viewer';
  const isClearEntriesPasswordValid = clearEntriesConfirmationPassword.trim().toLowerCase() === CLEAR_ENTRIES_CONFIRMATION_PASSWORD;
  const isClearAuditLogPasswordValid = clearAuditLogConfirmationPassword.trim() === 'ظ…ظˆط§ظپظ‚';

  const handleClearAuditLog = async () => {
    if (!canEditFleet || !isClearAuditLogPasswordValid || !cloudLoaded || isClearingAuditLog) return;
    setIsClearingAuditLog(true);
    try {
      await clearFleetAuditLog();
      setNotice('طھظ… ظ…ط³ط­ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ ط¨ط§ظ„ظƒط§ظ…ظ„');
    } catch (error) {
      setNoticeIsError(true);
      setNotice(`طھط¹ط°ط± ظ…ط³ط­ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ: ${error instanceof Error ? error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
    } finally {
      setIsClearingAuditLog(false);
      setIsClearAuditLogConfirmOpen(false);
      setClearAuditLogConfirmationPassword('');
    }
  };

  // --- ط­ط§ظ„ط© ط§ظ„طھط¹ط§ط±ط¶: طھطµط¯ظٹط± JSON ظ‚ط¨ظ„ ط§ظ„ط§ط³طھط¨ط¯ط§ظ„ ---
  const [conflictPendingExport, setConflictPendingExport] = useState(false);

  // --- ظˆط¶ط¹ ط§ظ„ط¥ط¯ط®ط§ظ„: quick (ط¬ط¯ظˆظ„) ط£ظˆ full (ظ†ظ…ظˆط°ط¬ ظƒط§ظ…ظ„) ---
  const [entryMode, setEntryMode] = useState<'quick' | 'full'>('quick');

  // --- ظ…ط³ظˆط¯ط§طھ ظ…ط­ظ„ظٹط© ظ„ظ„ط®ظ„ط§ظٹط§ ط£ط«ظ†ط§ط، ط§ظ„ظƒطھط§ط¨ط© ---
  const [quickDateDraft, setQuickDateDraft] = useState('');
  const [quickCurrentOdometerDraft, setQuickCurrentOdometerDraft] = useState('');
  const [quickCellError, setQuickCellError] = useState('');
  
  // --- ط¨ط­ط« ط§ظ„ط³ظٹط§ط±ط© ظپظٹ ط§ظ„ط¬ط¯ظˆظ„ (state ظ…ظ†ظپطµظ„ ط¹ظ† ط¨ط­ط« ط§ظ„ظ†ظ…ظˆط°ط¬ ط§ظ„ظƒط§ظ…ظ„) ---
  const [quickVehicleSearch, setQuickVehicleSearch] = useState('');
  const [quickVehicleHighlight, setQuickVehicleHighlight] = useState(-1);
  
  // --- ظ‚ط§ط¦ظ…ط© ط§ظ„ظ…طµط§ط±ظٹظپ ظˆظ…ط¨ظ„ط؛ ط§ظ„ظˆظ‚ظˆط¯ ---
  const [quickExpensesMenuOpen, setQuickExpensesMenuOpen] = useState(false);
  const [quickExpenseType, setQuickExpenseType] = useState<keyof ExpenseBreakdown | null>(null);
  const [quickExpenseAmountDraft, setQuickExpenseAmountDraft] = useState('');
  const [quickExpenseHighlight, setQuickExpenseHighlight] = useState(-1);
  const [quickExpenseMenuAbove, setQuickExpenseMenuAbove] = useState(false);
  const [quickFuelAmountDraft, setQuickFuelAmountDraft] = useState('');
  
  // --- ظ…ط±ط§ط¬ط¹ ط§ظ„ط®ظ„ط§ظٹط§ ظ„ظ„طھظ†ظ‚ظ„ ---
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
  const quickExpenseMenuRef = useRef<HTMLDivElement>(null);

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
      setNotice('طھط¹ط°ط± طھطµط¯ظٹط± ط§ظ„ط¨ظٹط§ظ†ط§طھ ط§ظ„ظ…ط­ظ„ظٹط©.');
      setNoticeIsError(true);
    }
  };
  // -----------------------------------------------

  // ط¥ط¹ط§ط¯ط© ط­ط³ط§ط¨ liters ط¹ظ†ط¯ طھط؛ظٹظٹط± currentOdometer (functional update)
  const updateCurrentOdometer = useCallback((value: string) => {
    setEntryForm((current) => {
      const currentOdometer = value;
      const start = Number(current.startOdometer);
      const curr = Number(currentOdometer);
      const liters = current.vehicleId && Number.isFinite(start) && Number.isFinite(curr)
        ? calculateFuelLiters(current.vehicleId, start, curr).toFixed(1)
        : current.liters;
      return { ...current, currentOdometer, liters };
    });
  }, []);

  // ط¥ط¶ط§ظپط© ظ…ط¨ظ„ط؛ ظˆظ‚ظˆط¯ ظ…ط¨ط§ط´ط±ط© (ط¨ط¯ظˆظ† ط§ظ„ط§ط¹طھظ…ط§ط¯ ط¹ظ„ظ‰ draft state)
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

  // ط¥ط¶ط§ظپط© ظ…ط¨ظ„ط؛ ظ…طµط±ظˆظپ ظ…ط¨ط§ط´ط±ط© (ط¨ط¯ظˆظ† ط§ظ„ط§ط¹طھظ…ط§ط¯ ط¹ظ„ظ‰ draft state)
  const appendExpenseAmountDirect = useCallback((key: keyof ExpenseBreakdown, amountValue: string): boolean => {
    const amount = parseSingleAmount(amountValue.trim());
    if (amount === null || !amountValue.trim()) return false;
    const sliceIndex = splitAmountExpression(entryForm.expenses[key]).length;
    setEntryForm((current) => ({
      ...current,
      expenses: { ...current.expenses, [key]: [...splitAmountExpression(current.expenses[key]), String(amount)].join('+') },
    }));
    flashAddedAmount(`expense:${key}:${sliceIndex}`);
    return true;
  }, [entryForm.expenses]);

  // --- ط¯ظˆط§ظ„ ط¬ط¯ظˆظ„ ط§ظ„ط¥ط¯ط®ط§ظ„ ط§ظ„ط³ط±ظٹط¹ ---
  
  // ط§ظ„طھظ†ظ‚ظ„ ظ„ظ„ط®ظ„ظٹط© ط§ظ„طھط§ظ„ظٹط©/ط§ظ„ط³ط§ط¨ظ‚ط©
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

  // طھط«ط¨ظٹطھ ظ…ط³ظˆط¯ط© ط§ظ„طھط§ط±ظٹط®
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
      return true;
    }
    setQuickCellError('طµظٹط؛ط© ط§ظ„طھط§ط±ظٹط® ط؛ظٹط± طµط­ظٹط­ط©');
    return false;
  }, [quickDateDraft]);

  // طھط«ط¨ظٹطھ ظ…ط³ظˆط¯ط© ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©
  const commitQuickCurrentOdometer = useCallback((): boolean => {
    const val = quickCurrentOdometerDraft.trim();
    if (!val) {
      setQuickCurrentOdometerDraft('');
      return true;
    }
    const curr = Number(val);
    const start = Number(entryForm.startOdometer);
    if (!Number.isFinite(curr) || curr < 0) {
      setQuickCellError('ط£ط¯ط®ظ„ ظ‚ط±ط§ط،ط© طµط­ظٹط­ط©');
      return false;
    }
    if (curr < start) {
      setQuickCellError('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© ظ„ط§ ظٹظ…ظƒظ† ط£ظ† طھظƒظˆظ† ط£ظ‚ظ„ ظ…ظ† ط§ظ„ط³ط§ط¨ظ‚ط©');
      return false;
    }
    updateCurrentOdometer(val);
    setQuickCurrentOdometerDraft('');
    setQuickCellError('');
    return true;
  }, [quickCurrentOdometerDraft, entryForm.startOdometer, updateCurrentOdometer]);

  // طھط«ط¨ظٹطھ ظ…ط¨ظ„ط؛ ط§ظ„ظˆظ‚ظˆط¯
  const commitQuickFuelAmount = useCallback((): boolean => {
    const val = quickFuelAmountDraft.trim();
    if (!val) return true;
    if (!appendFuelAmountDirect(val)) {
      setQuickCellError('ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ظ‹ط§ طµط­ظٹط­ظ‹ط§');
      return false;
    }
    setQuickFuelAmountDraft('');
    setQuickCellError('');
    return true;
  }, [quickFuelAmountDraft, appendFuelAmountDirect]);

  // طھط«ط¨ظٹطھ ظ…ط¨ظ„ط؛ ط§ظ„ظ…طµط±ظˆظپ
  const commitQuickExpenseAmount = useCallback((): boolean => {
    const val = quickExpenseAmountDraft.trim();
    if (!val || !quickExpenseType) return true;
    if (!appendExpenseAmountDirect(quickExpenseType, val)) {
      setQuickCellError('ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ظ‹ط§ طµط­ظٹط­ظ‹ط§');
      return false;
    }
    setQuickExpenseAmountDraft('');
    setQuickCellError('');
    return true;
  }, [quickExpenseAmountDraft, quickExpenseType, appendExpenseAmountDirect]);

  // ط­ظپط¸ ظ…ظ† ط¬ط¯ظˆظ„ ط§ظ„ط¥ط¯ط®ط§ظ„ ط§ظ„ط³ط±ظٹط¹ (Ctrl+Enter)
  const saveFromQuickTable = useCallback((event: React.KeyboardEvent) => {
    // طھط«ط¨ظٹطھ ط§ظ„ظ…ط³ظˆط¯ط§طھ ط§ظ„ط£ظˆظ„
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
    if (!commitQuickExpenseAmount()) {
      quickExpenseAmountInputRef.current?.focus();
      return; // ط§ظ„طھط±ظƒظٹط² ظٹظپط¶ظ„ ظپظٹ ط®ط§ظ†ط© ط§ظ„ظ…ط¨ظ„ط؛
    }
    setQuickExpensesMenuOpen(false);
    setQuickExpenseType(null);
    
    // ط§ط³طھط¯ط¹ط§ط، ط§ظ„ط­ظپط¸ ط§ظ„ط­ط§ظ„ظٹ
    const form = event.currentTarget.closest('form');
    if (form) {
      form.requestSubmit();
    }
    
    // ط¨ط¹ط¯ ط§ظ„ط­ظپط¸ ط§ظ„ظ†ط§ط¬ط­طŒ ط§ظ„طھط±ظƒظٹط² ظٹط±ط¬ط¹ ظ„ط®ظ„ظٹط© ط§ظ„ط³ظٹط§ط±ط© (useEffect ظ…ظ†ظپطµظ„ ظٹطھط§ط¨ط¹ editingEntryId)
  }, [commitQuickDate, commitQuickCurrentOdometer, commitQuickFuelAmount, commitQuickExpenseAmount]);

  // ط¥ط±ط¬ط§ط¹ ط§ظ„طھط±ظƒظٹط² ظ„ط®ظ„ظٹط© ط§ظ„ط³ظٹط§ط±ط© ط¨ط¹ط¯ ط­ظپط¸ طھط¹ط¨ط¦ط© ط¬ط¯ظٹط¯ط©
  useEffect(() => {
    if (entryDialog && !editingEntryId && entryMode === 'quick') {
      // ط¨ط¹ط¯ ط­ظپط¸ طھط¹ط¨ط¦ط© ط¬ط¯ظٹط¯ط©طŒ ط§ظ„ظ†ظ…ظˆط°ط¬ ظٹظپط¶ظ„ ظ…ظپطھظˆط­ظ‹ط§ ظˆط§ظ„طھط±ظƒظٹط² ظٹط±ط¬ط¹ ظ„ظ„ط³ظٹط§ط±ط©
      setTimeout(() => quickVehicleInputRef.current?.focus(), 100);
    }
  }, [entryDialog, editingEntryId, entryMode]);

  // ط±ظپط¹ ظ‚ط§ط¦ظ…ط© ط§ظ„ظ…طµط§ط±ظٹظپ ظپظˆظ‚ ط§ظ„ط®ظ„ظٹط© ظ„ظˆ ظ‚ط±ظٹط¨ط© ظ…ظ† ط¢ط®ط± ط§ظ„ط¬ط¯ظˆظ„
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

  // ط¶ط¨ط· ظˆط¶ط¹ ط§ظ„ط¥ط¯ط®ط§ظ„ ط¹ظ†ط¯ ظپطھط­ ط§ظ„ظ†ظ…ظˆط°ط¬
  useEffect(() => {
    if (entryDialog) {
      // طھط¹ط¨ط¦ط© ط¬ط¯ظٹط¯ط© -> quickطŒ طھط¹ط¯ظٹظ„ طھط¹ط¨ط¦ط© ظ…ظˆط¬ظˆط¯ط© -> full
      setEntryMode(editingEntryId ? 'full' : 'quick');
      setQuickDateDraft('');
      setQuickCurrentOdometerDraft('');
      setQuickCellError('');
      setQuickVehicleSearch('');
      setQuickExpensesMenuOpen(false);
      setQuickExpenseType(null);
      setQuickExpenseAmountDraft('');
      setQuickExpenseHighlight(-1);
    }
  }, [entryDialog, editingEntryId]);

  // ظ…ط²ط§ظ…ظ†ط© ط§ظ„ظ…ط³ظˆط¯ط§طھ ظ…ط¹ entryForm ط¹ظ†ط¯ طھط؛ظٹظٹط± ط§ظ„ط³ظٹط§ط±ط© ط£ظˆ ط§ظ„طھط¨ط¯ظٹظ„ ط¨ظٹظ† ط§ظ„ظˆط¶ط¹ظٹظ†
  useEffect(() => {
    // طھط؛ظٹظٹط± ط§ظ„ط³ظٹط§ط±ط© ظٹظ…ط³ط­ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©طŒ ظپظ…ط³ظˆط¯طھظ‡ط§ طھطھظ…ط³ط­
    setQuickDateDraft('');
    setQuickCurrentOdometerDraft('');
    setQuickCellError('');
  }, [entryForm.vehicleId, entryMode]);

  const recordAudit = (action: FleetAuditAction, itemName: string) => {
    if (!canEditFleet) return;
    void recordFleetAuditEntry(currentUser, action, itemName).catch((error: unknown) => {
      console.error('Could not record fleet audit entry', error);
      setNoticeIsError(true);
      setNotice(`طھظ… طھظ†ظپظٹط° ط§ظ„ط¹ظ…ظ„ظٹط©طŒ ظ„ظƒظ† طھط¹ط°ط± طھط³ط¬ظٹظ„ظ‡ط§ ظپظٹ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ: ${error instanceof Error ? error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
    });
  };
  const notifyAccessDenied = () => {
    setNotice('ظ‡ط°ط§ ط§ظ„ظ‚ط³ظ… ظ…ط®طµطµ ظ„ظ„ظ…ط³ط¤ظˆظ„ظٹظ† ظپظ‚ط·. ظ„ظٹط³ ظ„ط¯ظٹظƒ طµظ„ط§ط­ظٹط© ظ„ظ„ظˆطµظˆظ„');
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
      setNotice('طھط¹ط°ط± ط­ظپط¸ ظ…ط³ظˆط¯ط© ط§ظ„ط­ط±ظƒط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط²');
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
            || (!canManageUsers && previousRoute.tab === 'audit');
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
        const shouldExit = window.confirm('ظ‡ظ„ طھط±ظٹط¯ ط§ظ„ط®ط±ظˆط¬ ظ…ظ† ط§ظ„طھط·ط¨ظٹظ‚طں');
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
        || (!canManageUsers && previousRoute.tab === 'audit');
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
      setNotice('طھط¹ط°ط± ط­ظپط¸ ط¥ط¹ط¯ط§ط¯ط§طھ ط£ط¹ظ…ط¯ط© ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط².');
    }
  }, [entryColumnVisibility, entryColumnVisibilityKey]);

  useEffect(() => {
    try {
      localStorage.setItem(detailColumnVisibilityKey, JSON.stringify(detailColumnVisibility));
    } catch (error) {
      console.error('Failed to save vehicle detail column preferences', error);
      setNoticeIsError(true);
      setNotice('طھط¹ط°ط± ط­ظپط¸ ط¥ط¹ط¯ط§ط¯ط§طھ ط£ط¹ظ…ط¯ط© طھظپط§طµظٹظ„ ط§ظ„ط³ظٹط§ط±ط§طھ ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط².');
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
    <strong>ط­ط¬ظ… ط§ظ„ط®ط·</strong>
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
      setGpsLogsError(error instanceof Error ? error.message : 'طھط¹ط°ط± طھط­ظ…ظٹظ„ ط³ط¬ظ„ط§طھ GPS ط§ظ„ط£ظ‚ط¯ظ…');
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
      setRouteVehicleDialogError('ط£ط¯ط®ظ„ ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط© ظˆط§ظ„ظˆطµظپ.');
      return;
    }
    const duplicateVehicle = routeBoardVehicles.some((vehicle) => (
      vehicle.id !== routeVehicleDialog.vehicleId
      && vehicle.plate.trim().toLocaleLowerCase('ar-EG') === plate.toLocaleLowerCase('ar-EG')
    ));
    if (duplicateVehicle) {
      setRouteVehicleDialogError('ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط© ظ…ظˆط¬ظˆط¯ ط¨ط§ظ„ظپط¹ظ„ ظپظٹ ط¨ظٹط§ظ† ط§ظ„ط­ط±ظƒط©.');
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
    setNotice(dailyOnly ? 'طھظ…طھ ط¥ط¶ط§ظپط© ط§ظ„ط³ظٹط§ط±ط© ط¥ظ„ظ‰ ط¨ظٹط§ظ† ط§ظ„ط­ط±ظƒط© ظپظ‚ط·.' : 'طھظ… طھط­ط¯ظٹط« ظˆطµظپ ط§ظ„ط³ظٹط§ط±ط© ظپظٹ ط¨ظٹط§ظ† ط§ظ„ط­ط±ظƒط© ظپظ‚ط·.');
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
        if (!routesCloudAvailable) throw new Error('ظ„ط§ ظٹطھظˆظپط± ط§طھطµط§ظ„ Firestore ط­ط§ظ„ظٹظ‹ط§');
        const result = await saveRouteEntriesWithConflictCheck(nextEntries, cloudRoutesFingerprintRef.current);
        if (result.status === 'conflict') {
          setRoutesSyncState('conflict');
          setNoticeIsError(true);
          setNotice(`âڑ ï¸ڈ ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط« ظ„ط®ط·ظˆط· ط§ظ„ط³ظٹط± ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. ظ„ظ… ظٹطھظ… ط§ظ„ط­ظپط¸. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط£ط­ط¯ط«.`);
          return;
        }
        if (result.status === 'network-error') {
          throw result.error instanceof Error ? result.error : new Error(String(result.error));
        }
        cloudRoutesFingerprintRef.current = result.newFingerprint;
      }
      setNotice(`${isFirebaseConfigured ? 'طھظ… ط­ظپط¸' : 'طھظ… ط­ظپط¸ ظ…ط­ظ„ظٹظ‹ط§'} ط¨ظٹط§ظ† ط­ط±ظƒط© ط³ظٹط§ط±ط© ${vehicle.plate} ط¨طھط§ط±ظٹط® ${formatDateArabic(routeDateFilter)}`);
    } catch (error) {
      console.error('Could not save daily vehicle route to Firestore', error);
      setNoticeIsError(true);
      setNotice(`طھط¹ط°ط± ط­ظپط¸ ط¨ظٹط§ظ† ط­ط±ظƒط© ط§ظ„ط³ظٹط§ط±ط© ظپظٹ Firestore: ${error instanceof Error ? error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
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
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'ظ…ط±ط§ظ‚ط¨ط© ط³ظٹط§ط±ط§طھ ط´ط±ظƒط© ط£ط¨ظˆ ط؛ط§ظ„ظٹ';
      workbook.subject = 'ط®ط· ط³ظٹط± ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظٹظˆظ…ظٹ';
      const worksheet = workbook.addWorksheet(routeDateFilter, { views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 2 }] });
      worksheet.columns = [
        { width: 8 }, { width: 16 }, { width: 19 }, { width: 34 },
        { width: 36 }, { width: 24 }, { width: 24 },
      ];
      worksheet.mergeCells('A1:G1');
      worksheet.getCell('A1').value = `ط®ط· ط³ظٹط± ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظٹظˆظ…ظٹ - ${formatDateArabic(routeDateFilter)}`;
      worksheet.getCell('A1').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF9A682C' } };
      worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 32;
      const header = ['ظ…', 'ط§ظ„ظˆطµظپ', 'ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط©', 'ظ†ظ‚ط·ط© ط§ظ„ط¥ظ†ط·ظ„ط§ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±', 'ط§ظ„ظ…ظ†ط¯ظˆط¨', 'ط§ظ„ط³ط§ط¦ظ‚'];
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
      link.download = `ط®ط·-ط³ظٹط±-ط§ظ„ط³ظٹط§ط±ط§طھ-${routeDateFilter}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNoticeIsError(false);
      setNotice('طھظ… طھطµط¯ظٹط± ظƒط´ظپ ط®ط· ط§ظ„ط³ظٹط± ط¥ظ„ظ‰ Excel');
    } catch (error) {
      console.error('Failed to export daily route sheet', error);
      setNoticeIsError(true);
      setNotice('طھط¹ط°ط± طھطµط¯ظٹط± ظ…ظ„ظپ ط®ط· ط§ظ„ط³ظٹط±. ط£ط¹ط¯ ط§ظ„ظ…ط­ط§ظˆظ„ط©.');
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
      setNotice('ط£ط¯ط®ظ„ ظ‚ط±ط§ط،ط© ط³ط§ط¨ظ‚ط© طµط­ظٹط­ط©');
      return;
    }
    setData((current) => ({ ...current, vehicles: current.vehicles.map((item) => item.id === vehicle.id ? { ...item, openingOdometer: value } : item) }));
    setOpeningOdometerDrafts((current) => ({ ...current, [vehicle.id]: String(value) }));
    recordAudit('edit', `ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ظ„ط³ظٹط§ط±ط© ${vehicle.plate}`);
    setNotice(entriesCount ? `طھظ… ط­ظپط¸ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ظ„ط³ظٹط§ط±ط© ${vehicle.name} ظˆطھط·ط¨ظٹظ‚ظ‡ط§ ظƒظ‚ط±ط§ط،ط© ط¨ط¯ط§ظٹط© ظ„ط§ط­ظ‚ط©` : `طھظ… ط­ظپط¸ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ظˆطھط·ط¨ظٹظ‚ظ‡ط§ ط¹ظ„ظ‰ ط³ظٹط§ط±ط© ${vehicle.name}`);
  };

  const saveGuest = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageUsers) return;
    setIsSavingGuest(true);
    try {
      if (editingGuest) {
        await updateGuest(editingGuest.id, guestDraft);
        setNotice('طھظ… طھط­ط¯ظٹط« ط¨ظٹط§ظ†ط§طھ ط§ظ„ط²ط§ط¦ط±');
        recordAudit('edit', `ط¨ظٹط§ظ†ط§طھ ط§ظ„ط²ط§ط¦ط± ${guestDraft.employeeName.trim()}`);
      } else {
        await addGuest(guestDraft);
        setNotice('طھظ…طھ ط¥ط¶ط§ظپط© ط§ظ„ط²ط§ط¦ط±');
      }
      setGuestDraft({ password: '', employeeName: '' });
      setEditingGuest(null);
      setShowGuestDialog(false);
      setNoticeIsError(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'طھط¹ط°ط± ط¥ط¶ط§ظپط© ط§ظ„ط²ط§ط¦ط±');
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
      recordAudit('edit', `ط­ط§ظ„ط© ط§ظ„ط²ط§ط¦ط± ${guest.employeeName}`);
      setNotice(guest.active ? 'طھظ… ط¥ظٹظ‚ط§ظپ ط§ظ„ط²ط§ط¦ط±' : 'طھظ… طھظپط¹ظٹظ„ ط§ظ„ط²ط§ط¦ط±');
      setNoticeIsError(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'طھط¹ط°ط± طھط­ط¯ظٹط« ط­ط§ظ„ط© ط§ظ„ط²ط§ط¦ط±');
      setNoticeIsError(true);
    }
  };

  const deleteGuest = async (guest: FleetGuest) => {
    if (!canManageUsers) return;
    if (!window.confirm(`ظ‡ظ„ طھط±ظٹط¯ ط­ط°ظپ ط§ظ„ط²ط§ط¦ط± ${guest.employeeName}طں`)) return;
    try {
      await deleteGuestFromCloud(guest.id);
      recordAudit('delete', `ط§ظ„ط²ط§ط¦ط± ${guest.employeeName}`);
      setNotice('طھظ… ط­ط°ظپ ط§ظ„ط²ط§ط¦ط±');
      setNoticeIsError(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'طھط¹ط°ط± ط­ط°ظپ ط§ظ„ط²ط§ط¦ط±');
      setNoticeIsError(true);
    }
  };

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    // ظ„ط§ ظ†ط±ط³ظ„ ظ„ظ€ Firestore ط¥ظ„ط§ ظ„ظˆ ط§ظ„ظ…ط²ط§ظ…ظ†ط© ط¬ط§ظ‡ط²ط© (ready) ظˆظ„ظٹط³ ظپظٹ ط­ط§ظ„ط© pending ط£ظˆ ظپط´ظ„ ط£ظˆ طھط¹ط§ط±ط¶
    if (cloudSyncState !== 'ready' || !canEditFleet) return;
    const nextFingerprint = fleetDataFingerprint(data);
    const previousFingerprint = lastSyncedFleetFingerprintRef.current;
    if (previousFingerprint === nextFingerprint) return;
    void saveFleetDataWithConflictCheck(data, cloudFleetFingerprintRef.current).then((result) => {
      if (result.status === 'saved') {
        lastSyncedFleetFingerprintRef.current = nextFingerprint;
        cloudFleetFingerprintRef.current = result.newFingerprint;
      } else if (result.status === 'conflict') {
        // ظˆظ‚ظپ ظƒظ„ ط­ظپط¸ ط³ط­ط§ط¨ظٹ ظ„ط§ط­ظ‚ â€” ط§ظ„ط¨ظٹط§ظ†ط§طھ ط§ظ„ظ…ط­ظ„ظٹط© ط³ظ„ظٹظ…ط©
        setCloudSyncState('conflict');
        setNoticeIsError(true);
        setNotice('âڑ ï¸ڈ ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط« ظ„ظ„ط¨ظٹط§ظ†ط§طھ ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. طھظ… ط¥ظٹظ‚ط§ظپ ط§ظ„ط­ظپط¸ ط§ظ„ط³ط­ط§ط¨ظٹ ط­ظ…ط§ظٹط©ظ‹ ظ„ط¨ظٹط§ظ†ط§طھظƒ. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط£ط­ط¯ط«.');
      } else {
        console.error('Could not save fleet data to the cloud', result.error);
        setNoticeIsError(true);
        setNotice('طھظ… ط­ظپط¸ ط§ظ„ط¨ظٹط§ظ†ط§طھ ظ…ط­ظ„ظٹظ‹ط§طŒ ظ„ظƒظ† طھط¹ط°ط±طھ ظ…ط²ط§ظ…ظ†طھظ‡ط§.');
      }
    });
  }, [canEditFleet, cloudSyncState, data]);

  useEffect(() => {
    try {
      localStorage.setItem(ROUTE_STORAGE_KEY, JSON.stringify(routeEntries));
    } catch (error) {
      console.error('Failed to save daily route records locally', error);
      setNoticeIsError(true);
      setNotice('طھط¹ط°ط± ط­ظپط¸ ط³ط¬ظ„ط§طھ ط®ط· ط§ظ„ط³ظٹط± ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط²');
    }
    if (isFirebaseConfigured && routesSyncState === 'ready' && canEditFleet) {
      void saveRouteEntriesWithConflictCheck(routeEntries, cloudRoutesFingerprintRef.current).then((result) => {
        if (result.status === 'saved') {
          cloudRoutesFingerprintRef.current = result.newFingerprint;
        } else if (result.status === 'conflict') {
          setRoutesSyncState('conflict');
          setNoticeIsError(true);
          setNotice('âڑ ï¸ڈ ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط« ظ„ط®ط·ظˆط· ط§ظ„ط³ظٹط± ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. طھظ… ط¥ظٹظ‚ط§ظپ ط§ظ„ط­ظپط¸ ط§ظ„ط³ط­ط§ط¨ظٹ ظ„ط®ط·ظˆط· ط§ظ„ط³ظٹط±. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط£ط­ط¯ط«.');
        } else {
          setRoutesCloudAvailable(false);
          setNoticeIsError(true);
          setNotice('طھط¹ط°ط± ط­ظپط¸ ط®ط·ظˆط· ط§ظ„ط³ظٹط± ظپظٹ ط§ظ„ط³ط­ط§ط¨ط©. ط³طھط¸ظ„ ظ…ط­ظپظˆط¸ط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط².');
        }
      });
    }
  }, [canEditFleet, routeEntries, routesSyncState]);

  useEffect(() => {
    if (!isFirebaseConfigured) return undefined;
    let cancelled = false;
    readCloudFleetData<FleetData>().then((cloudData) => {
      if (cancelled) return;
      const resolvedData = cloudData ? normalizeFleetData(cloudData) : latestFleetDataRef.current;
      lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(cloudData ?? resolvedData);
      // ط§ظ„ط¨طµظ…ط© ط§ظ„ظ…ط±ط¬ط¹ظٹط© ظ„ظ„طھط¹ط§ط±ط¶ = ط¨طµظ…ط© ظ…ط§ ظˆطµظ„ ظپط¹ظ„ظٹط§ظ‹ ظ…ظ† ط§ظ„ط³ط­ط§ط¨ط©
      cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData ?? null);
      if (cloudData) setData(resolvedData);
      setCloudLoaded(true);
      setCloudSyncState('ready');
    }).catch((error) => {
      if (cancelled) return;
      console.error('Could not load fleet data from Firestore', error);
      setCloudLoaded(true); // ظٹطھظٹط­ ظ„ظ„طھط·ط¨ظٹظ‚ ط§ظ„ط§ط³طھظ…ط±ط§ط± ظ…ط­ظ„ظٹط§ظ‹
      setCloudSyncState('load-failed');
      setNoticeIsError(true);
      setNotice('طھط¹ط°ط± طھط­ظ…ظٹظ„ ط§ظ„ط¨ظٹط§ظ†ط§طھ ظ…ظ† ط§ظ„ط³ط­ط§ط¨ط©. ط§ظ„طھط·ط¨ظٹظ‚ ظٹط¹ظ…ظ„ ظ…ط­ظ„ظٹط§ظ‹ ظˆط§ظ„ط­ظپط¸ ط§ظ„ط³ط­ط§ط¨ظٹ ظ…طھظˆظ‚ظپ. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ظ„ظ…ط­ط§ظˆظ„ط© ظ…ط¬ط¯ط¯ط§ظ‹.');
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
        setNotice(`طھط¹ط°ط± طھط­ظ…ظٹظ„ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ: ${error.message}`);
      },
    );
  }, [canManageUsers]);

  useEffect(() => {
    if (tab !== 'audit' || canManageUsers) return;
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
      setNotice('طھط¹ط°ط± طھط­ظ…ظٹظ„ ط­ط§ظ„ط© ط¥ط´ط¹ط§ط±ط§طھ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ ط§ظ„ظ…ط­ظپظˆط¸ط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط².');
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
      setNotice(`طھط¹ط°ط± ط§ظ„ط§طھطµط§ظ„ ط¨ط¥ط´ط¹ط§ط±ط§طھ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ ظ„ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†: ${error.message}`);
    });
  }, [dismissedDeviationNotificationsKey]);

  useEffect(() => {
    if (!isFirebaseConfigured) return undefined;
    let cancelled = false;
    readCloudRouteEntries<RouteEntry>().then((cloudRoutes) => {
      if (cancelled) return;
      if (cloudRoutes) setRouteEntries(cloudRoutes.filter(isRouteEntry));
      cloudRoutesFingerprintRef.current = cloudDocFingerprint(cloudRoutes ? { records: cloudRoutes } : null);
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
      setNotice('طھط¹ط°ط± ط§ظ„ط§طھطµط§ظ„ ط¨ط³ط¬ظ„ ط®ط· ط§ظ„ط³ظٹط± ط§ظ„ط³ط­ط§ط¨ظٹ. ط³طھط¸ظ‡ط± ط§ظ„ط³ط¬ظ„ط§طھ ط§ظ„ظ…ط­ظپظˆط¸ط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط² ظپظ‚ط·.');
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (tab !== 'routes') return undefined;
    if (!isFirebaseConfigured || !firebaseAuth) {
      setGpsLogsError('ط®ط¯ظ…ط© Firebase ط؛ظٹط± ظ…ظ‡ظٹط£ط© ظ„طھط­ظ…ظٹظ„ ط³ط¬ظ„ط§طھ GPS');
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
        setGpsLogsError('ط³ط¬ظ‘ظ„ ط§ظ„ط¯ط®ظˆظ„ ط¥ظ„ظ‰ Firebase ظ„ط¹ط±ط¶ ط³ط¬ظ„ط§طھ GPS');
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
          setGpsLogsError(error.message || 'طھط¹ط°ط± طھط­ظ…ظٹظ„ ط³ط¬ظ„ط§طھ GPS');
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
    ? 'ظƒظ„ ط§ظ„ط£ط´ظ‡ط±'
    : selectedDeviationMonths.length === 1
      ? deviationMonthDisplayName(selectedDeviationMonths[0])
      : `${selectedDeviationMonths.length} ط£ط´ظ‡ط± ظ…ط­ط¯ط¯ط©`;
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
      setNotice('طھط¹ط°ط± ط­ظپط¸ ط­ط§ظ„ط© ط§ظ„ط¥ط´ط¹ط§ط±ط› ظ‚ط¯ ظٹط¸ظ‡ط± ظ…ط¬ط¯ط¯ظ‹ط§ ط¹ظ†ط¯ ط¥ط¹ط§ط¯ط© ظپطھط­ ط§ظ„طھط·ط¨ظٹظ‚.');
    }
  };

  const markAllFleetNotificationsRead = async () => {
    if (isMarkingAllNotificationsRead || !deviationNotifications.length) return;
    setIsMarkingAllNotificationsRead(true);
    try {
      const unreadNotifications = deviationNotifications.filter(({ id }) => !dismissedDeviationNotificationsRef.current.has(id));
      const dataUpdate = unreadNotifications.find(isFleetUpdateNotification);
      if (dataUpdate) {
        // ظ„ظˆ ط§ظ„ط­ط§ظ„ط© conflict ط£ظˆ load-failedطŒ ط£ظˆ ظپظٹظ‡ طھط¹ط¯ظٹظ„ط§طھ ظ…ط­ظ„ظٹط© ظ„ظ… طھظڈط²ط§ظ…ظژظ† ط¨ط¹ط¯ â†’ ط±ظپط¶ ط§ظ„ط§ط³طھط¨ط¯ط§ظ„
        const hasPendingLocalChanges = lastSyncedFleetFingerprintRef.current !== null
          && fleetDataFingerprint(latestFleetDataRef.current) !== lastSyncedFleetFingerprintRef.current;
        if (cloudSyncState === 'conflict' || cloudSyncState === 'load-failed' || hasPendingLocalChanges) {
          setNotice('âڑ ï¸ڈ ظ„ط¯ظٹظƒ طھط¹ط¯ظٹظ„ط§طھ ظ…ط­ظ„ظٹط© ظ„ظ… طھظڈط²ط§ظ…ظژظ† ط¨ط¹ط¯. ظ„ط§ ظٹظ…ظƒظ† ط§ط³طھط¨ط¯ط§ظ„ ط§ظ„ط¨ظٹط§ظ†ط§طھ ط§ظ„ط¢ظ†. طµط¯ظ‘ط± ظ†ط³ط®ط© ط§ط­طھظٹط§ط·ظٹط© JSON ط£ظˆظ„ط§ظ‹ ط«ظ… ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط©.');
          setNoticeIsError(true);
          return;
        }
        const cloudData = await readCloudFleetDataStrict<FleetData>();
        if (!cloudData) throw new Error('ظ„ظ… ظٹطھظ… ط§ظ„ط¹ط«ظˆط± ط¹ظ„ظ‰ ظ†ط³ط®ط© ط­ط¯ظٹط«ط© ظ…ظ† ط§ظ„ط¨ظٹط§ظ†ط§طھ ظپظٹ ط§ظ„ط³ط­ط§ط¨ط©.');
        const refreshedData = normalizeFleetData(cloudData);
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(cloudData);
        cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData);
        setCloudSyncState('ready');
        setData(refreshedData);
      }

      const dismissedIds = new Set(dismissedDeviationNotificationsRef.current);
      unreadNotifications.forEach(({ id }) => dismissedIds.add(id));
      localStorage.setItem(dismissedDeviationNotificationsKey, JSON.stringify([...dismissedIds]));
      dismissedDeviationNotificationsRef.current = dismissedIds;
      setNotice(dataUpdate ? 'طھظ… طھط­ط¯ظٹط« ط§ظ„ط¨ظٹط§ظ†ط§طھ ظˆظ‚ط±ط§ط،ط© ظƒظ„ ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ.' : 'طھظ…طھ ظ‚ط±ط§ط،ط© ظƒظ„ ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ.');
      setNoticeIsError(false);
    } catch (error) {
      console.error('Failed to mark all notifications as read', error);
      setNotice(error instanceof Error ? `طھط¹ط°ط± ظ‚ط±ط§ط،ط© ظƒظ„ ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ: ${error.message}` : 'طھط¹ط°ط± ظ‚ط±ط§ط،ط© ظƒظ„ ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ. ط£ط¹ط¯ ط§ظ„ظ…ط­ط§ظˆظ„ط©.');
      setNoticeIsError(true);
    } finally {
      setIsMarkingAllNotificationsRead(false);
    }
  };

  const refreshFleetFromNotification = async (notification: FleetUpdateNotification) => {
    setRefreshingNotificationId(notification.id);
    try {
      // ظ„ظˆ ط§ظ„ط­ط§ظ„ط© conflict ط£ظˆ load-failedطŒ ط£ظˆ ظپظٹظ‡ طھط¹ط¯ظٹظ„ط§طھ ظ…ط­ظ„ظٹط© ظ„ظ… طھظڈط²ط§ظ…ظژظ† â†’ ط±ظپط¶ ط§ظ„ط§ط³طھط¨ط¯ط§ظ„
      const hasPendingLocalChanges = lastSyncedFleetFingerprintRef.current !== null
        && fleetDataFingerprint(latestFleetDataRef.current) !== lastSyncedFleetFingerprintRef.current;
      if (cloudSyncState === 'conflict' || cloudSyncState === 'load-failed' || hasPendingLocalChanges) {
        setNotice('âڑ ï¸ڈ ظ„ط¯ظٹظƒ طھط¹ط¯ظٹظ„ط§طھ ظ…ط­ظ„ظٹط© ظ„ظ… طھظڈط²ط§ظ…ظژظ† ط¨ط¹ط¯. ظ„ط§ ظٹظ…ظƒظ† ط§ط³طھط¨ط¯ط§ظ„ ط§ظ„ط¨ظٹط§ظ†ط§طھ ط§ظ„ط¢ظ†. طµط¯ظ‘ط± ظ†ط³ط®ط© ط§ط­طھظٹط§ط·ظٹط© JSON ط£ظˆظ„ط§ظ‹ ط«ظ… ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط©.');
        setNoticeIsError(true);
        return;
      }
      const cloudData = await readCloudFleetDataStrict<FleetData>();
      if (!cloudData) throw new Error('ظ„ظ… ظٹطھظ… ط§ظ„ط¹ط«ظˆط± ط¹ظ„ظ‰ ظ†ط³ط®ط© ط­ط¯ظٹط«ط© ظ…ظ† ط§ظ„ط¨ظٹط§ظ†ط§طھ ظپظٹ ط§ظ„ط³ط­ط§ط¨ط©.');
      const refreshedData = normalizeFleetData(cloudData);
      lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(cloudData);
      cloudFleetFingerprintRef.current = cloudDocFingerprint(cloudData);
      setCloudSyncState('ready');
      setData(refreshedData);
      dismissFleetNotification(notification);
      setNotice('طھظ… طھط­ط¯ظٹط« ط§ظ„ط¨ظٹط§ظ†ط§طھ ط¨ظ†ط¬ط§ط­.');
      setNoticeIsError(false);
    } catch (error) {
      console.error('Failed to refresh fleet data from notification', error);
      setNotice(error instanceof Error ? `طھط¹ط°ط± طھط­ط¯ظٹط« ط§ظ„ط¨ظٹط§ظ†ط§طھ: ${error.message}` : 'طھط¹ط°ط± طھط­ط¯ظٹط« ط§ظ„ط¨ظٹط§ظ†ط§طھ. ط£ط¹ط¯ ط§ظ„ظ…ط­ط§ظˆظ„ط©.');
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
      setNotice('طھظ… ط§ط³طھط¹ط§ط¯ط© ظ…ط³ظˆط¯ط© ط§ظ„ط­ط±ظƒط© ط§ظ„ط³ط§ط¨ظ‚ط©');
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
    setEntryForm({ ...createEmptyEntryForm(), vehicleId: '', driver: '', startOdometer: '', liters: '0.0', pricePerLiter: '0' });
    // ط¥ط¹ط§ط¯ط© ط¶ط¨ط· ط­ط§ظ„ط© طھط¹ط¯ظٹظ„ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط¹ظ†ط¯ ظپطھط­ ظ†ظ…ظˆط°ط¬ ط¬ط¯ظٹط¯
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    setEntryDialog(true);
  };

  const clearEntryForm = () => {
    if (editingEntryId) return;
    const vehicle = data.vehicles.find((item) => item.id === entryForm.vehicleId);
    const summary = summaries.find((item) => item.vehicle.id === entryForm.vehicleId);
    entryDraftSuppressedRef.current = false;
    setEntryForm({
      ...createEmptyEntryForm(),
      vehicleId: vehicle?.id ?? '',
      driver: vehicle?.driver ?? '',
      startOdometer: String(summary?.lastOdometer ?? vehicle?.openingOdometer ?? 0),
      liters: '0.0',
      pricePerLiter: '0',
      date: '',
    });
    setEntryPlateSearch('');
    setFuelAmountDraft('');
    setExpenseAmountDrafts(emptyExpenseInputs());
    setExpandedExpenseKey(null);
    setIsExpenseSectionExpanded(false);
    // ط¥ط¹ط§ط¯ط© ط¶ط¨ط· ط­ط§ظ„ط© طھط¹ط¯ظٹظ„ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
    setNotice('طھظ… ظ…ط³ط­ ط§ظ„ط¨ظٹط§ظ†ط§طھ ط§ظ„ظ…ط¯ط®ظ„ط©');
    setNoticeIsError(false);
  };

  const selectEntryVehicle = (vehicleId: string) => {
    const vehicleSummary = summaries.find((item) => item.vehicle.id === vehicleId);
    if (!vehicleSummary) return;
    setEntryForm((current) => current.vehicleId === vehicleId ? current : ({
      ...current,
      vehicleId,
      driver: vehicleSummary.vehicle.driver || '',
      startOdometer: String(vehicleSummary.lastOdometer ?? 0),
      currentOdometer: '',
      liters: '0.0',
    }));
    // ط¥ط¹ط§ط¯ط© ط¶ط¨ط· ط­ط§ظ„ط© طھط¹ط¯ظٹظ„ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط¹ظ†ط¯ طھط؛ظٹظٹط± ط§ظ„ط³ظٹط§ط±ط©
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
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

  const updateMaintenanceVehicleSearch = (query: string) => {
    const matches = filterVehicles(query, data.vehicles);
    const uniqueMatch = findUniqueVehicleMatch(query, data.vehicles);
    setMaintenanceVehicleSearch(query);
    setMaintenanceForm((current) => {
      if (!normalizeVehicleSearchKey(query)) {
        return current.vehicleId ? { ...current, vehicleId: '' } : current;
      }
      const vehicleId = uniqueMatch?.id
        ?? (matches.some(({ id }) => id === current.vehicleId) ? current.vehicleId : '');
      return current.vehicleId === vehicleId ? current : { ...current, vehicleId };
    });
  };

  const openMaintenanceDialog = () => {
    if (!canEditFleet) {
      notifyAccessDenied();
      return;
    }
    setMaintenanceVehicleSearch('');
    setMaintenanceForm({
      vehicleId: '',
      amount: '',
      amountDraft: '',
    });
    setMaintenanceDialog(true);
  };

  const addMaintenanceAmount = () => {
    const amount = parseSingleAmount(maintenanceForm.amountDraft.trim());
    if (amount === null || amount <= 0) {
      setNotice('ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ طµظٹط§ظ†ط© طµط­ظٹط­ظ‹ط§ ط£ظƒط¨ط± ظ…ظ† طµظپط±');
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
  };

  const removeMaintenanceAmount = (indexToRemove: number) => {
    setMaintenanceForm((current) => ({
      ...current,
      amount: splitAmountExpression(current.amount).filter((_, index) => index !== indexToRemove).join('+'),
    }));
  };

  const saveMaintenance = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canEditFleet) return;
    const vehicle = data.vehicles.find((item) => item.id === maintenanceForm.vehicleId);
    const amount = parseAmountExpression(maintenanceForm.amount);
    if (!vehicle) {
      setNotice('ط§ط®طھط± ط³ظٹط§ط±ط© ظ…ظˆط¬ظˆط¯ط© ظپظٹ ظ‚ط§ط¦ظ…ط© ط§ظ„ط³ظٹط§ط±ط§طھ');
      setNoticeIsError(true);
      return;
    }
    if (maintenanceForm.amountDraft.trim()) {
      setNotice('ط§ط¶ط؛ط· آ«ط¥ط¶ط§ظپط©آ» ظ„ط¥ط¯ط®ط§ظ„ ظ…ط¨ظ„ط؛ ط§ظ„طµظٹط§ظ†ط© ظ‚ط¨ظ„ ط§ظ„ط­ظپط¸');
      setNoticeIsError(true);
      return;
    }
    if (amount === null || amount <= 0) {
      setNotice('ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ طµظٹط§ظ†ط© طµط­ظٹط­ظ‹ط§ ط£ظƒط¨ط± ظ…ظ† طµظپط±');
      setNoticeIsError(true);
      return;
    }
    const latestEntry = data.entries
      .filter((entry) => entry.vehicleId === vehicle.id)
      .reduce<FuelEntry | null>((latest, entry) => !latest || entry.date > latest.date ? entry : latest, null);
    if (!latestEntry) {
      setNotice(`ظ„ط§ ظٹظˆط¬ط¯ ط³ط¬ظ„ ط³ط§ط¨ظ‚ ظ„ط³ظٹط§ط±ط© ${vehicle.name}ط› ظ„ظ… ظٹطھظ… ط­ظپط¸ ط§ظ„طµظٹط§ظ†ط©`);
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
    recordAudit('edit', `طµظٹط§ظ†ط© ط³ظٹط§ط±ط© ${vehicle.plate} - طھط¹ط¨ط¦ط© ${formatDateArabic(latestEntry.date)}`);
    setMaintenanceDialog(false);
    setNotice(`طھظ…طھ ط¥ط¶ط§ظپط© ط§ظ„طµظٹط§ظ†ط© ط¥ظ„ظ‰ ط¢ط®ط± ط³ط¬ظ„ ظ„ط³ظٹط§ط±ط© ${vehicle.name}`);
    setNoticeIsError(false);
  };

  const closeEntryPage = () => {
    setEntryFormError('');
    setEditingEntryId(null);
    // ط¥ط¹ط§ط¯ط© ط¶ط¨ط· ط­ط§ظ„ط© طھط¹ط¯ظٹظ„ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط¹ظ†ط¯ ط§ظ„ط¥ط؛ظ„ط§ظ‚
    setStartOdometerEditMode(false);
    setStartOdometerEditDraft('');
    setStartOdometerManuallySet(false);
    setStartOdometerEditError('');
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
    // ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ظ…طھظˆظ‚ط¹ط© = ط¢ط®ط± currentOdometer ظ„ط³ط¬ظ„ ط³ط§ط¨ظ‚ ط²ظ…ظ†ظٹط§ظ‹ ظ„ظ†ظپط³ ط§ظ„ط³ظٹط§ط±ط© (ط¨ط§ط³طھط«ظ†ط§ط، ط§ظ„ط³ط¬ظ„ ط§ظ„ط­ط§ظ„ظٹ)
    const priorEntries = data.entries.filter(
      (item) => item.vehicleId === entry.vehicleId && item.id !== entry.id && item.date <= entry.date,
    );
    // ط¹ظ†ط¯ ط§ظ„طھط¹ط§ط¯ظ„ ظپظٹ ط§ظ„طھط§ط±ظٹط®: ظ†ظپط¶ظ‘ظ„ createdAt ط§ظ„ط£ط­ط¯ط« ظ„ظˆ ظ…ظˆط¬ظˆط¯طŒ ظˆط¥ظ„ط§ ط£ط¹ظ„ظ‰ currentOdometer
    const priorEntry = priorEntries.length > 0
      ? priorEntries.reduce((best, item) => {
          if (item.date !== best.date) return item.date > best.date ? item : best;
          // ظ†ظپط³ ط§ظ„طھط§ط±ظٹط® â€” ط±طھظ‘ط¨ ط¨ظ€ createdAt ظ„ظˆ ظƒظ„ط§ظ‡ظ…ط§ ظ…ظˆط¬ظˆط¯
          if (item.createdAt && best.createdAt) {
            return item.createdAt > best.createdAt ? item : best;
          }
          // ط£ط­ط¯ظ‡ظ…ط§ ط¨ط¯ظˆظ† createdAt â€” ظ†ظپط¶ظ‘ظ„ ط§ظ„ظ…ظˆط¬ظˆط¯ createdAt ظ„ط£ظ†ظ‡ ظ…ط­ظپظˆط¸ ط¨ظˆط¶ظˆط­
          if (item.createdAt && !best.createdAt) return item;
          if (!item.createdAt && best.createdAt) return best;
          // ظƒظ„ط§ظ‡ظ…ط§ ط¨ط¯ظˆظ† createdAt â€” ط£ط¹ظ„ظ‰ ط¹ط¯ط§ط¯ ظƒط­ط¯ ط£ط¯ظ†ظ‰
          return item.currentOdometer > best.currentOdometer ? item : best;
        }, priorEntries[0])
      : null;
    // ظٹط¸ظ‡ط± ط§ظ„ظ…ط¤ط´ط± ظپظ‚ط· ظ„ظˆ ظپظٹ ط³ط¬ظ„ ط³ط§ط¨ظ‚ ظˆط§ط¶ط­طŒ ظˆط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ظ…ط­ظپظˆط¸ط© ظ…ط®طھظ„ظپط© ط¹ظ† currentOdometer ط°ظ„ظƒ ط§ظ„ط³ط¬ظ„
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
    // ط¥ط¹ط§ط¯ط© ط¶ط¨ط· ط­ط§ظ„ط© طھط¹ط¯ظٹظ„ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©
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
    setEntryDialog(true);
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
      setNotice('ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ظ‹ط§ ظˆط§ط­ط¯ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط«ظ… ط§ط¶ط؛ط· ط¥ط¶ط§ظپط©');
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
      setNotice('ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ظ‹ط§ ظˆط§ط­ط¯ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط«ظ… ط§ط¶ط؛ط· ط¥ط¶ط§ظپط©');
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
    setEntryForm((current) => ({
      ...current,
      expenses: { ...current.expenses, [key]: splitAmountExpression(current.expenses[key]).filter((_, index) => index !== indexToRemove).join('+') },
    }));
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
    if (editingVehicleId) recordAudit('edit', `ط§ظ„ط³ظٹط§ط±ط© ${vehicle.plate} (${vehicle.name})`);
    setVehicleDialog(false);
    setEditingVehicleId(null);
    setVehicleForm({ name: '', vehicleType: 'dmax', plate: '', driver: '', openingOdometer: '', kmPerLiter: '20', distanceBaseKm: '105' });
    setNotice(editingVehicleId ? 'طھظ… طھط­ط¯ظٹط« ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©' : 'طھظ…طھ ط¥ط¶ط§ظپط© ط§ظ„ط³ظٹط§ط±ط©');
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
      ['ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯', 'ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)'],
      ...data.vehicles.map((vehicle) => [vehicle.plate, vehicle.name, vehicle.driver, vehicle.openingOdometer, vehicle.kmPerLiter]),
    ];
    const csv = `\uFEFF${rows.map((row) => row.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ظ‚ط§ظ„ط¨-ط³ظٹط§ط±ط§طھ-ط§ظ„ط´ط±ظƒط©.csv';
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
      if (rows.length < 2) throw new Error('ط§ظ„ظ‚ط§ظ„ط¨ ظ„ط§ ظٹط­طھظˆظٹ ط¹ظ„ظ‰ طµظپظˆظپ ط³ظٹط§ط±ط§طھ.');

      const headers = rows[0].map((value) => value.trim());
      const requiredHeaders = ['ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯', 'ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)'];
      const missingHeaders = requiredHeaders.filter((header) => !headers.includes(header));
      if (missingHeaders.length) throw new Error(`ط§ظ„ظ‚ط§ظ„ط¨ ط؛ظٹط± ظ…ط·ط§ط¨ظ‚. ط§ظ„ط£ط¹ظ…ط¯ط© ط§ظ„ظ†ط§ظ‚طµط©: ${missingHeaders.join('طŒ ')}`);

      const column = (header: string) => headers.indexOf(header);
      const imported: Array<Omit<Vehicle, 'id'>> = [];
      const seenPlates = new Set<string>();
      const rowErrors: string[] = [];
      rows.slice(1).forEach((row, index) => {
        const plate = (row[column('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©')] || '').trim();
        const name = (row[column('ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©')] || '').trim();
        const driver = (row[column('ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚')] || '').trim();
        const openingOdometerText = (row[column('ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯')] || '').trim();
        const kmPerLiterText = (row[column('ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)')] || '').trim();
        const openingOdometer = parseTemplateNumber(openingOdometerText);
        const kmPerLiter = parseTemplateNumber(kmPerLiterText);
        if (!plate && !name && !row.some((value) => value.trim())) return;

        const errors: string[] = [];
        if (!plate) errors.push('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظ…ط·ظ„ظˆط¨');
        if (!name) errors.push('ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط© ظ…ط·ظ„ظˆط¨');
        if (!openingOdometerText || !Number.isFinite(openingOdometer) || openingOdometer < 0) errors.push('ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯ ظٹط¬ط¨ ط£ظ† طھظƒظˆظ† ط±ظ‚ظ…ظ‹ط§ ط؛ظٹط± ط³ط§ظ„ط¨');
        if (!kmPerLiterText || !Number.isFinite(kmPerLiter) || kmPerLiter <= 0) errors.push('ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ظٹط¬ط¨ ط£ظ† ظٹظƒظˆظ† ط£ظƒط¨ط± ظ…ظ† طµظپط±');
        if (errors.length) {
          rowErrors.push(`طµظپ ${index + 2}: ${errors.join('طŒ ')}`);
          return;
        }
        const normalizedPlate = plate.toLocaleLowerCase('ar-EG');
        if (seenPlates.has(normalizedPlate)) {
          rowErrors.push(`طµظپ ${index + 2}: ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظ…ظƒط±ط± ط¯ط§ط®ظ„ ط§ظ„ظ…ظ„ظپ`);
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

      if (rowErrors.length) throw new Error(`طھط¹ط°ط± ط§ط³طھظٹط±ط§ط¯ ط§ظ„ط³ظٹط§ط±ط§طھ ط¨ط³ط¨ط¨ ط§ظ„ط£ط®ط·ط§ط، ط§ظ„طھط§ظ„ظٹط©:\n${rowErrors.join('\n')}`);
      if (!imported.length) throw new Error('ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ طµط§ظ„ط­ط© ظ„ظ„ط§ط³طھظٹط±ط§ط¯.');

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
      setNotice(`طھظ… ط§ط³طھظٹط±ط§ط¯ ${imported.length} ط³ظٹط§ط±ط©: ط¥ط¶ط§ظپط© ${addedCount} ظˆطھط­ط¯ظٹط« ${updatedCount}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'طھط¹ط°ط± ط§ط³طھظٹط±ط§ط¯ ط§ظ„ظ…ظ„ظپ.');
    } finally {
      setIsImportingVehicles(false);
      input.value = '';
    }
  };

  const downloadAllVehicleTemplate = async () => {
    if (data.vehicles.length === 0) {
      setNotice('ط£ط¶ظپ ط³ظٹط§ط±ط© ظˆط§ط­ط¯ط© ط¹ظ„ظ‰ ط§ظ„ط£ظ‚ظ„ ظ‚ط¨ظ„ طھظ†ط²ظٹظ„ ط§ظ„ظ‚ط§ظ„ط¨.');
      setNoticeIsError(true);
      return;
    }
    const ExcelJS = (await import('exceljs')).default;
    const normalizedPlates = data.vehicles.map((vehicle) => vehicle.plate.trim().toLocaleLowerCase('ar-EG'));
    if (new Set(normalizedPlates).size !== normalizedPlates.length) {
      throw new Error('ظ„ط§ ظٹظ…ظƒظ† ط¥ظ†ط´ط§ط، ط§ظ„ظ‚ط§ط¦ظ…ط© ط§ظ„ظ…ظ†ط³ط¯ظ„ط© ظ„ظˆط¬ظˆط¯ ط£ط±ظ‚ط§ظ… ظ„ظˆط­ط§طھ ظ…ظƒط±ط±ط©. طµط­ط­ ط£ط±ظ‚ط§ظ… ط§ظ„ظ„ظˆط­ط§طھ ط£ظˆظ„ظ‹ط§.');
    }
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'ظ…ط±ط§ظ‚ط¨ط© ط³ظٹط§ط±ط§طھ ط´ط±ظƒط© ط£ط¨ظˆ ط؛ط§ظ„ظٹ';
    workbook.subject = 'ظ‚ط§ظ„ط¨ ط¨ظٹط§ظ†ط§طھ ظˆظ…طµط±ظˆظپط§طھ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ';
    workbook.calcProperties.fullCalcOnLoad = true;

    const vehicleSheet = workbook.addWorksheet('ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ', { views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 1 }] });
    const vehicleHeaders = ['ظ…ط¹ط±ظپ ط§ظ„ط³ظٹط§ط±ط©', 'ط§ظ„ظ„ظˆط­ط©', 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', 'ط§ظ„ط³ط§ط¦ظ‚', 'ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯', 'ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط§ظ„ط§ظپطھط±ط§ط¶ظٹط©'];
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
    workbook.definedNames.add(`'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ'!$B$2:$B$${data.vehicles.length + 1}`, 'VehiclePlates');

    const entryHeaders = [
      'ظ…ط¹ط±ظپ ط§ظ„ط³ظٹط§ط±ط©', 'ط§ظ„ظ„ظˆط­ط©', 'ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©', 'ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ظ„ط³ط§ط¦ظ‚', 'ط§ظ„ظ…ط³ط§ط±',
      'ظ‚ط±ط§ط،ط© ط³ط§ط¨ظ‚ط©', 'ظ‚ط±ط§ط،ط© ط­ط§ظ„ظٹط©', 'ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ',
      ...expenseFields.map((field) => compactExpenseHeaders[field.key]), 'ظ…ظ„ط§ط­ط¸ط§طھ',
    ];
    const entryInputColumns = new Set([4, 5, 6, 7, 9]);
    for (let columnNumber = 10; columnNumber <= entryHeaders.length; columnNumber += 1) {
      entryInputColumns.add(columnNumber);
    }
    const entryColumnWidths = [24, 20, 25, 18, 16, 22, 24, 18, 18, 24, ...expenseFields.map(() => 18), 28];
    const usedVehicleSheetNames = new Set(['ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ'.toLocaleLowerCase('ar-EG')]);
    data.vehicles.forEach((vehicle) => {
      const entrySheet = workbook.addWorksheet(createVehicleWorksheetName(vehicle.plate, usedVehicleSheetNames), {
        views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 4, xSplit: 3 }],
      });
      entrySheet.columns = entryColumnWidths.map((width) => ({ width }));
      entrySheet.mergeCells(1, 1, 1, entryHeaders.length);
      entrySheet.getCell(1, 1).value = `ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط© - ${vehicle.plate} - ${vehicle.name}`;
      entrySheet.getCell(1, 1).font = { name: 'Arial', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
      entrySheet.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B64' } };
      entrySheet.getCell(1, 1).alignment = { horizontal: 'center', vertical: 'middle' };
      entrySheet.getRow(1).height = 34;
      entrySheet.addRow(['ظ…ط¹ط±ظپ ط§ظ„ط³ظٹط§ط±ط©', vehicle.id, 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', vehicle.plate, 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', vehicle.name]);
      entrySheet.addRow(['ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)', vehicle.kmPerLiter, 'ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯', vehicle.openingOdometer, 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط§ظ„ط§ظپطھط±ط§ط¶ظٹط©', summaries.find((summary) => summary.vehicle.id === vehicle.id)?.lastOdometer ?? vehicle.openingOdometer]);
      entrySheet.mergeCells(3, 7, 3, entryHeaders.length);
      entrySheet.getCell(3, 7).value = 'ط§ظ„ظˆط±ظ‚ط© ط®ط§طµط© ط¨ظ‡ط°ظ‡ ط§ظ„ط³ظٹط§ط±ط©. ط§ط®طھط± ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظپظٹ طµظپ ط¬ط¯ظٹط¯طŒ ظˆط³ظٹط¸ظ‡ط± ظ…ط¹ط±ظ‘ظپ ط§ظ„ط³ظٹط§ط±ط© ظˆط§ظ„ط¹ط¯ط§ط¯ ط§ظ„ط³ط§ط¨ظ‚ طھظ„ظ‚ط§ط¦ظٹظ‹ط§.';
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
      const vehicleEntries = data.entries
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
          errorTitle: 'ط±ظ‚ظ… ظ„ظˆط­ط© ط؛ظٹط± ظ…ظˆط¬ظˆط¯',
          error: 'ط§ط®طھط± ط±ظ‚ظ… ظ„ظˆط­ط© ظ…ظ† ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظ…ط³ط¬ظ„ط© ظپظٹ ظˆط±ظ‚ط© ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ.',
          showInputMessage: true,
          promptTitle: 'ط§ط®طھظٹط§ط± ط§ظ„ط³ظٹط§ط±ط©',
          prompt: 'ط³ظٹط¸ظ‡ط± ظ…ط¹ط±ظ‘ظپ ط§ظ„ط³ظٹط§ط±ط© ظˆط§ظ„ط¹ط¯ط§ط¯ ط§ظ„ط³ط§ط¨ظ‚ طھظ„ظ‚ط§ط¦ظٹظ‹ط§.',
        };
        if (row.getCell(3).value === null || row.getCell(3).value === undefined) {
          row.getCell(1).value = {
            formula: `IF(B${rowNumber}="","",IFERROR(INDEX('ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ'!$A$2:$A$${data.vehicles.length + 1},MATCH(B${rowNumber},'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ'!$B$2:$B$${data.vehicles.length + 1},0)),""))`,
          };
          const previousRowsEnd = rowNumber - 1;
          const previousReadingFormula = previousRowsEnd >= 5
            ? `IFERROR(LOOKUP(2,1/(($B$5:B${previousRowsEnd}=B${rowNumber})*($I$5:I${previousRowsEnd}<>"")),$I$5:I${previousRowsEnd}),VLOOKUP(B${rowNumber},'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ'!$B$2:$G$${data.vehicles.length + 1},6,FALSE))`
            : `VLOOKUP(B${rowNumber},'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ'!$B$2:$G$${data.vehicles.length + 1},6,FALSE)`;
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
    link.download = 'ظ‚ط§ظ„ط¨-ط¬ظ…ظٹط¹-ط§ظ„ط³ظٹط§ط±ط§طھ.xlsx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importAllVehicleTemplate = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!canEditFleet) return;
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setIsImportingAllVehicleData(true);
    setNoticeIsError(false);
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error('ظ‚ط§ظ„ط¨ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ ظٹط¬ط¨ ط£ظ† ظٹظƒظˆظ† ط¨طµظٹط؛ط© Excel (.xlsx).');
      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await file.arrayBuffer());
      const vehicleSheet = workbook.getWorksheet('ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ');
      if (!vehicleSheet) throw new Error('ظ„ظ… ط£ط¬ط¯ ظˆط±ظ‚ط© آ«ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھآ» ظپظٹ ط§ظ„ظ…ظ„ظپ.');
      const vehicleRows = worksheetToRows(vehicleSheet);
      const vehicleHeaders = normalizeTemplateHeaders(vehicleRows[0] || []);
      const requiredVehicleHeaders = ['ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯', 'ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)'];
      const missingVehicleHeaders = requiredVehicleHeaders.filter((header) => !vehicleHeaders.includes(header));
      if (missingVehicleHeaders.length) throw new Error(`ط£ط¹ظ…ط¯ط© ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظ†ط§ظ‚طµط©: ${missingVehicleHeaders.join('طŒ ')}`);
      const requiredEntryHeaders = [
        'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±',
        'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©', 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)', 'ط§ظ„طھظپطµظٹظ„',
        ...expenseFields.map((field) => `${field.label} (ط¬ظ†ظٹظ‡)`),
      ];

      const normalizePlate = (plate: string) => plate.trim().toLocaleLowerCase('ar-EG');
      const vehiclesByPlate = new Map(data.vehicles.map((vehicle) => [normalizePlate(vehicle.plate), vehicle]));
      const importedVehicles = new Map<string, Vehicle>();
      const seenVehicleIds = new Set<string>();
      for (const [index, row] of vehicleRows.slice(1).entries()) {
        const value = (header: string) => (row[vehicleHeaders.indexOf(header)] || '').trim();
        const plate = value('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©');
        if (!plate && !row.some((cell) => cell.trim())) continue;
        const lineNumber = index + 2;
        const existing = vehiclesByPlate.get(normalizePlate(plate));
        if (!existing) {
          throw new Error(`ظˆط±ظ‚ط© ط§ظ„ط³ظٹط§ط±ط§طھطŒ طµظپ ${lineNumber}: ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ط؛ظٹط± ظ…ظˆط¬ظˆط¯`);
        }
        if (seenVehicleIds.has(existing.id)) {
          throw new Error(`ظˆط±ظ‚ط© ط§ظ„ط³ظٹط§ط±ط§طھطŒ طµظپ ${lineNumber}: ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظ…ظƒط±ط±`);
        }
        seenVehicleIds.add(existing.id);
        const name = value('ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©');
        const driver = value('ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚');
        const openingText = value('ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯');
        const rateText = value('ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)');
        const openingOdometer = parseTemplateNumber(openingText);
        const kmPerLiter = parseTemplateNumber(rateText);
        const errors: string[] = [];
        if (!name) errors.push('ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط© ظ…ط·ظ„ظˆط¨');
        if (!openingText || !Number.isFinite(openingOdometer) || openingOdometer < 0) errors.push('ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯ ط؛ظٹط± طµط­ظٹط­ط©');
        if (!rateText || !Number.isFinite(kmPerLiter) || kmPerLiter <= 0) errors.push('ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ظٹط¬ط¨ ط£ظ† ظٹظƒظˆظ† ط£ظƒط¨ط± ظ…ظ† طµظپط±');
        if (errors.length) {
          throw new Error(`ظˆط±ظ‚ط© ط§ظ„ط³ظٹط§ط±ط§طھطŒ طµظپ ${lineNumber}: ${errors.join('طŒ ')}`);
        }
        importedVehicles.set(existing.id, {
          ...existing, plate, name, driver, openingOdometer, kmPerLiter,
        });
      }
      const missingVehicle = data.vehicles.find((vehicle) => !importedVehicles.has(vehicle.id));
      if (missingVehicle) throw new Error(`ط§ظ„ظ‚ط§ظ„ط¨ ظ„ط§ ظٹط­طھظˆظٹ ط¹ظ„ظ‰ ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط© ط°ط§طھ ط§ظ„ظ„ظˆط­ط© ${missingVehicle.plate}`);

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
        if (normalizeTemplateHeader(metadata[2] || '') !== 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©' || !plate || !vehicle || !existingVehicle) {
          throw new Error(`ظˆط±ظ‚ط© آ«${sheet.name}آ»: ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ط؛ظٹط± طµط­ظٹط­ ط£ظˆ ظ„ط§ ظٹط·ط§ط¨ظ‚ ظˆط±ظ‚ط© ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ`);
        }
        if (seenSheetVehicleIds.has(vehicleId)) {
          throw new Error(`ظˆط±ظ‚ط© آ«${sheet.name}آ»: ظٹظˆط¬ط¯ ط£ظƒط«ط± ظ…ظ† ظˆط±ظ‚ط© ظ„ظ„ط³ظٹط§ط±ط© ظ†ظپط³ظ‡ط§`);
        }
        seenSheetVehicleIds.add(vehicleId);

        const entryHeaderIndex = rows.findIndex((row) => {
          const headers = normalizeTemplateHeaders(row);
          return headers.includes('ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©') && headers.includes('ط§ظ„طھط§ط±ظٹط®');
        });
        if (entryHeaderIndex < 0) {
          throw new Error(`ظˆط±ظ‚ط© آ«${sheet.name}آ»: ظ„ظ… ط£ط¬ط¯ ط¹ظ†ط§ظˆظٹظ† ط³ط¬ظ„ ط§ظ„ط­ط±ظƒط§طھ`);
        }
        const entryHeaders = normalizeTemplateHeaders(rows[entryHeaderIndex]);
        const missingEntryHeaders = requiredEntryHeaders.filter((header) => !entryHeaders.includes(header));
        if (missingEntryHeaders.length) {
          throw new Error(`ظˆط±ظ‚ط© آ«${sheet.name}آ»: ط§ظ„ط£ط¹ظ…ط¯ط© ط§ظ„ظ†ط§ظ‚طµط© ${missingEntryHeaders.join('طŒ ')}`);
        }
        const column = (header: string) => entryHeaders.indexOf(header);
        for (const [index, row] of rows.slice(entryHeaderIndex + 1).entries()) {
          const value = (header: string) => (row[column(header)] || '').trim();
          const dateText = value('ط§ظ„طھط§ط±ظٹط®');
          const startText = value('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©');
          const currentText = value('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©');
          const hasMovementData = [
            'ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©', 'ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©',
            'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©', 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)', 'ط§ظ„طھظپطµظٹظ„',
            ...expenseFields.map((field) => `${field.label} (ط¬ظ†ظٹظ‡)`),
          ].some((header) => value(header) !== '');
          if (!hasMovementData) continue;
          if (!dateText || !startText || !currentText) {
            skippedRows += 1;
            continue;
          }
          const lineNumber = index + entryHeaderIndex + 2;
          const rowVehicleId = vehicleId;
          const rowVehicle = vehicle;
          const rowPlate = value('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©');
          const errors: string[] = [];
          if (rowPlate && normalizePlate(rowPlate) !== normalizePlate(rowVehicle.plate)) errors.push('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظ„ط§ طھط·ط§ط¨ظ‚ ظ‡ط°ظ‡ ط§ظ„ظˆط±ظ‚ط©');
          const date = normalizeTemplateDate(dateText);
          if (!date) errors.push('ط§ظ„طھط§ط±ظٹط® ط؛ظٹط± طµط­ظٹط­');
          const start = parseTemplateNumber(startText);
          const current = parseTemplateNumber(currentText);
          if (!Number.isFinite(start) || start < 0) errors.push('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط؛ظٹط± طµط­ظٹط­ط©');
          if (!Number.isFinite(current) || current < 0 || current < start) errors.push('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© ظٹط¬ط¨ ط£ظ† طھظƒظˆظ† ط£ظƒط¨ط± ظ…ظ† ط£ظˆ طھط³ط§ظˆظٹ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©');
          const fuelText = value('ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)');
          const actualFuelValue = fuelText ? parseTemplateNumber(fuelText) : 0;
          if (!Number.isFinite(actualFuelValue) || actualFuelValue < 0) errors.push('ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط؛ظٹط± طµط­ظٹط­');
          const expenses = {} as ExpenseBreakdown;
          expenseFields.forEach((field) => {
            const rawAmount = value(`${field.label} (ط¬ظ†ظٹظ‡)`);
            const amount = rawAmount ? parseTemplateNumber(rawAmount) : 0;
            if (!Number.isFinite(amount) || amount < 0) errors.push(`${field.label} ط؛ظٹط± طµط­ظٹط­`);
            else expenses[field.key] = Math.round(amount);
          });
          const suppliedId = value('ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©');
          const oldEntry = suppliedId ? existingEntriesById.get(suppliedId) : undefined;
          if (oldEntry && oldEntry.vehicleId !== rowVehicleId) errors.push('ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط© طھط§ط¨ط¹ ظ„ط³ظٹط§ط±ط© ط£ط®ط±ظ‰');
          if (!value('ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯') && !oldEntry?.documentNumber) errors.push('ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯ ظ…ط·ظ„ظˆط¨');
          if (suppliedId && seenEntryIds.has(suppliedId)) errors.push('ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط© ظ…ظƒط±ط± ط¯ط§ط®ظ„ ط§ظ„ظ…ظ„ظپ');
          if (errors.length) {
            throw new Error(`ظˆط±ظ‚ط© آ«${sheet.name}آ»طŒ طµظپ ${lineNumber}: ${errors.join('طŒ ')}`);
          }
          if (suppliedId) seenEntryIds.add(suppliedId);
          const id = oldEntry ? suppliedId : `e${Date.now()}-${lineNumber}-${rowVehicleId}`;
          const liters = litersForDistance(rowVehicle, current - start);
          const allowancePricePerLiter = oldEntry?.allowancePricePerLiter ?? fuelAllowanceRate(data);
          importedEntries.push({
            id, vehicleId: rowVehicleId, date: date || '', startOdometer: start, currentOdometer: current, liters,
            allowancePricePerLiter,
            pricePerLiter: liters > 0 ? actualFuelValue / liters : 0, fuelActualValue: actualFuelValue,
            driver: value('ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚'), route: value('ط®ط· ط§ظ„ط³ظٹط±'),
            allowanceValue: allowanceCost(liters, allowancePricePerLiter), expenses, note: value('ط§ظ„طھظپطµظٹظ„'),
            documentNumber: value('ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯') || oldEntry?.documentNumber || '',
          });
        }
      }
      const missingVehicleSheet = data.vehicles.find((vehicle) => !seenSheetVehicleIds.has(vehicle.id));
      if (missingVehicleSheet) throw new Error(`ط§ظ„ظ‚ط§ظ„ط¨ ظ„ط§ ظٹط­طھظˆظٹ ط¹ظ„ظ‰ ظˆط±ظ‚ط© ظ…ط³طھظ‚ظ„ط© ظ„ظ„ط³ظٹط§ط±ط© ط°ط§طھ ط§ظ„ظ„ظˆط­ط© ${missingVehicleSheet.plate}`);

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
        const result = await saveFleetDataWithConflictCheck(nextData, cloudFleetFingerprintRef.current);
        if (result.status === 'conflict') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          setCloudSyncState('conflict');
          throw new Error('ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط« ظ„ظ„ط¨ظٹط§ظ†ط§طھ ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. ظ„ظ… ظٹطھظ… ط§ظ„ط§ط³طھظٹط±ط§ط¯. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط£ط­ط¯ط« ط«ظ… ط­ط§ظˆظ„ ظ…ط¬ط¯ط¯ط§ظ‹.');
        }
        if (result.status === 'network-error') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          throw new Error(`ظپط´ظ„ ط­ظپط¸ ط§ظ„ط§ط³طھظٹط±ط§ط¯ ظپظٹ ط§ظ„ط³ط­ط§ط¨ط© ظˆظ„ظ… طھظڈط¹طھظ…ط¯ ط§ظ„طھط؛ظٹظٹط±ط§طھ: ${result.error instanceof Error ? result.error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
        }
        cloudFleetFingerprintRef.current = result.newFingerprint;
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(nextData);
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط«'))) {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
        }
        throw error;
      }
      setData(nextData);
      setNoticeIsError(false);
      setNotice(`طھظ… ط§ط³طھظٹط±ط§ط¯ ${importedVehicles.size} ط³ظٹط§ط±ط© ظˆ${importedEntries.length} ط­ط±ظƒط©. طھظ… طھط®ط·ظٹ ${skippedRows} طµظپظˆظپ ط؛ظٹط± ظ…ظƒطھظ…ظ„ط©. طھظ… ط±ط¨ط· ظƒظ„ ط­ط±ظƒط© ط¨ظ…ط¹ط±ظپ ط§ظ„ط³ظٹط§ط±ط© ظˆط±ظ‚ظ… ظ„ظˆط­طھظ‡ط§.`);
    } catch (error) {
      setNoticeIsError(true);
      setNotice(error instanceof Error ? error.message : 'طھط¹ط°ط± ط§ط³طھظٹط±ط§ط¯ ظ…ظ„ظپ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ.');
    } finally {
      setIsImportingAllVehicleData(false);
      input.value = '';
    }
  };

  const downloadSelectedVehicleTemplate = async () => {
    if (!selectedSummary) return;
    console.info('Exporting Single Vehicle Template');
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'ظ…ط±ط§ظ‚ط¨ط© ط³ظٹط§ط±ط§طھ ط´ط±ظƒط© ط£ط¨ظˆ ط؛ط§ظ„ظٹ';
    workbook.subject = `ظ‚ط§ظ„ط¨ ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط© ${selectedSummary.vehicle.plate}`;
    workbook.calcProperties.fullCalcOnLoad = true;
    const info = workbook.addWorksheet('ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©', { views: [{ rightToLeft: true, showGridLines: false }] });
    info.columns = Array.from({ length: 6 }, () => ({ width: 22 }));
    info.mergeCells('A1:F1');
    info.getCell('A1').value = `ظ‚ط§ظ„ط¨ ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط© - ${selectedSummary.vehicle.plate}`;
    info.getCell('A1').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
    info.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF176B64' } };
    info.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    info.getRow(1).height = 34;
    const infoRows: Array<[string, string | number, string, string | number, string, string | number]> = [
      ['ط§ظ„ظ„ظˆط­ط©', selectedSummary.vehicle.plate, 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', selectedSummary.vehicle.name, 'ط§ظ„ط³ط§ط¦ظ‚', selectedSummary.vehicle.driver],
      ['ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯', selectedSummary.vehicle.openingOdometer, 'ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)', selectedSummary.vehicle.kmPerLiter, 'ط³ط¹ط± ط§ظ„طھظ…ظˆظٹظ† (ط¬ظ†ظٹظ‡/ظ„طھط±)', fuelAllowanceRate(data)],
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
    info.getCell('A6').value = 'ط£ط¯ط®ظ„ ط§ظ„ط¨ظٹط§ظ†ط§طھ ظپظٹ ط§ظ„ط®ط§ظ†ط§طھ ط§ظ„ظ…ظ„ظˆظ†ط© ط¨طµظپط­ط© ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط©. ط§ظ„ط£ط¹ظ…ط¯ط© ط§ظ„ظ…ط­ط³ظˆط¨ط© طھطھط­ط¯ط« طھظ„ظ‚ط§ط¦ظٹظ‹ط§ ط¹ظ†ط¯ ظپطھط­ ط§ظ„ظ…ظ„ظپ ظپظٹ Excel.';
    info.getCell('A6').font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF64766D' } };
    info.getCell('A6').alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
    info.getRow(6).height = 30;

    const sheet = workbook.addWorksheet('ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط©', { views: [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: 4, xSplit: 3 }] });
    const headers = [
      'ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©', 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©', 'ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±',
      'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©', 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)',
      ...expenseFields.map((field) => `${field.label} (ط¬ظ†ظٹظ‡)`), 'ط§ظ„طھظپطµظٹظ„',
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
      const values: ExcelJS.CellValue[] = [
        entry?.id || '', selectedSummary.vehicle.plate, selectedSummary.vehicle.name,
        entry?.documentNumber || '', entry ? new Date(`${entry.date}T00:00:00`) : null,
        entry?.driver || selectedSummary.vehicle.driver, entry?.route || '',
        entry?.startOdometer ?? (index === 0 ? selectedSummary.lastOdometer : null), entry?.currentOdometer ?? null,
        { formula: `IF(OR(H${rowNumber}="",I${rowNumber}=""),"",MAX(0,I${rowNumber}-H${rowNumber}))` },
        { formula: `IF(OR(J${rowNumber}="",'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©'!$D$4<=0),"",J${rowNumber}/'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©'!$D$4)` },
        { formula: `IF(K${rowNumber}="","",ROUND(K${rowNumber}*'ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©'!$F$4,0))` },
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
        if ([12, 13, 14, 15, headers.length].includes(columnNumber)) cell.numFmt = '#,##0 "ط¬ظ†ظٹظ‡"';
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
    link.download = `ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط© ${selectedSummary.vehicle.plate.replace(/[\\/:*?"<>|\s]+/g, '-')}.xlsx`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await file.arrayBuffer());
        const infoSheet = workbook.getWorksheet('ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©');
        const worksheet = workbook.getWorksheet('ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط©');
        if (!worksheet) throw new Error('ظ„ظ… ط£ط¬ط¯ ظˆط±ظ‚ط© ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط© ط¯ط§ط®ظ„ ظ…ظ„ظپ Excel.');
        rows = worksheetToRows(worksheet);
        if (infoSheet) vehicleInfoRows = worksheetToRows(infoSheet);
      } else {
        rows = parseCsvRows(await file.text());
      }
      const headerRowIndex = rows.findIndex((row) => {
        const normalized = normalizeTemplateHeaders(row);
        return normalized.includes('ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©')
          && normalized.includes('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©')
          && normalized.includes('ط§ظ„طھط§ط±ظٹط®');
      });
      if (headerRowIndex < 0) throw new Error('ظ„ظ… ط£ط¬ط¯ طµظپ ط¹ظ†ط§ظˆظٹظ† ظ‚ط§ظ„ط¨ ط§ظ„ط­ط±ظƒط§طھ.');
      const headers = normalizeTemplateHeaders(rows[headerRowIndex]);
      const required = [
        'ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©', 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±',
        'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©', 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)', 'ط§ظ„طھظپطµظٹظ„',
        ...expenseFields.map((field) => `${field.label} (ط¬ظ†ظٹظ‡)`),
      ];
      const missing = required.filter((header) => !headers.includes(header));
      if (missing.length) throw new Error(`ط§ظ„ظ‚ط§ظ„ط¨ ط؛ظٹط± ظ…ط·ط§ط¨ظ‚. ط§ظ„ط£ط¹ظ…ط¯ط© ط§ظ„ظ†ط§ظ‚طµط©: ${missing.join('طŒ ')}`);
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
        if (normalizeTemplateHeader(info[0] || '') !== 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©' || info[2]?.trim() !== 'ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©' || normalizeTemplateHeader(info[4] || '') !== 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚'
          || settings[0]?.trim() !== 'ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯' || settings[2]?.trim() !== 'ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ (ظƒظ…/ظ„طھط±)') {
          rowErrors.push('ظˆط±ظ‚ط© ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط© ظ„ط§ طھط·ط§ط¨ظ‚ ط§ظ„ظ‚ط§ظ„ط¨ ط§ظ„ظ…ط¹طھظ…ط¯');
        }
        const importedPlate = (info[1] || '').trim();
        const importedName = (info[3] || '').trim();
        const openingOdometerText = (settings[1] || '').trim();
        const kmPerLiterText = (settings[3] || '').trim();
        const openingOdometer = parseTemplateNumber(openingOdometerText);
        const kmPerLiter = parseTemplateNumber(kmPerLiterText);
        if (importedPlate.toLocaleLowerCase('ar-EG') !== vehicle.plate.trim().toLocaleLowerCase('ar-EG')) {
          rowErrors.push(`ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظٹط¬ط¨ ط£ظ† ظٹط·ط§ط¨ظ‚ ط§ظ„ط³ظٹط§ط±ط© ط§ظ„ظ…ط­ط¯ط¯ط© (${vehicle.plate})`);
        }
        if (!importedName) rowErrors.push('ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط© ظ…ط·ظ„ظˆط¨ ظپظٹ ظˆط±ظ‚ط© ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©');
        if (!openingOdometerText || !Number.isFinite(openingOdometer) || openingOdometer < 0) rowErrors.push('ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯ ظٹط¬ط¨ ط£ظ† طھظƒظˆظ† ط±ظ‚ظ…ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط؛ظٹط± ط³ط§ظ„ط¨');
        if (!kmPerLiterText || !Number.isFinite(kmPerLiter) || kmPerLiter <= 0) rowErrors.push('ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ظٹط¬ط¨ ط£ظ† ظٹظƒظˆظ† ط£ظƒط¨ط± ظ…ظ† طµظپط±');
        if (rowErrors.length) throw new Error(`ط®ط·ط£ ظپظٹ ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©: ${rowErrors.join('طŒ ')}`);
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
          'ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©', 'ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±',
          'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©', 'ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)', 'ط§ظ„طھظپطµظٹظ„',
          ...expenseFields.map((field) => `${field.label} (ط¬ظ†ظٹظ‡)`),
        ];
        const hasMovement = editableHeaders.some((header) => value(header) !== '');
        if (!hasMovement) return;
        const lineNumber = index + headerRowIndex + 2;
        const rawDate = value('ط§ظ„طھط§ط±ظٹط®');
        const startText = value('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©');
        const currentText = value('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©');
        if (!rawDate || !startText || !currentText) {
          skippedRows += 1;
          return;
        }
        const rowPlate = value('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©').toLocaleLowerCase('ar-EG');
        const start = parseTemplateNumber(startText);
        const current = parseTemplateNumber(currentText);
        const actualFuelText = value('ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)');
        const actualFuelValue = actualFuelText ? parseTemplateNumber(actualFuelText) : 0;
        const rowErrors: string[] = [];
        if (rowPlate !== vehicle.plate.trim().toLocaleLowerCase('ar-EG')) rowErrors.push('ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط© ظ„ط§ ظٹط·ط§ط¨ظ‚ ط§ظ„ط³ظٹط§ط±ط© ط§ظ„ظ…ط­ط¯ط¯ط©');
        const date = normalizeTemplateDate(rawDate);
        if (!date) rowErrors.push('ط§ظ„طھط§ط±ظٹط® ط؛ظٹط± طµط­ظٹط­ (ط§ط³طھط®ط¯ظ… YYYY-MM-DD ط£ظˆ DD/MM/YYYY)');
        if (!Number.isFinite(start) || start < 0) rowErrors.push('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط؛ظٹط± طµط­ظٹط­ط©');
        if (!Number.isFinite(current) || current < 0 || current < start) rowErrors.push('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© ظٹط¬ط¨ ط£ظ† طھظƒظˆظ† ط£ظƒط¨ط± ظ…ظ† ط£ظˆ طھط³ط§ظˆظٹ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©');
        if (!Number.isFinite(actualFuelValue) || actualFuelValue < 0) rowErrors.push('ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ ط؛ظٹط± طµط­ظٹط­');
        const expenses = {} as ExpenseBreakdown;
        expenseFields.forEach((field) => {
          const rawAmount = value(`${field.label} (ط¬ظ†ظٹظ‡)`);
          const amount = rawAmount ? parseTemplateNumber(rawAmount) : 0;
          if (!Number.isFinite(amount) || amount < 0) rowErrors.push(`${field.label} ط؛ظٹط± طµط­ظٹط­`);
          else expenses[field.key] = Math.round(amount);
        });
        if (rowErrors.length) {
          errors.push(`طµظپ ${lineNumber}: ${rowErrors.join('طŒ ')}`);
          return;
        }
        const suppliedId = value('ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط©');
        const previousEntry = suppliedId ? oldEntries.find((entry) => entry.id === suppliedId) : undefined;
        if (!value('ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯') && !previousEntry?.documentNumber) {
          errors.push(`طµظپ ${lineNumber}: ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯ ظ…ط·ظ„ظˆط¨`);
          return;
        }
        if (suppliedId && seenIds.has(suppliedId)) {
          errors.push(`طµظپ ${lineNumber}: ظ…ط¹ط±ظپ ط§ظ„ط­ط±ظƒط© ظ…ظƒط±ط±`);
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
          driver: value('ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚'), route: value('ط®ط· ط§ظ„ط³ظٹط±'), allowanceValue: allowanceCost(liters, allowancePricePerLiter),
          expenses, note: value('ط§ظ„طھظپطµظٹظ„'), documentNumber: value('ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯') || previousEntry?.documentNumber || '',
        });
      });

      if (errors.length) throw new Error(`طھط¹ط°ط± ط§ظ„ط§ط³طھظٹط±ط§ط¯ ط¨ط³ط¨ط¨ ط£ط®ط·ط§ط، ظپظٹ ط§ظ„ط¨ظٹط§ظ†ط§طھ:\n${errors.join('\n')}`);
      if (!imported.length && !vehicleInfoRows) throw new Error(`ظ„ظ… ظٹطھظ… ط§ظ„ط¹ط«ظˆط± ط¹ظ„ظ‰ ط­ط±ظƒط§طھ ظ…ظƒطھظ…ظ„ط© ظ„ظ„ط§ط³طھظٹط±ط§ط¯.${skippedRows ? ` طھظ… طھط®ط·ظٹ ${skippedRows} طµظپظˆظپ ط؛ظٹط± ظ…ظƒطھظ…ظ„ط©.` : ''}`);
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
        const result = await saveFleetDataWithConflictCheck(nextData, cloudFleetFingerprintRef.current);
        if (result.status === 'conflict') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          setCloudSyncState('conflict');
          throw new Error('ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط« ظ„ظ„ط¨ظٹط§ظ†ط§طھ ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. ظ„ظ… ظٹطھظ… ط§ظ„ط§ط³طھظٹط±ط§ط¯. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط£ط­ط¯ط« ط«ظ… ط­ط§ظˆظ„ ظ…ط¬ط¯ط¯ط§ظ‹.');
        }
        if (result.status === 'network-error') {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
          throw new Error(`ظپط´ظ„ ط­ظپط¸ ط§ظ„ط§ط³طھظٹط±ط§ط¯ ظپظٹ ط§ظ„ط³ط­ط§ط¨ط© ظˆظ„ظ… طھظڈط¹طھظ…ط¯ ط§ظ„طھط؛ظٹظٹط±ط§طھ: ${result.error instanceof Error ? result.error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
        }
        cloudFleetFingerprintRef.current = result.newFingerprint;
        lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(nextData);
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط«'))) {
          if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, previousLocalData);
        }
        throw error;
      }
      setData(nextData);
      const movementNotice = imported.length
        ? `طھط­ط¯ظٹط« ${updatedCount} ط­ط±ظƒط© ظˆط¥ط¶ط§ظپط© ${addedCount}`
        : 'ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ط¬ط¯ظٹط¯ط© ظ„ظ„ط§ط³طھظٹط±ط§ط¯';
      const skippedNotice = skippedRows ? ` طھظ… طھط®ط·ظٹ ${skippedRows} طµظپظˆظپ ط؛ظٹط± ظ…ظƒطھظ…ظ„ط©.` : '';
      setNotice(`طھظ… ط§ط³طھظٹط±ط§ط¯ ط¨ظٹط§ظ†ط§طھ ${vehicle.plate}: ${movementNotice}.${skippedNotice} ط¸ظ‡ط±طھ ط§ظ„ط¨ظٹط§ظ†ط§طھ ط§ظ„ظ…ظƒطھظ…ظ„ط© ظپظٹ ط§ظ„ظ…ظ„ط®طµط§طھ ظˆط§ظ„طھظ‚ط§ط±ظٹط± ظˆط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط©.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'طھط¹ط°ط± ط§ط³طھظٹط±ط§ط¯ ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط©.');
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
    setNotice(isHidden ? 'طھظ… ط¥ط¸ظ‡ط§ط± ط§ظ†ط­ط±ط§ظپ ط§ظ„ط³ظٹط§ط±ط© ظ„ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†' : 'طھظ… ط¥ط®ظپط§ط، ط§ظ†ط­ط±ط§ظپ ط§ظ„ط³ظٹط§ط±ط© ط¹ظ† ط§ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†');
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
      setNotice('طھظ… ط­ظپط¸ ظ…ظ„ط§ط­ط¸ط© ط§ظ„ط§ظ†ط­ط±ط§ظپ');
      setNoticeIsError(false);
    } catch (error) {
      console.error('Failed to save monthly deviation note', error);
      setNotice('طھط¹ط°ط± ط­ظپط¸ ظ…ظ„ط§ط­ط¸ط© ط§ظ„ط§ظ†ط­ط±ط§ظپ ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط².');
      setNoticeIsError(true);
    }
  };

  const saveEntry = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canEditFleet) return;
    setEntryFormError('');
    if (!entryForm.vehicleId || !data.vehicles.some((vehicle) => vehicle.id === entryForm.vehicleId)) {
      setEntryFormError('ط§ط®طھط± ط³ظٹط§ط±ط© ظ…ظ† ط§ظ„ظ‚ط§ط¦ظ…ط© ظ‚ط¨ظ„ ط­ظپط¸ ط§ظ„ط­ط±ظƒط©');
      return;
    }
    const documentNumber = entryForm.documentNumber.trim();
    if (!documentNumber) {
      setEntryFormError('ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯ ظ…ط·ظ„ظˆط¨ ظ‚ط¨ظ„ ط­ظپط¸ ط­ط±ظƒط© ط§ظ„طھط¹ط¨ط¦ط©');
      return;
    }
    if (!entryForm.date.trim()) {
      setEntryFormError('ط§ظ„طھط§ط±ظٹط® ظ…ط·ظ„ظˆط¨ ظ‚ط¨ظ„ ط­ظپط¸ ط§ظ„ط­ط±ظƒط©');
      return;
    }
    const entryDate = parseEntryDateInput(entryForm.date);
    if (!entryDate) {
      setEntryFormError('ط£ط¯ط®ظ„ طھط§ط±ظٹط®ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط¨طµظٹط؛ط© ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©طŒ ظ…ط«ظ„ 18/11/2026');
      return;
    }
    if (fuelAmountDraft.trim() || (Object.values(expenseAmountDrafts) as string[]).some((amount) => amount.trim())) {
      setEntryFormError('ط§ط¶ط؛ط· آ«ط¥ط¶ط§ظپط©آ» ط¨ط¬ظˆط§ط± ظƒظ„ ظ…ط¨ظ„ط؛ ظ„ط¥ط¯ط®ط§ظ„ظ‡ ظپظٹ ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ ظ‚ط¨ظ„ ط§ظ„ط­ظپط¸');
      return;
    }
    if (!entryForm.fuelActualValue.trim()) {
      setEntryFormError('ط£ط¶ظپ ظ…ط¨ظ„ط؛ ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ظ‚ط¨ظ„ ط§ظ„ط­ظپط¸');
      return;
    }
    const start = Number(entryForm.startOdometer);
    const current = Number(entryForm.currentOdometer);
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(current) || current < 0) {
      setEntryFormError(startOdometerManuallySet
        ? 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط§ظ„ظ…ط¹ط¯ظ‘ظ„ط© ظٹط¯ظˆظٹظ‹ط§ ظ„ط§ ظٹط¬ظˆط² ط£ظ† طھظƒظˆظ† ط³ط§ظ„ط¨ط©'
        : 'ط£ط¯ط®ظ„ ظ‚ط±ط§ط،طھظٹ ط¹ط¯ط§ط¯ طµط­ظٹط­طھظٹظ† ط؛ظٹط± ط³ط§ظ„ط¨طھظٹظ†');
      return;
    }
    if (current < start) {
      setEntryFormError(startOdometerManuallySet
        ? 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط§ظ„ظ…ط¹ط¯ظ‘ظ„ط© ظٹط¯ظˆظٹظ‹ط§ ط£ظƒط¨ط± ظ…ظ† ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© â€” ط±ط§ط¬ط¹ ط§ظ„ظ‚ظٹظ…ط© ظ‚ط¨ظ„ ط§ظ„ط­ظپط¸'
        : 'ط§ظ„ط¹ط¯ط§ط¯ ط§ظ„ط­ط§ظ„ظٹ ظٹط¬ط¨ ط£ظ† ظٹظƒظˆظ† ط£ظƒط¨ط± ظ…ظ† ط£ظˆ ظٹط³ط§ظˆظٹ ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯');
      return;
    }
    const fuelActualValue = parseAmountExpression(entryForm.fuelActualValue);
    const parsedExpenses = Object.fromEntries(expenseFields.map(({ key }) => [key, parseAmountExpression(entryForm.expenses[key])])) as Record<keyof ExpenseBreakdown, number | null>;
    if (fuelActualValue === null || Object.values(parsedExpenses).some((amount) => amount === null)) {
      setEntryFormError('ط±ط§ط¬ط¹ ط§ظ„ظ…ط¨ط§ظ„ط؛ ط§ظ„ظ…ط¶ط§ظپط© ظˆطھط£ظƒط¯ ظ…ظ† طµط­طھظ‡ط§');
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
        setEntryFormError('طھط¹ط°ط± ظ…ط³ط­ ط§ظ„ظ…ط³ظˆط¯ط© ط§ظ„ظ…ط­ظپظˆط¸ط©. ظ„ظ… ظٹطھظ… ط­ظپط¸ ط§ظ„ط­ط±ظƒط©');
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
      setEntryPlateSearch('');
      setFuelAmountDraft('');
      setExpenseAmountDrafts(emptyExpenseInputs());
      setIsFuelSectionExpanded(false);
      setIsExpenseSectionExpanded(false);
      setExpandedExpenseKey(null);
      setRecentlyAddedAmount(null);
    }
    if (editingEntryId) closeEntryPage();
    setEntryFormError('');
    setNotice(editingEntryId ? 'طھظ… طھط­ط¯ظٹط« ط§ظ„ط­ط±ظƒط©' : 'طھظ… ط­ظپط¸ ط§ظ„ط­ط±ظƒط© ط¨ظ†ط¬ط§ط­');
    setNoticeIsError(false);
    if (editingEntryId) recordAudit('edit', `طھط¹ط¨ط¦ط© ${entry.documentNumber} ظ„ظ„ط³ظٹط§ط±ط© ${vehicle?.plate ?? ''} ط¨طھط§ط±ظٹط® ${formatDateArabic(entry.date)}`);
    if (newDeviationNotification && isFirebaseConfigured) {
      // ط§ظ„ط­ظپط¸ ط§ظ„ط³ط­ط§ط¨ظٹ ظٹطھظ… ط¹ط¨ط± useEffect ط§ظ„ظ…ط­ظ…ظٹ â€” ظ†ط±ط³ظ„ ط§ظ„ط¥ط´ط¹ط§ط± ظپظ‚ط·
      void publishDeviationNotification(newDeviationNotification)
        .catch((error: unknown) => {
          console.error('Failed to publish fuel deviation notification', error);
          setNoticeIsError(true);
          setNotice(`طھظ… ط­ظپط¸ ط§ظ„طھط¹ط¨ط¦ط©طŒ ظ„ظƒظ† طھط¹ط°ط± ط¥ط±ط³ط§ظ„ ط¥ط´ط¹ط§ط± ط§ظ„ط§ظ†ط­ط±ط§ظپ: ${error instanceof Error ? error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
        });
    }
  };

  const confirmDeleteEntry = () => {
    if (!canEditFleet) return;
    if (!pendingDeleteEntry || deleteConfirmationText.trim() !== 'ظ…ظˆط§ظپظ‚') return;
    setData((current) => ({ ...current, entries: current.entries.filter((entry) => entry.id !== pendingDeleteEntry.id) }));
    const deletedVehicle = data.vehicles.find((vehicle) => vehicle.id === pendingDeleteEntry.vehicleId);
    recordAudit('delete', `طھط¹ط¨ط¦ط© ${pendingDeleteEntry.documentNumber} ظ„ظ„ط³ظٹط§ط±ط© ${deletedVehicle?.plate ?? ''} ط¨طھط§ط±ظٹط® ${formatDateArabic(pendingDeleteEntry.date)}`);
    setPendingDeleteEntry(null);
    setDeleteConfirmationText('');
    setNotice('طھظ… ط­ط°ظپ ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©');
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
    if (!canEditFleet || !isClearEntriesPasswordValid || !cloudLoaded || isClearingAllEntries) return;
    if (clearEntriesMode === 'month' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(clearEntriesMonth)) return;
    if (!isFirebaseConfigured || !firestore) {
      setNoticeIsError(true);
      setNotice('طھط¹ط°ط± ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ ظ…ظ† Firestore ظ„ط£ظ† ط§ظ„ط§طھطµط§ظ„ ط؛ظٹط± ظ…ظڈط¹ط¯.');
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
      setNotice(clearEntriesMode === 'all' ? 'ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ„ظ…ط³ط­ظ‡ط§.' : 'ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ…ط³ط¬ظ„ط© ظپظٹ ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط­ط¯ط¯.');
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
      const result = await saveFleetDataWithConflictCheck(nextData, cloudFleetFingerprintRef.current);
      if (result.status === 'conflict') {
        if (previousLocalData === null) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, previousLocalData);
        setCloudSyncState('conflict');
        setNoticeIsError(true);
        setNotice('âڑ ï¸ڈ ظٹظˆط¬ط¯ ظ†ط³ط®ط© ط£ط­ط¯ط« ظ„ظ„ط¨ظٹط§ظ†ط§طھ ط¹ظ„ظ‰ ط§ظ„ط³ط­ط§ط¨ط© ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. ظ„ظ… ظٹطھظ… ط§ظ„ظ…ط³ط­. ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط© ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط£ط­ط¯ط«.');
        return;
      }
      if (result.status === 'network-error') {
        throw result.error instanceof Error ? result.error : new Error(String(result.error));
      }
      cloudFleetFingerprintRef.current = result.newFingerprint;
      lastSyncedFleetFingerprintRef.current = fleetDataFingerprint(nextData);
      setData(nextData);
      setPendingDeleteEntry(null);
      setDeleteConfirmationText('');
      setIsClearEntriesConfirmationOpen(false);
      setClearEntriesConfirmationPassword('');
      setIsClearEntriesMonthPickerOpen(false);
      recordAudit(
        'delete',
        clearEntriesMode === 'all'
          ? `ظ…ط³ط­ ط¬ظ…ظٹط¹ ط³ط¬ظ„ط§طھ ط§ظ„طھط¹ط¨ط¦ط© (${entriesToDelete.length} ط­ط±ظƒط©)`
          : `ظ…ط³ط­ ط³ط¬ظ„ط§طھ ط§ظ„طھط¹ط¨ط¦ط© ظ„ط´ظ‡ط± ${deviationMonthDisplayName(clearEntriesMonth)} (${entriesToDelete.length} ط­ط±ظƒط©)`,
      );
      setNotice(clearEntriesMode === 'all'
        ? 'طھظ… ظ…ط³ط­ ظƒظ„ ط§ظ„ط­ط±ظƒط§طھ ظ…ط¹ ط§ظ„ط§ط­طھظپط§ط¸ ط¨ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ ظˆط¥ط¹ط¯ط§ط¯ط§طھ ط§ظ„ط³ط¹ط±'
        : `طھظ… ظ…ط³ط­ ${entriesToDelete.length} ط­ط±ظƒط© ظ„ط´ظ‡ط± ${deviationMonthDisplayName(clearEntriesMonth)} ظ…ط¹ ط§ظ„ط§ط­طھظپط§ط¸ ط¨ط¨ط§ظ‚ظٹ ط§ظ„ط­ط±ظƒط§طھ ظˆط§ظ„ط³ظٹط§ط±ط§طھ ظˆط¥ط¹ط¯ط§ط¯ط§طھ ط§ظ„ط³ط¹ط±`);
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
      setNotice(`طھط¹ط°ط± ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ ظ…ظ† ط§ظ„ط³ط­ط§ط¨ط©: ${error instanceof Error ? error.message : 'ط®ط·ط£ ط؛ظٹط± ظ…ط¹ط±ظˆظپ'}`);
    } finally {
      setIsClearingAllEntries(false);
    }
  };

  const exportExcel = async () => {
    const rows = [
      ['ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯', 'ط§ظ„طھط§ط±ظٹط®', 'ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚', 'ط®ط· ط§ظ„ط³ظٹط±', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©', 'ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©', 'ط§ظ„ظپط¬ظˆط© ظƒظ…', 'ط¹ط¯ط¯ ط§ظ„ظ„طھط±ط§طھ', 'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ظˆظپظ‚ظ‹ط§ ظ„ظ„طھط± (ط¬ظ†ظٹظ‡)', 'ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹط© (ط¬ظ†ظٹظ‡)', 'ط§ظ„ط§ظ†ط­ط±ط§ظپ (ط¬ظ†ظٹظ‡)', 'ظƒظ…/ظ„طھط±', ...expenseFields.map((field) => `${field.label} (ط¬ظ†ظٹظ‡)`), 'ط¥ط¬ظ…ط§ظ„ظٹ ظ…طµط§ط±ظٹظپ ط§ظ„ط³ظٹط§ط±ط© (ط¬ظ†ظٹظ‡)', 'ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©', 'ظ…ظ„ط§ط­ط¸ط§طھ'],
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
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©', { views: [{ rightToLeft: true }] });
    const lastColumn = String.fromCharCode(64 + rows[0].length);
    worksheet.mergeCells(`A1:${lastColumn}1`);
    worksheet.getCell('A1').value = 'ظ…ظ„ط®طµ ط³ط¬ظ„ ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ';
    worksheet.getCell('A1').font = { name: 'Arial', size: 18, bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7E2033' } };
    worksheet.getRow(1).height = 32;

    worksheet.mergeCells(`A2:${lastColumn}2`);
    worksheet.getCell('A2').value = `طھط§ط±ظٹط® ط§ظ„طھطµط¯ظٹط±: ${new Date().toLocaleDateString('ar-EG')} | ط¹ط¯ط¯ ط§ظ„ط­ط±ظƒط§طھ: ${filteredEntries.length}`;
    worksheet.getCell('A2').font = { name: 'Arial', size: 11, italic: true, color: { argb: 'FF5D4A4D' } };
    worksheet.getCell('A2').alignment = { horizontal: 'center' };

    const summaryLabels = worksheet.addRow(['ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„طھظ…ظˆظٹظ†', 'ط¥ط¬ظ…ط§ظ„ظٹ ط¨ط§ظ‚ظٹ ط§ظ„ظ…طµط§ط±ظٹظپ', 'ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط§ط±ظٹظپ', 'ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط§ظ†ط­ط±ط§ظپ']);
    const summaryValues = worksheet.addRow([financialSummary.fuel, financialSummary.other, financialSummary.total, financialSummary.deviation]);
    [summaryLabels, summaryValues].forEach((row) => {
      row.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF263744' } };
      row.alignment = { horizontal: 'center', vertical: 'middle' };
    });
    summaryLabels.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9D7A5' } };
    summaryValues.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E5' } };
    summaryValues.eachCell((cell) => { cell.numFmt = '#,##0.00 "ط¬ظ†ظٹظ‡"'; });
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
    link.download = 'ط³ط¬ظ„-ظ…طµط±ظˆظپط§طھ-ط§ظ„ط³ظٹط§ط±ط§طھ.xlsx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const installApp = async () => {
    if (window.matchMedia('(display-mode: standalone)').matches) {
      setIsAppInstalled(true);
      setNotice('ط§ظ„طھط·ط¨ظٹظ‚ ظ…ط«ط¨طھ ط¨ط§ظ„ظپط¹ظ„ ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط²');
      return;
    }
    const availablePrompt = getDeferredPrompt();
    if (!availablePrompt) {
      setNotice('ط§ظپطھط­ ظ‚ط§ط¦ظ…ط© Chrome ط«ظ… ط§ط®طھط± آ«طھط«ط¨ظٹطھ ط§ظ„طھط·ط¨ظٹظ‚آ» ط£ظˆ آ«ط¥ط¶ط§ظپط© ط¥ظ„ظ‰ ط§ظ„ط´ط§ط´ط© ط§ظ„ط±ط¦ظٹط³ظٹط©آ»');
      return;
    }
    try {
      await availablePrompt.prompt();
      const choice = await availablePrompt.userChoice;
      setNotice(choice.outcome === 'accepted' ? 'ط¬ط§ط±ظٹ طھط«ط¨ظٹطھ ط§ظ„طھط·ط¨ظٹظ‚...' : 'طھظ… ط¥ظ„ط؛ط§ط، ط§ظ„طھط«ط¨ظٹطھ');
    } catch (error) {
      console.error('Install prompt error', error);
      setNotice('طھط¹ط°ط± ظپطھط­ ظ†ط§ظپط°ط© ط§ظ„طھط«ط¨ظٹطھ. ط£ط¹ط¯ ط§ظ„ظ…ط­ط§ظˆظ„ط©.');
    } finally {
      clearDeferredPrompt();
      setIsInstallAvailable(false);
    }
  };

  const updateSystem = async () => {
    try {
      setNotice('ط¬ط§ط±ظٹ طھط·ط¨ظٹظ‚ ط§ظ„طھط­ط¯ظٹط«...');
      await applyUpdate();
    } catch {
      setNotice('طھط¹ط°ط± طھط·ط¨ظٹظ‚ ط§ظ„طھط­ط¯ظٹط«. ط£ط¹ط¯ ط§ظ„ظ…ط­ط§ظˆظ„ط©.');
    }
  };

  const handleUpdateNow = async () => {
    try {
      setNotice('ط¬ط§ط±ظٹ طھط·ط¨ظٹظ‚ ط§ظ„طھط­ط¯ظٹط«...');
      await applyUpdate();
    } catch {
      setNotice('طھط¹ط°ط± طھط·ط¨ظٹظ‚ ط§ظ„طھط­ط¯ظٹط«. ط£ط¹ط¯ ط§ظ„ظ…ط­ط§ظˆظ„ط©.');
    }
  };

  const handleUpdateLater = () => {
    setUpdateAvailable(false);
    setNotice('ظٹظ…ظƒظ†ظƒ ط§ظ„طھط­ط¯ظٹط« ظ„ط§ط­ظ‚ط§ظ‹ ظ…ظ† ط²ط± "طھط­ط¯ظٹط« ط§ظ„ظ†ط¸ط§ظ…"');
  };

  const saveAllowanceRate = () => {
    if (!canEditFleet) return;
    const rate = Number(allowanceRateDraft);
    if (!Number.isFinite(rate) || rate <= 0) {
      setNotice('ط£ط¯ط®ظ„ ط³ط¹ط±ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط£ظƒط¨ط± ظ…ظ† طµظپط±');
      return;
    }
    setData((current) => ({ ...current, allowancePricePerLiter: rate }));
    recordAudit('edit', 'ط³ط¹ط± ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ط¹طھظ…ط¯');
    setAllowanceRateDraft(rate.toFixed(2));
    setIsRateEditorOpen(false);
    setNotice('طھظ… طھط­ط¯ظٹط« ط³ط¹ط± ط§ظ„طھظ…ظˆظٹظ† ظ„ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ');
  };

  const entryVehicle = data.vehicles.find((vehicle) => vehicle.id === entryForm.vehicleId);
  const editingEntryAllowancePrice = editingEntryId
    ? data.entries.find((entry) => entry.id === editingEntryId)?.allowancePricePerLiter ?? fuelAllowanceRate(data)
    : fuelAllowanceRate(data);
  const entryDistance = Math.max(0, Number(entryForm.currentOdometer) - Number(entryForm.startOdometer));
  const enteredOdometer = entryForm.currentOdometer.trim() ? Number(entryForm.currentOdometer) : null;
  const entryOdometerSummary = enteredOdometer !== null && Number.isFinite(enteredOdometer)
    ? `ط§ظ„ط¹ط¯ط§ط¯: ${numberFormat.format(enteredOdometer)} ظƒظ…${entryDistance > 0 ? ` آ· ط§ظ„ظپط¬ظˆط©: ${numberFormat.format(entryDistance)} ظƒظ…` : ''}`
    : null;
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
  const navigationTiles = fleetSections.filter(({ key }) => key !== 'audit' || canManageUsers);
  const homeTileOrder = ['overview', 'vehicles', 'entries', 'audit', 'routes'];
  const homeNavigationTiles = navigationTiles
    .filter(({ key }) => currentUser.role !== 'viewer' || key !== 'entries')
    .sort((first, second) => homeTileOrder.indexOf(first.key) - homeTileOrder.indexOf(second.key));
  const openSection = navigationTiles.find((section) => section.key === tab)
    || (tab === 'users' ? fleetHomeActions[0] : undefined);
  const navigateToSection = (key: typeof fleetSections[number]['key']) => {
    if (key === 'audit' && !canManageUsers) {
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

  return (
    <main className={`fleet-app fleet-font-${fontSizeKey}${themeKey === 'dark-premium' ? ' fleet-theme-dark' : ''}${selectedSummary ? ' fleet-app-detail' : ''}${tab === 'home' ? ' fleet-app-home' : ''}`} dir="rtl" style={{ '--teal': theme.accent, '--theme-heading': theme.heading, '--ink': theme.ink, '--muted': theme.inkMuted, '--line': theme.line, '--surface': theme.surface, '--surface-soft': theme.soft, '--app-background': theme.background, '--accent-dark': theme.accentDark, '--accent-soft': theme.accentSoft, '--font-heading': theme.fontHeading } as React.CSSProperties}>
      {updateAvailable && <div className="fleet-update-banner" role="alert">
        <span className="fleet-update-icon" aria-hidden="true">ًں”„</span>
        <div className="fleet-update-text">
          <strong>ظٹظˆط¬ط¯ طھط­ط¯ظٹط« ط¬ط¯ظٹط¯</strong>
          <small>ظ†ط³ط®ط© ط£ط­ط¯ط« ظ…ظ† ط§ظ„طھط·ط¨ظٹظ‚ ط¬ط§ظ‡ط²ط© ظ„ظ„طھط«ط¨ظٹطھ</small>
        </div>
        <div className="fleet-update-actions">
          <button type="button" className="fleet-update-btn fleet-update-now" onClick={() => void handleUpdateNow()}>طھط­ط¯ظٹط« ط§ظ„ط¢ظ†</button>
          <button type="button" className="fleet-update-btn fleet-update-later" onClick={handleUpdateLater}>ظ„ط§ط­ظ‚ط§ظ‹</button>
        </div>
      </div>}
      <header className="fleet-header">
        <div className="fleet-quick-nav-anchor" ref={quickNavRef}>
          <button className="fleet-brand fleet-brand-button" type="button" aria-expanded={window.matchMedia('(min-width: 769px)').matches ? isQuickNavOpen : undefined} aria-haspopup={window.matchMedia('(min-width: 769px)').matches ? 'menu' : undefined} onClick={() => { if (window.matchMedia('(min-width: 769px)').matches) setIsQuickNavOpen((open) => !open); }} aria-label="Abou Ghaly Muraqabat">
            <span className="fleet-brand-mark"><img src="/icon-speedometer.svg" alt="" /></span>
            <span className="fleet-brand-copy"><strong>Abou Ghaly</strong><small>Muraqabat</small></span>
          </button>
          {isQuickNavOpen && <nav className="fleet-quick-nav" aria-label="ط§ط®طھظٹط§ط± ط§ظ„ظ‚ط³ظ…" role="menu">
            <button type="button" className={tab === 'home' ? 'is-active' : ''} role="menuitem" onClick={() => { setTab('home'); setSelectedVehicleId(null); setIsQuickNavOpen(false); }}><Home aria-hidden="true" /><span>ط§ظ„ط±ط¦ظٹط³ظٹط©</span></button>
            {navigationTiles.map(({ key, label, Icon }) => <button key={key} type="button" className={tab === key ? 'is-active' : ''} role="menuitem" onClick={() => navigateToSection(key)}><Icon aria-hidden="true" /><span>{label}</span></button>)}
            {canManageUsers && <button type="button" className={tab === 'users' ? 'is-active' : ''} role="menuitem" onClick={() => { setTab('users'); setSelectedVehicleId(null); setIsQuickNavOpen(false); }}><Settings aria-hidden="true" /><span>ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±</span></button>}
          </nav>}
        </div>
        <div className="fleet-header-actions">
          <div className="fleet-notification-anchor">
            <button
              className="fleet-header-icon-button fleet-notification-button"
              type="button"
              title="ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ"
              aria-label={unreadNotificationCount ? `ط§ظ„ط¥ط´ط¹ط§ط±ط§طھطŒ ${unreadNotificationCount} ط¬ط¯ظٹط¯` : 'ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ'}
              aria-expanded={isDeviationNotificationPanelOpen}
              aria-haspopup="dialog"
              onClick={() => {
                enableNotificationAlerts();
                setIsDeviationNotificationPanelOpen((open) => !open);
              }}
            >
              <Bell aria-hidden="true" />
              {unreadNotificationCount > 0 && <span className="fleet-notification-count">{unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}</span>}
            </button>
            {isDeviationNotificationPanelOpen && <section className="fleet-notification-panel" role="dialog" aria-label="ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ">
              <div className="fleet-notification-panel-heading">
                <strong>ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ</strong>
                {unreadNotificationCount > 0 && <button className="fleet-notification-read-all" type="button" disabled={isMarkingAllNotificationsRead || refreshingNotificationId !== null} onClick={() => void markAllFleetNotificationsRead()}>
                  <CheckCheck size={15} aria-hidden="true" />
                  <span>{isMarkingAllNotificationsRead ? 'ط¬ط§ط±ظچ ط§ظ„ظ‚ط±ط§ط،ط©...' : 'ظ‚ط±ط§ط،ط© ط§ظ„ظƒظ„'}</span>
                </button>}
                <span>{unreadNotificationCount ? `${unreadNotificationCount} ط¬ط¯ظٹط¯` : deviationNotifications.length ? `${deviationNotifications.length} ظپظٹ ط§ظ„ط³ط¬ظ„` : 'ظ„ط§ طھظˆط¬ط¯ ط¥ط´ط¹ط§ط±ط§طھ ط¬ط¯ظٹط¯ط©'}</span>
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
                        <strong>{item.plates.length} ط³ظٹط§ط±ط§طھ ظپظٹظ‡ط§ ط§ظ†ط­ط±ط§ظپ ظƒط¨ظٹط±</strong>
                        <ChevronDown className="fleet-notification-chevron" size={16} aria-hidden="true" />
                      </button>
                      {isExpanded && <div className="fleet-notification-item-details">
                        {item.notifications.map((notification) => (
                          <div className="fleet-notification-detail" key={notification.id}>
                            <div className="fleet-notification-detail-copy">
                              <strong>ط³ظٹط§ط±ط© <b className="fleet-notification-plate">{notification.plate}</b></strong>
                              <span>ط§ظ†ط­ط±ط§ظپ {notification.deviation.toLocaleString('ar-EG')} ط¬ظ†ظٹظ‡ آ· {notification.month}</span>
                              <small className="fleet-notification-timestamp">{formatNotificationTimestamp(notification.createdAt)}</small>
                            </div>
                            <button className="fleet-notification-item-action" type="button" onClick={() => {
                              dismissFleetNotification(notification);
                              setIsDeviationNotificationPanelOpen(false);
                              openDeviationNotification(notification);
                            }}>ط¹ط±ط¶ ط§ظ„طھظپط§طµظٹظ„</button>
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
                    ? notification.summary.match(/^(.*ط§ظ„ط³ظٹط§ط±ط©\s+)(.+?)(\s+ط¨طھط§ط±ظٹط®.*)$/)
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
                      <strong>{isFleetUpdateNotification(notification) ? notification.title : notification.deviation > 250 ? `ط§ظ†ط­ط±ط§ظپ ط®ط·ط± â€” ط§ظ„ط³ظٹط§ط±ط© ${notification.plate}` : `طھط­ط°ظٹط± ط§ظ†ط­ط±ط§ظپ â€” ط§ظ„ط³ظٹط§ط±ط© ${notification.plate}`}</strong>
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
                          <strong>ط³ظٹط§ط±ط© <b className="fleet-notification-plate">{notification.plate}</b></strong>
                          <span>ط§ظ†ط­ط±ط§ظپ {notification.deviation.toLocaleString('ar-EG')} ط¬ظ†ظٹظ‡ آ· {notification.month}</span>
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
                        {refreshingNotificationId === notification.id ? 'ط¬ط§ط±ظٹ ط§ظ„طھط­ط¯ظٹط«...' : isFleetUpdateNotification(notification) ? 'طھط­ط¯ظٹط« ط§ظ„ط¨ظٹط§ظ†ط§طھ' : 'ط¹ط±ط¶ ط§ظ„طھظپط§طµظٹظ„'}
                      </button>
                    </div>}
                  </article>;
                })}
              </div> : <p className="fleet-notification-empty">ط³طھط¸ظ‡ط± ظ‡ظ†ط§ ط¥ط´ط¹ط§ط±ط§طھ طھط­ط¯ظٹط« ط§ظ„ط¨ظٹط§ظ†ط§طھ ظˆط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ ط§ظ„ط¬ط¯ظٹط¯ط©.</p>}
            </section>}
          </div>
          {currentUser.isGuest && <span className="fleet-user-greeting">ظ…ط±ط­ط¨ط§ظ‹طŒ {currentUser.guestName}</span>}
          <span className="fleet-mobile-user" title={currentUser.employeeName || currentUser.guestName || currentUser.username}>
            {currentUser.employeeName || currentUser.guestName || currentUser.username}
          </span>
          <span className="fleet-live"><i /> ظ…طھط§ط¨ط¹ط© ظ…ط¨ط§ط´ط±ط©</span>
          <div className="fleet-header-desktop-actions">
            <div className="fleet-theme-dropdown-anchor">
              <button className="fleet-theme-button" type="button" aria-expanded={isThemePickerOpen} onClick={() => setIsThemePickerOpen((open) => !open)}>ط£ظ„ظˆط§ظ† ط§ظ„طھط·ط¨ظٹظ‚</button>
              {isThemePickerOpen && <div className="fleet-theme-picker" role="group" aria-label="ط¥ط¹ط¯ط§ط¯ط§طھ ط§ظ„ظ…ط¸ظ‡ط±">{renderThemeOptions()}{renderFontSizePicker()}</div>}
            </div>
            {canManageUsers && <button className="fleet-header-icon-button fleet-header-settings" type="button" title="ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±" aria-label="ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±" onClick={() => setTab('users')}><Settings aria-hidden="true" /><span>ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±</span></button>}
            <button className="fleet-header-icon-button fleet-header-update" type="button" title="طھط­ط¯ظٹط« ط§ظ„ظ†ط¸ط§ظ…" aria-label="طھط­ط¯ظٹط« ط§ظ„ظ†ط¸ط§ظ…" onClick={() => void updateSystem()}><RefreshCw aria-hidden="true" /><span>طھط­ط¯ظٹط« ط§ظ„ظ†ط¸ط§ظ…</span></button>
            {(isInstallAvailable || isAppInstalled) && <button className="fleet-header-icon-button fleet-header-install" type="button" title={isAppInstalled ? 'ط§ظ„طھط·ط¨ظٹظ‚ ظ…ط«ط¨طھ' : 'طھط«ط¨ظٹطھ ط§ظ„طھط·ط¨ظٹظ‚'} aria-label={isAppInstalled ? 'ط§ظ„طھط·ط¨ظٹظ‚ ظ…ط«ط¨طھ' : 'طھط«ط¨ظٹطھ ط§ظ„طھط·ط¨ظٹظ‚'} onClick={installApp} disabled={isAppInstalled}><Download aria-hidden="true" /><span>{isAppInstalled ? 'ظ…ط«ط¨طھ' : 'طھط«ط¨ظٹطھ ط§ظ„طھط·ط¨ظٹظ‚'}</span></button>}
            {onLogout && <button className="fleet-header-icon-button fleet-header-logout" type="button" title="طھط³ط¬ظٹظ„ ط§ظ„ط®ط±ظˆط¬" aria-label="طھط³ط¬ظٹظ„ ط§ظ„ط®ط±ظˆط¬" onClick={onLogout}><LogOut aria-hidden="true" /><span>طھط³ط¬ظٹظ„ ط§ظ„ط®ط±ظˆط¬</span></button>}
          </div>
          <div className="fleet-mobile-actions" ref={mobileActionsRef}>
            <button
              className="fleet-mobile-actions-toggle"
              type="button"
              aria-label="ط§ظ„ظ…ط²ظٹط¯ ظ…ظ† ط§ظ„ط®ظٹط§ط±ط§طھ"
              aria-expanded={isMobileActionsOpen}
              aria-haspopup="menu"
              onClick={() => setIsMobileActionsOpen((open) => !open)}
            ><MoreVertical aria-hidden="true" /></button>
            {isMobileActionsOpen && <div className="fleet-mobile-actions-menu" role="menu" aria-label="ط®ظٹط§ط±ط§طھ ط§ظ„طھط·ط¨ظٹظ‚">
              <div className="fleet-mobile-theme-anchor">
                <button type="button" role="menuitem" aria-expanded={isThemePickerOpen} onClick={() => setIsThemePickerOpen((open) => !open)}>ط£ظ„ظˆط§ظ† ط§ظ„طھط·ط¨ظٹظ‚</button>
                {isThemePickerOpen && <div className="fleet-theme-picker" role="group" aria-label="ط¥ط¹ط¯ط§ط¯ط§طھ ط§ظ„ظ…ط¸ظ‡ط±">{renderThemeOptions()}{renderFontSizePicker()}</div>}
              </div>
              {canManageUsers && <button type="button" role="menuitem" onClick={() => { setTab('users'); setIsMobileActionsOpen(false); }}><Settings aria-hidden="true" /><span>ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±</span></button>}
              <button type="button" role="menuitem" onClick={() => { void updateSystem(); setIsMobileActionsOpen(false); }}><RefreshCw aria-hidden="true" /><span>طھط­ط¯ظٹط« ط§ظ„ظ†ط¸ط§ظ…</span></button>
              {(isInstallAvailable || isAppInstalled) && <button type="button" role="menuitem" disabled={isAppInstalled} onClick={() => { void installApp(); setIsMobileActionsOpen(false); }}><Download aria-hidden="true" /><span>{isAppInstalled ? 'ط§ظ„طھط·ط¨ظٹظ‚ ظ…ط«ط¨طھ' : 'طھط«ط¨ظٹطھ ط§ظ„طھط·ط¨ظٹظ‚'}</span></button>}
              {onLogout && <button type="button" role="menuitem" className="is-logout" onClick={() => { setIsMobileActionsOpen(false); onLogout(); }}><LogOut aria-hidden="true" /><span>طھط³ط¬ظٹظ„ ط§ظ„ط®ط±ظˆط¬</span></button>}
            </div>}
          </div>
        </div>
      </header>

      {tab === 'home' ? <><div className="fleet-home-hero"><img className="fleet-home-logo" src="/logo.png" alt="ط´ط¹ط§ط± ط£ط¨ظˆ ط؛ط§ظ„ظٹ" onError={(event) => { const img = event.currentTarget; img.style.display = 'none'; }} /></div><nav className={`fleet-tabs fleet-tabs-home${currentUser.role === 'viewer' ? ' fleet-tabs-home-viewer' : ''}`} aria-label="ط£ظ‚ط³ط§ظ… ظ…طھط§ط¨ط¹ط© ط§ظ„ط³ظٹط§ط±ط§طھ">
        {homeNavigationTiles.map(({ key, label, description, Icon }) => (
          <button key={key} type="button" className={`fleet-home-section fleet-home-section-${key}`} onClick={() => {
            setTab(key);
            if (key !== 'vehicles') setSelectedVehicleId(null);
          }}>
            <span className="fleet-tab-icon">{key === 'routes' ? <img className="fleet-gps-nav-icon" src="/gps-icon.png" alt="" /> : <Icon aria-hidden="true" strokeWidth={1.8} />}</span>
            <span className="fleet-tab-copy"><strong>{label}</strong></span>
          </button>
        ))}
      </nav></> : openSection ? <nav className={`fleet-section-bar fleet-section-bar-${openSection.key}`} aria-label={`ظ‚ط³ظ… ${openSection.label}`}>
        <div className="fleet-section-bar-center" dir="rtl">
          <button type="button" className="fleet-section-title-button" onClick={() => { setTab('home'); setSelectedVehicleId(null); }}>{openSection.label}</button>
          <button type="button" className="fleet-section-back-button" onClick={() => { setTab('home'); setSelectedVehicleId(null); }}>ط±ط¬ظˆط¹</button>
        </div>
      </nav> : null}
      {notice && <button className={`fleet-notice${noticeIsError ? ' is-error'  : ''}`} type="button" onClick={() => { setNotice(''); setNoticeIsError(false); }}>{notice}<span>أ—</span></button>}
      {(cloudSyncState === 'conflict' || routesSyncState === 'conflict') && <div className="fleet-conflict-banner" role="alert">
        <span>âڑ ï¸ڈ طھظˆظ‚ظپ ط§ظ„ط­ظپط¸ ط§ظ„ط³ط­ط§ط¨ظٹ â€” ظٹظˆط¬ط¯ طھط­ط¯ظٹط« ط£ط­ط¯ط« ظ…ظ† ط¬ظ‡ط§ط² ط¢ط®ط±. ط¨ظٹط§ظ†ط§طھظƒ ط§ظ„ظ…ط­ظ„ظٹط© ظ…ط­ظپظˆط¸ط© ظˆظ„ظ… طھظڈظ…ط³ط­.</span>
        <button type="button" className="fleet-conflict-export" onClick={exportLocalDataAsJson}>طھطµط¯ظٹط± ظ†ط³ط®ط© ط§ط­طھظٹط§ط·ظٹط© JSON</button>
        <span className="fleet-conflict-hint">ظ„ط§ط³طھط±ط¬ط§ط¹ ط§ظ„ظ†ط³ط®ط© ط§ظ„ط³ط­ط§ط¨ظٹط©: طµط¯ظ‘ط± ظ†ط³ط®ط© ط§ط­طھظٹط§ط·ظٹط© ط£ظˆظ„ط§ظ‹ ط«ظ… ط£ط¹ط¯ طھط­ظ…ظٹظ„ ط§ظ„طµظپط­ط©.</span>
      </div>}

      {tab === 'users' && canManageUsers && <section className="fleet-section fleet-user-management">
        <div className="fleet-section-heading">
          <div><span className="fleet-overline">ط¥ط¯ط§ط±ط© ط§ظ„ط²ظˆط§ط±</span><h2>ظ‚ط§ط¦ظ…ط© ط§ظ„ط²ظˆط§ط±</h2></div>
          <button type="button" className="fleet-button fleet-button-primary" onClick={() => { setGuestDraft({ password: '', employeeName: '' }); setEditingGuest(null); setShowGuestDialog(true); }}>ط¥ط¶ط§ظپط© ط²ط§ط¦ط±</button>
          <button type="button" className="fleet-link-button" onClick={() => setTab('home')}>ط§ظ„ط¹ظˆط¯ط© ظ„ظ„ط±ط¦ظٹط³ظٹط©</button>
        </div>
        <div className="fleet-user-table-wrap"><table className="fleet-table fleet-user-table">
          <thead><tr><th>ظƒظ„ظ…ط© ط§ظ„ظ…ط±ظˆط±</th><th>ط§ط³ظ… ط§ظ„ظ…ظˆط¸ظپ</th><th>ط§ظ„ط­ط§ظ„ط©</th><th>ط¥ط¬ط±ط§ط،ط§طھ</th></tr></thead>
          <tbody>{guests.map((guest) => <tr key={guest.id}>
            <td><strong dir="ltr" aria-label="ظƒظ„ظ…ط© ط§ظ„ظ…ط±ظˆط± ظ…ط®ظپظٹط©">â€¢â€¢â€¢â€¢â€¢â€¢</strong></td>
            <td><strong>{guest.employeeName}</strong></td>
            <td><button type="button" className={`fleet-user-status${guest.active ? ' is-active' : ''}`} onClick={() => void toggleGuestActive(guest)}>{guest.active ? 'ظ†ط´ط·' : 'ظ…ظˆظ‚ظˆظپ'}</button></td>
            <td className="fleet-user-actions">
              <button type="button" className="fleet-row-action fleet-row-action-edit fleet-icon-action" aria-label={`طھط¹ط¯ظٹظ„ ط§ظ„ط²ط§ط¦ط± ${guest.employeeName}`} title="طھط¹ط¯ظٹظ„ ط§ظ„ط²ط§ط¦ط±" onClick={() => { setEditingGuest(guest); setGuestDraft({ password: '', employeeName: guest.employeeName }); setShowGuestDialog(true); }}><Pencil size={15} aria-hidden="true" /></button>
              <button type="button" className="fleet-row-action fleet-row-action-delete fleet-icon-action" aria-label={`ط­ط°ظپ ط§ظ„ط²ط§ط¦ط± ${guest.employeeName}`} title="ط­ط°ظپ ط§ظ„ط²ط§ط¦ط±" onClick={() => void deleteGuest(guest)}><Trash2 size={15} aria-hidden="true" /></button>
            </td>
          </tr>)}</tbody>
        </table></div>
        {guests.length === 0 && <p className="fleet-empty-state">ظ„ط§ ظٹظˆط¬ط¯ ط²ظˆط§ط± ظ…ط³ط¬ظ„ظˆظ† ط­طھظ‰ ط§ظ„ط¢ظ†.</p>}
        <p className="fleet-user-storage-note">طھظڈط­ظپط¸ ظ‚ط§ط¦ظ…ط© ط§ظ„ط²ظˆط§ط± ظپظٹ Firestore ظˆطھظڈط­ط¯ظ‘ط« طھظ„ظ‚ط§ط¦ظٹط§ظ‹ ط¹ظ„ظ‰ ط§ظ„ط£ط¬ظ‡ط²ط© ط§ظ„ظ…طھطµظ„ط©.</p>
        {showGuestDialog && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !isSavingGuest && setShowGuestDialog(false)}>
          <form className="fleet-modal" onSubmit={saveGuest} role="dialog" aria-modal="true" aria-labelledby="guest-editor-title">
            <div className="fleet-modal-title">
              <div><span className="fleet-overline">ط¨ظٹط§ظ†ط§طھ ط§ظ„ط²ط§ط¦ط±</span><h2 id="guest-editor-title">{editingGuest ? 'طھط¹ط¯ظٹظ„ ط¨ظٹط§ظ†ط§طھ ط§ظ„ط²ط§ط¦ط±' : 'ط¥ط¶ط§ظپط© ط²ط§ط¦ط±'}</h2></div>
              <button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚" disabled={isSavingGuest} onClick={() => setShowGuestDialog(false)}>أ—</button>
            </div>
            <label>ظƒظ„ظ…ط© ط§ظ„ظ…ط±ظˆط±<input required={!editingGuest || !editingGuest.passwordHash} type="password" autoComplete="new-password" maxLength={72} placeholder={editingGuest?.passwordHash ? 'ط§طھط±ظƒظ‡ط§ ظپط§ط±ط؛ط© ظ„ظ„ط§ط­طھظپط§ط¸ ط¨ظƒظ„ظ…ط© ط§ظ„ظ…ط±ظˆط± ط§ظ„ط­ط§ظ„ظٹط©' : 'ط£ط¯ط®ظ„ ظƒظ„ظ…ط© ط§ظ„ظ…ط±ظˆط±'} value={guestDraft.password} onChange={(event) => setGuestDraft({ ...guestDraft, password: event.target.value })} /></label>
            <label>ط§ط³ظ… ط§ظ„ظ…ظˆط¸ظپ<input required type="text" autoComplete="off" maxLength={80} value={guestDraft.employeeName} onChange={(event) => setGuestDraft({ ...guestDraft, employeeName: event.target.value })} /></label>
            <div className="fleet-user-edit-actions">
              <button className="fleet-button fleet-button-primary" type="submit" disabled={isSavingGuest}>{isSavingGuest ? 'ط¬ط§ط±ظچ ط§ظ„ط­ظپط¸...' : editingGuest ? 'ط­ظپط¸ ط§ظ„طھط¹ط¯ظٹظ„' : 'ط­ظپط¸ ط§ظ„ط²ط§ط¦ط±'}</button>
              <button className="fleet-button fleet-button-light" type="button" disabled={isSavingGuest} onClick={() => setShowGuestDialog(false)}>ط¥ظ„ط؛ط§ط،</button>
            </div>
          </form>
        </div>}
      </section>}

      {tab === 'audit' && canManageUsers && <section className="fleet-section fleet-audit-section">
        <div className="fleet-section-heading">
          <div><span className="fleet-overline">ط³ط¬ظ„ ط§ظ„طھط¹ط¯ظٹظ„ط§طھ ظˆط§ظ„ط­ط°ظپ</span><h2>ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ</h2><p>ط£ط­ط¯ط« 100 ط¹ظ…ظ„ظٹط© طھط¹ط¯ظٹظ„ ط£ظˆ ط­ط°ظپ ظ…ط³ط¬ظ„ط©.</p></div>
          <button type="button" className="fleet-link-button" onClick={() => setTab('home')}>ط§ظ„ط¹ظˆط¯ط© ظ„ظ„ط±ط¦ظٹط³ظٹط©</button>
          {auditEntries.length > 0 && <button type="button" className="fleet-button fleet-button-danger" onClick={() => {
            setClearAuditLogConfirmationPassword('');
            setIsClearAuditLogConfirmOpen(true);
          }} disabled={isClearingAuditLog || !cloudLoaded}>{isClearingAuditLog ? 'ط¬ط§ط±ظچ ط§ظ„ظ…ط³ط­...' : 'ظ…ط³ط­ ط§ظ„ط³ط¬ظ„ ط¨ط§ظ„ظƒط§ظ…ظ„'}</button>}
        </div>
        {auditLogError
          ? <div className="fleet-user-permission-note" role="alert">طھط¹ط°ط± طھط­ظ…ظٹظ„ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ: {auditLogError}</div>
          : auditEntries.length
            ? <div className="fleet-user-table-wrap"><table className="fleet-table fleet-user-table fleet-audit-table">
              <thead><tr><th>ط§ظ„طھط§ط±ظٹط® ظˆط§ظ„ظˆظ‚طھ</th><th>ط§ظ„ظ…ط³طھط®ط¯ظ…</th><th>ط§ظ„ط¹ظ…ظ„ظٹط©</th><th>ط§ظ„ط¹ظ†طµط±</th></tr></thead>
              <tbody>{auditEntries.map((entry) => <tr key={entry.id}>
                <td>{new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.createdAt))}</td>
                <td><strong>{entry.actorName}</strong>{entry.actorEmail && <small className="fleet-audit-email" dir="ltr">{entry.actorEmail}</small>}</td>
                <td><span className={`fleet-audit-action is-${entry.action}`}>{entry.action === 'edit' ? 'طھط¹ط¯ظٹظ„' : 'ط­ط°ظپ'}</span></td>
                <td>{entry.itemName}</td>
              </tr>)}</tbody>
            </table></div>
            : <p className="fleet-empty-state">ظ„ط§ طھظˆط¬ط¯ ط¹ظ…ظ„ظٹط§طھ ظ…ط³ط¬ظ„ط© ط­طھظ‰ ط§ظ„ط¢ظ†.</p>}
      </section>}

      {tab === 'routes' && <section className="fleet-section route-tracking-section">
        <div className="route-section-heading">
          <div><span className="fleet-overline">ط¨ظٹط§ظ† ط­ط±ظƒط© ط§ظ„ط³ظٹط§ط±ط§طھ</span><h2>ط®ط· ط³ظٹط± ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظٹظˆظ…ظٹ</h2></div>
          <div className="route-section-count"><strong>{numberFormat.format(savedRouteVehicleCount)} / {numberFormat.format(routeBoardVehicles.length)}</strong><span>ط³ظٹط§ط±ط© ظ…ط­ظپظˆط¸ط© ظپظٹ ظ‡ط°ط§ ط§ظ„ظٹظˆظ…</span></div>
        </div>
        {!routesCloudLoaded
          ? <div className="route-storage-status" role="status">ط¬ط§ط±ظٹ طھط­ظ…ظٹظ„ ط³ط¬ظ„ط§طھ ط®ط·ظˆط· ط§ظ„ط³ظٹط±...</div>
          : (!routesCloudAvailable || !isFirebaseConfigured) && <div className="route-storage-status" role="status">{routesCloudAvailable ? 'ط§ظ„ط³ط¬ظ„ط§طھ ظ…ط­ظپظˆط¸ط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط² ظپظ‚ط·ط› ط§ظ„ظ…ط²ط§ظ…ظ†ط© ط§ظ„ط³ط­ط§ط¨ظٹط© ط؛ظٹط± ظ…ظپط¹ظ„ط©.' : 'طھط¹ط°ط± ط§ظ„ط§طھطµط§ظ„ ط¨ط³ط¬ظ„ ط®ط· ط§ظ„ط³ظٹط± ط§ظ„ط³ط­ط§ط¨ظٹط› ط§ظ„ط³ط¬ظ„ط§طھ ط§ظ„ط­ط§ظ„ظٹط© ظ…ط­ظپظˆط¸ط© ط¹ظ„ظ‰ ظ‡ط°ط§ ط§ظ„ط¬ظ‡ط§ط² ظپظ‚ط·.'}</div>}
        {!canEditFleet && <div className="fleet-user-permission-note">ظٹظ…ظƒظ†ظƒ ظ…ط´ط§ظ‡ط¯ط© ط³ط¬ظ„ط§طھ ط®ط· ط§ظ„ط³ظٹط±. ط§ظ„طھط¹ط¯ظٹظ„ ظˆط§ظ„ط¥ط¶ط§ظپط© ظ…طھط§ط­ط§ظ† ظ„ظ„ظ…ط³ط¤ظˆظ„ ظپظ‚ط·.</div>}

        <section className="route-daily-sheet" aria-label="ظƒط´ظپ ط®ط·ظˆط· ط§ظ„ط³ظٹط±">
          <div className="route-daily-toolbar">
            <div><span className="fleet-overline">ط¨ظٹط§ظ† ط§ظ„ظٹظˆظ…</span><h3>ط­ط±ظƒط© ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظ…ط³ط¬ظ„ط©</h3></div>
            {canEditFleet && <button type="button" className="fleet-button fleet-button-primary route-add-vehicle-button" onClick={() => setDailyStatementOpenSignal((n) => n + 1)}><Plus size={16} aria-hidden="true" /> ط¥ط¶ط§ظپط© ط³ظٹط§ط±ط© ظ„ظ„ط¨ظٹط§ظ†</button>}
            <label className="route-date-filter">
              <span>طھط§ط±ظٹط® ط§ظ„ط¨ظٹط§ظ†</span>
              <div className="entry-date-input-wrap route-date-input-wrap">
                <input type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©" autoComplete="off" value={routeDateFilterDraft} aria-label="طھط§ط±ظٹط® ط§ظ„ط¨ظٹط§ظ†طŒ ظٹظˆظ… ط´ظ‡ط± ط³ظ†ط©" onChange={(event) => {
                  const value = event.target.value;
                  const parsedDate = parseDriverSettlementDate(value);
                  setRouteDateFilterDraft(value);
                  if (parsedDate) setRouteDateFilter(parsedDate);
                }} onBlur={() => {
                  const parsedDate = parseDriverSettlementDate(routeDateFilterDraft);
                  if (parsedDate) setRouteDateFilterDraft(formatEntryDateInput(parsedDate));
                }} />
                <button type="button" className="entry-date-picker-button" aria-label="ط§ط®طھظٹط§ط± طھط§ط±ظٹط® ط§ظ„ط¨ظٹط§ظ† ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" title="ط§ط®طھظٹط§ط± طھط§ط±ظٹط® ط§ظ„ط¨ظٹط§ظ† ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" onClick={() => {
                  const picker = routeDatePickerRef.current;
                  if (!picker) return;
                  if (typeof picker.showPicker === 'function') picker.showPicker();
                  else {
                    picker.focus();
                    picker.click();
                  }
                }}><CalendarDays size={18} aria-hidden="true" /></button>
                <input ref={routeDatePickerRef} className="entry-date-native-picker" type="date" aria-label="طھظ‚ظˆظٹظ… طھط§ط±ظٹط® ط§ظ„ط¨ظٹط§ظ†" tabIndex={-1} value={routeDateFilter} onChange={(event) => {
                  if (!event.target.value) return;
                  setRouteDateFilter(event.target.value);
                  setRouteDateFilterDraft(formatEntryDateInput(event.target.value));
                }} />
              </div>
            </label>
          </div>
          {routeDateFilterInvalid && <p className="route-date-error" role="alert">ط£ط¯ط®ظ„ طھط§ط±ظٹط®ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط¨طµظٹط؛ط© ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©.</p>}
          <DailyStatementBoard canEdit={canEditFleet} dateLabel={formatDateArabic(routeDateFilter)} openSignal={dailyStatementOpenSignal} notify={(message, isError) => { setNoticeIsError(isError); setNotice(message); }} />
        </section>
        {false && routeVehicleDialog && canEditFleet && <div className="fleet-modal-backdrop route-vehicle-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setRouteVehicleDialog(null)}>
          <form className="fleet-modal route-vehicle-modal" onSubmit={saveRouteVehicleMetadata} role="dialog" aria-modal="true" aria-labelledby="route-vehicle-dialog-title">
            <div className="fleet-modal-title">
              <div><span className="fleet-overline">ط¨ظٹط§ظ† ط­ط±ظƒط© ط§ظ„ط³ظٹط§ط±ط§طھ</span><h2 id="route-vehicle-dialog-title">{routeVehicleDialog.vehicleId ? 'طھط¹ط¯ظٹظ„ ط³ظٹط§ط±ط© ظپظٹ ط§ظ„ط¨ظٹط§ظ†' : 'ط¥ط¶ط§ظپط© ط³ظٹط§ط±ط© ظ„ظ„ط¨ظٹط§ظ†'}</h2></div>
              <button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚" onClick={() => setRouteVehicleDialog(null)}>أ—</button>
            </div>
            <p className="route-vehicle-modal-note">ط§ظ„طھط¹ط¯ظٹظ„ط§طھ ظ‡ظ†ط§ ط®ط§طµط© ط¨ط¨ظٹط§ظ† ط§ظ„ط­ط±ظƒط© ط§ظ„ظٹظˆظ…ظٹ ظˆظ„ط§ طھط؛ظٹظ‘ط± ط³ط¬ظ„ ط§ظ„ط³ظٹط§ط±ط§طھ ظپظٹ ط¨ظ‚ظٹط© ط§ظ„طھط·ط¨ظٹظ‚.</p>
            <label>ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط©<input autoFocus required maxLength={80} value={routeVehicleDialog.plate} onChange={(event) => setRouteVehicleDialog((current) => current ? { ...current, plate: event.target.value } : current)} /></label>
            <label>ط§ظ„ظˆطµظپ / ط§ظ„ظ…ظ†ط·ظ‚ط©<input required maxLength={100} value={routeVehicleDialog.name} onChange={(event) => setRouteVehicleDialog((current) => current ? { ...current, name: event.target.value } : current)} placeholder="ظ…ط«ط§ظ„: ط¯ظ…ظٹط§ط·" /></label>
            {routeVehicleDialogError && <p className="route-vehicle-modal-error" role="alert">{routeVehicleDialogError}</p>}
            <div className="fleet-user-edit-actions">
              <button className="fleet-button fleet-button-primary" type="submit">{routeVehicleDialog.vehicleId ? 'ط­ظپط¸ ط§ظ„طھط¹ط¯ظٹظ„' : 'ط¥ط¶ط§ظپط© ظ„ظ„ط¨ظٹط§ظ†'}</button>
              <button className="fleet-button fleet-button-light" type="button" onClick={() => setRouteVehicleDialog(null)}>ط¥ظ„ط؛ط§ط،</button>
            </div>
          </form>
        </div>}
        <section className="route-daily-sheet" aria-label="ط³ط¬ظ„ط§طھ GPS">
          <div className="route-daily-toolbar">
            <div><span className="fleet-overline">ط³ط¬ظ„ط§طھ ط§ظ„ظ…ظˆظ‚ط¹</span><h3>ط³ط¬ظ„ط§طھ GPS</h3></div>
            <span className="entries-pagination-status">{numberFormat.format(gpsLogs.length)} ط³ط¬ظ„ ظ…ط­ظ…ظ‘ظ„</span>
          </div>
          {isLoadingGpsLogs
            ? <div className="route-storage-status" role="status">ط¬ط§ط±ظٹ طھط­ظ…ظٹظ„ ط£ط­ط¯ط« ط³ط¬ظ„ط§طھ GPS...</div>
            : gpsLogsError
              ? <div className="route-storage-status" role="alert">{gpsLogsError}</div>
              : gpsLogs.length === 0
                ? <div className="fleet-empty-state route-empty-state"><MapPinned aria-hidden="true" /><strong>ظ„ط§ طھظˆط¬ط¯ ط³ط¬ظ„ط§طھ GPS</strong></div>
                : <div className="fleet-table-wrap route-table-wrap">
                  <table className="fleet-table route-table">
                    <thead><tr><th>ط§ظ„طھط§ط±ظٹط® ظˆط§ظ„ظˆظ‚طھ</th><th>ط§ظ„ط³ط§ط¦ظ‚</th><th>ط§ظ„ط³ظٹط§ط±ط©</th><th>ط§ظ„ظ…ظˆظ‚ط¹</th><th>ط§ظ„ط¥ط­ط¯ط§ط«ظٹط§طھ</th><th>ط§ظ„ط¯ظ‚ط©</th></tr></thead>
                    <tbody>{gpsLogs.map((log) => {
                      const vehicle = data.vehicles.find((item) => item.id === log.vehicleId);
                      return <tr key={log.id}>
                        <td>{new Intl.DateTimeFormat('ar-EG', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(log.timestamp))}</td>
                        <td>{log.driver}</td>
                        <td>{vehicle?.plate || 'â€”'}</td>
                        <td>{log.note || 'â€”'}</td>
                        <td dir="ltr">{log.latitude.toFixed(6)}, {log.longitude.toFixed(6)}</td>
                        <td>{log.accuracy === undefined ? 'â€”' : `${Math.round(log.accuracy)} ظ…`}</td>
                      </tr>;
                    })}</tbody>
                  </table>
                </div>}
          {!isLoadingGpsLogs && hasMoreGpsLogs && <div className="route-load-more">
            <button className="fleet-button fleet-button-light" type="button" onClick={() => void loadOlderGpsLogs()} disabled={isLoadingMoreGpsLogs}>
              {isLoadingMoreGpsLogs ? 'ط¬ط§ط±ظٹ طھط­ظ…ظٹظ„ ط§ظ„ط³ط¬ظ„ط§طھ...' : 'طھط­ظ…ظٹظ„ ط§ظ„ظ…ط²ظٹط¯'}
            </button>
          </div>}
        </section>
      </section>}

      {tab === 'overview' && <>
        <section className={`ledger-sheet ledger-report-sheet ledger-summary-block${isFollowupSummaryCollapsed ? ' is-collapsed' : ''}`} aria-label="ظ…ظ„ط®طµ ط£ط¯ط§ط، ظƒط´ظپ ط§ظ„ظ…طھط§ط¨ط¹ط©">
          <div
            className={`ledger-titlebar ledger-report-titlebar ledger-summary-titlebar${isFollowupSummaryCollapsed ? ' is-collapsed' : ''}`}
            onClick={() => setIsFollowupSummaryCollapsed((collapsed) => !collapsed)}
          >
            <div className="ledger-sheet-title">
              <span>{`ظ…ظ„ط®طµ ط§ظ„ط£ط¯ط§ط، آ· ${new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' }).format(new Date(`${followupSummaryMonth}-01T00:00:00`))}`}</span>
              <button type="button" className="ledger-sheet-toggle" aria-expanded={!isFollowupSummaryCollapsed} aria-controls="ledger-followup-summary-content" onClick={(event) => { event.stopPropagation(); setIsFollowupSummaryCollapsed((collapsed) => !collapsed); }}>
                <strong>طµظˆط±ط© ط³ط±ظٹط¹ط© ظ„ظ„ظ…طھط§ط¨ط¹ط©</strong><ChevronDown aria-hidden="true" />
              </button>
            </div>
            <span className="ledger-period">{numberFormat.format(followupSummaryEntries.length)} ط­ط±ظƒط© ظ…ط³ط¬ظ„ط©</span>
          </div>
          {!isFollowupSummaryCollapsed && <>
            <div className="ledger-summary-heading-controls">
              <MonthYearPicker
                selectedMonth={followupSummaryMonth}
                onSelectMonth={(monthYear) => {
                  setFollowupSummaryMonth(monthYear);
                  setIsFollowupSummaryMonthPickerOpen(false);
                }}
                ariaLabel="ط§ط®طھظٹط§ط± ط´ظ‡ط± ظˆط³ظ†ط© ظ…ظ„ط®طµ ط§ظ„ظ…طھط§ط¨ط¹ط©"
                isOpen={isFollowupSummaryMonthPickerOpen}
                onOpenChange={setIsFollowupSummaryMonthPickerOpen}
                isActive
                className="ledger-summary-month-picker"
                portalStyle={monthPickerPortalStyle}
              />
            </div>
            <div id="ledger-followup-summary-content" className="ledger-summary ledger-expanded-content">
            <div><span>ط¹ط¯ط¯ ط§ظ„ط­ط±ظƒط§طھ ط§ظ„ظ…ط³ط¬ظ„ط©</span><strong>{numberFormat.format(followupSummaryEntries.length)}</strong><small>ط¶ظ…ظ† ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط­ط¯ط¯</small></div>
            <div><span>ط§ظ„ظ…ط³ط§ظپط© ط§ظ„ظƒظ„ظٹط©</span><strong>{numberFormat.format(followupSummaryTotals.distance)} <small>ظƒظ…</small></strong><small>ط¶ظ…ظ† ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط­ط¯ط¯</small></div>
            <div><span>ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظ…طµط±ظˆظپ</span><strong>{numberFormat.format(followupSummaryTotals.liters)} <small>ظ„طھط±</small></strong><small>ط¶ظ…ظ† ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط­ط¯ط¯</small></div>
            <div><span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط±ظˆظپ</span><strong>{currencyFormat.format(followupSummaryTotals.cost)}</strong><small>ظˆظ‚ظˆط¯ ظˆظ…طµط§ط±ظٹظپ ط¥ط¶ط§ظپظٹط©</small></div>
            <div><span>ط§ظ†ط­ط±ط§ظپ ط§ظ„طھظ…ظˆظٹظ†</span><strong className={deviationClass(followupSummaryTotals.deviation)}>{currencyFormat.format(followupSummaryTotals.deviation)}</strong><small>ظ…ظ‚ط§ط±ظ†ط© ط¨ط§ظ„ط³ط¹ط± ط§ظ„ظ…ط¹طھظ…ط¯</small></div>
            </div>
          </>}
        </section>

        <section className="ledger-sheet ledger-report-sheet" onDoubleClick={() => setIsLedgerSheetCollapsed((collapsed) => !collapsed)}>
          <div className={`ledger-titlebar ledger-report-titlebar${isLedgerSheetCollapsed ? ' is-collapsed' : ''}`}>
            <div className="ledger-sheet-title">
              <span>ط³ط¬ظ„ ط§ظ„طھط´ط؛ظٹظ„ ظˆط§ظ„ظˆظ‚ظˆط¯</span>
              <button type="button" className="ledger-sheet-toggle" aria-expanded={!isLedgerSheetCollapsed} aria-controls="ledger-sheet-content" onClick={() => setIsLedgerSheetCollapsed((collapsed) => !collapsed)}>
                <strong>ظƒط´ظپ ظ…طھط§ط¨ط¹ط© ظ…طµط±ظˆظپط§طھ ط³ظٹط§ط±ط§طھ ط§ظ„ط´ط±ظƒط©</strong><ChevronDown aria-hidden="true" />
              </button>
            </div>
            <span className="ledger-period">{ledgerEntries.length} ط­ط±ظƒط© ظ…ط³ط¬ظ„ط©</span>
          </div>
          {!isLedgerSheetCollapsed && <div id="ledger-sheet-content" className="ledger-expanded-content">
            <section className="ledger-filters" aria-label="ظپظ„طھط±ط© ظƒط´ظپ ط§ظ„ظˆظ‚ظˆط¯">
              <div className="ledger-filters-heading"><h2>ظپظ„طھط±ط© ط³ط¬ظ„ ط§ظ„ظˆظ‚ظˆط¯</h2></div>
              <div className="ledger-period-controls" role="group" aria-label="ط§ظ„ظپطھط±ط© ط§ظ„ط²ظ…ظ†ظٹط© ظ„ط³ط¬ظ„ ط§ظ„ظˆظ‚ظˆط¯">
                <button type="button" data-period="all" className={ledgerPeriod === 'all' ? 'is-active' : ''} aria-pressed={ledgerPeriod === 'all'} onClick={() => selectLedgerPeriod('all')}>ظƒظ„ ط§ظ„ط³ط¬ظ„ط§طھ</button>
                <MonthYearPicker
                  selectedMonth={ledgerPeriod === 'month' ? ledgerMonthYear : null}
                  onSelectMonth={selectLedgerMonthYear}
                  ariaLabel="ط§ط®طھظٹط§ط± ط§ظ„ط´ظ‡ط± ظˆط§ظ„ط³ظ†ط©"
                  isOpen={isLedgerMonthPickerOpen}
                  onOpenChange={setIsLedgerMonthPickerOpen}
                  isActive={ledgerPeriod === 'month'}
                  portalStyle={monthPickerPortalStyle}
                />
                <button type="button" data-period="custom" className={ledgerPeriod === 'custom' ? 'is-active' : ''} aria-pressed={ledgerPeriod === 'custom'} onClick={() => selectLedgerPeriod('custom')}>طھط§ط±ظٹط® ظ…ط¹ظٹظ†</button>
                <button className="ledger-filter-reset" type="button" onClick={resetLedgerFilters}><span aria-hidden="true">â†¶</span> ط¥ط¹ط§ط¯ط© طھط¹ظٹظٹظ†</button>
              </div>
              <div className={`ledger-filter-grid${ledgerPeriod === 'custom' ? ' ledger-filter-grid-custom' : ''}`}>
                <label className="ledger-filter-vehicle"><span>ط§ظ„ط³ظٹط§ط±ط©</span><select required value={ledgerSummaryVehicleId} disabled={!data.vehicles.length} onChange={(event) => setLedgerSummaryVehicleId(event.target.value)} aria-label="ط§ط®طھط± ط³ظٹط§ط±ط© ظ„ظƒط´ظپ ط§ظ„ظ…طھط§ط¨ط¹ط©"><option value="" disabled>{data.vehicles.length ? 'ط§ط®طھط± ط³ظٹط§ط±ط©' : 'ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ'}</option>{data.vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} آ· {vehicle.name}</option>)}</select></label>
                {ledgerPeriod === 'custom' && <>
                  <div className="ledger-filter-date-range" role="group" aria-label="ظ†ط·ط§ظ‚ ط§ظ„طھط§ط±ظٹط®">
                    <label><span>ط¨ط¯ط§ظٹط© ط§ظ„ظپطھط±ط©</span><input type="text" inputMode="numeric" dir="ltr" placeholder="ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©" aria-label="ط¨ط¯ط§ظٹط© ط§ظ„ظپطھط±ط©طŒ ظٹظˆظ… ط´ظ‡ط± ط³ظ†ط©" value={ledgerFromDateDraft} onChange={(event) => {
                      const value = event.target.value;
                      setLedgerFromDateDraft(value);
                      const parsedDate = parseDateFilter(value);
                      if (parsedDate !== null) setLedgerFilters((current) => ({ ...current, from: parsedDate }));
                    }} /></label>
                    <label><span>ظ†ظ‡ط§ظٹط© ط§ظ„ظپطھط±ط©</span><input type="text" inputMode="numeric" dir="ltr" placeholder="ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©" aria-label="ظ†ظ‡ط§ظٹط© ط§ظ„ظپطھط±ط©طŒ ظٹظˆظ… ط´ظ‡ط± ط³ظ†ط©" value={ledgerToDateDraft} onChange={(event) => {
                      const value = event.target.value;
                      setLedgerToDateDraft(value);
                      const parsedDate = parseDateFilter(value);
                      if (parsedDate !== null) setLedgerFilters((current) => ({ ...current, to: parsedDate }));
                    }} /></label>
                  </div>
                </>}
                <label className="ledger-filter-search"><span>ط¨ط­ط« ظپظٹ ط§ظ„ط³ط¬ظ„</span><input type="search" value={ledgerFilters.search} onChange={(event) => {
                  const query = event.target.value;
                  setLedgerFilters((current) => ({ ...current, search: query }));
                  const uniqueMatch = findUniqueVehicleMatch(query, data.vehicles);
                  if (uniqueMatch) setLedgerSummaryVehicleId(uniqueMatch.id);
                }} placeholder="ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯ ط£ظˆ ط§ظ„ط³ظٹط§ط±ط© ط£ظˆ ط§ظ„ظ„ظˆط­ط©" /></label>
              </div>
            </section>
            <div className="fleet-table-wrap">
              <table className="fleet-table ledger-table">
                <thead><tr><th>ظ…</th><th>ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯</th><th>ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط©</th><th>ط§ظ„ط³ط§ط¦ظ‚</th><th>طھط§ط±ظٹط® ط§ظ„طھط¹ط¨ط¦ط©</th><th>ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯</th><th>ظ‚ط±ط§ط،ط© ط§ظ„ط¹ط¯ط§ط¯</th><th>ط§ظ„ظپط¬ظˆط© (ظƒظ…)</th><th>ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظ…طھظˆظ‚ط¹</th><th>ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظ…طµط±ظˆظپ</th><th>ط§ظ†ط­ط±ط§ظپ ط§ظ„طھظ…ظˆظٹظ† (ط¬ظ†ظٹظ‡)</th><th>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط±ظˆظپ</th></tr></thead>
                <tbody>{ledgerEntries.map((entry, index) => {
                  const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
                  const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
                  const expected = vehicle ? litersForDistance(vehicle, distance) : 0;
                  const liters = litersForEntry(entry, vehicle);
                  const deviation = entryDeviation(entry, fuelAllowanceRate(data), liters);
                  return <tr key={entry.id} className="fleet-vehicle-tone" style={vehicleToneStyle(entry.vehicleId, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
                    <td className="ledger-index">{numberFormat.format(index + 1)}</td>
                    <td>{entry.documentNumber || 'â€”'}</td>
                    <td className="ledger-plate">{vehicle ? <button type="button" className="ledger-vehicle-link" onClick={() => { setSelectedVehicleId(vehicle.id); setTab('vehicles'); }}>{vehicle.plate}</button> : 'â€”'}</td>
                    <td>{entry.driver || vehicle?.driver || 'â€”'}</td>
                    <td>{formatDateArabic(entry.date)}</td>
                    <td>{numberFormat.format(entry.startOdometer)}</td>
                    <td>{numberFormat.format(entry.currentOdometer)}</td>
                    <td>{numberFormat.format(distance)} ظƒظ…</td>
                    <td>{numberFormat.format(expected)} ظ„طھط±</td>
                    <td>{numberFormat.format(liters)} ظ„طھط±</td>
                    <td className={deviationClass(deviation)}>{currencyFormat.format(deviation)}</td>
                    <td>{currencyFormat.format(entryTotalCost(entry))}</td>
                  </tr>;
                })}</tbody>
                <tfoot><tr><th colSpan={6}>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظƒط´ظپ</th><th>{numberFormat.format(ledgerTotals.distance)} ظƒظ…</th><th>{numberFormat.format(ledgerTotals.expected)} ظ„طھط±</th><th>{numberFormat.format(ledgerTotals.liters)} ظ„طھط±</th><th className={deviationClass(ledgerTotals.deviation)}>{currencyFormat.format(ledgerTotals.deviation)}</th><th>{currencyFormat.format(ledgerTotals.cost)}</th></tr></tfoot>
              </table>
            </div>
            <div className="ledger-note">ط§ظ„ظپط¬ظˆط© = ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© âˆ’ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©. ط§ظ†ط­ط±ط§ظپ ط§ظ„طھظ…ظˆظٹظ† = ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ âˆ’ ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ط¹طھظ…ط¯ط©.</div>
          </div>}
        </section>

        <section className="ledger-sheet monthly-summary-sheet" aria-label="ط§ظ„ظ…ظ„ط®طµ ط§ظ„ط´ظ‡ط±ظٹ ظ„ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ" onDoubleClick={() => setIsMonthlySummaryCollapsed((collapsed) => !collapsed)}>
          <div className={`ledger-titlebar monthly-summary-titlebar${isMonthlySummaryCollapsed ? ' is-collapsed' : ''}`}>
            <div className="monthly-summary-title">
              <button type="button" className="monthly-summary-toggle" aria-expanded={!isMonthlySummaryCollapsed} aria-controls="monthly-summary-content" onClick={() => setIsMonthlySummaryCollapsed((collapsed) => !collapsed)}>
                <span>ظ…ظ„ط®طµ ط´ظ‡ط±ظٹ</span><ChevronDown aria-hidden="true" />
              </button>
              <span>طھط¬ظ…ظٹط¹ ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط§طھ ط­ط³ط¨ ط§ظ„ط´ظ‡ط±</span>
            </div>
            <div className="monthly-summary-controls">
              <span className="ledger-period">{numberFormat.format(monthlyVehicleSummaries.reduce((count, summary) => count + summary.entries.length, 0))} ط­ط±ظƒط©</span>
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
                ariaLabel="ط§ط®طھظٹط§ط± ط´ظ‡ط± ط§ظ„ظ…ظ„ط®طµ"
                portalStyle={monthPickerPortalStyle}
              />}
            </div>
          </div>
          {!isMonthlySummaryCollapsed && <div id="monthly-summary-content" className="ledger-expanded-content">
            <div className="fleet-table-wrap monthly-summary-table-wrap">
              <table className="fleet-table ledger-table monthly-summary-table">
                <thead><tr><th title="ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط©">ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط©</th><th title="ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ">ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ</th><th title="ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط±ظˆظپط§طھ ط§ظ„ط¥ط¶ط§ظپظٹط©">ط§ظ„ظ…طµط±ظˆظپط§طھ ط§ظ„ط¥ط¶ط§ظپظٹط©</th><th title="ط¥ط¬ظ…ط§ظ„ظٹ ظ…طµط±ظˆظپط§طھ ط§ظ„ط³ظٹط§ط±ط©">ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط±ظˆظپط§طھ</th><th title="ط¥ط¬ظ…ط§ظ„ظٹ ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±ط©">ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±</th><th title="ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط§ظ†ط­ط±ط§ظپ">ط§ظ„ط§ظ†ط­ط±ط§ظپ</th><th title="ط¥ط¬ظ…ط§ظ„ظٹ ظƒظ…/ظ„طھط±">ظƒظ…/ظ„طھط±</th></tr></thead>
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
                <tfoot><tr><th>ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ</th><th>{currencyFormat.format(monthlySummaryTotals.fuel)}</th><th>{currencyFormat.format(monthlySummaryTotals.expenses)}</th><th>{currencyFormat.format(monthlySummaryTotals.fuel + monthlySummaryTotals.expenses)}</th><th>{currencyFormat.format(Math.round(monthlySummaryTotals.allowance))}</th><th className={deviationClass(monthlySummaryTotals.deviation)}>{currencyFormat.format(Math.round(monthlySummaryTotals.deviation))}</th><th>{rateFormat.format(monthlySummaryTotals.actualLiters > 0 ? monthlySummaryTotals.distance / monthlySummaryTotals.actualLiters : 0)}</th></tr></tfoot>
              </table>
            </div>
            {monthlyVehicleSummaries.every((summary) => summary.entries.length === 0) && <p className="fleet-empty-state">ظ„ط§ طھظˆط¬ط¯ ظ…طµط±ظˆظپط§طھ ظ…ط³ط¬ظ„ط© ظپظٹ ظ‡ط°ط§ ط§ظ„ط´ظ‡ط±.</p>}
          </div>}
        </section>

        <section className="ledger-sheet deviation-summary-sheet" aria-label="ظ…ظ„ط®طµ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ ط§ظ„ط´ظ‡ط±ظٹط©" onDoubleClick={() => setIsDeviationSummaryCollapsed((collapsed) => !collapsed)}>
          <div className={`ledger-titlebar monthly-summary-titlebar deviation-summary-titlebar${isDeviationSummaryCollapsed ? ' is-collapsed' : ''}`}>
            <div className="monthly-summary-title">
              <button type="button" className="monthly-summary-toggle" aria-expanded={!isDeviationSummaryCollapsed} aria-controls="deviation-summary-content" onClick={() => setIsDeviationSummaryCollapsed((collapsed) => !collapsed)}>
                <span>ظ…ظ„ط®طµ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ</span><ChevronDown aria-hidden="true" />
              </button>
              <span>ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„طھظٹ طھط¬ط§ظˆط² ط§ظ†ط­ط±ط§ظپظ‡ط§ ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ 250 ط®ظ„ط§ظ„ ط§ظ„ظپطھط±ط© ط§ظ„ظ…ط®طھط§ط±ط©</span>
            </div>
            <div className="monthly-summary-controls deviation-summary-controls">
              <div className="deviation-summary-period-controls">
                <span className="ledger-period deviation-summary-count">{numberFormat.format(displayedDeviationSummaries.length)} ط³ظٹط§ط±ط©</span>
              {!isDeviationSummaryCollapsed && <div className="deviation-month-picker deviation-month-multiselect">
                <button
                  type="button"
                  className="ledger-month-select is-active"
                  aria-label="ط§ط®طھظٹط§ط± ط´ظ‡ظˆط± ظ…ظ„ط®طµ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ"
                  aria-haspopup="dialog"
                  aria-expanded={isDeviationSummaryPickerOpen}
                  onClick={() => setIsDeviationSummaryPickerOpen((open) => !open)}
                >
                  {deviationMonthLabel}
                </button>
                {isDeviationSummaryPickerOpen && createPortal(
                  <div
                    className={`deviation-month-modal-backdrop${themeKey === 'dark-premium' ? ' fleet-theme-dark' : ''}`}
                    dir="rtl"
                    style={{ '--ink': theme.ink, '--surface': theme.surface, '--line': theme.line, '--accent': theme.accent, '--fleet-font-scale': fontSizeKey === 'small' ? '.88' : fontSizeKey === 'large' ? '1.12' : '1' } as React.CSSProperties}
                    role="presentation"
                    onMouseDown={(event) => event.target === event.currentTarget && setIsDeviationSummaryPickerOpen(false)}
                  >
                    <div className="deviation-month-multiselect-panel" role="dialog" aria-modal="true" aria-labelledby="deviation-month-picker-title">
                      <div className="deviation-month-multiselect-heading">
                        <div>
                          <h2 id="deviation-month-picker-title">ط§ط®طھظٹط§ط± ط§ظ„ط´ظ‡ظˆط±</h2>
                          <p>ط§ط®طھط± ط­طھظ‰ 3 ط£ط´ظ‡ط± ظ„ط¹ط±ط¶ ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ</p>
                        </div>
                        <button type="button" onClick={() => { setSelectedDeviationMonths([]); setDeviationSummaryVehicleId('all'); }}>ظƒظ„ ط§ظ„ط£ط´ظ‡ط±</button>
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
                        {availableDeviationMonths.length === 0 && <span className="deviation-month-empty">ظ„ط§ طھظˆط¬ط¯ ط£ط´ظ‡ط± ظ…ط³ط¬ظ„ط©.</span>}
                      </div>
                      <div className="deviation-month-modal-actions">
                        <span>{selectedDeviationMonths.length ? `${selectedDeviationMonths.length} ظ…ظ† 3 ط£ط´ظ‡ط±` : 'ظƒظ„ ط§ظ„ط£ط´ظ‡ط± ظ…ط­ط¯ط¯ط©'}</span>
                        <button type="button" className="deviation-month-confirm" onClick={() => setIsDeviationSummaryPickerOpen(false)}>طھظ…</button>
                      </div>
                    </div>
                  </div>,
                  document.body,
                )}
              </div>}
              </div>
              {!isDeviationSummaryCollapsed && <label className="deviation-summary-filter deviation-summary-vehicle-filter"><span>ط§ظ„ط³ظٹط§ط±ط©</span>
                <select value={deviationSummaryVehicleId} onChange={(event) => setDeviationSummaryVehicleId(event.target.value)} aria-label="طھطµظپظٹط© ظ…ظ„ط®طµ ط§ظ„ط§ظ†ط­ط±ط§ظپط§طھ ط­ط³ط¨ ط§ظ„ط³ظٹط§ط±ط©">
                  <option value="all">ظƒظ„ ط§ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظ…طھط¬ط§ظˆط²ط©</option>
                  {displayedDeviationSummaries.map(({ vehicle }) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate}</option>)}
                </select>
              </label>}
            </div>
          </div>
          {!isDeviationSummaryCollapsed && <div id="deviation-summary-content" className="ledger-expanded-content">
            {visibleDeviationSummaries.length > 0 ? <div className="fleet-table-wrap deviation-summary-table-wrap">
              <table className={`fleet-table ledger-table deviation-summary-table${selectedDeviationMonths.length > 0 ? ' has-notes' : ''}`}>
                <thead><tr><th>ط±ظ‚ظ… ط§ظ„ط³ظٹط§ط±ط©</th><th>ط¹ط¯ط¯ ط§ظ„ط­ط±ظƒط§طھ</th><th>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط§ظ†ط­ط±ط§ظپ</th>{selectedDeviationMonths.length > 0 && <th>ظ…ظ„ط§ط­ط¸ط§طھ</th>}</tr></thead>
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
                        {isHiddenFromUsers && <span className="deviation-hidden-label">ظ…ط®ظپظٹ ظ„ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†</span>}
                        <button type="button" className="deviation-visibility-toggle" aria-label={`${isHiddenFromUsers ? 'ط¥ط¸ظ‡ط§ط±' : 'ط¥ط®ظپط§ط،'} ط§ظ†ط­ط±ط§ظپ ط§ظ„ط³ظٹط§ط±ط© ${summary.vehicle.plate} ${isHiddenFromUsers ? 'ظ„ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†' : 'ط¹ظ† ط§ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†'}`} onClick={() => toggleDeviationVehicleVisibility(summary.vehicle.id)}>{isHiddenFromUsers ? 'ط¥ط¸ظ‡ط§ط±' : 'ط¥ط®ظپط§ط،'}</button>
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
                          : <span className="deviation-note-pending">ط§ظ„ط§ظ†ط­ط±ط§ظپ ظ‚ظٹط¯ ط§ظ„ظ…ط±ط§ط¬ط¹ط© ظˆط§ظ„ظپط­طµ</span>}
                        {canEditFleet && selectedDeviationMonths.length === 1 && <button type="button" className="deviation-note-edit" onClick={() => openDeviationNoteEditor(summary.vehicle.id)}>{matchingNotes.length ? 'طھط¹ط¯ظٹظ„' : 'ط¥ط¶ط§ظپط© ظ…ظ„ط§ط­ط¸ط©'}</button>}
                      </div>
                    </td>}
                  </tr>;
                })}</tbody>
                <tfoot><tr><th colSpan={2}>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط§ظ†ط­ط±ط§ظپ ظ„ظ„ط³ظٹط§ط±ط§طھ ط§ظ„ظ…ط¹ط±ظˆط¶ط©</th><th className="ledger-warning">{currencyFormat.format(Math.round(visibleDeviationTotal))}</th>{selectedDeviationMonths.length > 0 && <th />}</tr></tfoot>
              </table>
            </div> : <p className="fleet-empty-state">{deviationSummaries.length === 0 ? 'ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ طھط¬ط§ظˆط² ط§ظ†ط­ط±ط§ظپظ‡ط§ ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ 250 ظپظٹ ظ‡ط°ط§ ط§ظ„ط´ظ‡ط±.' : displayedDeviationSummaries.length === 0 ? 'ظ„ط§ طھظˆط¬ط¯ ط§ظ†ط­ط±ط§ظپط§طھ ط¸ط§ظ‡ط±ط© ظ„ظ„ظ…ط³طھط®ط¯ظ…ظٹظ† ظپظٹ ظ‡ط°ظ‡ ط§ظ„ظپطھط±ط©.' : 'ظ„ط§ طھظˆط¬ط¯ ظ†طھط§ط¦ط¬ ظ„ظ„ط³ظٹط§ط±ط© ط§ظ„ظ…ط­ط¯ط¯ط©.'}</p>}
          </div>}
        </section>
      </>}

      {tab === 'vehicles' && <section className={`fleet-section${selectedSummary ? ' fleet-detail-page' : ''}`}>
        {currentUser.role === 'admin' && <section className={`fleet-global-rate fleet-rate-compact fleet-rate-collapsible${isRateCardExpanded ? ' is-expanded' : ' is-collapsed'}`} aria-label="ط³ط¹ط± ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظˆط­ط¯">
          <button type="button" className="fleet-rate-collapse-toggle" aria-expanded={isRateCardExpanded} onClick={(event) => {
            if (event.detail === 0 || event.detail > 1) setIsRateCardExpanded((expanded) => !expanded);
          }}>
            <span>ط³ط¹ط± ط§ظ„ظ„طھط± ط§ظ„ظ…ط¹طھظ…ط¯</span><strong>{rateFormat.format(fuelAllowanceRate(data))} <small>ط¬ظ†ظٹظ‡ / ظ„طھط±</small></strong><ChevronDown aria-hidden="true" />
          </button>
          {isRateCardExpanded && <>
            <div><strong>ط³ط¹ط± ط§ظ„ظ„طھط± ط§ظ„ظ…ط¹طھظ…ط¯</strong><span>ظٹظڈط·ط¨ظ‚ طھظ„ظ‚ط§ط¦ظٹظ‹ط§ ط¹ظ„ظ‰ ط­ط³ط§ط¨ط§طھ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ</span></div>
            {canEditFleet
              ? !isRateEditorOpen
                ? <button type="button" className="fleet-rate-value" onClick={() => setIsRateEditorOpen(true)}>{rateFormat.format(fuelAllowanceRate(data))} <small>ط¬ظ†ظٹظ‡ / ظ„طھط±</small><b>طھط؛ظٹظٹط±</b></button>
                : <div className="fleet-rate-editor"><label><input aria-label="ط³ط¹ط± ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ط¹طھظ…ط¯ ط¨ط§ظ„ط¬ظ†ظٹظ‡ ظ„ظƒظ„ ظ„طھط±" type="number" min="0.01" step="0.01" value={allowanceRateDraft} onChange={(event) => setAllowanceRateDraft(event.target.value)} /><span>ط¬ظ†ظٹظ‡ / ظ„طھط±</span></label><button type="button" onClick={saveAllowanceRate}>ط­ظپط¸</button><button type="button" className="fleet-rate-cancel" onClick={() => setIsRateEditorOpen(false)}>ط¥ظ„ط؛ط§ط،</button></div>
              : <div className="fleet-rate-value" aria-label="ط³ط¹ط± ط§ظ„ظ„طھط± ط§ظ„ظ…ط¹طھظ…ط¯ ظ„ظ„ظ‚ط±ط§ط،ط© ظپظ‚ط·">{rateFormat.format(fuelAllowanceRate(data))} <small>ط¬ظ†ظٹظ‡ / ظ„طھط±</small></div>}
          </>}
        </section>}
        {selectedSummary ? <>
          <div className="fleet-section-heading fleet-detail-heading">
            <div className="fleet-detail-vehicle-info">
              <span className="fleet-detail-vehicle-icon"><CarFront aria-hidden="true" /></span>
              <div className="fleet-detail-vehicle-copy">
                <h2>{selectedSummary.vehicle.name}</h2>
                <span className="fleet-overline">{selectedSummary.vehicle.plate} آ· {vehicleTypeLabel(selectedSummary.vehicle)}</span>
              </div>
              <div className="fleet-detail-vehicle-controls">
                <label className="fleet-detail-vehicle-switcher">
                  <span>ط§ظ„طھط¨ط¯ظٹظ„ ط¥ظ„ظ‰ ط³ظٹط§ط±ط©</span>
                  <select
                    aria-label="ط§ظ„طھط¨ط¯ظٹظ„ ط¥ظ„ظ‰ ط³ظٹط§ط±ط© ط£ط®ط±ظ‰"
                    value={selectedSummary.vehicle.id}
                    onChange={(event) => setSelectedVehicleId(event.target.value)}
                  >
                    {data.vehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} آ· {vehicleTypeLabel(vehicle)}</option>
                    ))}
                  </select>
                </label>
                <button className="fleet-detail-all-vehicles" type="button" onClick={() => setSelectedVehicleId(null)}>
                  <CarFront size={16} aria-hidden="true" />
                  <span>ط¹ط±ط¶ ظƒظ„ ط§ظ„ط³ظٹط§ط±ط§طھ</span>
                </button>
              </div>
            </div>
            {canEditFleet && <div className="fleet-detail-actions">
              <button className="fleet-button fleet-button-light fleet-icon-action fleet-detail-action-edit" type="button" title="طھط¹ط¯ظٹظ„ ط§ظ„ط³ظٹط§ط±ط©" aria-label="طھط¹ط¯ظٹظ„ ط§ظ„ط³ظٹط§ط±ط©" onClick={() => openVehicleEditor(selectedSummary.vehicle)}><Car size={15} aria-hidden="true" /></button>
              <button className="fleet-button fleet-button-light fleet-icon-action fleet-detail-action-download" type="button" title="طھظ†ط²ظٹظ„ ظ‚ط§ظ„ط¨ ط§ظ„ط³ظٹط§ط±ط©" aria-label="طھظ†ط²ظٹظ„ ظ‚ط§ظ„ط¨ ط§ظ„ط³ظٹط§ط±ط©" onClick={() => void downloadSelectedVehicleTemplate().catch((error: unknown) => setNotice(error instanceof Error ? `طھط¹ط°ط± ط¥ظ†ط´ط§ط، ظ‚ط§ظ„ط¨ ط§ظ„ط³ظٹط§ط±ط©: ${error.message}` : 'طھط¹ط°ط± ط¥ظ†ط´ط§ط، ظ‚ط§ظ„ط¨ ط§ظ„ط³ظٹط§ط±ط©.'))}><Download size={15} aria-hidden="true" /></button>
              <button className="fleet-button fleet-button-light fleet-icon-action fleet-detail-action-upload" type="button" title="ط§ط³طھظٹط±ط§ط¯ ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©" aria-label="ط§ط³طھظٹط±ط§ط¯ ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©" disabled={isImportingVehicleHistory} onClick={() => vehicleHistoryImportRef.current?.click()}><Upload size={15} aria-hidden="true" /></button>
              <input ref={vehicleHistoryImportRef} className="fleet-file-input" type="file" accept=".xlsx,.csv" aria-label="ط§ط®طھط± ظ‚ط§ظ„ط¨ ط§ظ„ط³ظٹط§ط±ط© ظ„ظ„ط§ط³طھظٹط±ط§ط¯" onChange={importSelectedVehicleTemplate} />
              <button className="fleet-button fleet-button-primary fleet-icon-action fleet-detail-action-entry" type="button" title="طھط³ط¬ظٹظ„ طھط¹ط¨ط¦ط©" aria-label="طھط³ط¬ظٹظ„ طھط¹ط¨ط¦ط©" onClick={startEntry}><Plus size={17} aria-hidden="true" /></button>
            </div>}
          </div>
          <section className={`fleet-rate-summary${isRateSummaryExpanded ? ' is-expanded' : ' is-collapsed'}`} aria-label="ظ…ظ„ط®طµ ط§ظ„ظ…ط¹ط¯ظ„ط§طھ">
            <button type="button" className="fleet-rate-summary-toggle" aria-expanded={isRateSummaryExpanded} onClick={() => setIsRateSummaryExpanded((expanded) => !expanded)}>
              <span><Gauge aria-hidden="true" /> ًں“ٹ ظ…ظ„ط®طµ ط§ظ„ظ…ط¹ط¯ظ„ط§طھ <small className="fleet-rate-summary-count">ط¹ط¯ط¯ ط§ظ„ط­ط±ظƒط§طھ: {numberFormat.format(selectedEntries.length)}</small></span>
              <ChevronDown aria-hidden="true" />
            </button>
            {isRateSummaryExpanded && <div className="fleet-rate-summary-content">
            <div className="fleet-rate-summary-grid">
              <article className="fleet-rate-summary-card">
                <Gauge aria-hidden="true" />
                <span>ظ…طھظˆط³ط· ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ</span>
                <strong>{rateFormat.format(selectedAverageRate)} <small>ظƒظ…/ظ„طھط±</small></strong>
              </article>
              <article className="fleet-rate-summary-card is-best">
                <TrendingUp aria-hidden="true" />
                <span>ط£ظپط¶ظ„ ط§ط³طھظ‡ظ„ط§ظƒ</span>
                <strong>{rateFormat.format(selectedBestRate)} <small>ظƒظ…/ظ„طھط±</small></strong>
              </article>
              <article className="fleet-rate-summary-card is-worst">
                <TrendingDown aria-hidden="true" />
                <span>ط£ط³ظˆط£ ط§ط³طھظ‡ظ„ط§ظƒ</span>
                <strong>{rateFormat.format(selectedWorstRate)} <small>ظƒظ…/ظ„طھط±</small></strong>
              </article>
              <article className="fleet-rate-summary-card">
                <MapPinned aria-hidden="true" />
                <span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…ط³ط§ظپط©</span>
                <strong>{numberFormat.format(selectedRateTotals.distance)} <small>ظƒظ…</small></strong>
              </article>
              <article className="fleet-rate-summary-card">
                <Fuel aria-hidden="true" />
                <span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظˆظ‚ظˆط¯ (ظ„طھط±)</span>
                <strong>{numberFormat.format(selectedRateTotals.actualLiters)}</strong>
              </article>
              <article className="fleet-rate-summary-card">
                <Calculator aria-hidden="true" />
                <span>ظ…ط³ط§ظپط© ط§ظ„ط£ط³ط§ط³</span>
                <strong>{numberFormat.format(selectedCalculatedBaseDistance)} <small>ظƒظ…</small></strong>
              </article>
            </div>
            <div className="fleet-rate-summary-insights">
              <section className="fleet-rate-chart-panel" aria-label="ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ط®ظ„ط§ظ„ ط¢ط®ط± ط§ظ„ط­ط±ظƒط§طھ">
                <h4>ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ط®ظ„ط§ظ„ ط¢ط®ط± 12 ط­ط±ظƒط©</h4>
                {chartRateMovements.length
                  ? <div className="fleet-rate-chart" role="img" aria-label={`ظ…ط¹ط¯ظ„ط§طھ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ظ„ط¢ط®ط± ${chartRateMovements.length} ط­ط±ظƒط§طھ`}>
                    {chartRateMovements.map(({ entry, rate }) => (
                      <div className="fleet-rate-chart-item" key={entry.id} title={`${formatDateArabic(entry.date)}: ${rateFormat.format(rate)} ظƒظ…/ظ„طھط±`}>
                        <span className="fleet-rate-chart-value">{rateFormat.format(rate)}</span>
                        <span
                          className={`fleet-rate-chart-bar ${rate > chartAverageRate ? 'is-good' : 'is-poor'}`}
                          style={{ '--rate-bar-height': `${Math.max(4, (rate / chartMaximumRate) * 100)}%` } as React.CSSProperties}
                        />
                        <span className="fleet-rate-chart-date">{entry.date.slice(5)}</span>
                      </div>
                    ))}
                  </div>
                  : <p className="fleet-rate-chart-empty">ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ„ظ‡ط§ ظ…ط¹ط¯ظ„ ط§ط³طھظ‡ظ„ط§ظƒ ظپظٹ ظ‡ط°ظ‡ ط§ظ„ط³ظٹط§ط±ط©.</p>}
              </section>
              <section className="fleet-rate-month-comparison" aria-label="ظ…ظ‚ط§ط±ظ†ط© ظ…ط¹ط¯ظ„ ط§ظ„ط§ط³طھظ‡ظ„ط§ظƒ ط§ظ„ط´ظ‡ط±ظٹ">
                <h4>ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط§ط¶ظٹ ({comparisonMonthLabel(lastMonthStart)}) vs ط§ظ„ط´ظ‡ط± ط§ظ„ط£ط³ط¨ظ‚ ({comparisonMonthLabel(monthBeforeLastStart)})</h4>
                <div className="fleet-rate-month-values">
                  <div><span>ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط§ط¶ظٹ آ· ظƒط§ظ…ظ„</span><strong>{rateFormat.format(lastMonthRateSummary.rate)} <small>ظƒظ…/ظ„طھط±</small></strong></div>
                  <div><span>ط§ظ„ط´ظ‡ط± ط§ظ„ط£ط³ط¨ظ‚ آ· ظƒط§ظ…ظ„</span><strong>{rateFormat.format(monthBeforeLastRateSummary.rate)} <small>ظƒظ…/ظ„طھط±</small></strong></div>
                </div>
                <p className={lastMonthRateSummary.rate === 0 ? 'is-unavailable' : monthlyRateChange === null ? 'is-unavailable' : monthlyRateChange > 0 ? 'is-improved' : monthlyRateChange < 0 ? 'is-declined' : 'is-unchanged'}>
                  {lastMonthRateSummary.rate === 0
                    ? 'ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ…ط³ط¬ظ„ط© ظ„ظ„ط´ظ‡ط± ط§ظ„ظ…ط§ط¶ظٹ'
                    : monthlyRateChange === null
                    ? 'ظ„ط§ طھظˆط¬ط¯ ط¨ظٹط§ظ†ط§طھ ظƒط§ظپظٹط© ظ„ظ„ظ…ظ‚ط§ط±ظ†ط©'
                    : monthlyRateChange > 0
                      ? `طھط­ط³ظ† ${rateFormat.format(monthlyRateChange)}ظھ`
                      : monthlyRateChange < 0
                        ? `طھط¯ظ‡ظˆط± ${rateFormat.format(Math.abs(monthlyRateChange))}ظھ`
                        : 'ظ„ط§ ظٹظˆط¬ط¯ طھط؛ظٹط± ط¹ظ† ط§ظ„ط´ظ‡ط± ط§ظ„ط£ط³ط¨ظ‚'}
                </p>
              </section>
            </div>
            </div>}
          </section>
          {canEditFleet && <div className="fleet-detail-column-tools">
            <div className="entries-column-picker">
              <button type="button" className="fleet-button fleet-button-light entries-column-toggle" aria-expanded={isDetailColumnsPanelOpen} onClick={() => setIsDetailColumnsPanelOpen((open) => !open)}>
                <span aria-hidden="true">âک·</span> ط§ظ„ط£ط¹ظ…ط¯ط©
              </button>
              {isDetailColumnsPanelOpen && <>
                <button type="button" className="entries-column-backdrop" aria-label="ط¥ط؛ظ„ط§ظ‚ ظ‚ط§ط¦ظ…ط© ط§ظ„ط£ط¹ظ…ط¯ط©" onClick={() => setIsDetailColumnsPanelOpen(false)} />
                <div className="entries-column-panel" role="dialog" aria-modal="true" aria-label={`ط£ط¹ظ…ط¯ط© طھظپط§طµظٹظ„ ${selectedSummary.vehicle.name}`}>
                <div className="entries-column-header">
                  <strong>ط§ظ„ط£ط¹ظ…ط¯ط© ط§ظ„ط¸ط§ظ‡ط±ط©</strong>
                  <button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚ ظ‚ط§ط¦ظ…ط© ط§ظ„ط£ط¹ظ…ط¯ط©" onClick={() => setIsDetailColumnsPanelOpen(false)}>أ—</button>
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
                  <button type="button" className="entries-column-reset" onClick={() => setDetailColumnVisibility({ ...defaultDetailColumnVisibility })}>ط¥ط¸ظ‡ط§ط± ط§ظ„ظƒظ„</button>
                  <button type="button" className="entries-column-reset" onClick={() => setDetailColumnVisibility(Object.fromEntries(detailColumns.map(({ key }) => [key, false])) as Record<DetailColumnKey, boolean>)}>ط¥ط®ظپط§ط، ط§ظ„ظƒظ„</button>
                </div>
                </div>
              </>}
            </div>
            <span>ط¥ط¹ط¯ط§ط¯ ط¹ط§ظ… ظ„ظƒظ„ ط§ظ„ط³ظٹط§ط±ط§طھ ظˆظٹظڈط­ظپط¸ طھظ„ظ‚ط§ط¦ظٹظ‹ط§</span>
          </div>}
          <div className="fleet-table-wrap fleet-detail-table-wrap">
            <table className="fleet-table ledger-table fleet-detail-ledger">
              <thead><tr>{visibleDetailColumns.map(({ key, label }) => <th key={key} className={`fleet-detail-column-${key.replace(':', '-')}`}>{label}</th>)}{canEditFleet && <th>ط¥ط¬ط±ط§ط،</th>}</tr></thead>
              <tbody>{selectedEntryDetails.map(({ entry, distance, actualFuelValue, deviation, accumulated, totalCost }) => {
                const liters = litersForEntry(entry, selectedSummary.vehicle);
                const values = new Map<DetailColumnKey, React.ReactNode>([
                  ['documentNumber', entry.documentNumber || 'â€”'],
                  ['date', formatDateArabic(entry.date)],
                  ['driver', entry.driver || selectedSummary.vehicle.driver || 'â€”'],
                  ['route', entry.route || 'â€”'],
                  ['startOdometer', numberFormat.format(entry.startOdometer)],
                  ['currentOdometer', numberFormat.format(entry.currentOdometer)],
                  ['distance', `${numberFormat.format(distance)} ظƒظ…`],
                  ['liters', `${numberFormat.format(liters)} ظ„طھط±`],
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
                      <button type="button" aria-label={`${isCardExpanded ? 'ط·ظٹ' : 'ظپطھط­'} طھظپط§طµظٹظ„ ط­ط±ظƒط© ${entry.documentNumber || formatDateArabic(entry.date)}`} aria-expanded={isCardExpanded} onClick={() => setExpandedMovementCards((current) => {
                        const next = new Set(current);
                        if (next.has(cardKey)) next.delete(cardKey);
                        else next.add(cardKey);
                        return next;
                      })}>
                        <span className="ledger-card-document">ظ…ط³طھظ†ط¯ {entry.documentNumber || 'â€”'}</span>
                        <span className={`ledger-card-deviation ${deviationClass(deviation)}`}>ط§ظ„ط§ظ†ط­ط±ط§ظپ: {currencyFormat.format(deviation)}</span>
                        <ChevronDown aria-hidden="true" />
                      </button>
                    </td>
                    {visibleDetailColumns.map(({ key }) => <td key={key} data-label={detailColumns.find((column) => column.key === key)?.label} className={`fleet-detail-cell-${key.replace(':', '-')}`}>{values.get(key)}</td>)}
                    {canEditFleet && <td className="ledger-actions" data-label="ط¥ط¬ط±ط§ط،"><button type="button" className="entry-edit-button fleet-icon-action" aria-label="طھط¹ط¯ظٹظ„ ط­ط±ظƒط© ط§ظ„ظˆظ‚ظˆط¯" title="طھط¹ط¯ظٹظ„" onClick={() => editEntry(entry)}><Pencil size={15} aria-hidden="true" /><span className="fleet-movement-action-label">طھط¹ط¯ظٹظ„</span></button><button type="button" className="entry-delete-button fleet-icon-action" aria-label="ط­ط°ظپ ط­ط±ظƒط© ط§ظ„ظˆظ‚ظˆط¯" title="ط­ط°ظپ" onClick={() => openDeleteConfirmation(entry)}><Trash2 size={15} aria-hidden="true" /><span className="fleet-movement-action-label">ط­ط°ظپ</span></button></td>}
                  </tr>;
              })}</tbody>
              {selectedEntries.length > 0 && <tfoot><tr>{visibleDetailColumns.map(({ key }) => {
                const totalByColumn = new Map<DetailColumnKey, React.ReactNode>([
                  ['distance', `${numberFormat.format(selectedSummary.distance)} ظƒظ…`],
                  ['liters', `${numberFormat.format(selectedSummary.liters)} ظ„طھط±`],
                  ['allowance', numberFormat.format(Math.round(selectedFuelTotals.allowance))],
                  ['actual', numberFormat.format(Math.round(selectedFuelTotals.actual))],
                  ['deviation', numberFormat.format(Math.round(selectedFuelTotals.deviation))],
                  ['rate', rateFormat.format(totalKmPerLiter)],
                  ...expenseFields.map((field) => [`expense:${field.key}`, numberFormat.format(selectedEntries.reduce((sum, entry) => sum + (entry.expenses?.[field.key] || 0), 0))] as const),
                  ['totalCost', numberFormat.format(Math.round(selectedSummary.cost))],
                ]);
                const labelColumn = visibleDetailColumns.find(({ key: visibleKey }) => ['documentNumber', 'date', 'driver', 'route', 'startOdometer', 'currentOdometer'].includes(visibleKey))?.key || visibleDetailColumns[0]?.key;
                return <th key={key}>{key === labelColumn && <strong>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط³ظٹط§ط±ط©</strong>}{totalByColumn.get(key) && <div>{totalByColumn.get(key)}</div>}</th>;
              })}{canEditFleet && <th />}</tr></tfoot>}
            </table>
            {selectedEntries.length > 0 && <div className="fleet-detail-mobile-total" aria-label="ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط³ظٹط§ط±ط©">
              <strong>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط³ظٹط§ط±ط©</strong>
              <span>ط§ظ„ظ…ط³ط§ظپط©<strong>{numberFormat.format(selectedSummary.distance)} ظƒظ…</strong></span>
              <span>ط§ظ„ظˆظ‚ظˆط¯<strong>{numberFormat.format(selectedSummary.liters)} ظ„طھط±</strong></span>
              <span>ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±<strong>{numberFormat.format(selectedFuelTotals.allowance)} ط¬ظ†ظٹظ‡</strong></span>
              <span>ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ<strong>{numberFormat.format(selectedFuelTotals.actual)} ط¬ظ†ظٹظ‡</strong></span>
              <span>ط§ظ„ط§ظ†ط­ط±ط§ظپ<strong>{numberFormat.format(selectedFuelTotals.deviation)} ط¬ظ†ظٹظ‡</strong></span>
              <span>ط§ظ„ظ…ط¹ط¯ظ„ ط§ظ„ط­ظ‚ظٹظ‚ظٹ<strong>{rateFormat.format(totalKmPerLiter)} ظƒظ…/ظ„طھط±</strong></span>
              <span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„طھظƒظ„ظپط©<strong>{numberFormat.format(selectedSummary.cost)} ط¬ظ†ظٹظ‡</strong></span>
            </div>}
            {selectedEntries.length === 0 && <p className="fleet-empty-state">ظ„ط§ طھظˆط¬ط¯ ظ…طµط±ظˆظپط§طھ ظ…ط³ط¬ظ„ط© ظ„ظ‡ط°ظ‡ ط§ظ„ط³ظٹط§ط±ط© ط¨ط¹ط¯.</p>}
          </div>
        </> : <>
          <div className="fleet-section-heading fleet-vehicles-heading">
            <div><h2>ط³ظٹط§ط±ط§طھ ط§ظ„ط´ط±ط§ظƒط©</h2></div>
            {canEditFleet && <div className="fleet-vehicle-actions">
              <button className="fleet-button fleet-button-light fleet-vehicle-action-icon fleet-download-vehicle-action" type="button" title="طھظ†ط²ظٹظ„ ظ‚ط§ظ„ط¨ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ" aria-label="طھظ†ط²ظٹظ„ ظ‚ط§ظ„ط¨ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ" onClick={() => void downloadAllVehicleTemplate().catch((error: unknown) => { setNoticeIsError(true); setNotice(error instanceof Error ? `طھط¹ط°ط± طھظ†ط²ظٹظ„ ظ‚ط§ظ„ط¨ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ: ${error.message}` : 'طھط¹ط°ط± طھظ†ط²ظٹظ„ ظ‚ط§ظ„ط¨ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ.'); })}><Download size={15} strokeWidth={2} aria-hidden="true" /></button>
                <button className="fleet-button fleet-button-light fleet-vehicle-action-icon fleet-import-vehicle-action" type="button" title={isImportingAllVehicleData ? 'ط¬ط§ط±ظٹ ط§ط³طھظٹط±ط§ط¯ ط§ظ„ط³ظٹط§ط±ط§طھ' : 'ط§ط³طھظٹط±ط§ط¯ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ'} aria-label={isImportingAllVehicleData ? 'ط¬ط§ط±ظٹ ط§ط³طھظٹط±ط§ط¯ ط§ظ„ط³ظٹط§ط±ط§طھ' : 'ط§ط³طھظٹط±ط§ط¯ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ'} disabled={isImportingAllVehicleData} onClick={() => allVehiclesImportRef.current?.click()}>{isImportingAllVehicleData ? <RefreshCw size={15} strokeWidth={2} aria-hidden="true" /> : <Upload size={15} strokeWidth={2} aria-hidden="true" />}</button>
                <input ref={allVehiclesImportRef} className="fleet-file-input" type="file" accept=".xlsx" aria-label="ط§ط®طھط± ظ‚ط§ظ„ط¨ ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ ظ„ظ„ط§ط³طھظٹط±ط§ط¯" onChange={importAllVehicleTemplate} />
              <button className="fleet-button fleet-button-primary fleet-vehicle-action-icon fleet-add-vehicle-action" type="button" title="ط¥ط¶ط§ظپط© ط³ظٹط§ط±ط©" aria-label="ط¥ط¶ط§ظپط© ط³ظٹط§ط±ط©" onClick={() => setVehicleDialog(true)}><CarFront size={15} strokeWidth={2} aria-hidden="true" /><Plus className="fleet-add-vehicle-plus" size={11} strokeWidth={3} aria-hidden="true" /></button>
            </div>}
          </div>
          {canEditFleet && <div className="fleet-vehicle-type-colors" aria-label="ط£ظ„ظˆط§ظ† ط£ظ†ظˆط§ط¹ ط§ظ„ط³ظٹط§ط±ط§طھ">
            <span className="fleet-vehicle-type-colors-title">ط£ظ„ظˆط§ظ† ط£ظ†ظˆط§ط¹ ط§ظ„ط³ظٹط§ط±ط§طھ</span>
            <div className="fleet-vehicle-type-color-options">
              {vehicleTypeOptions.map(({ value, label }) => <label className="fleet-vehicle-type-color-option" key={value}>
                <input
                  type="color"
                  aria-label={`طھط؛ظٹظٹط± ظ„ظˆظ† ${label}`}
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
            <small>طھط¸ظ‡ط± ط§ظ„ط£ظ„ظˆط§ظ† ط§ظ„ظ…ط­ط¯ط¯ط© ط¹ظ„ظ‰ ط§ظ„ط³ظٹط§ط±ط§طھ ظ„ط¬ظ…ظٹط¹ ط§ظ„ظ…ط³طھط®ط¯ظ…ظٹظ†طŒ ظˆطھظڈط­ظپط¸ طھظ„ظ‚ط§ط¦ظٹظ‹ط§.</small>
          </div>}
          <div className="fleet-vehicle-grid">{summaries.map((summary) => {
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
                <button type="button" className="fleet-vehicle-summary-toggle" aria-label={`ط§ظپطھط­ طھظپط§طµظٹظ„ ط§ظ„ط³ظٹط§ط±ط© ${vehicle.plate} ط¨ط§ظ„ظ†ظ‚ط± ظ…ط±طھظٹظ†`} onClick={(event) => event.stopPropagation()} onDoubleClick={() => setSelectedVehicleId(vehicle.id)}>
                  <span className="fleet-car-icon"><VehicleIcon size={25} strokeWidth={2.1} aria-hidden="true" /></span>
                  <span className="fleet-vehicle-summary-copy"><strong>{vehicle.plate}</strong><small>{vehicle.name}</small></span>
                </button>
                {canEditFleet && <button type="button" className="fleet-vehicle-edit-icon" aria-label={`طھط¹ط¯ظٹظ„ ط§ظ„ط³ظٹط§ط±ط© ${vehicle.name}`} title="طھط¹ط¯ظٹظ„ ط§ظ„ط³ظٹط§ط±ط©" onClick={() => openVehicleEditor(vehicle)}><Settings size={14} strokeWidth={2.2} aria-hidden="true" /></button>}
                <span className="fleet-vehicle-summary-spacer" />
                {Math.abs(deviation) >= 0.5 && <span className={`fleet-gap ${deviation > 250 ? 'gap-high' : deviation < 0 ? 'gap-low' : 'gap-normal'}`}>ط§ظ„ط§ظ†ط­ط±ط§ظپ: {currencyFormat.format(deviation)}</span>}
              </div>
              {isExpanded && <div className="fleet-vehicle-expanded" id={`vehicle-card-details-${vehicle.id}`}>
                <div className="fleet-vehicle-data"><span>ط§ظ„ط³ط§ط¦ظ‚<strong>{vehicle.driver || 'ط؛ظٹط± ظ…ط­ط¯ط¯'}</strong></span><span>ظ…ط¹ط¯ظ„ ط§ظ„ظ„طھط±ط§طھ<strong>{numberFormat.format(vehicleFuelRate(vehicle))} ظ„طھط± / {numberFormat.format(vehicleDistanceBase(vehicle))} ظƒظ…</strong></span><span>ط§ظ„ط¹ط¯ط§ط¯ ط§ظ„ط­ط§ظ„ظٹ<strong>{numberFormat.format(lastOdometer)} ظƒظ…</strong></span><span className="fleet-fixed-reading">{canEditFleet ? <label>ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©<input type="number" min="0" value={openingOdometerDrafts[vehicle.id] ?? String(vehicle.openingOdometer)} aria-label={`ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ظ„ظ€ ${vehicle.name}`} onChange={(event) => setOpeningOdometerDrafts((current) => ({ ...current, [vehicle.id]: event.target.value }))} /><button type="button" onClick={() => saveOpeningOdometer(vehicle, entries.length)}>ط­ظپط¸ ط§ظ„ظ‚ط±ط§ط،ط©</button></label> : <>ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©<strong>{numberFormat.format(vehicle.openingOdometer)} ظƒظ…</strong></>}</span><span>ط§ظ„ظ…ط³ط§ظپط© ط§ظ„ظ…ط³ط¬ظ„ط©<strong>{numberFormat.format(distance)} ظƒظ…</strong></span><span>ظƒظ…/ظ„طھط± ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ<strong>{rateFormat.format(kmPerLiter)}</strong></span><span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط§ظ†ط­ط±ط§ظپ<strong className={`fleet-gap${deviation > 250 ? ' gap-high' : deviation < 0 ? ' gap-low' : ''}`}>{currencyFormat.format(deviation)}</strong></span><span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„طھظƒظ„ظپط©<strong>{currencyFormat.format(cost)}</strong></span></div>
                <div className="fleet-card-actions"><button type="button" className="fleet-open-details" onClick={() => setSelectedVehicleId(vehicle.id)}>ط¹ط±ط¶ طھظپط§طµظٹظ„ ط§ظ„ط³ظٹط§ط±ط© <span aria-hidden="true">â†گ</span></button></div>
              </div>}
            </article>;
          })}</div>
        </>}
      </section>}

      {tab === 'entries' && canAccessEntries && <section className="fleet-section fleet-entry-screen">
        <div className="fleet-section-heading entries-page-heading"><div><span className="fleet-overline">ط­ط±ظƒط§طھ ط§ظ„ظˆظ‚ظˆط¯ ظˆط§ظ„ظ…طµط±ظˆظپط§طھ</span><div className="entries-page-title"><h2>ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©</h2>{canEditFleet && <button type="button" className="fleet-clear-entries-heading" aria-label="ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ" title="ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ" disabled={data.entries.length === 0 || !cloudLoaded || isClearingAllEntries} onClick={() => {
          setClearEntriesConfirmationPassword('');
          setClearEntriesMode('all');
          setClearEntriesMonth(dateInputValue(new Date()).slice(0, 7));
          setIsClearEntriesMonthPickerOpen(false);
          setIsClearEntriesConfirmationOpen(true);
        }}><Trash2 size={14} aria-hidden="true" /></button>}</div></div><span className="entries-count">ط¹ط±ط¶ ط¢ط®ط± {latestEntries.length} ظ…ظ† {data.entries.length} ط­ط±ظƒط©</span></div>
        <div className="doc-summary-card">
          <div className="doc-summary-item"><span className="doc-summary-label">ط¢ط®ط± ط±ظ‚ظ… ظ…ط³طھظ†ط¯</span><strong className="doc-summary-value">{data.entries[0]?.documentNumber || 'â€”'}</strong></div>
          <div className="doc-summary-item"><span className="doc-summary-label">ط§ظ„ظ…ط³طھظ†ط¯ ط§ظ„ط³ط§ط¨ظ‚</span><strong className="doc-summary-value">{data.entries[1]?.documentNumber || 'â€”'}</strong></div>
        </div>
        <div className="entries-actions">
          {canEditFleet && <>
            <button className="fleet-button fleet-button-primary fleet-icon-button" type="button" aria-label="طھط³ط¬ظٹظ„ طھط¹ط¨ط¦ط©" title="طھط³ط¬ظٹظ„ طھط¹ط¨ط¦ط©" onClick={() => startEntry()}><Fuel size={19} aria-hidden="true" /></button>
            <button className="fleet-button fleet-button-light fleet-icon-button" type="button" aria-label="ط¥ط¶ط§ظپط© طµظٹط§ظ†ط©" title="ط¥ط¶ط§ظپط© طµظٹط§ظ†ط©" onClick={openMaintenanceDialog}><Wrench size={18} aria-hidden="true" /></button>
          </>}
          <button className="fleet-button fleet-button-light fleet-icon-button driver-settlement-open" type="button" aria-label="طھطµظپظٹط© ط¹ظ‡ط¯ط© ط³ط§ط¦ظ‚" title="طھطµظپظٹط© ط¹ظ‡ط¯ط© ط³ط§ط¦ظ‚" onClick={() => {
            setDriverSettlementDriver(driverSettlementDrivers[0] || '');
            setDriverSettlementFromDraft(formatEntryDateInput(driverSettlementFrom));
            setDriverSettlementToDraft(formatEntryDateInput(driverSettlementTo));
            setIsDriverSettlementOpen(true);
          }}><ClipboardList size={18} aria-hidden="true" /></button>
          <button className="fleet-button fleet-button-light fleet-icon-button" type="button" aria-label="طھطµط¯ظٹط± Excel" title="طھطµط¯ظٹط± Excel" onClick={() => void exportExcel()}><svg className="excel-export-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.75h9l5 5v13.5H5z" fill="#fff" stroke="#217346" strokeWidth="1.5" strokeLinejoin="round" /><path d="M14 2.75v5h5" fill="#d9f0e2" stroke="#217346" strokeWidth="1.5" strokeLinejoin="round" /><path d="M2 8h11v12H2z" rx="1.5" fill="#217346" /><path d="m5 11 5 6m0-6-5 6" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" /></svg></button>
          <div className="entries-column-picker">
            <button
              className="fleet-button fleet-button-light entries-column-toggle"
              type="button"
              aria-expanded={isEntryColumnsPanelOpen}
              aria-haspopup="dialog"
              onClick={() => setIsEntryColumnsPanelOpen((open) => !open)}
            >
              <Settings size={16} aria-hidden="true" /> ط§ظ„ط£ط¹ظ…ط¯ط©
            </button>
            {isEntryColumnsPanelOpen && <>
              <button type="button" className="entries-column-backdrop" aria-label="ط¥ط؛ظ„ط§ظ‚ ظ‚ط§ط¦ظ…ط© ط§ظ„ط£ط¹ظ…ط¯ط©" onClick={() => setIsEntryColumnsPanelOpen(false)} />
              <div className="entries-column-panel" role="dialog" aria-modal="true" aria-label="ط¥ط¸ظ‡ط§ط± ظˆط¥ط®ظپط§ط، ط£ط¹ظ…ط¯ط© ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©">
              <div className="entries-column-header">
                <strong>ط§ظ„ط£ط¹ظ…ط¯ط© ط§ظ„ط¸ط§ظ‡ط±ط©</strong>
                <button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚ ظ‚ط§ط¦ظ…ط© ط§ظ„ط£ط¹ظ…ط¯ط©" onClick={() => setIsEntryColumnsPanelOpen(false)}>أ—</button>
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
                <button type="button" className="entries-column-reset" onClick={() => setEntryColumnVisibility(defaultEntryColumnVisibility)}>ط¥ط¸ظ‡ط§ط± ط§ظ„ظƒظ„</button>
                <button type="button" className="entries-column-reset" onClick={() => setEntryColumnVisibility(Object.fromEntries(entryColumns.map(({ key }) => [key, false])) as Record<EntryColumnKey, boolean>)}>ط¥ط®ظپط§ط، ط§ظ„ظƒظ„</button>
              </div>
              </div>
            </>}
          </div>
        </div>
        <div className="fleet-table-wrap"><table className="fleet-table fleet-entry-table" style={{ '--entries-table-min-width': `${Math.max(520, visibleEntryColumns.length * 115 + (canEditFleet ? 100 : 0))}px` } as React.CSSProperties}><thead><tr>{visibleEntryColumns.map(({ key, label }) => <th key={key}>{label}</th>)}{canEditFleet && <th>ط¥ط¬ط±ط§ط،</th>}</tr></thead><tbody>
          {latestEntries.map((entry) => {
            const vehicle = data.vehicles.find((item) => item.id === entry.vehicleId);
            const distance = Math.max(0, entry.currentOdometer - entry.startOdometer);
            const expected = vehicle ? litersForDistance(vehicle, distance) : 0;
            const liters = litersForEntry(entry, vehicle);
            const deviation = entryDeviation(entry, fuelAllowanceRate(data), liters);
            const cells: Record<EntryColumnKey, React.ReactNode> = {
              date: formatDateArabic(entry.date),
              documentNumber: entry.documentNumber || 'â€”',
              vehicle: <><strong>{vehicle?.name || 'ط³ظٹط§ط±ط© ظ…ط­ط°ظˆظپط©'}</strong><small>{vehicle?.plate}</small></>,
              startOdometer: numberFormat.format(entry.startOdometer),
              currentOdometer: numberFormat.format(entry.currentOdometer),
              distance: `${numberFormat.format(distance)} ظƒظ…`,
              expectedFuel: `${numberFormat.format(expected)} ظ„طھط±`,
              fuel: `${numberFormat.format(liters)} ظ„طھط±`,
              deviation: <td className={deviationClass(deviation)}>{currencyFormat.format(deviation)}</td>,
              totalCost: currencyFormat.format(entryTotalCost(entry)),
            };
            const cardKey = `entry:${entry.id}`;
            const isCardExpanded = expandedMovementCards.has(cardKey);
            return <tr key={entry.id} className={`fleet-vehicle-tone${isCardExpanded ? ' is-card-expanded' : ''}`} style={vehicleToneStyle(entry.vehicleId, data.vehicles, normalizeVehicleTypeColors(data.vehicleTypeColors))}>
              <td className="ledger-card-summary">
                <button type="button" aria-label={`${isCardExpanded ? 'ط·ظٹ' : 'ظپطھط­'} طھظپط§طµظٹظ„ ط­ط±ظƒط© ${entry.documentNumber || formatDateArabic(entry.date)}`} aria-expanded={isCardExpanded} onClick={() => setExpandedMovementCards((current) => {
                  const next = new Set(current);
                  if (next.has(cardKey)) next.delete(cardKey);
                  else next.add(cardKey);
                  return next;
                })}>
                  <span className="ledger-card-document">ظ…ط³طھظ†ط¯ {entry.documentNumber || 'â€”'}</span>
                  <span className={`ledger-card-deviation ${deviationClass(deviation)}`}>ط§ظ„ط§ظ†ط­ط±ط§ظپ: {currencyFormat.format(deviation)}</span>
                  <ChevronDown aria-hidden="true" />
                </button>
              </td>
              {visibleEntryColumns.map(({ key }) => key === 'deviation'
                ? <React.Fragment key={key}>{React.cloneElement(cells[key] as React.ReactElement, { 'data-label': entryColumns.find((column) => column.key === key)?.label })}</React.Fragment>
                : <td key={key} data-label={entryColumns.find((column) => column.key === key)?.label}>{cells[key]}</td>)}
              {canEditFleet && <td className="ledger-actions" data-label="ط¥ط¬ط±ط§ط،"><button type="button" className="entry-edit-button fleet-icon-action" aria-label="طھط¹ط¯ظٹظ„ ط­ط±ظƒط© ط§ظ„ظˆظ‚ظˆط¯" title="طھط¹ط¯ظٹظ„" onClick={() => editEntry(entry)}><Pencil size={15} aria-hidden="true" /><span className="fleet-movement-action-label">طھط¹ط¯ظٹظ„</span></button><button type="button" className="entry-delete-button fleet-icon-action" aria-label="ط­ط°ظپ ط­ط±ظƒط© ط§ظ„ظˆظ‚ظˆط¯" title="ط­ط°ظپ" onClick={() => openDeleteConfirmation(entry)}><Trash2 size={15} aria-hidden="true" /><span className="fleet-movement-action-label">ط­ط°ظپ</span></button></td>}
            </tr>;
          })}
          {latestEntries.length === 0 && <tr><td colSpan={visibleEntryColumns.length + (canEditFleet ? 1 : 0)} className="entries-pagination-empty">ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ…ط³ط¬ظ„ط©.</td></tr>}
        </tbody></table></div>
      </section>}

      <footer className="fleet-footer"><div className="floating-text"><span><strong style={{ color: '#e67e22' }}>ظ…ط±ط§ظ‚ط¨ط©</strong> <strong style={{ color: '#2980b9' }}>ط³ظٹط§ط±ط§طھ</strong> <strong style={{ color: '#27ae60' }}>ط´ط±ظƒط©</strong> <strong style={{ color: '#c0392b' }}>ط£ط¨ظˆ ط؛ط§ظ„ظٹ</strong></span></div></footer>

      {!entryDialog && <nav className="fleet-mobile-nav" aria-label="ط§ظ„طھظ†ظ‚ظ„ ط§ظ„ط±ط¦ظٹط³ظٹ">
        {[
          { key: 'home' as const, label: 'ط§ظ„ط±ط¦ظٹط³ظٹط©', Icon: Home },
          { key: 'overview' as const, label: 'ظ†ط¸ط±ط© ط¹ط§ظ…ط©', Icon: LayoutDashboard },
          { key: 'vehicles' as const, label: 'ط§ظ„ط³ظٹط§ط±ط§طھ', Icon: Car },
          { key: 'entries' as const, label: 'ط§ظ„طھط¹ط¨ط¦ط©', Icon: Fuel },
          { key: 'routes' as const, label: 'GPS', Icon: MapPinned },
        ].map(({ key, Icon }) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'is-active' : ''}
            aria-current={tab === key ? 'page' : undefined}
            aria-label={key === 'overview' ? 'ظ†ط¸ط±ط© ط¹ط§ظ…ط©' : key === 'home' ? 'ط§ظ„ط±ط¦ظٹط³ظٹط©' : key === 'vehicles' ? 'ط§ظ„ط³ظٹط§ط±ط§طھ' : key === 'routes' ? 'GPS' : 'ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©'}
            title={key === 'overview' ? 'ظ†ط¸ط±ط© ط¹ط§ظ…ط©' : key === 'home' ? 'ط§ظ„ط±ط¦ظٹط³ظٹط©' : key === 'vehicles' ? 'ط§ظ„ط³ظٹط§ط±ط§طھ' : key === 'routes' ? 'GPS' : 'ط³ط¬ظ„ ط§ظ„طھط¹ط¨ط¦ط©'}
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
            <div><span className="fleet-overline">ظ…ظ„ط§ط­ط¸ط© ط´ظ‡ط±ظٹط© آ· {editingDeviationNote.month}</span><h2 id="deviation-note-title">ظ…ظ„ط§ط­ط¸ط© ط§ظ„ط§ظ†ط­ط±ط§ظپ</h2></div>
            <button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚" onClick={() => setEditingDeviationNote(null)}>أ—</button>
          </div>
          <dl className="deviation-note-vehicle">
            <div><dt>ط§ظ„ط³ظٹط§ط±ط©</dt><dd>{editingDeviationVehicle.name}</dd></div>
            <div><dt>ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©</dt><dd>{editingDeviationVehicle.plate}</dd></div>
            <div><dt>ط§ظ„ط³ط§ط¦ظ‚</dt><dd>{editingDeviationVehicle.driver || 'ط؛ظٹط± ظ…ط­ط¯ط¯'}</dd></div>
          </dl>
          <label className="deviation-note-input">ط§ظ„ظ…ظ„ط§ط­ط¸ط©
            <textarea autoFocus rows={5} value={deviationNoteDraft} onChange={(event) => setDeviationNoteDraft(event.target.value)} placeholder="ط§ظƒطھط¨ ظ…ظ„ط§ط­ط¸ط© ظ‡ط°ط§ ط§ظ„ط´ظ‡ط±..." />
          </label>
          {deviationNotes[editingDeviationNote.month]?.[editingDeviationNote.vehicleId] && <p className="deviation-note-created">
            طھط§ط±ظٹط® ط§ظ„ط¥ظ†ط´ط§ط،: {new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(deviationNotes[editingDeviationNote.month][editingDeviationNote.vehicleId].createdAt))}
          </p>}
          <div className="deviation-note-actions">
            <button type="button" className="fleet-button" onClick={() => setEditingDeviationNote(null)}>ط¥ظ„ط؛ط§ط،</button>
            <button type="submit" className="fleet-button fleet-button-primary">ط­ظپط¸ ط§ظ„ظ…ظ„ط§ط­ط¸ط©</button>
          </div>
        </form>
      </div>}

      {vehicleDialog && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setVehicleDialog(false)}><form className="fleet-modal" onSubmit={saveVehicle}><div className="fleet-modal-title"><div><span className="fleet-overline">ط¨ظٹط§ظ†ط§طھ ط§ظ„ظ…ط±ظƒط¨ط©</span><h2>{editingVehicleId ? 'طھط¹ط¯ظٹظ„ ط¨ظٹط§ظ†ط§طھ ط§ظ„ط³ظٹط§ط±ط©' : 'ط¥ط¶ط§ظپط© ط³ظٹط§ط±ط©'}</h2></div><button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚" onClick={() => { setVehicleDialog(false); setEditingVehicleId(null); }}>أ—</button></div><label>ظ†ظˆط¹ ط§ظ„ط³ظٹط§ط±ط©<select required value={vehicleForm.vehicleType} onChange={(event) => { if (isVehicleType(event.target.value)) setVehicleForm({ ...vehicleForm, vehicleType: event.target.value }); }}>{vehicleTypeOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label><label>ط§ط³ظ… ط§ظ„ط³ظٹط§ط±ط©<input required value={vehicleForm.name} onChange={(event) => setVehicleForm({ ...vehicleForm, name: event.target.value })} placeholder="ظ…ط«ط§ظ„: طھظˆظٹظˆطھط§ ظ‡ط§ظٹظ„ظˆظƒط³" /></label><label>ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©<input required value={vehicleForm.plate} onChange={(event) => setVehicleForm({ ...vehicleForm, plate: event.target.value })} /></label><label>ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚<input value={vehicleForm.driver} onChange={(event) => setVehicleForm({ ...vehicleForm, driver: event.target.value })} /></label><div className="fleet-form-row"><label>ط¨ط¯ط§ظٹط© ط§ظ„ط¹ط¯ط§ط¯<input required type="number" min="0" value={vehicleForm.openingOdometer} onChange={(event) => setVehicleForm({ ...vehicleForm, openingOdometer: event.target.value })} /></label><label>ط§ظ„ظ„طھط±ط§طھ ط§ظ„ظ…ط­ط¯ط¯ط©<input required type="number" min="0.1" step="0.1" value={vehicleForm.kmPerLiter} onChange={(event) => setVehicleForm({ ...vehicleForm, kmPerLiter: event.target.value })} /></label></div><div className="fleet-form-row"><label>ظ…ط³ط§ظپط© ط§ظ„ط£ط³ط§ط³ ط¨ط§ظ„ظƒظٹظ„ظˆظ…طھط±<input required type="number" min="1" step="1" value={vehicleForm.distanceBaseKm} onChange={(event) => setVehicleForm({ ...vehicleForm, distanceBaseKm: event.target.value })} /></label><span className="fleet-rate-help">ط§ظ„ظ…ط¹ط§ط¯ظ„ط©: ط§ظ„ظپط¬ظˆط© أ· ظ…ط³ط§ظپط© ط§ظ„ط£ط³ط§ط³ أ— ط§ظ„ظ„طھط±ط§طھ</span></div><button className="fleet-button fleet-button-primary fleet-submit" type="submit">{editingVehicleId ? 'ط­ظپط¸ ط§ظ„طھط¹ط¯ظٹظ„' : 'ط­ظپط¸ ط§ظ„ط³ظٹط§ط±ط©'}</button></form></div>}

      {maintenanceDialog && <div className="fleet-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setMaintenanceDialog(false)}>
        <form className="fleet-modal" onSubmit={saveMaintenance}>
          <div className="fleet-modal-title"><div><span className="fleet-overline">ظ…طµط±ظˆظپ ظ…ط³طھظ‚ظ„</span><h2>ط¥ط¶ط§ظپط© طµظٹط§ظ†ط©</h2></div><button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚" onClick={() => setMaintenanceDialog(false)}>أ—</button></div>
          <label>ط§ظ„ط³ظٹط§ط±ط©<input type="search" value={maintenanceVehicleSearch} onChange={(event) => updateMaintenanceVehicleSearch(event.target.value)} placeholder="ط§ط¨ط­ط« ط¨ط§ظ„ط§ط³ظ… ط£ظˆ ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©" /><select required value={visibleMaintenanceVehicleId} onChange={(event) => setMaintenanceForm((current) => ({ ...current, vehicleId: event.target.value }))}>
            {maintenanceDropdownVehicles.length
              ? <>{!visibleMaintenanceVehicleId && <option value="" disabled>{normalizedMaintenanceSearch ? 'ط§ط®طھط± ط³ظٹط§ط±ط© ظ…ظ† ط§ظ„ظ†طھط§ط¦ط¬' : 'ط§ط®طھط± ط³ظٹط§ط±ط©'}</option>}{maintenanceDropdownVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} آ· {vehicle.name}</option>)}</>
              : <option value="" disabled>{data.vehicles.length ? 'ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ ظ…ط·ط§ط¨ظ‚ط©' : 'ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ'}</option>}
          </select></label>
          <div className="maintenance-amount-field">
            <label className="entry-field-label" htmlFor="maintenance-amount-input">ظ…ط¨ظ„ط؛ ط§ظ„طµظٹط§ظ†ط© ط¨ط§ظ„ط¬ظ†ظٹظ‡</label>
            <div className="entry-amount-total"><span>ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ</span><output aria-live="polite">{numberFormat.format(parseAmountExpression(maintenanceForm.amount) ?? 0)}</output></div>
            <div className="entry-amount-entry"><input id="maintenance-amount-input" dir="ltr" type="text" inputMode="decimal" value={maintenanceForm.amountDraft} onChange={(event) => setMaintenanceForm((current) => ({ ...current, amountDraft: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addMaintenanceAmount(); } }} placeholder="ط£ط¯ط®ظ„ ظ…ط¨ظ„ط؛ظ‹ط§" /><button type="button" className="entry-amount-add" onClick={addMaintenanceAmount}>ط¥ط¶ط§ظپط©</button></div>
            <div className="entry-amount-list" aria-label="ظ…ط¨ط§ظ„ط؛ ط§ظ„طµظٹط§ظ†ط© ط§ظ„ظ…ط¶ط§ظپط©">{splitAmountExpression(maintenanceForm.amount).map((amount, index) => <span className="entry-amount-chip" key={`${amount}-${index}`}><span dir="ltr">{amount}</span><button type="button" aria-label={`ط­ط°ظپ ظ…ط¨ظ„ط؛ ط§ظ„طµظٹط§ظ†ط© ${amount}`} onClick={() => removeMaintenanceAmount(index)}>أ—</button></span>)}</div>
          </div>
          <p className="maintenance-entry-help">ط³ظٹظڈط¶ط§ظپ ط§ظ„ظ…ط¨ظ„ط؛ ط¥ظ„ظ‰ ط¨ظ†ط¯ ط§ظ„طµظٹط§ظ†ط© ظپظٹ ط¢ط®ط± ط³ط¬ظ„ ظ„ظ„ط³ظٹط§ط±ط© ط§ظ„ظ…ط®طھط§ط±ط©.</p>
          <button className="fleet-button fleet-button-primary fleet-submit" type="submit" disabled={!data.vehicles.length}>ط­ظپط¸ ط§ظ„طµظٹط§ظ†ط©</button>
        </form>
      </div>}

      {entryDialog && <section className="fleet-entry-page" aria-label="طµظپط­ط© طھط³ط¬ظٹظ„ ط­ط±ظƒط© ط§ظ„ظ…طµط±ظˆظپط§طھ">
        <form className="fleet-modal fleet-entry-modal" noValidate onSubmit={saveEntry} onChange={() => { entryDraftSuppressedRef.current = false; if (entryFormError) setEntryFormError(''); }}>
          <header className="entry-form-header">
            <h2>{editingEntryId ? 'طھط¹ط¯ظٹظ„ ط­ط±ظƒط© ظ…ط³ط¬ظ„ط©' : 'طھط³ط¬ظٹظ„ طھط¹ط¨ط¦ط© ط¬ط¯ظٹط¯ط©'}</h2>
            <button type="button" className="entry-page-back" aria-label="ط±ط¬ظˆط¹" title="ط±ط¬ظˆط¹" onClick={closeEntryPage}><ArrowLeft size={20} aria-hidden="true" /></button>
          </header>
          {/* ط²ط± ط§ظ„طھط¨ط¯ظٹظ„ */}
          <div className="entry-mode-toggle">
            <button type="button" className={entryMode === 'quick' ? 'is-active' : ''} onClick={() => setEntryMode('quick')}>ط¥ط¯ط®ط§ظ„ ط³ط±ظٹط¹</button>
            <button type="button" className={entryMode === 'full' ? 'is-active' : ''} onClick={() => {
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
              setEntryMode('full');
            }}>ط§ظ„ظ†ظ…ظˆط°ط¬ ط§ظ„ظƒط§ظ…ظ„</button>
          </div>
          {/* ط¬ط¯ظˆظ„ ط§ظ„ط¥ط¯ط®ط§ظ„ ط§ظ„ط³ط±ظٹط¹ */}
          {entryMode === 'quick' && (
            <div className="quick-table-wrapper" onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) {
                e.preventDefault();
                saveFromQuickTable(e);
                return;
              }

              const target = e.target as HTMLElement;
              const col = target.getAttribute('data-quick-col');
              if (!col) return;

              // ط§ظ„طھظ†ظ‚ظ„ ط¨ظ€ Enter ط£ظˆ Tab
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const colOrder: string[] = ['vehicle', 'documentNumber', 'date', 'driver', 'route', 'currentOdometer', 'fuel', 'expenses'];
                const currentIndex = colOrder.indexOf(col);
                if (currentIndex === -1) return;

                // ط®ظ„ظٹط© Vehicle: ظ„ظˆ EnterطŒ ظ„ط§ط²ظ… ظ†ط®طھط§ط± ط³ظٹط§ط±ط©
                if (col === 'vehicle' && e.key === 'Enter') {
                  const matches = filterVehicles(quickVehicleSearch, data.vehicles);
                  if (matches.length === 1) {
                    selectEntryVehicle(matches[0].id);
                    setQuickVehicleSearch('');
                    setQuickCellError('');
                    quickDocumentInputRef.current?.focus();
                  } else if (matches.length === 0 && quickVehicleSearch.trim()) {
                    setQuickCellError('ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط© ط¨ظ‡ط°ط§ ط§ظ„ط§ط³ظ… ط£ظˆ ط§ظ„ظ„ظˆط­ط©');
                  } else if (matches.length > 1) {
                    setQuickCellError('ط£ظƒطھط¨ ط£ظƒطھط± ط¹ط´ط§ظ† ظ†ط®طھط§ط± ط³ظٹط§ط±ط© ظˆط§ط­ط¯ط© ط¨ط³');
                  } else if (!entryForm.vehicleId) {
                    setQuickCellError('ط§ط®طھط± ط³ظٹط§ط±ط© ط§ظ„ط£ظˆظ„');
                  } else {
                    // ظپظٹ ط³ظٹط§ط±ط© ظ…ط­ط¯ط¯ط© ظˆط§ظ„ط¨ط­ط« ظپط§ط¶ظٹ â†’ ط§ظ†طھظ‚ظ„
                    quickDocumentInputRef.current?.focus();
                  }
                  return;
                }

                // ط®ظ„ظٹط© ط§ظ„ظˆظ‚ظˆط¯: طھط«ط¨ظٹطھ ط§ظ„ظ…ط¨ظ„ط؛ ظ‚ط¨ظ„ ط£ظٹ ط§ظ†طھظ‚ط§ظ„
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
                  // Enter ط¨ظ…ط¨ظ„ط؛ ظ†ط§ط¬ط­: ظٹظپط¶ظ„ ظپظٹ ط§ظ„ط®ظ„ظٹط© ظپط§ط¶ظٹظ‹ط§ ظ„ظ…ط¨ظ„ط؛ طھط§ظ†ظٹ
                  if (hasFuelDraft && e.key === 'Enter') {
                    quickFuelInputRef.current?.focus();
                    return;
                  }
                  // Tab ط¨ط¹ط¯ ط§ظ„طھط«ط¨ظٹطھطŒ ط£ظˆ Enter/Tab ظˆظ‡ظٹ ظپط§ط¶ظٹط©: ط§ظ„ط§ظ†طھظ‚ط§ظ„ ظ„ظ„ظ…طµط§ط±ظٹظپ
                  quickExpensesBtnRef.current?.focus();
                  return;
                }
                // ط®ظ„ظٹط© ط§ظ„ظ…طµط§ط±ظٹظپ: Enter ظٹظپطھط­ ظ‚ط§ط¦ظ…ط© ط§ظ„ط£ظ†ظˆط§ط¹طŒ ظˆShift+Tab ظٹط±ط¬ط¹ ظ„ظ„ظˆظ‚ظˆط¯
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
                  // Tab ظ„ظ„ظ…ط؛ط§ط¯ط±ط©: ط¢ط®ط± ط®ظ„ظٹط©طŒ ظٹظپط¶ظ„ ط§ظ„طھط±ظƒظٹط² ظ‡ظ†ط§
                  return;
                }
                // ط¨ط§ظ‚ظٹ ط§ظ„ط®ظ„ط§ظٹط§: Enter ط£ظˆ Tab â†’ ط§ظ„طھط§ظ„ظٹ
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
              <div className="quick-table-hint">Tab ظ„ظ„ط®ط§ظ†ط© ط§ظ„ظ„ظٹ ط¨ط¹ط¯ظ‡ط§ آ· Enter ظ„ظ„طھط«ط¨ظٹطھ ظˆط§ظ„ط§ظ†طھظ‚ط§ظ„ آ· Ctrl+Enter ظ„ظ„ط­ظپط¸</div>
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
                    <th>ط§ظ„ط³ظٹط§ط±ط©</th>
                    <th>ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯</th>
                    <th>ط§ظ„طھط§ط±ظٹط®</th>
                    <th>ط§ظ„ط³ط§ط¦ظ‚</th>
                    <th>ط®ط· ط§ظ„ط³ظٹط±</th>
                    <th>ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©</th>
                    <th>ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©</th>
                    <th>ط§ظ„ظ…ط³ط§ظپط©</th>
                    <th>ط§ظ„ظ„طھط±ط§طھ</th>
                    <th>ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯</th>
                    <th>ط§ظ„ظ…طµط§ط±ظٹظپ</th>
                    <th>ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {/* ط§ظ„ط³ظٹط§ط±ط© */}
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
                            setQuickCellError('ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط© ط¨ظ‡ط°ط§ ط§ظ„ط§ط³ظ… ط£ظˆ ط§ظ„ظ„ظˆط­ط©');
                          } else if (matches.length > 1) {
                            setQuickCellError('ط§ط®طھط± ط³ظٹط§ط±ط© ظ…ظ† ط§ظ„ظ†طھط§ط¦ط¬');
                          }
                        }}
                        placeholder={entryForm.vehicleId ? data.vehicles.find(v => v.id === entryForm.vehicleId)?.plate || '' : 'ط§ط¨ط­ط«...'}
                      />
                    </td>
                    {/* ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯ */}
                    <td data-label="ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯">
                      <input
                        data-quick-col="documentNumber"
                        ref={quickDocumentInputRef}
                        type="text"
                        value={entryForm.documentNumber}
                        onChange={(e) => setEntryForm(current => ({ ...current, documentNumber: e.target.value }))}
                      />
                    </td>
                    {/* ط§ظ„طھط§ط±ظٹط® */}
                    <td data-label="ط§ظ„طھط§ط±ظٹط®">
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
                            setQuickCellError('طµظٹط؛ط© ط§ظ„طھط§ط±ظٹط® ط؛ظٹط± طµط­ظٹط­ط©');
                          } else {
                            setQuickDateDraft('');
                          }
                        }}
                        placeholder="DD/MM/YYYY"
                      />
                    </td>
                    {/* ط§ظ„ط³ط§ط¦ظ‚ */}
                    <td data-label="ط§ظ„ط³ط§ط¦ظ‚">
                      <input
                        data-quick-col="driver"
                        ref={quickDriverInputRef}
                        type="text"
                        value={entryForm.driver}
                        onChange={(e) => setEntryForm(current => ({ ...current, driver: e.target.value }))}
                      />
                    </td>
                    {/* ط®ط· ط§ظ„ط³ظٹط± */}
                    <td data-label="ط®ط· ط§ظ„ط³ظٹط±">
                      <input
                        data-quick-col="route"
                        ref={quickRouteInputRef}
                        type="text"
                        value={entryForm.route}
                        onChange={(e) => setEntryForm(current => ({ ...current, route: e.target.value }))}
                      />
                    </td>
                    {/* ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© -- ظ…ط­ط³ظˆط¨ط© */}
                    <td data-label="ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط©" className="quick-cell-computed">{entryForm.startOdometer || 'â€”'}</td>
                    {/* ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© */}
                    <td data-label="ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©">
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
                            setQuickCellError('ط£ط¯ط®ظ„ ظ‚ط±ط§ط،ط© طµط­ظٹط­ط©');
                            return;
                          }
                          if (curr < start) {
                            setQuickCellError('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط© ظ„ط§ ظٹظ…ظƒظ† ط£ظ† طھظƒظˆظ† ط£ظ‚ظ„ ظ…ظ† ط§ظ„ط³ط§ط¨ظ‚ط©');
                            return;
                          }
                          updateCurrentOdometer(val);
                          setQuickCurrentOdometerDraft('');
                          setQuickCellError('');
                        }}
                      />
                    </td>
                    {/* ط§ظ„ظ…ط³ط§ظپط© -- ظ…ط­ط³ظˆط¨ط© */}
                    <td data-label="ط§ظ„ظ…ط³ط§ظپط©" className="quick-cell-computed">
                      {Number.isFinite(Number(entryForm.currentOdometer)) && Number.isFinite(Number(entryForm.startOdometer))
                        ? (Number(entryForm.currentOdometer) - Number(entryForm.startOdometer)).toFixed(0)
                        : 'â€”'}
                    </td>
                    {/* ط§ظ„ظ„طھط±ط§طھ -- ظ…ط­ط³ظˆط¨ط© */}
                    <td data-label="ط§ظ„ظ„طھط±ط§طھ" className="quick-cell-computed">{entryForm.liters || 'â€”'}</td>
                    {/* ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ -- ط®ط§ظ†ط© ظƒطھط§ط¨ط© ظ…ط¨ظ„ط؛ */}
                    <td data-label="ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯">
                      <input
                        data-quick-col="fuel"
                        ref={quickFuelInputRef}
                        type="text"
                        inputMode="decimal"
                        value={quickFuelAmountDraft}
                        onChange={(e) => setQuickFuelAmountDraft(e.target.value)}
                        placeholder="ظ…ط¨ظ„ط؛"
                      />
                      {(() => {
                        const slices = splitAmountExpression(entryForm.fuelActualValue);
                        const total = parseAmountExpression(entryForm.fuelActualValue);
                        return slices.length > 0 && total !== null
                          ? <span className="quick-cell-total" dir="ltr">{`${numberFormat.format(total)} (${slices.length})`}</span>
                          : null;
                      })()}
                    </td>
                    {/* ط§ظ„ظ…طµط§ط±ظٹظپ -- ط²ط± ط¥ط¶ط§ظپط© ظˆظ‚ط§ط¦ظ…ط© ط§ظ„ط£ظ†ظˆط§ط¹ */}
                    <td data-label="ط§ظ„ظ…طµط§ط±ظٹظپ" className="quick-expense-cell">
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
                      >+ ظ…طµط±ظˆظپ</button>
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
                    {/* ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ -- ظ…ط­ط³ظˆط¨ */}
                    <td data-label="ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ" className="quick-cell-computed">
                      {(() => {
                        const fuelTotal = parseAmountExpression(entryForm.fuelActualValue) ?? 0;
                        const expenseTotals = Object.values(entryForm.expenses).map(v => parseAmountExpression(v) ?? 0);
                        const expenseTotal = expenseTotals.reduce((sum, val) => sum + val, 0);
                        const grandTotal = Math.round(fuelTotal + expenseTotal);
                        return grandTotal > 0 ? numberFormat.format(grandTotal) : 'â€”';
                      })()}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          <div className="entry-form-body" style={{ display: entryMode === 'full' ? 'grid' : 'none' }}>
            <section className="entry-form-section">
              <div className="entry-section-title"><span>01</span><div><h3>ط¨ظٹط§ظ†ط§طھ ط§ظ„ط¹ظ‡ط¯ط©</h3></div></div>
              <div className="entry-form-grid entry-trip-grid">
                <label className="entry-field entry-vehicle-search-field entry-editable-field"><span>ط§ط®طھظٹط§ط± ط§ظ„ط³ظٹط§ط±ط©</span><input type="search" value={entryPlateSearch} onChange={(event) => updateEntryVehicleSearch(event.target.value)} placeholder="ط§ط¨ط­ط« ط¨ط§ظ„ط§ط³ظ… ط£ظˆ ط±ظ‚ظ… ط§ظ„ظ„ظˆط­ط©" /><select required value={visibleEntryVehicleId} onChange={(event) => selectEntryVehicle(event.target.value)}>
                  {entryDropdownVehicles.length
                    ? <>{!visibleEntryVehicleId && <option value="" disabled>{normalizedVehicleSearch ? 'ط§ط®طھط± ط³ظٹط§ط±ط© ظ…ظ† ط§ظ„ظ†طھط§ط¦ط¬' : 'ط§ط®طھط± ط³ظٹط§ط±ط©'}</option>}{entryDropdownVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} آ· {vehicle.name}</option>)}</>
                    : <option value="" disabled>{data.vehicles.length ? 'ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ ظ…ط·ط§ط¨ظ‚ط©' : 'ظ„ط§ طھظˆط¬ط¯ ط³ظٹط§ط±ط§طھ'}</option>}
                </select></label>
                <label className="entry-field entry-compact-field entry-editable-field"><span>ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯</span><input required value={entryForm.documentNumber} onChange={(event) => setEntryForm((current) => ({ ...current, documentNumber: event.target.value }))} placeholder="ط£ط¯ط®ظ„ ط±ظ‚ظ… ظ…ط³طھظ†ط¯ ط§ظ„طھط¹ط¨ط¦ط©" /><small className="entry-field-help">ط±ظ‚ظ… ط§ظ„ظ…ط³طھظ†ط¯ ظ…ط·ظ„ظˆط¨ ظˆظٹظ…ظƒظ† ط§ظ„ط¨ط­ط« ط¨ظ‡ ظپظٹ ط§ظ„ط³ط¬ظ„ط§طھ</small></label>
                <label className="entry-field entry-date-field entry-editable-field">
                  <span>ط§ظ„طھط§ط±ظٹط®</span>
                  <div className="entry-date-input-wrap">
                    <input required type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©" autoComplete="off" value={entryForm.date} onChange={(event) => setEntryForm((current) => ({ ...current, date: event.target.value }))} onBlur={() => {
                      const isoDate = parseEntryDateInput(entryForm.date);
                      if (isoDate) setEntryForm((current) => ({ ...current, date: formatEntryDateInput(isoDate) }));
                    }} />
                    <button type="button" className="entry-date-picker-button" aria-label="ط§ط®طھظٹط§ط± ط§ظ„طھط§ط±ظٹط® ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" title="ط§ط®طھظٹط§ط± ط§ظ„طھط§ط±ظٹط® ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" onClick={() => {
                      const picker = entryDatePickerRef.current;
                      if (!picker) return;
                      if (typeof picker.showPicker === 'function') picker.showPicker();
                      else {
                        picker.focus();
                        picker.click();
                      }
                    }}><CalendarDays size={18} aria-hidden="true" /></button>
                    <input ref={entryDatePickerRef} className="entry-date-native-picker" type="date" aria-label="ط§ظ„طھط§ط±ظٹط® ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" tabIndex={-1} value={parseEntryDateInput(entryForm.date) ?? ''} onChange={(event) => {
                      if (event.target.value) setEntryForm((current) => ({ ...current, date: formatEntryDateInput(event.target.value) }));
                    }} />
                  </div>
                  <small className="entry-field-help">ط£ط¯ط®ظ„ ظٹظˆظ…/ط´ظ‡ط±طŒ ظˆط³ظٹظڈظƒظ…ظ„ ط§ظ„طھط·ط¨ظٹظ‚ ط§ظ„ط³ظ†ط© ط§ظ„ط­ط§ظ„ظٹط© طھظ„ظ‚ط§ط¦ظٹظ‹ط§طŒ ط£ظˆ ط£ط¯ط®ظ„ ط§ظ„ط³ظ†ط© ظƒط§ظ…ظ„ط©</small>
                </label>
                <label className="entry-field entry-compact-field entry-editable-field"><span>ط§ط³ظ… ط§ظ„ط³ط§ط¦ظ‚</span><input value={entryForm.driver} onChange={(event) => setEntryForm({ ...entryForm, driver: event.target.value })} /></label>
                <label className="entry-field entry-compact-field entry-editable-field"><span>ط®ط· ط§ظ„ط³ظٹط±</span><input value={entryForm.route} onChange={(event) => setEntryForm({ ...entryForm, route: event.target.value })} placeholder="ظ†ظ‚ط·ط© ط§ظ„ط§ظ†ط·ظ„ط§ظ‚ ظˆط§ظ„ظˆط¬ظ‡ط©" /></label>
              </div>
            </section>

            <section className="entry-form-section entry-fuel-section">
              <button type="button" className="entry-section-title entry-section-toggle" aria-expanded={isFuelSectionExpanded} aria-controls="entry-fuel-content" onClick={() => setIsFuelSectionExpanded((expanded) => !expanded)}>
                <span>02</span><div><h3>ط§ظ„ط¹ط¯ط§ط¯ ظˆط§ظ„طھظ…ظˆظٹظ†</h3>{!isFuelSectionExpanded && entryOdometerSummary && <small className="entry-section-summary">{entryOdometerSummary}</small>}</div><ChevronDown aria-hidden="true" />
              </button>
              {isFuelSectionExpanded && <div className="entry-form-grid entry-fuel-grid" id="entry-fuel-content">
                <div className="entry-field entry-field-readonly">
                  <span>
                    ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© آ· ط¢ط®ط± ظ‚ط±ط§ط،ط©
                    {startOdometerManuallySet && !startOdometerEditMode && <span className="entry-start-odometer-badge" aria-label="طھظ… طھط¹ط¯ظٹظ„ظ‡ط§ ظٹط¯ظˆظٹظ‹ط§"> ظ…ط¹ط¯ظ‘ظ„ط© ظٹط¯ظˆظٹظ‹ط§</span>}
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
                        طھط¹ط¯ظٹظ„
                      </button>
                    )}
                    {startOdometerEditMode && (<>
                      <button
                        type="button"
                        className="entry-start-odometer-confirm-btn"
                        onClick={() => {
                          const val = Number(startOdometerEditDraft);
                          if (!Number.isFinite(val) || val < 0) {
                            setStartOdometerEditError('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ظ„ط§ ظٹط¬ظˆط² ط£ظ† طھظƒظˆظ† ط³ط§ظ„ط¨ط©');
                            return;
                          }
                          const currentVal = Number(entryForm.currentOdometer);
                          if (entryForm.currentOdometer && Number.isFinite(currentVal) && val > currentVal) {
                            setStartOdometerEditError('ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط³ط§ط¨ظ‚ط© ط£ظƒط¨ط± ظ…ظ† ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©');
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
                        طھط£ظƒظٹط¯
                      </button>
                      <button
                        type="button"
                        className="entry-start-odometer-cancel-btn"
                        onClick={() => {
                          setStartOdometerEditMode(false);
                          setStartOdometerEditDraft('');
                          setStartOdometerEditError('');
                          // ط§ظ„ط¥ظ„ط؛ط§ط، ظٹط±ط¬ط¹ ط§ظ„ظ‚ظٹظ…ط© ظ‚ط¨ظ„ ظپطھط­ ظˆط¶ط¹ ط§ظ„طھط¹ط¯ظٹظ„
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
                        ط¥ظ„ط؛ط§ط،
                      </button>
                    </>)}
                  </div>
                  {startOdometerEditError && <small className="entry-field-error" role="alert">{startOdometerEditError}</small>}
                </div>
                <label className="entry-field entry-field-primary entry-editable-field"><span>ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ط­ط§ظ„ظٹط©</span><input required type="number" min="0" value={entryForm.currentOdometer} onChange={(event) => { const currentOdometer = event.target.value; setEntryForm({ ...entryForm, currentOdometer, liters: calculateFuelLiters(entryForm.vehicleId, Number(entryForm.startOdometer), Number(currentOdometer)).toFixed(1) }); }} /></label>
                <div className="entry-distance"><span>ط§ظ„ظ…ط³ط§ظپط©</span><strong>{numberFormat.format(entryDistance)} <small>ظƒظ…</small></strong></div>
                <label className="entry-field entry-field-readonly"><span>ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ (ظ„طھط±)</span><input type="number" min="0" step="0.1" value={entryForm.liters} readOnly /><small className="entry-field-help">ظٹظڈط­ط³ط¨ ظ…ظ† ظپط±ظ‚ ط§ظ„ط¹ط¯ط§ط¯ ظˆظ…ط¹ط¯ظ„ ط§ط³طھظ‡ظ„ط§ظƒ ط§ظ„ط³ظٹط§ط±ط©</small></label>
                <label className="entry-field entry-field-readonly"><span>ظ‚ظٹظ…ط© ط§ظ„طھظ…ظˆظٹظ† ظˆظپظ‚ظ‹ط§ ظ„ظ„طھط± (ط¬ظ†ظٹظ‡)</span><input type="number" min="0" step="1" value={calculateAllowanceValue(entryForm.vehicleId, calculateFuelLiters(entryForm.vehicleId, Number(entryForm.startOdometer), Number(entryForm.currentOdometer)), editingEntryAllowancePrice)} readOnly /><small className="entry-field-help">{rateFormat.format(editingEntryAllowancePrice)} ط¬ظ†ظٹظ‡ ظ„ظƒظ„ ظ„طھط± ظ„ط¬ظ…ظٹط¹ ط§ظ„ط³ظٹط§ط±ط§طھ</small></label>
                <div className="entry-field entry-field-primary entry-editable-field">
                  <label className="entry-field-label" htmlFor="fuel-amount-input">ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯ ط§ظ„ظپط¹ظ„ظٹ (ط¬ظ†ظٹظ‡)</label>
                  <div className={`entry-amount-total${fuelActualValuePreview !== null && fuelActualValuePreview > 0 ? ' has-value' : ''}`}><span>ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ</span><output aria-live="polite">{fuelActualValuePreview === null ? 'â€”' : currencyFormat.format(fuelActualValuePreview)}</output></div>
                  <div className="entry-amount-entry"><input id="fuel-amount-input" dir="ltr" type="text" inputMode="decimal" value={fuelAmountDraft} onChange={(event) => setFuelAmountDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addFuelAmount(); } }} /><button type="button" className="entry-amount-add" onClick={addFuelAmount}>ط¥ط¶ط§ظپط©</button></div>
                  <div className="entry-amount-list" aria-label="ط§ظ„ظ…ط¨ط§ظ„ط؛ ط§ظ„ظ…ط¶ط§ظپط© ظ„ظ…طµط±ظˆظپ ط§ظ„ظˆظ‚ظˆط¯">{splitAmountExpression(entryForm.fuelActualValue).length
                    ? splitAmountExpression(entryForm.fuelActualValue).map((amount, index, amounts) => {
                      const isRecentlyAdded = recentlyAddedAmount?.target === `fuel:${index}` && index === amounts.length - 1;
                      return <span className={`entry-amount-chip${isRecentlyAdded ? ' is-recently-added' : ''}`} key={`${amount}-${index}-${isRecentlyAdded ? recentlyAddedAmount.token : ''}`}><span dir="ltr">{amount}</span><button type="button" aria-label={`ط­ط°ظپ ظ…ط¨ظ„ط؛ ${amount} ظ…ظ† ط§ظ„ظˆظ‚ظˆط¯`} onClick={() => removeFuelAmount(index)}>أ—</button></span>;
                    })
                    : <span className="entry-amount-empty">ظ„ط§ طھظˆط¬ط¯ ظ…ط¨ط§ظ„ط؛ ظ…ط¶ط§ظپط©</span>}</div>
                  {fuelActualValuePreview === null && <small className="entry-field-help" role="alert">ط±ط§ط¬ط¹ ط§ظ„ظ…ط¨ط§ظ„ط؛ ط§ظ„ظ…ط¶ط§ظپط©</small>}
                </div>
              </div>}
            </section>

            <section className="entry-form-section">
              <button type="button" className="entry-section-title entry-section-toggle" aria-expanded={isExpenseSectionExpanded} aria-controls="entry-expense-content" onClick={() => setIsExpenseSectionExpanded((expanded) => !expanded)}>
                <span>03</span><div><h3>ط§ظ„ظ…طµط§ط±ظٹظپ ط§ظ„ط¥ط¶ط§ظپظٹط©</h3>{!isExpenseSectionExpanded && entryExpenseTotal > 0 && <small className="entry-section-summary">ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…طµط§ط±ظٹظپ: {currencyFormat.format(entryExpenseTotal)}</small>}</div><ChevronDown aria-hidden="true" />
              </button>
              {isExpenseSectionExpanded && <div className="entry-expense-grid" id="entry-expense-content">{expenseFields.map((field) => {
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
                    <span className={`entry-expense-total${amount !== null && amount > 0 ? ' has-value' : ''}`}>{amount === null ? 'ظ…ط¨ظ„ط؛ ط؛ظٹط± طµط§ظ„ط­' : numberFormat.format(amount)}</span>
                    <span className="entry-expense-chevron" aria-hidden="true">{isExpanded ? 'âˆ’' : '+'}</span>
                  </button>
                  {isExpanded && <div className="entry-expense-panel" id={`expense-panel-${field.key}`}>
                    <div className="entry-amount-entry"><input id={`expense-amount-${field.key}`} dir="ltr" type="text" inputMode="decimal" aria-label={`${field.label} ط¨ط§ظ„ط¬ظ†ظٹظ‡`} value={expenseAmountDrafts[field.key]} onChange={(event) => setExpenseAmountDrafts((current) => ({ ...current, [field.key]: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addExpenseAmount(field.key); } }} /><button type="button" className="entry-amount-add" onClick={() => addExpenseAmount(field.key)}>ط¥ط¶ط§ظپط©</button></div>
                    <div className="entry-amount-list" aria-label={`ط§ظ„ظ…ط¨ط§ظ„ط؛ ط§ظ„ظ…ط¶ط§ظپط©: ${field.label}`}>{splitAmountExpression(entryForm.expenses[field.key]).length
                      ? splitAmountExpression(entryForm.expenses[field.key]).map((part, index, amounts) => {
                        const isRecentlyAdded = recentlyAddedAmount?.target === `expense:${field.key}:${index}` && index === amounts.length - 1;
                        return <span className={`entry-amount-chip${isRecentlyAdded ? ' is-recently-added' : ''}`} key={`${part}-${index}-${isRecentlyAdded ? recentlyAddedAmount.token : ''}`}><span dir="ltr">{part}</span><button type="button" aria-label={`ط­ط°ظپ ${part} ظ…ظ† ${field.label}`} onClick={() => removeExpenseAmount(field.key, index)}>أ—</button></span>;
                      })
                      : <span className="entry-amount-empty">ظ„ط§ طھظˆط¬ط¯ ظ…ط¨ط§ظ„ط؛ ظ…ط¶ط§ظپط©</span>}</div>
                    {amount === null && <small className="entry-field-help" role="alert">ط±ط§ط¬ط¹ ط§ظ„ظ…ط¨ط§ظ„ط؛ ط§ظ„ظ…ط¶ط§ظپط©</small>}
                  </div>}
                </div>;
              })}</div>}
            </section>
          </div>
          {entryFormError && <p className="entry-form-error" role="alert" aria-live="assertive">{entryFormError}</p>}
          <footer className="entry-form-actions"><div><span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ط­ط±ظƒط©</span><strong>{hasInvalidAmount ? 'ط±ط§ط¬ط¹ ط§ظ„ظ…ط¨ط§ظ„ط؛' : hasUnaddedAmounts ? 'ط§ط¶ط؛ط· ط¥ط¶ط§ظپط© ط£ظˆظ„ظ‹ط§' : currencyFormat.format(entryCostPreview)}</strong></div><button type="button" className="entry-cancel-button" onClick={closeEntryPage}>ط§ظ„ط¹ظˆط¯ط©</button>{!editingEntryId && hasEnteredEntryData && <button type="button" className="entry-clear-button" onClick={clearEntryForm}><RotateCcw size={15} aria-hidden="true" />ظ…ط³ط­ ط§ظ„ط¨ظٹط§ظ†ط§طھ</button>}<button className="fleet-button fleet-button-primary entry-save-button" type="submit">{editingEntryId ? 'ط­ظپط¸ ط§ظ„طھط¹ط¯ظٹظ„' : 'ط­ظپط¸ ط§ظ„ط­ط±ظƒط©'}</button></footer>
        </form>
      </section>}
      {pendingDeleteEntry && <div className="fleet-confirm-backdrop" role="presentation"><div className="fleet-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-entry-title"><span className="fleet-confirm-icon">!</span><h2 id="delete-entry-title">طھط£ظƒظٹط¯ ط­ط°ظپ ط§ظ„ط³ط¬ظ„</h2><p>ظ„ط­ط°ظپ ط­ط±ظƒط© ط§ظ„طھط¹ط¨ط¦ط© ط¨طھط§ط±ظٹط® <strong>{formatDateArabic(pendingDeleteEntry.date)}</strong> ط§ظƒطھط¨ ظƒظ„ظ…ط© <strong>ظ…ظˆط§ظپظ‚</strong> ط«ظ… ط§ط¶ط؛ط· طھط£ظƒظٹط¯.</p><input className="fleet-confirm-input" aria-label="ط§ظƒطھط¨ ظ…ظˆط§ظپظ‚ ظ„ظ„طھط£ظƒظٹط¯" value={deleteConfirmationText} onChange={(event) => setDeleteConfirmationText(event.target.value)} autoFocus placeholder="ط§ظƒطھط¨: ظ…ظˆط§ظپظ‚" /><div><button type="button" className="fleet-confirm-cancel" onClick={cancelDeleteConfirmation}>ط¥ظ„ط؛ط§ط،</button><button type="button" className="fleet-confirm-ok" disabled={deleteConfirmationText.trim() !== 'ظ…ظˆط§ظپظ‚'} onClick={confirmDeleteEntry}>طھط£ظƒظٹط¯ ط§ظ„ط­ط°ظپ</button></div></div></div>}
      {isClearEntriesConfirmationOpen && canEditFleet && <div className="fleet-confirm-backdrop" role="presentation"><div className="fleet-confirm-dialog clear-entries-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="clear-entries-title">
        <span className="fleet-confirm-icon">!</span>
        <h2 id="clear-entries-title">طھط£ظƒظٹط¯ ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ</h2>
        <p>{clearEntriesMode === 'all'
          ? 'ط³ظٹطھظ… ظ…ط³ط­ ظƒظ„ ط§ظ„ط­ط±ظƒط§طھ ظ†ظ‡ط§ط¦ظٹظ‹ط§. ط³طھط¨ظ‚ظ‰ ط§ظ„ط³ظٹط§ط±ط§طھ ظˆط¥ط¹ط¯ط§ط¯ط§طھ ط³ط¹ط± ط§ظ„ظ„طھط± ظƒظ…ط§ ظ‡ظٹ.'
          : 'ط³ظٹطھظ… ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ ط§ظ„ظ…ط³ط¬ظ„ط© ظپظٹ ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط­ط¯ط¯ ظپظ‚ط·طŒ ظˆط³طھط¨ظ‚ظ‰ ط§ظ„ط­ط±ظƒط§طھ ط§ظ„ط£ط®ط±ظ‰ ظˆط§ظ„ط³ظٹط§ط±ط§طھ ظˆط¥ط¹ط¯ط§ط¯ط§طھ ط³ط¹ط± ط§ظ„ظ„طھط± ظƒظ…ط§ ظ‡ظٹ.'}</p>
        <div className="clear-entries-mode-options" role="radiogroup" aria-label="ظ†ط·ط§ظ‚ ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ">
          <label className={clearEntriesMode === 'all' ? 'is-selected' : ''}>
            <input type="radio" name="clear-entries-mode" value="all" checked={clearEntriesMode === 'all'} onChange={() => setClearEntriesMode('all')} disabled={isClearingAllEntries} />
            <span>ظ…ط³ط­ ظƒظ„ ط§ظ„ط­ط±ظƒط§طھ</span>
          </label>
          <label className={clearEntriesMode === 'month' ? 'is-selected' : ''}>
            <input type="radio" name="clear-entries-mode" value="month" checked={clearEntriesMode === 'month'} onChange={() => setClearEntriesMode('month')} disabled={isClearingAllEntries} />
            <span>ظ…ط³ط­ ط­ط±ظƒط§طھ ط´ظ‡ط± ظ…ط¹ظٹظ†</span>
          </label>
        </div>
        {clearEntriesMode === 'month' && <div className="clear-entries-month-field">
          <span>ط§ظ„ط´ظ‡ط± ظˆط§ظ„ط³ظ†ط©</span>
          <MonthYearPicker
            selectedMonth={clearEntriesMonth}
            onSelectMonth={setClearEntriesMonth}
            ariaLabel="ط§ط®طھظٹط§ط± ط´ظ‡ط± ط­ط±ظƒط§طھ ط§ظ„طھط¹ط¨ط¦ط© ط§ظ„ظ…ط±ط§ط¯ ظ…ط³ط­ظ‡ط§"
            isOpen={isClearEntriesMonthPickerOpen}
            onOpenChange={setIsClearEntriesMonthPickerOpen}
            isActive
            className="clear-entries-month-picker"
            portalStyle={monthPickerPortalStyle}
          />
          <small>{numberFormat.format(data.entries.filter((entry) => entry.date.slice(0, 7) === clearEntriesMonth).length)} ط­ط±ظƒط© ظپظٹ ط§ظ„ط´ظ‡ط± ط§ظ„ظ…ط­ط¯ط¯</small>
        </div>}
        <label className="clear-entries-password-label" htmlFor="clear-entries-password">ط§ظƒطھط¨ ظƒظ„ظ…ط© ط§ظ„طھط£ظƒظٹط¯</label>
        <input id="clear-entries-password" className="fleet-confirm-input" type="password" autoComplete="new-password" aria-label="ظƒظ„ظ…ط© ط§ظ„طھط£ظƒظٹط¯ ظ„ظ…ط³ط­ ط§ظ„ط­ط±ظƒط§طھ" value={clearEntriesConfirmationPassword} onChange={(event) => setClearEntriesConfirmationPassword(event.target.value)} autoFocus placeholder="ظƒظ„ظ…ط© ط§ظ„طھط£ظƒظٹط¯" disabled={isClearingAllEntries} />
        <div><button type="button" className="fleet-confirm-cancel" disabled={isClearingAllEntries} onClick={() => {
          setIsClearEntriesConfirmationOpen(false);
          setClearEntriesConfirmationPassword('');
          setIsClearEntriesMonthPickerOpen(false);
        }}>ط¥ظ„ط؛ط§ط،</button><button type="button" className="fleet-confirm-ok" disabled={isClearingAllEntries || !isClearEntriesPasswordValid || !cloudLoaded || (clearEntriesMode === 'month' && !data.entries.some((entry) => entry.date.slice(0, 7) === clearEntriesMonth))} onClick={() => void clearAllEntries()}>{isClearingAllEntries ? 'ط¬ط§ط±ظچ ط§ظ„ظ…ط³ط­...' : 'طھط£ظƒظٹط¯ ط§ظ„ظ…ط³ط­'}</button></div>
      </div></div>}
      {isClearAuditLogConfirmOpen && <div className="fleet-confirm-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setIsClearAuditLogConfirmOpen(false)}>
        <div className="fleet-confirm-dialog clear-audit-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="clear-audit-title">
          <span className="fleet-confirm-icon">!</span>
          <h2 id="clear-audit-title">طھط£ظƒظٹط¯ ظ…ط³ط­ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ</h2>
          <p>ظ‡ظ„ ط£ظ†طھ ظ…طھط£ظƒط¯ ظ…ظ† ظ…ط³ط­ ظƒظ„ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھطں ظ„ط§ ظٹظ…ظƒظ† ط§ظ„طھط±ط§ط¬ط¹ ط¹ظ† ظ‡ط°ظ‡ ط§ظ„ط®ط·ظˆط©.</p>
          <label className="clear-entries-password-label" htmlFor="clear-auditlog-password">ط§ظƒطھط¨ ظƒظ„ظ…ط© ط§ظ„طھط£ظƒظٹط¯</label>
          <input id="clear-auditlog-password" className="fleet-confirm-input" type="password" autoComplete="new-password" aria-label="ظƒظ„ظ…ط© ط§ظ„طھط£ظƒظٹط¯ ظ„ظ…ط³ط­ ط³ط¬ظ„ ط§ظ„ط¹ظ…ظ„ظٹط§طھ" value={clearAuditLogConfirmationPassword} onChange={(event) => setClearAuditLogConfirmationPassword(event.target.value)} autoFocus placeholder="ط§ظƒطھط¨: ظ…ظˆط§ظپظ‚" disabled={isClearingAuditLog} />
          <div><button type="button" className="fleet-confirm-cancel" disabled={isClearingAuditLog} onClick={() => {
            setIsClearAuditLogConfirmOpen(false);
            setClearAuditLogConfirmationPassword('');
          }}>ط¥ظ„ط؛ط§ط،</button><button type="button" className="fleet-confirm-ok" disabled={isClearingAuditLog || !isClearAuditLogPasswordValid || !cloudLoaded} onClick={() => void handleClearAuditLog()}>{isClearingAuditLog ? 'ط¬ط§ط±ظچ ط§ظ„ظ…ط³ط­...' : 'طھط£ظƒظٹط¯ ط§ظ„ظ…ط³ط­'}</button></div>
        </div>
      </div>}
      {isDriverSettlementOpen && <div className="fleet-modal-backdrop driver-settlement-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setIsDriverSettlementOpen(false)}>
        <section className="fleet-modal driver-settlement-modal" role="dialog" aria-modal="true" aria-labelledby="driver-settlement-title">
          <header className="fleet-modal-title">
            <h2 id="driver-settlement-title">طھطµظپظٹط© ط¹ظ‡ط¯ط© ط³ظˆط§ظ‚</h2>
            <button type="button" aria-label="ط¥ط؛ظ„ط§ظ‚ طھطµظپظٹط© ط¹ظ‡ط¯ط© ط§ظ„ط³ط§ط¦ظ‚" onClick={() => setIsDriverSettlementOpen(false)}>أ—</button>
          </header>
          <div className="driver-settlement-period-toggle" role="group" aria-label="ط·ط±ظٹظ‚ط© طھط­ط¯ظٹط¯ ظپطھط±ط© ط§ظ„طھطµظپظٹط©">
            <button type="button" className={driverSettlementPeriodMode === 'month' ? 'is-active' : ''} aria-pressed={driverSettlementPeriodMode === 'month'} onClick={() => {
              setDriverSettlementPeriodMode('month');
              setIsDriverSettlementMonthPickerOpen(false);
            }}>ط´ظ‡ط±</button>
            <button type="button" className={driverSettlementPeriodMode === 'date' ? 'is-active' : ''} aria-pressed={driverSettlementPeriodMode === 'date'} onClick={() => {
              setDriverSettlementPeriodMode('date');
              setIsDriverSettlementMonthPickerOpen(false);
            }}>طھط§ط±ظٹط® ظ…ط¹ظٹظ†</button>
          </div>
          <div className={`driver-settlement-filters${driverSettlementPeriodMode === 'month' ? ' is-month-mode' : ''}`}>
            <label>ط§ظ„ط³ط§ط¦ظ‚
              <select value={driverSettlementDriver} onChange={(event) => setDriverSettlementDriver(event.target.value)} disabled={!driverSettlementDrivers.length}>
                {driverSettlementDrivers.length
                  ? driverSettlementDrivers.map((driver) => <option key={driver} value={driver}>{driver}</option>)
                  : <option value="">ظ„ط§ ظٹظˆط¬ط¯ ط³ط§ط¦ظ‚ظˆظ† ظپظٹ ط§ظ„ط­ط±ظƒط§طھ</option>}
              </select>
            </label>
            {driverSettlementPeriodMode === 'month' ? <div className="driver-settlement-month-field">
              <span>ط§ظ„ط´ظ‡ط±</span>
              <MonthYearPicker
                selectedMonth={driverSettlementMonth}
                onSelectMonth={setDriverSettlementMonth}
                ariaLabel="ط§ط®طھظٹط§ط± ط´ظ‡ط± طھطµظپظٹط© ط¹ظ‡ط¯ط© ط§ظ„ط³ط§ط¦ظ‚"
                isOpen={isDriverSettlementMonthPickerOpen}
                onOpenChange={setIsDriverSettlementMonthPickerOpen}
                isActive
                className="driver-settlement-month-picker"
                portalStyle={monthPickerPortalStyle}
              />
            </div> : <>
            <label className="driver-settlement-date-field"><span>ظ…ظ† طھط§ط±ظٹط®</span><div className="entry-date-input-wrap driver-settlement-date-wrap">
              <input type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©" autoComplete="off" value={driverSettlementFromDraft} aria-label="ظ…ظ† طھط§ط±ظٹط®طŒ ظٹظˆظ… ط´ظ‡ط± ط³ظ†ط©" onChange={(event) => {
                const value = event.target.value;
                const parsedDate = parseDriverSettlementDate(value);
                setDriverSettlementFromDraft(value);
                setDriverSettlementFrom(parsedDate || '');
              }} onBlur={() => {
                if (parsedDriverSettlementFrom) setDriverSettlementFromDraft(formatEntryDateInput(parsedDriverSettlementFrom));
              }} />
              <button type="button" className="entry-date-picker-button" aria-label="ط§ط®طھظٹط§ط± طھط§ط±ظٹط® ط§ظ„ط¨ط¯ط§ظٹط© ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" title="ط§ط®طھظٹط§ط± طھط§ط±ظٹط® ط§ظ„ط¨ط¯ط§ظٹط© ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" onClick={() => {
                const picker = driverSettlementFromPickerRef.current;
                if (!picker) return;
                if (typeof picker.showPicker === 'function') picker.showPicker();
                else {
                  picker.focus();
                  picker.click();
                }
              }}><CalendarDays size={18} aria-hidden="true" /></button>
              <input ref={driverSettlementFromPickerRef} className="entry-date-native-picker" type="date" aria-label="طھظ‚ظˆظٹظ… طھط§ط±ظٹط® ط§ظ„ط¨ط¯ط§ظٹط©" tabIndex={-1} value={driverSettlementFrom} onChange={(event) => {
                const value = event.target.value;
                setDriverSettlementFrom(value);
                setDriverSettlementFromDraft(formatEntryDateInput(value));
              }} />
            </div></label>
            <label className="driver-settlement-date-field"><span>ط¥ظ„ظ‰ طھط§ط±ظٹط®</span><div className="entry-date-input-wrap driver-settlement-date-wrap">
              <input type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©" autoComplete="off" value={driverSettlementToDraft} aria-label="ط¥ظ„ظ‰ طھط§ط±ظٹط®طŒ ظٹظˆظ… ط´ظ‡ط± ط³ظ†ط©" onChange={(event) => {
                const value = event.target.value;
                const parsedDate = parseDriverSettlementDate(value);
                setDriverSettlementToDraft(value);
                setDriverSettlementTo(parsedDate || '');
              }} onBlur={() => {
                if (parsedDriverSettlementTo) setDriverSettlementToDraft(formatEntryDateInput(parsedDriverSettlementTo));
              }} />
              <button type="button" className="entry-date-picker-button" aria-label="ط§ط®طھظٹط§ط± طھط§ط±ظٹط® ط§ظ„ظ†ظ‡ط§ظٹط© ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" title="ط§ط®طھظٹط§ط± طھط§ط±ظٹط® ط§ظ„ظ†ظ‡ط§ظٹط© ظ…ظ† ط§ظ„طھظ‚ظˆظٹظ…" onClick={() => {
                const picker = driverSettlementToPickerRef.current;
                if (!picker) return;
                if (typeof picker.showPicker === 'function') picker.showPicker();
                else {
                  picker.focus();
                  picker.click();
                }
              }}><CalendarDays size={18} aria-hidden="true" /></button>
              <input ref={driverSettlementToPickerRef} className="entry-date-native-picker" type="date" aria-label="طھظ‚ظˆظٹظ… طھط§ط±ظٹط® ط§ظ„ظ†ظ‡ط§ظٹط©" tabIndex={-1} value={driverSettlementTo} onChange={(event) => {
                const value = event.target.value;
                setDriverSettlementTo(value);
                setDriverSettlementToDraft(formatEntryDateInput(value));
              }} />
            </div></label>
            </>}
          </div>
          {driverSettlementDateRangeInvalid
            ? <p className="driver-settlement-empty" role="alert">{driverSettlementDateInputInvalid ? 'ط£ط¯ط®ظ„ طھط§ط±ظٹط®ظ‹ط§ طµط­ظٹط­ظ‹ط§ ط¨طµظٹط؛ط© ظٹظˆظ…/ط´ظ‡ط±/ط³ظ†ط©.' : 'طھط§ط±ظٹط® ط§ظ„ط¨ط¯ط§ظٹط© ظٹط¬ط¨ ط£ظ† ظٹط³ط¨ظ‚ طھط§ط±ظٹط® ط§ظ„ظ†ظ‡ط§ظٹط©.'}</p>
            : driverSettlementEntries.length
              ? <>
                <p className="driver-settlement-entry-count">ط¹ط¯ط¯ ط§ظ„ط­ط±ظƒط§طھ ظپظٹ ط§ظ„ظپطھط±ط©: {numberFormat.format(driverSettlementEntries.length)}</p>
                <div className="driver-settlement-totals">
                  <article><span>ط¥ط¬ظ…ط§ظ„ظٹ ط§ظ„ظ…ط³ط§ظپط©</span><strong>{numberFormat.format(driverSettlementTotals.distance)} <small>ظƒظ…</small></strong></article>
                  <article><span>ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظپط¹ظ„ظٹ ط§ظ„ظ…ط¯ظپظˆط¹</span><strong>{currencyFormat.format(driverSettlementTotals.actual)}</strong></article>
                  <article><span>ط§ظ„طھظ…ظˆظٹظ† ط§ظ„ظ…ظ‚ط±ط±</span><strong>{currencyFormat.format(driverSettlementTotals.allowance)}</strong></article>
                  <article><span>ط§ظ„ط§ظ†ط­ط±ط§ظپ ط§ظ„ط¥ط¬ظ…ط§ظ„ظٹ</span><strong>{currencyFormat.format(driverSettlementTotals.deviation)}</strong></article>
                </div>
              </>
              : <p className="driver-settlement-empty">{driverSettlementDrivers.length ? 'ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ„ظ„ط³ط§ط¦ظ‚ ظپظٹ ط§ظ„ظپطھط±ط© ط§ظ„ظ…ط­ط¯ط¯ط©.' : 'ظ„ط§ طھظˆط¬ط¯ ط­ط±ظƒط§طھ ظ…ط³ط¬ظ„ط© ظ„ط¹ط±ط¶ ط§ظ„طھطµظپظٹط©.'}</p>}
          <footer className="driver-settlement-actions">
            <button type="button" className="fleet-button fleet-button-primary driver-settlement-close" onClick={() => setIsDriverSettlementOpen(false)}>ط¥ط؛ظ„ط§ظ‚</button>
          </footer>
        </section>
      </div>}
    </main>
  );
};

export default CarFuelPage;
