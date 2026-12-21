/**
 * @fileoverview Persistance locale versionnée des options d'impression Zebra
 * (imprimante, format, dimensions manuelles, offsets, contraste/noirceur,
 * vitesse et détection d'écart).
 */

import {
  DEFAULT_ZEBRA_ADVANCED_SETTINGS,
  ZEBRA_CODE_TYPES,
  ZEBRA_LABEL_FORMATS,
  ZebraCodeTypeId,
  ZebraLabelFormatId,
} from './zebraLabelService';

/** Clé `localStorage` versionnée pour les préférences d'impression Zebra. */
export const ZEBRA_PRINT_PREFERENCES_STORAGE_KEY = 'inventory-scan.zebra-print.v1';

/** Préférences persistées de la vue Impression Étiquettes Zebra. */
export interface ZebraPrintPreferences {
  selectedPrinter: string;
  labelFormat: ZebraLabelFormatId;
  barcodeType: ZebraCodeTypeId;
  /** Largeur manuelle de l'étiquette en millimètres. */
  labelWidthMm: number;
  /** Hauteur manuelle de l'étiquette en millimètres. */
  labelHeightMm: number;
  /** Décalage horizontal `^LH` en dots. */
  offsetX: number;
  /** Décalage vertical `^LH` en dots. */
  offsetY: number;
  /** Contraste / noirceur ZPL (`~SD` / `^MD`, 0 à 30). */
  zplDarkness: number;
  /** Vitesse d'impression ZPL (`^PR`, 2 à 4 ips). */
  zplSpeed: number;
  /** Détection d'écart / calibrage (`^MNY`). */
  gapDetection: boolean;
  /** Affiche `• Qté: xN` sur la ligne inférieure de l'étiquette. */
  showQuantity: boolean;
}

const DEFAULT_LABEL_FORMAT: ZebraLabelFormatId = 'article-50x30';
const DEFAULT_BARCODE_TYPE: ZebraCodeTypeId = 'code128-article-designation';

/** Valeurs par défaut des préférences d'impression Zebra. */
export const DEFAULT_ZEBRA_PRINT_PREFERENCES: ZebraPrintPreferences = {
  selectedPrinter: '',
  labelFormat: DEFAULT_LABEL_FORMAT,
  barcodeType: DEFAULT_BARCODE_TYPE,
  labelWidthMm: DEFAULT_ZEBRA_ADVANCED_SETTINGS.labelWidthMm,
  labelHeightMm: DEFAULT_ZEBRA_ADVANCED_SETTINGS.labelHeightMm,
  offsetX: DEFAULT_ZEBRA_ADVANCED_SETTINGS.labelHomeX,
  offsetY: DEFAULT_ZEBRA_ADVANCED_SETTINGS.labelHomeY,
  zplDarkness: DEFAULT_ZEBRA_ADVANCED_SETTINGS.darkness,
  zplSpeed: DEFAULT_ZEBRA_ADVANCED_SETTINGS.speed,
  gapDetection: DEFAULT_ZEBRA_ADVANCED_SETTINGS.gapDetection,
  showQuantity: DEFAULT_ZEBRA_ADVANCED_SETTINGS.showQuantity,
};

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function clampPreferenceNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  decimals = 0
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const bounded = Math.min(max, Math.max(min, value));
  const factor = 10 ** decimals;
  return Math.round(bounded * factor) / factor;
}

function isLabelFormatId(value: unknown): value is ZebraLabelFormatId {
  return (
    typeof value === 'string' &&
    ZEBRA_LABEL_FORMATS.some((format) => format.id === value)
  );
}

function isCodeTypeId(value: unknown): value is ZebraCodeTypeId {
  return (
    typeof value === 'string' &&
    ZEBRA_CODE_TYPES.some((codeType) => codeType.id === value)
  );
}

