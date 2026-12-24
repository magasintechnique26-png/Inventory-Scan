/**
 * @fileoverview Service de personnalisation centralisée de l'interface.
 * Persiste localement (localStorage) le nom de l'application, les logos embarqués
 * sous forme de data URL, les libellés des menus et les noms des colonnes.
 * Les identifiants techniques (vues, clés de tri/filtre, schéma SQLite) restent strictement
 * inchangés : seuls les textes et images affichés sont résolus à partir de cette configuration.
 */

import { useSyncExternalStore } from 'react';
import type { AppView } from '../types/inventory';
import {
  applyTypographyVariables,
  DEFAULT_TYPOGRAPHY_SETTINGS,
  normalizeTypographySettings,
  type TypographySettings,
} from './themeService';

export const APP_CUSTOMIZATION_STORAGE_KEY = 'inv_app_customization_v1';
export const DEFAULT_APP_NAME = 'Inventaire Douchette';
export const MAX_APP_NAME_LENGTH = 80;
export const MAX_LABEL_LENGTH = 60;
export const MAX_LOGO_DATA_URL_LENGTH = 1_500_000;

export type AppMenuLabelKey = AppView;

export type AppColumnLabelKey =
  | 'barcodes.lineNumber'
  | 'barcodes.barcode'
  | 'barcodes.reference'
  | 'barcodes.designation'
  | 'barcodes.emplacement'
  | 'barcodes.stockTheorique'
  | 'barcodes.quantite'
  | 'barcodes.actions'
  | 'references.lineNumber'
  | 'references.emplacement'
  | 'references.reference'
  | 'references.designation'
  | 'references.stockTheorique'
  | 'references.barcodeCount'
  | 'references.updatedAt'
  | 'references.actions'
  | 'entries.lineNumber'
  | 'entries.lastScan'
  | 'entries.emplacement'
  | 'entries.reference'
  | 'entries.designation'
  | 'entries.scans'
  | 'entries.total'
  | 'entries.stockTheorique'
  | 'entries.variance'
  | 'entries.actions'
  | 'history.time'
  | 'history.dateTime'
  | 'history.session'
  | 'history.codeArticle'
  | 'history.designation'
  | 'history.modeSource'
  | 'history.barcode'
  | 'history.emplacement'
  | 'history.quantity'
  | 'history.actions'
  | 'report.lineNumber'
  | 'report.emplacement'
  | 'report.reference'
  | 'report.designation'
  | 'report.barcodeCount'
  | 'report.stockTheorique'
  | 'report.quantiteComptee'
  | 'report.ecart'
  | 'report.lastScan'
  | 'report.statut';

export interface AppCustomizationConfig extends TypographySettings {
  /** Nom affiché de l'application (barre latérale, en-tête, titre de fenêtre). */
  appName: string;
  /** Logo principal / marque encodé en data URL locale, ou `null`. */
  mainLogo: string | null;
  /** Icône compacte encodée en data URL locale, ou `null`. */
  compactLogo: string | null;
  /** Libellés affichés pour chaque menu, indexés par l'identifiant technique de vue. */
  menuLabels: Record<AppMenuLabelKey, string>;
  /** Noms de colonnes affichés, indexés par clé d'affichage stable. */
  columnLabels: Record<AppColumnLabelKey, string>;
}

export interface AppCustomizationPatch extends Partial<TypographySettings> {
  appName?: string;
  mainLogo?: string | null;
  compactLogo?: string | null;
  menuLabels?: Partial<Record<AppMenuLabelKey, string>>;
  columnLabels?: Partial<Record<AppColumnLabelKey, string>>;
}

export interface AppCustomizationSaveResult {
  ok: boolean;
  config: AppCustomizationConfig;
  error?: string;
}

export interface ColumnLabelGroup {
  id: string;
  title: string;
  items: ReadonlyArray<{
    key: AppColumnLabelKey;
    defaultLabel: string;
  }>;
}

export const APP_MENU_KEYS: readonly AppMenuLabelKey[] = [
  'dashboard',
  'scanner',
  'history',
  'references',
  'barcodes',
  'report',
  'zebra-print',
  'database',
  'settings',
];