/** Normalise et valide des préférences brutes avec repli sûr sur les valeurs par défaut. */
export function normalizeZebraPrintPreferences(raw: unknown): ZebraPrintPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_ZEBRA_PRINT_PREFERENCES };
  }
  const record = raw as Record<string, unknown>;
  const selectedPrinter =
    typeof record.selectedPrinter === 'string'
      ? record.selectedPrinter.trim().slice(0, 240)
      : DEFAULT_ZEBRA_PRINT_PREFERENCES.selectedPrinter;
  const labelFormat = isLabelFormatId(record.labelFormat)
    ? record.labelFormat
    : DEFAULT_ZEBRA_PRINT_PREFERENCES.labelFormat;
  const preset =
    ZEBRA_LABEL_FORMATS.find((format) => format.id === labelFormat) ??
    ZEBRA_LABEL_FORMATS[0];
  return {
    selectedPrinter,
    labelFormat,
    barcodeType: isCodeTypeId(record.barcodeType)
      ? record.barcodeType
      : DEFAULT_ZEBRA_PRINT_PREFERENCES.barcodeType,
    labelWidthMm: clampPreferenceNumber(
      record.labelWidthMm,
      20,
      120,
      preset.widthMm,
      1
    ),
    labelHeightMm: clampPreferenceNumber(
      record.labelHeightMm,
      10,
      100,
      preset.heightMm,
      1
    ),
    offsetX: clampPreferenceNumber(
      record.offsetX,
      -2000,
      2000,
      DEFAULT_ZEBRA_PRINT_PREFERENCES.offsetX
    ),
    offsetY: clampPreferenceNumber(
      record.offsetY,
      -2000,
      2000,
      DEFAULT_ZEBRA_PRINT_PREFERENCES.offsetY
    ),
    zplDarkness: clampPreferenceNumber(
      record.zplDarkness,
      0,
      30,
      DEFAULT_ZEBRA_PRINT_PREFERENCES.zplDarkness
    ),
    zplSpeed: clampPreferenceNumber(
      record.zplSpeed,
      2,
      4,
      DEFAULT_ZEBRA_PRINT_PREFERENCES.zplSpeed
    ),
    gapDetection:
      typeof record.gapDetection === 'boolean'
        ? record.gapDetection
        : DEFAULT_ZEBRA_PRINT_PREFERENCES.gapDetection,
    showQuantity:
      typeof record.showQuantity === 'boolean'
        ? record.showQuantity
        : DEFAULT_ZEBRA_PRINT_PREFERENCES.showQuantity,
  };
}

/** Charge les préférences depuis `localStorage` avec validation et repli sûr. */
export function loadZebraPrintPreferences(): ZebraPrintPreferences {
  const storage = getSafeStorage();
  if (!storage) return { ...DEFAULT_ZEBRA_PRINT_PREFERENCES };
  try {
    const serialized = storage.getItem(ZEBRA_PRINT_PREFERENCES_STORAGE_KEY);
    if (!serialized) return { ...DEFAULT_ZEBRA_PRINT_PREFERENCES };
    const parsed = JSON.parse(serialized) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'version' in parsed &&
      (parsed as { version?: unknown }).version !== 1
    ) {
      return { ...DEFAULT_ZEBRA_PRINT_PREFERENCES };
    }
    return normalizeZebraPrintPreferences(parsed);
  } catch {
    return { ...DEFAULT_ZEBRA_PRINT_PREFERENCES };
  }
}

/** Sauvegarde les préférences normalisées dans `localStorage`. */
export function saveZebraPrintPreferences(preferences: ZebraPrintPreferences): boolean {
  const storage = getSafeStorage();
  if (!storage) return false;
  try {
    const normalized = normalizeZebraPrintPreferences(preferences);
    storage.setItem(
      ZEBRA_PRINT_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ version: 1, ...normalized })
    );
    return true;
  } catch {
    return false;
  }
}

/** Supprime la sauvegarde locale des préférences d'impression Zebra. */
export function resetZebraPrintPreferences(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(ZEBRA_PRINT_PREFERENCES_STORAGE_KEY);
  } catch {
    // Ignore un stockage local indisponible ou bloqué.
  }
}