export const DEFAULT_MENU_LABELS: Record<AppMenuLabelKey, string> = {
  dashboard: 'Tableau de bord',
  scanner: 'Saisie Douchette',
  history: 'Historique de scan',
  references: 'Références articles',
  barcodes: 'Liste des codes-barres',
  report: 'Écarts & Export',
  'zebra-print': 'Impression Étiquettes Zebra',
  database: 'Base de données',
  settings: 'Configuration',
};

export const COLUMN_LABEL_GROUPS: readonly ColumnLabelGroup[] = [
  {
    id: 'barcodes',
    title: 'Liste des codes-barres',
    items: [
      { key: 'barcodes.lineNumber', defaultLabel: 'N°' },
      { key: 'barcodes.barcode', defaultLabel: 'Code-Barre' },
      { key: 'barcodes.reference', defaultLabel: 'Référence' },
      { key: 'barcodes.designation', defaultLabel: 'Désignation' },
      { key: 'barcodes.emplacement', defaultLabel: 'Emplacement' },
      { key: 'barcodes.stockTheorique', defaultLabel: 'Stock Théo.' },
      { key: 'barcodes.quantite', defaultLabel: 'Quantité / Incrément' },
      { key: 'barcodes.actions', defaultLabel: 'Actions' },
    ],
  },
  {
    id: 'references',
    title: 'Références articles',
    items: [
      { key: 'references.lineNumber', defaultLabel: 'N°' },
      { key: 'references.emplacement', defaultLabel: 'Emplacement' },
      { key: 'references.reference', defaultLabel: 'Référence' },
      { key: 'references.designation', defaultLabel: 'Désignation' },
      { key: 'references.stockTheorique', defaultLabel: 'Stock Théo.' },
      { key: 'references.barcodeCount', defaultLabel: 'Codes-Barres' },
      { key: 'references.updatedAt', defaultLabel: 'Mise à jour' },
      { key: 'references.actions', defaultLabel: 'Actions' },
    ],
  },
  {
    id: 'entries',
    title: 'Saisies regroupées (journal douchette)',
    items: [
      { key: 'entries.lineNumber', defaultLabel: 'N°' },
      { key: 'entries.lastScan', defaultLabel: 'Dernier scan' },
      { key: 'entries.emplacement', defaultLabel: 'Emplacement' },
      { key: 'entries.reference', defaultLabel: 'Code Article' },
      { key: 'entries.designation', defaultLabel: 'Désignation' },
      { key: 'entries.scans', defaultLabel: 'Scans' },
      { key: 'entries.total', defaultLabel: 'Total entré' },
      { key: 'entries.stockTheorique', defaultLabel: 'Stock th.' },
      { key: 'entries.variance', defaultLabel: 'Écart / Manque' },
      { key: 'entries.actions', defaultLabel: 'Actions' },
    ],
  },
  {
    id: 'history',
    title: 'Historique brut des scans',
    items: [
      { key: 'history.time', defaultLabel: 'Heure' },
      { key: 'history.dateTime', defaultLabel: 'Date / Heure' },
      { key: 'history.session', defaultLabel: 'Session' },
      { key: 'history.codeArticle', defaultLabel: 'Code Article' },
      { key: 'history.designation', defaultLabel: 'Désignation' },
      { key: 'history.modeSource', defaultLabel: 'Mode / Source' },
      { key: 'history.barcode', defaultLabel: 'Code scanné' },
      { key: 'history.emplacement', defaultLabel: 'Emplacement' },
      { key: 'history.quantity', defaultLabel: 'Quantité' },
      { key: 'history.actions', defaultLabel: 'Actions' },
    ],
  },
  {
    id: 'report',
    title: 'Écarts & Export — Rapprochement',
    items: [
      { key: 'report.lineNumber', defaultLabel: 'N°' },
      { key: 'report.emplacement', defaultLabel: 'Emplacement' },
      { key: 'report.reference', defaultLabel: 'Code Article' },
      { key: 'report.designation', defaultLabel: 'Désignation' },
      { key: 'report.barcodeCount', defaultLabel: 'Codes-Barres' },
      { key: 'report.stockTheorique', defaultLabel: 'Stock Théo.' },
      { key: 'report.quantiteComptee', defaultLabel: 'Compté' },
      { key: 'report.ecart', defaultLabel: 'Écart' },
      { key: 'report.lastScan', defaultLabel: 'Dernier scan' },
      { key: 'report.statut', defaultLabel: 'Statut' },
    ],
  },
];

function buildDefaultColumnLabels(): Record<AppColumnLabelKey, string> {
  const labels = {} as Record<AppColumnLabelKey, string>;
  for (const group of COLUMN_LABEL_GROUPS) {
    for (const item of group.items) {
      labels[item.key] = item.defaultLabel;
    }
  }
  return labels;
}

export const DEFAULT_COLUMN_LABELS: Record<AppColumnLabelKey, string> =
  buildDefaultColumnLabels();

const ALL_COLUMN_LABEL_KEYS: readonly AppColumnLabelKey[] = COLUMN_LABEL_GROUPS.flatMap(
  (group) => group.items.map((item) => item.key)
);

export const DEFAULT_APP_CUSTOMIZATION: AppCustomizationConfig = {
  appName: DEFAULT_APP_NAME,
  mainLogo: null,
  compactLogo: null,
  menuLabels: { ...DEFAULT_MENU_LABELS },
  columnLabels: { ...DEFAULT_COLUMN_LABELS },
  ...DEFAULT_TYPOGRAPHY_SETTINGS,
};

function cloneConfig(config: AppCustomizationConfig): AppCustomizationConfig {
  return {
    ...config,
    menuLabels: { ...config.menuLabels },
    columnLabels: { ...config.columnLabels },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeText(value: unknown, fallback: string, maxLength: number): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  return value.replace(/[\r\n\t]+/g, ' ').slice(0, maxLength);
}

function normalizeLogoDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  if (!value.startsWith('data:image/')) {
    return null;
  }
  if (value.length > MAX_LOGO_DATA_URL_LENGTH) {
    return null;
  }
  return value;
}

function sanitizeConfig(value: unknown): AppCustomizationConfig {
  const record = isRecord(value) ? value : {};
  const storedMenuLabels = isRecord(record.menuLabels) ? record.menuLabels : {};
  const storedColumnLabels = isRecord(record.columnLabels) ? record.columnLabels : {};

  const menuLabels = { ...DEFAULT_MENU_LABELS };
  for (const key of APP_MENU_KEYS) {
    menuLabels[key] = normalizeText(
      storedMenuLabels[key],
      DEFAULT_MENU_LABELS[key],
      MAX_LABEL_LENGTH
    );
  }

  const columnLabels = { ...DEFAULT_COLUMN_LABELS };
  for (const key of ALL_COLUMN_LABEL_KEYS) {
    columnLabels[key] = normalizeText(
      storedColumnLabels[key],
      DEFAULT_COLUMN_LABELS[key],
      MAX_LABEL_LENGTH
    );
  }

  const typography = normalizeTypographySettings(record);

  return {
    appName: normalizeText(record.appName, DEFAULT_APP_NAME, MAX_APP_NAME_LENGTH),
    mainLogo: normalizeLogoDataUrl(record.mainLogo),
    compactLogo: normalizeLogoDataUrl(record.compactLogo),
    menuLabels,
    columnLabels,
    ...typography,
  };
}

const listeners = new Set<() => void>();
let cachedConfig: AppCustomizationConfig | null = null;
let storageListenerAttached = false;

function emitChange(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function attachStorageListener(): void {
  if (typeof window === 'undefined' || storageListenerAttached) {
    return;
  }
  storageListenerAttached = true;
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === APP_CUSTOMIZATION_STORAGE_KEY) {
      cachedConfig = readConfigFromStorage();
      emitChange();
    }
  });
}

function readConfigFromStorage(): AppCustomizationConfig {
  if (typeof window === 'undefined') {
    applyTypographyVariables(DEFAULT_APP_CUSTOMIZATION);
    return cloneConfig(DEFAULT_APP_CUSTOMIZATION);
  }
  try {
    const raw = window.localStorage.getItem(APP_CUSTOMIZATION_STORAGE_KEY);
    if (!raw) {
      applyTypographyVariables(DEFAULT_APP_CUSTOMIZATION);
      return cloneConfig(DEFAULT_APP_CUSTOMIZATION);
    }
    const sanitized = sanitizeConfig(JSON.parse(raw) as unknown);
    applyTypographyVariables(sanitized);
    return sanitized;
  } catch {
    applyTypographyVariables(DEFAULT_APP_CUSTOMIZATION);
    return cloneConfig(DEFAULT_APP_CUSTOMIZATION);
  }
}

/**
 * Retourne la configuration courante (chargée une fois depuis localStorage puis mise en cache).
 */
export function getAppCustomization(): AppCustomizationConfig {
  if (cachedConfig === null) {
    attachStorageListener();
    cachedConfig = readConfigFromStorage();
  }
  return cachedConfig;
}

function saveAppCustomization(
  next: AppCustomizationConfig
): AppCustomizationSaveResult {
  const sanitized = sanitizeConfig(next);
  applyTypographyVariables(sanitized);
  let ok = true;
  let error: string | undefined;

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        APP_CUSTOMIZATION_STORAGE_KEY,
        JSON.stringify(sanitized)
      );
    } catch {
      ok = false;
      error =
        'Impossible d’enregistrer la personnalisation dans le stockage local (quota dépassé ou stockage désactivé).';
    }
  }

  cachedConfig = sanitized;
  emitChange();

  if (!ok) {
    return { ok, config: sanitized, error };
  }
  return { ok, config: sanitized };
}

/**
 * Applique une mise à jour partielle de la personnalisation et la persiste localement.
 */
export function updateAppCustomization(
  patch: AppCustomizationPatch
): AppCustomizationSaveResult {
  const current = getAppCustomization();
  const next: AppCustomizationConfig = {
    appName: patch.appName !== undefined ? patch.appName : current.appName,
    mainLogo: patch.mainLogo !== undefined ? patch.mainLogo : current.mainLogo,
    compactLogo:
      patch.compactLogo !== undefined ? patch.compactLogo : current.compactLogo,
    menuLabels: patch.menuLabels
      ? { ...current.menuLabels, ...patch.menuLabels }
      : { ...current.menuLabels },
    columnLabels: patch.columnLabels
      ? { ...current.columnLabels, ...patch.columnLabels }
      : { ...current.columnLabels },
    labelsFontFamily:
      patch.labelsFontFamily !== undefined
        ? patch.labelsFontFamily
        : current.labelsFontFamily,
    labelsFontSizePx:
      patch.labelsFontSizePx !== undefined
        ? patch.labelsFontSizePx
        : current.labelsFontSizePx,
    headingFontFamily:
      patch.headingFontFamily !== undefined
        ? patch.headingFontFamily
        : current.headingFontFamily,
    headingFontSizePx:
      patch.headingFontSizePx !== undefined
        ? patch.headingFontSizePx
        : current.headingFontSizePx,
  };
  return saveAppCustomization(next);
}

/**
 * Restaure toutes les valeurs par défaut (nom, logos, menus et colonnes).
 */
export function resetAppCustomization(): AppCustomizationSaveResult {
  return saveAppCustomization(cloneConfig(DEFAULT_APP_CUSTOMIZATION));
}

/** Résout le nom affiché de l'application avec repli sur le nom par défaut. */
export function resolveAppName(customization: AppCustomizationConfig): string {
  const trimmed = customization.appName.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_APP_NAME;
}

/** Résout le libellé d'affichage d'un menu sans modifier son identifiant de vue. */
export function resolveMenuLabel(
  customization: AppCustomizationConfig,
  key: AppMenuLabelKey
): string {
  const value = customization.menuLabels[key];
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_MENU_LABELS[key];
}

/** Résout le nom d'affichage d'une colonne sans modifier sa clé technique. */
export function resolveColumnLabel(
  customization: AppCustomizationConfig,
  key: AppColumnLabelKey
): string {
  const value = customization.columnLabels[key];
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_COLUMN_LABELS[key];
}

function subscribe(listener: () => void): () => void {
  attachStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getServerSnapshot(): AppCustomizationConfig {
  return DEFAULT_APP_CUSTOMIZATION;
}

/**
 * Hook React abonné à la configuration de personnalisation persistée localement.
 */
export function useAppCustomization(): AppCustomizationConfig {
  return useSyncExternalStore(subscribe, getAppCustomization, getServerSnapshot);
}
