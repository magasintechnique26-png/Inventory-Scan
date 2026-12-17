/**
 * @fileoverview Couche d'accès aux données (Repository Pattern) isolant la persistance locale
 * des composants UI. Conçue pour correspondre aux trois tables relationnelles
 * `stock_references`, `product_barcodes` et `inventory_entries`.
 */

import {
  BackupValidationResult,
  BarcodeImportPreview,
  BarcodeImportRow,
  BarcodeImportSummary,
  ConsolidatedStockRow,
  DatabaseBackupPayload,
  EntryImportRow,
  ImportInternalDuplicate,
  InventoryEntry,
  ProductBarcode,
  ResolvedScanTarget,
  SessionConfig,
  StockFieldDiff,
  StockImportDiffRow,
  StockImportPreview,
  StockImportRow,
  StockImportSummary,
  StockReference,
} from '../types/inventory';
import { generateId, normalizeCode, roundQty } from '../utils/codeUtils';
import { computeStockVariance } from '../utils/entryGrouping';
import { createDemoSeed, createStressSeed } from './seedData';

/**
 * Résultat explicite d'une opération d'écriture dans le stockage local.
 */
export type StorageWriteResult = { ok: true } | { ok: false; error: string };

/**
 * Contrat d'accès aux données d'inventaire.
 * Toute implémentation (LocalStorage, SQLite, API REST) doit respecter cette interface.
 */
export interface InventoryRepository {
  /** Retourne toutes les références articles enregistrées. */
  getReferences(): StockReference[];
  /** Retourne l'ensemble des codes-barres enregistrés. */
  getBarcodes(): ProductBarcode[];
  /** Retourne les codes-barres rattachés à une référence spécifique. */
  getBarcodesForReference(refId: string): ProductBarcode[];
  /** Retourne le journal complet des saisies d'inventaire (du plus récent au plus ancien). */
  getEntries(): InventoryEntry[];
  /** Retourne la configuration courante de la session de douchette. */
  getSessionConfig(): SessionConfig;
  /** Retourne la liste triée et dédupliquée de tous les emplacements connus. */
  getDistinctLocations(): string[];
  /** Calcule le tableau consolidé croisant stock théorique, saisies comptées et écarts. */
  getConsolidatedReport(): ConsolidatedStockRow[];

  /** Résout un code scanné (code-barres prioritaire, sinon code article direct). */
  resolveCode(rawCode: string): ResolvedScanTarget | null;

  /** Définit et normalise l'emplacement actif forcé de la session. */
  setActiveEmplacement(
    emplacement: string
  ): { ok: true; session: SessionConfig } | { ok: false; error: string };
  /** Met à jour partiellement la configuration de session. */
  updateSessionConfig(
    patch: Partial<SessionConfig>
  ): { ok: true; session: SessionConfig } | { ok: false; error: string };

  /** Enregistre une nouvelle saisie de comptage dans le journal. */
  recordEntry(input: {
    reference: StockReference;
    barcodeScanned: string;
    quantite: number;
    emplacementOverride?: string;
  }): { ok: true; entry: InventoryEntry } | { ok: false; error: string };
  /** Met à jour la quantité d'une saisie existante. */
  updateEntryQuantity(entryId: string, quantite: number): StorageWriteResult;
  /** Met à jour l'emplacement d'une saisie existante. */
  updateEntryLocation(entryId: string, emplacement: string): StorageWriteResult;
  /** Supprime une saisie du journal. */
  deleteEntry(entryId: string): StorageWriteResult;
  /** Vide intégralement le journal des saisies sans effacer les références. */
  clearEntries(): StorageWriteResult;
  /** Remplace le cache local des saisies par la liste autoritative reçue de l'API SQLite. */
  syncEntriesFromApi(entries: InventoryEntry[]): StorageWriteResult;
  /** Insère ou met à jour une saisie reçue de l'API SQLite dans le cache local. */
  upsertEntryFromApi(entry: InventoryEntry): StorageWriteResult;
  /** Remplace le cache local du catalogue (références + codes-barres) depuis l'API SQLite. */
  syncCatalogFromApi(
    references: StockReference[],
    barcodes: ProductBarcode[]
  ): StorageWriteResult;

  /** Crée ou met à jour une référence article identifiée par son `code_article`. */
  upsertReference(input: {
    code_article: string;
    designation: string;
    emplacement_defaut?: string;
    stock_theorique?: number;
    preventOverwrite?: boolean;
  }):
    | { ok: true; reference: StockReference; created: boolean }
    | { ok: false; error: string };
  /** Supprime une référence, ses codes-barres et ses saisies associées en cascade. */
  deleteReference(refId: string): StorageWriteResult;
  /** Rattache un nouveau code-barres unique à une référence existante. */
  addBarcode(input: {
    ref_id: string;
    barcode: string;
    quantite_colis?: number;
  }): { ok: true; barcode: ProductBarcode } | { ok: false; reason: string };
  /** Met à jour l'incrément par colis d'un code-barres. */
  updateBarcodeQuantity(barcodeId: string, quantite_colis: number): StorageWriteResult;
  /** Met à jour l'emplacement par défaut d'une référence et de ses codes-barres liés. */
  updateLocation(input: {
    refId?: string;
    barcodeId?: string;
    emplacement: string;
  }): { ok: true; emplacement: string } | { ok: false; error: string };
  /** Supprime un code-barres spécifique. */
  deleteBarcode(barcodeId: string): StorageWriteResult;

  /** Importe en lot des références de stock (création / mise à jour + code-barres optionnel). */
  importStockRows(
    rows: StockImportRow[]
  ): { ok: true; summary: StockImportSummary } | { ok: false; error: string };
  /** Analyse préalable d'un import de stock : doublons internes (Étape A) et diff vs base (Étape B). */
  previewStockImport(
    rows: Array<StockImportRow & { lineNumber?: number }>
  ): StockImportPreview;
  /**
   * Applique un import de stock avec sélection des écrasements (Étape C).
   * Conserve strictement l'identifiant `id` d'origine lors des mises à jour sur place.
   */
  applyStockImport(
    rows: StockImportRow[],
    selectedOverwriteCodes?: Set<string>
  ): { ok: true; summary: StockImportSummary; conflicts: string[] } | { ok: false; error: string };
  /** Analyse préalable d'un import multi-codes-barres (doublons internes et comparaison base). */
  previewBarcodeImport(
    rows: Array<BarcodeImportRow & { lineNumber?: number }>
  ): BarcodeImportPreview;
  /** Importe en lot des associations multi-codes-barres avec détection des doublons et conflits. */
  importBarcodeRows(
    rows: BarcodeImportRow[]
  ): { ok: true; summary: BarcodeImportSummary } | { ok: false; error: string };

  /** Exporte une sauvegarde JSON complète et horodatée de toutes les tables. */
  exportBackupPayload(): DatabaseBackupPayload;
  /** Vérifie la structure et la cohérence relationnelle d'une sauvegarde JSON. */
  validateBackupPayload(raw: unknown): BackupValidationResult;
  /** Restaure la base locale à partir d'une sauvegarde JSON validée. */
  restoreFromBackup(
    raw: unknown
  ):
    | { ok: true; counts: { references: number; barcodes: number; entries: number } }
    | { ok: false; errors: string[] };

  /** Applique des créations/mises à jour sur place de codes-barres (sans suppression). */
  applyUnifiedBarcodes(
    rows: BarcodeImportRow[]
  ): { ok: true; created: number; updated: number; ignored: number } | { ok: false; error: string };

  /** Applique des créations/mises à jour sur place de saisies/mouvements (sans suppression d'historique). */
  applyUnifiedEntries(
    rows: EntryImportRow[]
  ): { ok: true; created: number; updated: number; ignored: number } | { ok: false; error: string };

  /** Fusionne une sauvegarde JSON sur place sans suppression destructive des tables existantes. */
  applyNonDestructiveBackupMerge(input: {
    references: StockReference[];
    barcodes: ProductBarcode[];
    entries: InventoryEntry[];
  }):
    | {
        ok: true;
        counts: {
          references: { created: number; updated: number; ignored: number };
          barcodes: { created: number; updated: number; ignored: number };
          entries: { created: number; updated: number; ignored: number };
        };
      }
    | { ok: false; error: string };

  /** Réinitialise la base avec le jeu d'essai standard. */
  loadDemoData(): StorageWriteResult;
  /** Remplace la base par un jeu de test de charge (5 400 codes-barres par défaut). */
  loadStressTestData(
    targetBarcodes?: number
  ):
    | { ok: true; referencesCount: number; barcodesCount: number }
    | { ok: false; error: string };
  /** Efface `stock_references` ainsi que `product_barcodes` et `inventory_entries` liés en cascade. */
  clearStockReferences(): StorageWriteResult;
  /** Vide intégralement toutes les tables locales et réinitialise l'emplacement actif. */
  resetAllData(): StorageWriteResult;
  /**
   * Vide intégralement `inventory_entries`, `product_barcodes` et `stock_references`
   * tout en conservant la configuration de session (`SessionConfig`) et le thème.
   */
  resetAllTablesPreservingSession(): StorageWriteResult;
}

const STORAGE_KEYS = {
  REFERENCES: 'inv_sqlite_ready_stock_references_v1',
  BARCODES: 'inv_sqlite_ready_product_barcodes_v1',
  ENTRIES: 'inv_sqlite_ready_inventory_entries_v1',
  SESSION: 'inv_sqlite_ready_session_config_v1',
  INITIALIZED: 'inv_sqlite_ready_initialized_v1',
} as const;

/**
 * Clé `sessionStorage` de l'emplacement actif. `sessionStorage` étant propre à chaque
 * fenêtre Electron (ou onglet navigateur), deux sessions peuvent scanner sur des
 * emplacements différents sans écraser la préférence globale.
 */
const SESSION_ACTIVE_LOCATION_KEY = 'inv_session_active_location_v1';

/** Clé `localStorage` signalant qu'une restauration locale doit remplacer SQLite au retour de l'API. */
const PENDING_FULL_RESTORE_KEY = 'inv_sqlite_pending_full_restore_v1';

/**
 * Marque qu'une restauration locale complète (mode `replace`) reste à pousser vers SQLite
 * dès que l'API FastAPI redevient joignable.
 */
export function markPendingFullRestore(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PENDING_FULL_RESTORE_KEY, '1');
  } catch {
    // Quota / mode privé : la synchronisation sera simplement rejouée au prochain import.
  }
}

/** Indique si une restauration complète locale attend d'être rejouée vers SQLite. */
export function hasPendingFullRestore(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PENDING_FULL_RESTORE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Efface le drapeau de restauration complète une fois la synchronisation SQLite confirmée. */
export function clearPendingFullRestore(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_FULL_RESTORE_KEY);
  } catch {
    // Ignore les erreurs d'accès au stockage navigateur
  }
}

const DEFAULT_SESSION: SessionConfig = {
  activeEmplacement: '',
  soundEnabled: true,
  lockFocus: true,
};

/** Lit l'emplacement actif propre à la fenêtre courante (`null` si aucun override). */
function readSessionActiveEmplacement(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_ACTIVE_LOCATION_KEY);
    return raw === null ? null : normalizeCode(raw);
  } catch {
    return null;
  }
}

/** Persiste l'emplacement actif uniquement pour la fenêtre courante. */
function writeSessionActiveEmplacement(emplacement: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.sessionStorage.setItem(SESSION_ACTIVE_LOCATION_KEY, normalizeCode(emplacement));
    return true;
  } catch {
    return false;
  }
}

/** Supprime l'override de session afin de revenir à la préférence globale. */
function clearSessionActiveEmplacement(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_ACTIVE_LOCATION_KEY);
  } catch {
    // Ignore les erreurs d'accès au stockage navigateur
  }
}


/** Vérifie qu'une valeur désérialisée est un objet simple (hors `null` et tableaux). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Détecte une erreur de dépassement de quota `localStorage` selon les différents navigateurs. */
function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: string; code?: number };
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014
  );
}

/** Traduit une exception d'écriture `localStorage` en message exploitable par l'utilisateur. */
function formatStorageWriteError(error: unknown): string {
  if (isQuotaExceededError(error)) {
    return 'Stockage local saturé (quota localStorage dépassé). Exportez vos données ou libérez de l’espace avant de continuer.';
  }
  if (error instanceof Error && error.message) {
    return `Erreur d’enregistrement local : ${error.message}`;
  }
  return 'Impossible d’enregistrer les données dans le stockage local.';
}

/** Valide et normalise un enregistrement brut de `stock_references` lu depuis le stockage local. */
function sanitizeStockReference(raw: unknown): StockReference | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.code_article !== 'string' || !raw.code_article.trim()) return null;

  const code_article = normalizeCode(raw.code_article);
  if (!code_article) return null;

  const designation =
    typeof raw.designation === 'string' && raw.designation.trim()
      ? raw.designation
      : code_article;
  const emplacement_defaut =
    typeof raw.emplacement_defaut === 'string' ? normalizeCode(raw.emplacement_defaut) : '';
  const stock_theorique =
    typeof raw.stock_theorique === 'number' &&
    Number.isFinite(raw.stock_theorique) &&
    raw.stock_theorique >= 0
      ? roundQty(raw.stock_theorique)
      : 0;
  const updated_at = typeof raw.updated_at === 'string' ? raw.updated_at : '';

  return {
    id: raw.id,
    code_article,
    designation,
    emplacement_defaut,
    stock_theorique,
    updated_at,
  };
}

/** Valide et normalise un enregistrement brut de `product_barcodes` (quantité colis > 0 garantie). */
function sanitizeProductBarcode(raw: unknown): ProductBarcode | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.ref_id !== 'string' || !raw.ref_id.trim()) return null;
  if (typeof raw.barcode !== 'string' || !raw.barcode.trim()) return null;

  const barcode = normalizeCode(raw.barcode);
  if (!barcode) return null;

  const code_article =
    typeof raw.code_article === 'string' ? normalizeCode(raw.code_article) : '';
  const roundedColis =
    typeof raw.quantite_colis === 'number' &&
    Number.isFinite(raw.quantite_colis) &&
    raw.quantite_colis > 0
      ? roundQty(raw.quantite_colis)
      : 1;
  const quantite_colis = roundedColis > 0 ? roundedColis : 1;
  const emplacement =
    typeof raw.emplacement === 'string' && raw.emplacement.trim()
      ? normalizeCode(raw.emplacement)
      : undefined;
  const updated_at = typeof raw.updated_at === 'string' ? raw.updated_at : '';

  return {
    id: raw.id,
    ref_id: raw.ref_id,
    code_article,
    barcode,
    quantite_colis,
    ...(emplacement !== undefined ? { emplacement } : {}),
    updated_at,
  };
}

/** Valide et normalise une saisie brute de `inventory_entries` (quantité > 0 garantie). */
function sanitizeInventoryEntry(raw: unknown): InventoryEntry | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.code_article !== 'string' || !raw.code_article.trim()) return null;

  const code_article = normalizeCode(raw.code_article);
  if (!code_article) return null;

  const ref_id = typeof raw.ref_id === 'string' ? raw.ref_id : '';
  const emplacement =
    typeof raw.emplacement === 'string' && raw.emplacement.trim()
      ? normalizeCode(raw.emplacement)
      : 'NON DÉFINI';
  const designation =
    typeof raw.designation === 'string' && raw.designation.trim()
      ? raw.designation
      : code_article;
  const barcode_scanned =
    typeof raw.barcode_scanned === 'string' && raw.barcode_scanned.trim()
      ? normalizeCode(raw.barcode_scanned)
      : code_article;
  const roundedQty =
    typeof raw.quantite === 'number' && Number.isFinite(raw.quantite) && raw.quantite > 0
      ? roundQty(raw.quantite)
      : 1;
  const quantite = roundedQty > 0 ? roundedQty : 1;
  const timestamp =
    typeof raw.timestamp === 'string' && raw.timestamp
      ? raw.timestamp
      : new Date(0).toISOString();

  return {
    id: raw.id,
    emplacement,
    ref_id,
    code_article,
    designation,
    barcode_scanned,
    quantite,
    timestamp,
  };
}

/** Valide et complète la configuration de session avec les valeurs par défaut manquantes. */
function sanitizeSessionConfig(raw: Record<string, unknown>): SessionConfig {
  return {
    activeEmplacement:
      typeof raw.activeEmplacement === 'string'
        ? normalizeCode(raw.activeEmplacement)
        : DEFAULT_SESSION.activeEmplacement,
    soundEnabled:
      typeof raw.soundEnabled === 'boolean' ? raw.soundEnabled : DEFAULT_SESSION.soundEnabled,
    lockFocus:
      typeof raw.lockFocus === 'boolean' ? raw.lockFocus : DEFAULT_SESSION.lockFocus,
  };
}

/**
 * Implémentation navigateur de {@link InventoryRepository} reposant sur `localStorage`
 * avec cache mémoire invalidé à chaque écriture locale ou événement `storage`.
 */
class LocalStorageInventoryRepository implements InventoryRepository {
  private readonly tableCache = new Map<string, unknown>();

  /** Invalide le cache mémoire lorsqu'un autre onglet modifie `localStorage`. */
  private readonly handleStorageEvent = (event: StorageEvent): void => {
    if (typeof window !== 'undefined' && event.storageArea && event.storageArea !== window.localStorage) {
      return;
    }
    if (event.key === null) {
      this.tableCache.clear();
      return;
    }
    this.tableCache.delete(event.key);
  };

  constructor() {
    this.ensureInitialized();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', this.handleStorageEvent);
    }
  }

  /**
   * Initialise la base locale avec les données de démonstration au premier lancement.
   */
  private ensureInitialized(): void {
    try {
      const initialized = localStorage.getItem(STORAGE_KEYS.INITIALIZED);
      if (!initialized) {
        const seed = createDemoSeed();
        const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, seed.references);
        const r2 = this.writeTable(STORAGE_KEYS.BARCODES, seed.barcodes);
        const r3 = this.writeTable(STORAGE_KEYS.ENTRIES, seed.entries);
        const r4 = this.writeTable(STORAGE_KEYS.SESSION, DEFAULT_SESSION);
        if (r1.ok && r2.ok && r3.ok && r4.ok) {
          localStorage.setItem(STORAGE_KEYS.INITIALIZED, '1');
        }
      }
    } catch {
      // Tolérance si localStorage est désactivé (mode privé strict)
    }
  }

  /**
   * Lit et désérialise un tableau stocké dans `localStorage` avec cache mémoire
   * et validation minimale de chaque élément.
   */
  private readArrayTable<T>(key: string, sanitizeItem: (raw: unknown) => T | null): T[] {
    if (this.tableCache.has(key)) {
      return (this.tableCache.get(key) as T[]).slice();
    }

    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        const empty: T[] = [];
        this.tableCache.set(key, empty);
        return [];
      }
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        const empty: T[] = [];
        this.tableCache.set(key, empty);
        return [];
      }
      const validated: T[] = [];
      for (let i = 0; i < parsed.length; i++) {
        const clean = sanitizeItem(parsed[i]);
        if (clean !== null) {
          validated.push(clean);
        }
      }
      this.tableCache.set(key, validated);
      return validated.slice();
    } catch {
      return [];
    }
  }

  /**
   * Lit et désérialise un objet stocké dans `localStorage` avec cache mémoire
   * et validation minimale de sa structure.
   */
  private readObjectTable<T extends object>(
    key: string,
    fallback: T,
    sanitizeObject: (raw: Record<string, unknown>) => T
  ): T {
    if (this.tableCache.has(key)) {
      return { ...(this.tableCache.get(key) as T) };
    }

    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        this.tableCache.set(key, { ...fallback });
        return { ...fallback };
      }
      const parsed: unknown = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        const validated = sanitizeObject(parsed);
        this.tableCache.set(key, validated);
        return { ...validated };
      }
      this.tableCache.set(key, { ...fallback });
      return { ...fallback };
    } catch {
      return { ...fallback };
    }
  }

  /**
   * Sérialise et écrit une table dans `localStorage` en invalidant le cache
   * et en retournant un résultat explicite en cas d'erreur (ex. `QuotaExceededError`).
   */
  private writeTable<T>(key: string, data: T): StorageWriteResult {
    this.tableCache.delete(key);
    try {
      localStorage.setItem(key, JSON.stringify(data));
      const snapshot = Array.isArray(data)
        ? data.slice()
        : data && typeof data === 'object'
        ? { ...(data as object) }
        : data;
      this.tableCache.set(key, snapshot);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: formatStorageWriteError(error),
      };
    }
  }

  /** @inheritdoc */
  getReferences(): StockReference[] {
    return this.readArrayTable<StockReference>(
      STORAGE_KEYS.REFERENCES,
      sanitizeStockReference
    );
  }

  /** @inheritdoc */
  getBarcodes(): ProductBarcode[] {
    return this.readArrayTable<ProductBarcode>(
      STORAGE_KEYS.BARCODES,
      sanitizeProductBarcode
    );
  }

  /** @inheritdoc */
  getBarcodesForReference(refId: string): ProductBarcode[] {
    return this.getBarcodes().filter((b) => b.ref_id === refId);
  }

  /** @inheritdoc */
  getEntries(): InventoryEntry[] {
    return this.readArrayTable<InventoryEntry>(
      STORAGE_KEYS.ENTRIES,
      sanitizeInventoryEntry
    );
  }

  /** @inheritdoc */
  getSessionConfig(): SessionConfig {
    const globalConfig = this.readObjectTable<SessionConfig>(
      STORAGE_KEYS.SESSION,
      DEFAULT_SESSION,
      sanitizeSessionConfig
    );
    const sessionEmplacement = readSessionActiveEmplacement();
    return sessionEmplacement === null
      ? globalConfig
      : { ...globalConfig, activeEmplacement: sessionEmplacement };
  }

  /** @inheritdoc */
  getDistinctLocations(): string[] {
    const set = new Set<string>();
    for (const ref of this.getReferences()) {
      if (ref.emplacement_defaut) set.add(ref.emplacement_defaut);
    }
    for (const bc of this.getBarcodes()) {
      if (bc.emplacement) set.add(bc.emplacement);
    }
    for (const entry of this.getEntries()) {
      if (entry.emplacement && entry.emplacement !== 'NON DÉFINI') {
        set.add(entry.emplacement);
      }
    }
    const active = this.getSessionConfig().activeEmplacement;
    if (active) set.add(active);
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }

  /** @inheritdoc */
  getConsolidatedReport(): ConsolidatedStockRow[] {
    const refs = this.getReferences();
    const barcodes = this.getBarcodes();
    const entries = this.getEntries();

    const refIds = new Set<string>();
    const refIdByCode = new Map<string, string>();
    for (const ref of refs) {
      refIds.add(ref.id);
      refIdByCode.set(ref.code_article, ref.id);
    }

    const barcodesByRef = new Map<string, ProductBarcode[]>();
    for (const bc of barcodes) {
      const targetRefId = refIds.has(bc.ref_id)
        ? bc.ref_id
        : refIdByCode.get(bc.code_article);
      if (!targetRefId) continue;
      const list = barcodesByRef.get(targetRefId) ?? [];
      list.push(bc);
      barcodesByRef.set(targetRefId, list);
    }

    const entriesByRefId = new Map<
      string,
      { total: number; lastAt: string | null; locs: Set<string> }
    >();
    for (const entry of entries) {
      const targetRefId =
        entry.ref_id && refIds.has(entry.ref_id)
          ? entry.ref_id
          : refIdByCode.get(entry.code_article);
      if (!targetRefId) continue;

      const current = entriesByRefId.get(targetRefId) ?? {
        total: 0,
        lastAt: null,
        locs: new Set<string>(),
      };
      current.total = roundQty(current.total + entry.quantite);
      if (!current.lastAt || entry.timestamp > current.lastAt) {
        current.lastAt = entry.timestamp;
      }
      if (entry.emplacement) {
        current.locs.add(entry.emplacement);
      }
      entriesByRefId.set(targetRefId, current);
    }

    return refs.map((ref) => {
      const agg = entriesByRefId.get(ref.id);
      const quantite_comptee = agg ? roundQty(agg.total) : 0;
      // Même helper que le journal et la vue « Écarts & Export » : pas de formule dupliquée.
      const variance = computeStockVariance(quantite_comptee, ref.stock_theorique);
      const ecart = variance.ecart ?? 0;
      return {
        reference: ref,
        barcodes: barcodesByRef.get(ref.id) ?? [],
        quantite_comptee,
        ecart,
        last_scan_at: agg ? agg.lastAt : null,
        emplacements_scannes: agg ? Array.from(agg.locs) : [],
      };
    });
  }

  /** @inheritdoc */
  resolveCode(rawCode: string): ResolvedScanTarget | null {
    const normalized = normalizeCode(rawCode);
    if (!normalized) return null;

    const refs = this.getReferences();
    const barcodes = this.getBarcodes();

    // 1. Recherche prioritaire dans product_barcodes (relation 1:N)
    const matchedBarcode = barcodes.find((b) => b.barcode === normalized) ?? null;
    if (matchedBarcode) {
      const ref =
        refs.find((r) => r.id === matchedBarcode.ref_id) ??
        refs.find((r) => r.code_article === matchedBarcode.code_article);
      if (ref) {
        const roundedDefault =
          matchedBarcode.quantite_colis > 0 ? roundQty(matchedBarcode.quantite_colis) : 1;
        return {
          reference: ref,
          matchedBarcode,
          defaultQty: roundedDefault > 0 ? roundedDefault : 1,
        };
      }
    }

    // 2. Repli par code_article direct dans stock_references
    const directRef = refs.find((r) => r.code_article === normalized);
    if (directRef) {
      return {
        reference: directRef,
        matchedBarcode: null,
        defaultQty: 1,
      };
    }

    return null;
  }

  /** @inheritdoc */
  setActiveEmplacement(
    emplacement: string
  ): { ok: true; session: SessionConfig } | { ok: false; error: string } {
    const normalized = normalizeCode(emplacement);
    return this.updateSessionConfig({ activeEmplacement: normalized });
  }

  /** @inheritdoc */
  updateSessionConfig(
    patch: Partial<SessionConfig>
  ): { ok: true; session: SessionConfig } | { ok: false; error: string } {
    const current = this.getSessionConfig();
    const next: SessionConfig = {
      ...current,
      ...patch,
    };

    // L'emplacement actif est isolé par fenêtre : `sessionStorage` ne fuit pas vers
    // les autres sessions, alors que le son et le verrouillage du focus restent globaux.
    if (patch.activeEmplacement !== undefined) {
      const normalized = normalizeCode(patch.activeEmplacement);
      if (!writeSessionActiveEmplacement(normalized)) {
        return {
          ok: false,
          error: 'Impossible de mémoriser l’emplacement actif de cette session.',
        };
      }
      next.activeEmplacement = normalized;
    }

    if (patch.soundEnabled !== undefined || patch.lockFocus !== undefined) {
      const globalConfig = this.readObjectTable<SessionConfig>(
        STORAGE_KEYS.SESSION,
        DEFAULT_SESSION,
        sanitizeSessionConfig
      );
      const writeRes = this.writeTable(STORAGE_KEYS.SESSION, {
        ...globalConfig,
        soundEnabled: next.soundEnabled,
        lockFocus: next.lockFocus,
      });
      if (!writeRes.ok) {
        return writeRes;
      }
    }

    return { ok: true, session: next };
  }

  /** @inheritdoc */
  recordEntry(input: {
    reference: StockReference;
    barcodeScanned: string;
    quantite: number;
    emplacementOverride?: string;
  }): { ok: true; entry: InventoryEntry } | { ok: false; error: string } {
    const session = this.getSessionConfig();
    const chosenLocation =
      normalizeCode(input.emplacementOverride ?? '') ||
      session.activeEmplacement ||
      input.reference.emplacement_defaut ||
      'NON DÉFINI';

    if (
      typeof input.quantite !== 'number' ||
      !Number.isFinite(input.quantite) ||
      input.quantite <= 0
    ) {
      return {
        ok: false,
        error: 'La quantité doit être un nombre strictement supérieur à 0.',
      };
    }
    const roundedEntryQty = roundQty(input.quantite);
    if (roundedEntryQty <= 0) {
      return { ok: false, error: 'La quantité est trop faible (arrondie à 0).' };
    }

    const entry: InventoryEntry = {
      id: generateId('ent'),
      emplacement: chosenLocation,
      ref_id: input.reference.id,
      code_article: input.reference.code_article,
      designation: input.reference.designation,
      barcode_scanned: normalizeCode(input.barcodeScanned) || input.reference.code_article,
      quantite: roundedEntryQty,
      timestamp: new Date().toISOString(),
    };

    const entries = this.getEntries();
    entries.unshift(entry);
    const writeRes = this.writeTable(STORAGE_KEYS.ENTRIES, entries);
    if (!writeRes.ok) {
      return writeRes;
    }
    return { ok: true, entry };
  }

  /** @inheritdoc */
  updateEntryQuantity(entryId: string, quantite: number): StorageWriteResult {
    if (typeof quantite !== 'number' || !Number.isFinite(quantite) || quantite <= 0) {
      return {
        ok: false,
        error: 'La quantité doit être un nombre strictement supérieur à 0.',
      };
    }
    const cleanQty = roundQty(quantite);
    if (cleanQty <= 0) {
      return {
        ok: false,
        error: 'La quantité est trop faible (arrondie à 0).',
      };
    }

    const entries = this.getEntries();
    const idx = entries.findIndex((e) => e.id === entryId);
    if (idx < 0) {
      return {
        ok: false,
        error: `Saisie « ${entryId} » introuvable : mise à jour de quantité impossible.`,
      };
    }
    entries[idx] = { ...entries[idx], quantite: cleanQty };
    return this.writeTable(STORAGE_KEYS.ENTRIES, entries);
  }

  /** @inheritdoc */
  updateEntryLocation(entryId: string, emplacement: string): StorageWriteResult {
    const cleanEmplacement = normalizeCode(emplacement) || 'NON DÉFINI';
    const entries = this.getEntries();
    const idx = entries.findIndex((e) => e.id === entryId);
    if (idx < 0) {
      return {
        ok: false,
        error: `Saisie « ${entryId} » introuvable : mise à jour d’emplacement impossible.`,
      };
    }
    entries[idx] = { ...entries[idx], emplacement: cleanEmplacement };
    return this.writeTable(STORAGE_KEYS.ENTRIES, entries);
  }

  /** @inheritdoc */
  deleteEntry(entryId: string): StorageWriteResult {
    const entries = this.getEntries().filter((e) => e.id !== entryId);
    return this.writeTable(STORAGE_KEYS.ENTRIES, entries);
  }

  /** @inheritdoc */
  clearEntries(): StorageWriteResult {
    return this.writeTable(STORAGE_KEYS.ENTRIES, []);
  }

  /** @inheritdoc */
  syncEntriesFromApi(entries: InventoryEntry[]): StorageWriteResult {
    // La validation individuelle évite qu'une ligne corrompue côté API ne casse tout le cache.
    const normalized: InventoryEntry[] = [];
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry.quantite !== 'number' ||
        !Number.isFinite(entry.quantite) ||
        entry.quantite <= 0
      ) {
        // Une ligne distante invalide est écartée plutôt que corrigée arbitrairement.
        continue;
      }
      const clean = sanitizeInventoryEntry(entry);
      if (clean !== null) {
        normalized.push(clean);
      }
    }
    return this.writeTable(STORAGE_KEYS.ENTRIES, normalized);
  }

  /** @inheritdoc */
  upsertEntryFromApi(entry: InventoryEntry): StorageWriteResult {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) {
      return { ok: false, error: 'Saisie API invalide : identifiant manquant.' };
    }
    if (typeof entry.quantite !== 'number' || !Number.isFinite(entry.quantite)) {
      return { ok: false, error: `Saisie API ${entry.id} invalide : quantité non numérique.` };
    }
    if (entry.quantite <= 0) {
      return {
        ok: false,
        error: `Saisie API ${entry.id} refusée : la quantité doit être strictement supérieure à 0.`,
      };
    }

    const normalized = sanitizeInventoryEntry(entry);
    if (normalized === null) {
      return {
        ok: false,
        error: `Saisie API ${entry.id} invalide : code article ou identifiant manquant.`,
      };
    }

    const entries = this.getEntries();
    const idx = entries.findIndex((e) => e.id === normalized.id);
    if (idx >= 0) {
      entries[idx] = normalized;
    } else {
      entries.unshift(normalized);
    }
    return this.writeTable(STORAGE_KEYS.ENTRIES, entries);
  }

  /** @inheritdoc */
  syncCatalogFromApi(
    references: StockReference[],
    barcodes: ProductBarcode[]
  ): StorageWriteResult {
    const cleanRefs = references.map((r) => ({
      ...r,
      code_article: normalizeCode(r.code_article),
      emplacement_defaut: normalizeCode(r.emplacement_defaut || ''),
      stock_theorique: roundQty(r.stock_theorique),
    }));
    const cleanBarcodes = barcodes.map((b) => ({
      ...b,
      code_article: normalizeCode(b.code_article),
      barcode: normalizeCode(b.barcode),
      quantite_colis: roundQty(b.quantite_colis) || 1,
      ...(b.emplacement ? { emplacement: normalizeCode(b.emplacement) } : {}),
    }));
    const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, cleanRefs);
    if (!r1.ok) return r1;
    return this.writeTable(STORAGE_KEYS.BARCODES, cleanBarcodes);
  }

  /** @inheritdoc */
  upsertReference(input: {
    code_article: string;
    designation: string;
    emplacement_defaut?: string;
    stock_theorique?: number;
    preventOverwrite?: boolean;
  }):
    | { ok: true; reference: StockReference; created: boolean }
    | { ok: false; error: string } {
    const code = normalizeCode(input.code_article);
    if (!code) {
      return { ok: false, error: 'Le code article est obligatoire.' };
    }
    if (input.stock_theorique !== undefined) {
      if (!Number.isFinite(input.stock_theorique) || input.stock_theorique < 0) {
        return {
          ok: false,
          error: 'Le stock théorique ne peut pas être négatif.',
        };
      }
    }

    const designation = input.designation.trim() || code;
    const emplacement_defaut = normalizeCode(input.emplacement_defaut ?? '');
    const stock_theorique =
      input.stock_theorique !== undefined ? roundQty(input.stock_theorique) : 0;
    const now = new Date().toISOString();

    const refs = this.getReferences();
    const idx = refs.findIndex((r) => r.code_article === code);

    if (idx >= 0) {
      if (input.preventOverwrite) {
        return {
          ok: false,
          error: `La référence ${code} existe déjà (« ${refs[idx].designation} »). Utilisez le rattachement ou choisissez un autre code article pour ne pas écraser ses données.`,
        };
      }

      const updated: StockReference = {
        ...refs[idx],
        designation,
        emplacement_defaut: emplacement_defaut || refs[idx].emplacement_defaut,
        stock_theorique:
          input.stock_theorique !== undefined ? stock_theorique : refs[idx].stock_theorique,
        updated_at: now,
      };
      refs[idx] = updated;
      const writeRes = this.writeTable(STORAGE_KEYS.REFERENCES, refs);
      if (!writeRes.ok) {
        return writeRes;
      }
      return { ok: true, reference: updated, created: false };
    }

    const createdRef: StockReference = {
      id: generateId('ref'),
      code_article: code,
      designation,
      emplacement_defaut,
      stock_theorique,
      updated_at: now,
    };
    refs.unshift(createdRef);
    const writeRes = this.writeTable(STORAGE_KEYS.REFERENCES, refs);
    if (!writeRes.ok) {
      return writeRes;
    }
    return { ok: true, reference: createdRef, created: true };
  }

  /** @inheritdoc */
  deleteReference(refId: string): StorageWriteResult {
    const prevRefs = this.getReferences();
    const targetRef = prevRefs.find((r) => r.id === refId);
    if (!targetRef) {
      return { ok: true };
    }

    const prevBarcodes = this.getBarcodes();
    const prevEntries = this.getEntries();

    const nextRefs = prevRefs.filter((r) => r.id !== refId);
    const nextBarcodes = prevBarcodes.filter(
      (b) => b.ref_id !== refId && b.code_article !== targetRef.code_article
    );
    const nextEntries = prevEntries.filter(
      (e) => e.ref_id !== refId && e.code_article !== targetRef.code_article
    );

    const refWrite = this.writeTable(STORAGE_KEYS.REFERENCES, nextRefs);
    if (!refWrite.ok) {
      return refWrite;
    }

    if (nextBarcodes.length !== prevBarcodes.length) {
      const bcWrite = this.writeTable(STORAGE_KEYS.BARCODES, nextBarcodes);
      if (!bcWrite.ok) {
        this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
        return bcWrite;
      }
    }

    if (nextEntries.length !== prevEntries.length) {
      const entryWrite = this.writeTable(STORAGE_KEYS.ENTRIES, nextEntries);
      if (!entryWrite.ok) {
        this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
        if (nextBarcodes.length !== prevBarcodes.length) {
          this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
        }
        return entryWrite;
      }
    }

    return { ok: true };
  }

  /** @inheritdoc */
  addBarcode(input: {
    ref_id: string;
    barcode: string;
    quantite_colis?: number;
  }): { ok: true; barcode: ProductBarcode } | { ok: false; reason: string } {
    const cleanBarcode = normalizeCode(input.barcode);
    if (!cleanBarcode) {
      return { ok: false, reason: 'Le code-barre est vide.' };
    }

    const refs = this.getReferences();
    const targetRef = refs.find((r) => r.id === input.ref_id);
    if (!targetRef) {
      return { ok: false, reason: 'Référence article introuvable.' };
    }

    const barcodes = this.getBarcodes();
    const existing = barcodes.find((b) => normalizeCode(b.barcode) === cleanBarcode);
    if (existing) {
      if (existing.ref_id === targetRef.id) {
        return {
          ok: false,
          reason: `Doublon : le code-barre ${cleanBarcode} est déjà rattaché à cette référence.`,
        };
      }
      return {
        ok: false,
        reason: `Doublon : le code-barre ${cleanBarcode} est déjà attribué à l'article ${existing.code_article}.`,
      };
    }

    const roundedColis =
      typeof input.quantite_colis === 'number' &&
      Number.isFinite(input.quantite_colis) &&
      input.quantite_colis > 0
        ? roundQty(input.quantite_colis)
        : 1;
    const qty = roundedColis > 0 ? roundedColis : 1;

    const created: ProductBarcode = {
      id: generateId('bc'),
      ref_id: targetRef.id,
      code_article: targetRef.code_article,
      barcode: cleanBarcode,
      quantite_colis: qty,
      updated_at: new Date().toISOString(),
    };

    barcodes.push(created);
    const writeRes = this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
    if (!writeRes.ok) {
      return { ok: false, reason: writeRes.error };
    }
    return { ok: true, barcode: created };
  }

  /** @inheritdoc */
  updateBarcodeQuantity(barcodeId: string, quantite_colis: number): StorageWriteResult {
    const rounded =
      Number.isFinite(quantite_colis) && quantite_colis > 0 ? roundQty(quantite_colis) : 1;
    const cleanQty = rounded > 0 ? rounded : 1;
    const now = new Date().toISOString();
    const barcodes = this.getBarcodes().map((b) =>
      b.id === barcodeId ? { ...b, quantite_colis: cleanQty, updated_at: now } : b
    );
    return this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
  }

  /** @inheritdoc */
  updateLocation(input: {
    refId?: string;
    barcodeId?: string;
    emplacement: string;
  }): { ok: true; emplacement: string } | { ok: false; error: string } {
    const cleanEmplacement = normalizeCode(input.emplacement);
    const now = new Date().toISOString();

    const refs = this.getReferences();
    const prevRefs = refs.slice();
    const barcodes = this.getBarcodes();

    let resolvedRefId = input.refId;
    if (!resolvedRefId && input.barcodeId) {
      const bc = barcodes.find((b) => b.id === input.barcodeId);
      if (bc) {
        resolvedRefId = bc.ref_id;
      }
    }

    let refUpdated = false;
    if (resolvedRefId) {
      for (let i = 0; i < refs.length; i++) {
        if (refs[i].id === resolvedRefId) {
          refs[i] = {
            ...refs[i],
            emplacement_defaut: cleanEmplacement,
            updated_at: now,
          };
          refUpdated = true;
          break;
        }
      }
    }

    let barcodesUpdated = false;
    for (let i = 0; i < barcodes.length; i++) {
      const bc = barcodes[i];
      if (
        (resolvedRefId && bc.ref_id === resolvedRefId) ||
        (input.barcodeId && bc.id === input.barcodeId)
      ) {
        barcodes[i] = {
          ...bc,
          emplacement: cleanEmplacement,
          updated_at: now,
        };
        barcodesUpdated = true;
      }
    }

    if (refUpdated) {
      const refWrite = this.writeTable(STORAGE_KEYS.REFERENCES, refs);
      if (!refWrite.ok) {
        return refWrite;
      }
    }
    if (barcodesUpdated) {
      const bcWrite = this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
      if (!bcWrite.ok) {
        if (refUpdated) {
          this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
        }
        return bcWrite;
      }
    }

    return { ok: true, emplacement: cleanEmplacement };
  }

  /** @inheritdoc */
  deleteBarcode(barcodeId: string): StorageWriteResult {
    const barcodes = this.getBarcodes().filter((b) => b.id !== barcodeId);
    return this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
  }

  /** @inheritdoc */
  importStockRows(
    rows: StockImportRow[]
  ): { ok: true; summary: StockImportSummary } | { ok: false; error: string } {
    const res = this.applyStockImport(rows);
    if (!res.ok) return res;
    return { ok: true, summary: res.summary };
  }

  /** @inheritdoc */
  previewStockImport(
    rows: Array<StockImportRow & { lineNumber?: number }>
  ): StockImportPreview {
    const codeLines = new Map<string, number[]>();
    const barcodeLines = new Map<string, number[]>();

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNo = row.lineNumber ?? i + 1;
      const code = normalizeCode(row.code_article);
      if (code) {
        const list = codeLines.get(code) ?? [];
        list.push(lineNo);
        codeLines.set(code, list);
      }
      if (row.barcode) {
        const bc = normalizeCode(row.barcode);
        if (bc) {
          const list = barcodeLines.get(bc) ?? [];
          list.push(lineNo);
          barcodeLines.set(bc, list);
        }
      }
    }

    const internalDuplicates: ImportInternalDuplicate[] = [];
    for (const [value, lineNumbers] of codeLines.entries()) {
      if (lineNumbers.length > 1) {
        internalDuplicates.push({ field: 'code_article', value, lineNumbers });
      }
    }
    for (const [value, lineNumbers] of barcodeLines.entries()) {
      if (lineNumbers.length > 1) {
        internalDuplicates.push({ field: 'barcode', value, lineNumbers });
      }
    }

    const refs = this.getReferences();
    const barcodes = this.getBarcodes();
    const refByCode = new Map<string, StockReference>(refs.map((r) => [r.code_article, r]));
    const barcodeMap = new Map<string, ProductBarcode>(barcodes.map((b) => [b.barcode, b]));

    const newRows: Array<{ lineNumber: number; row: StockImportRow }> = [];
    const modifiedRows: StockImportDiffRow[] = [];
    const barcodeConflicts: string[] = [];
    let unchangedCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNumber = row.lineNumber ?? i + 1;
      const code = normalizeCode(row.code_article);
      if (!code) continue;

      const emp = normalizeCode(row.emplacement ?? '');
      const desig = (row.designation ?? '').trim() || code;
      const stock = roundQty(row.stock_theorique);
      const bc = row.barcode ? normalizeCode(row.barcode) : '';

      const existingRef = refByCode.get(code);

      let rowBarcodeConflict: string | undefined;
      if (bc) {
        const existingBc = barcodeMap.get(bc);
        const sameOwner =
          existingBc !== undefined &&
          ((existingRef !== undefined && existingBc.ref_id === existingRef.id) ||
            existingBc.code_article === code);
        if (existingBc && !sameOwner) {
          rowBarcodeConflict = `${bc} (déjà attribué à ${
            existingBc.code_article || existingBc.ref_id
          })`;
          barcodeConflicts.push(rowBarcodeConflict);
        }
      }

      if (!existingRef) {
        newRows.push({ lineNumber, row });
        continue;
      }

      const diffs: StockFieldDiff[] = [];
      if (desig !== existingRef.designation) {
        diffs.push({
          field: 'designation',
          label: 'Désignation',
          oldValue: existingRef.designation || '—',
          newValue: desig,
        });
      }
      if (emp && emp !== existingRef.emplacement_defaut) {
        diffs.push({
          field: 'emplacement_defaut',
          label: 'Emplacement',
          oldValue: existingRef.emplacement_defaut || '—',
          newValue: emp,
        });
      }
      if (stock !== roundQty(existingRef.stock_theorique)) {
        diffs.push({
          field: 'stock_theorique',
          label: 'Stock théorique',
          oldValue: String(existingRef.stock_theorique),
          newValue: String(stock),
        });
      }
      if (bc && !barcodeMap.has(bc)) {
        diffs.push({
          field: 'barcode',
          label: 'Code-barre associé',
          oldValue: '—',
          newValue: bc,
        });
      }

      if (diffs.length > 0 || rowBarcodeConflict) {
        modifiedRows.push({
          lineNumber,
          existingRef,
          incomingRow: row,
          diffs,
          ...(rowBarcodeConflict ? { barcodeConflict: rowBarcodeConflict } : {}),
        });
      } else {
        unchangedCount++;
      }
    }

    return {
      internalDuplicates,
      newRows,
      modifiedRows,
      unchangedCount,
      barcodeConflicts,
    };
  }

  /** @inheritdoc */
  applyStockImport(
    rows: StockImportRow[],
    selectedOverwriteCodes?: Set<string>
  ): { ok: true; summary: StockImportSummary; conflicts: string[] } | { ok: false; error: string } {
    const refs = this.getReferences();
    const prevRefs = refs.slice();
    const barcodes = this.getBarcodes();
    const normalizedOverwriteCodes =
      selectedOverwriteCodes !== undefined
        ? new Set(Array.from(selectedOverwriteCodes, (code) => normalizeCode(code)))
        : undefined;

    const refIndexById = new Map<string, number>();
    const refByCode = new Map<string, StockReference>();
    for (let i = 0; i < refs.length; i++) {
      refIndexById.set(refs[i].id, i);
      refByCode.set(refs[i].code_article, refs[i]);
    }
    const existingBarcodeByValue = new Map<string, ProductBarcode>(
      barcodes.map((b) => [b.barcode, b])
    );

    let createdRefs = 0;
    let updatedRefs = 0;
    let addedBarcodes = 0;
    let ignoredRows = 0;
    const conflicts: string[] = [];
    const now = new Date().toISOString();

    for (const row of rows) {
      const code = normalizeCode(row.code_article);
      if (!code) continue;
      if (
        typeof row.stock_theorique !== 'number' ||
        !Number.isFinite(row.stock_theorique) ||
        row.stock_theorique < 0
      ) {
        return {
          ok: false,
          error: `Stock théorique négatif ou invalide interdit pour l'article ${code}.`,
        };
      }
    }

    for (const row of rows) {
      const code = normalizeCode(row.code_article);
      if (!code) {
        ignoredRows++;
        continue;
      }

      const emp = normalizeCode(row.emplacement ?? '');
      const desig = (row.designation ?? '').trim() || code;
      const stock = roundQty(row.stock_theorique);

      let ref = refByCode.get(code);
      if (ref) {
        // Si une sélection explicite est fournie, ne pas écraser les lignes non cochées
        if (
          normalizedOverwriteCodes !== undefined &&
          !normalizedOverwriteCodes.has(code)
        ) {
          ignoredRows++;
          continue;
        }

        // Étape C : Mise à jour sur place conservant strictement l'identifiant d'origine (`ref.id`)
        const updatedRef: StockReference = {
          ...ref,
          id: ref.id,
          designation: desig,
          emplacement_defaut: emp || ref.emplacement_defaut,
          stock_theorique: stock,
          updated_at: now,
        };
        const idx = refIndexById.get(ref.id);
        if (idx !== undefined) {
          refs[idx] = updatedRef;
        }
        refByCode.set(code, updatedRef);
        ref = updatedRef;
        updatedRefs++;
      } else {
        ref = {
          id: generateId('ref'),
          code_article: code,
          designation: desig,
          emplacement_defaut: emp,
          stock_theorique: stock,
          updated_at: now,
        };
        const newIdx = refs.length;
        refs.push(ref);
        refIndexById.set(ref.id, newIdx);
        refByCode.set(code, ref);
        createdRefs++;
      }

      if (row.barcode) {
        const bc = normalizeCode(row.barcode);
        if (bc) {
          const existingBc = existingBarcodeByValue.get(bc);
          if (!existingBc) {
            const createdBc: ProductBarcode = {
              id: generateId('bc'),
              ref_id: ref.id,
              code_article: ref.code_article,
              barcode: bc,
              quantite_colis: 1,
              updated_at: now,
            };
            barcodes.push(createdBc);
            existingBarcodeByValue.set(bc, createdBc);
            addedBarcodes++;
          } else if (existingBc.ref_id !== ref.id && existingBc.code_article !== ref.code_article) {
            conflicts.push(`${bc} (déjà sur ${existingBc.code_article})`);
          }
        }
      }
    }

    const refWrite = this.writeTable(STORAGE_KEYS.REFERENCES, refs);
    if (!refWrite.ok) {
      return refWrite;
    }

    const bcWrite = this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
    if (!bcWrite.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      return bcWrite;
    }

    return {
      ok: true,
      summary: { createdRefs, updatedRefs, addedBarcodes, ignoredRows },
      conflicts,
    };
  }

  /** @inheritdoc */
  previewBarcodeImport(
    rows: Array<BarcodeImportRow & { lineNumber?: number }>
  ): BarcodeImportPreview {
    const barcodeLines = new Map<string, number[]>();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNo = row.lineNumber ?? i + 1;
      const bc = normalizeCode(row.barcode);
      if (bc) {
        const list = barcodeLines.get(bc) ?? [];
        list.push(lineNo);
        barcodeLines.set(bc, list);
      }
    }

    const internalDuplicates: ImportInternalDuplicate[] = [];
    for (const [value, lineNumbers] of barcodeLines.entries()) {
      if (lineNumbers.length > 1) {
        internalDuplicates.push({ field: 'barcode', value, lineNumbers });
      }
    }

    const refs = this.getReferences();
    const barcodes = this.getBarcodes();
    const refByCode = new Map<string, StockReference>(refs.map((r) => [r.code_article, r]));
    const barcodeByValue = new Map<string, ProductBarcode>(barcodes.map((b) => [b.barcode, b]));

    const toAdd: Array<{ lineNumber: number; row: BarcodeImportRow }> = [];
    const unknownSet = new Set<string>();
    const conflictsInDb: string[] = [];
    let duplicatesInDb = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNumber = row.lineNumber ?? i + 1;
      const code = normalizeCode(row.code_article);
      const bc = normalizeCode(row.barcode);
      if (!code || !bc) continue;

      if (!refByCode.has(code)) {
        unknownSet.add(code);
        continue;
      }

      const existing = barcodeByValue.get(bc);
      if (existing) {
        if (existing.code_article === code) {
          duplicatesInDb++;
        } else {
          conflictsInDb.push(`${bc} (déjà sur ${existing.code_article})`);
        }
        continue;
      }

      toAdd.push({ lineNumber, row });
    }

    return {
      internalDuplicates,
      toAdd,
      duplicatesInDb,
      unknownReferences: Array.from(unknownSet),
      conflictsInDb,
    };
  }

  /** @inheritdoc */
  importBarcodeRows(
    rows: BarcodeImportRow[]
  ): { ok: true; summary: BarcodeImportSummary } | { ok: false; error: string } {
    const refs = this.getReferences();
    const barcodes = this.getBarcodes();
    const refByCode = new Map<string, StockReference>(refs.map((r) => [r.code_article, r]));
    const barcodeByValue = new Map<string, ProductBarcode>(barcodes.map((b) => [b.barcode, b]));

    let added = 0;
    let duplicatesIgnored = 0;
    const unknownSet = new Set<string>();
    const conflicts: string[] = [];
    const now = new Date().toISOString();

    for (const row of rows) {
      const code = normalizeCode(row.code_article);
      const bc = normalizeCode(row.barcode);
      if (!code || !bc) continue;

      const ref = refByCode.get(code);
      if (!ref) {
        unknownSet.add(code);
        continue;
      }

      const existing = barcodeByValue.get(bc);
      if (existing) {
        if (existing.code_article === code) {
          duplicatesIgnored++;
        } else {
          conflicts.push(`${bc} (déjà sur ${existing.code_article})`);
        }
        continue;
      }

      const roundedColis =
        typeof row.quantite_colis === 'number' &&
        Number.isFinite(row.quantite_colis) &&
        row.quantite_colis > 0
          ? roundQty(row.quantite_colis)
          : 1;
      const qty = roundedColis > 0 ? roundedColis : 1;

      const newBc: ProductBarcode = {
        id: generateId('bc'),
        ref_id: ref.id,
        code_article: ref.code_article,
        barcode: bc,
        quantite_colis: qty,
        updated_at: now,
      };
      barcodes.push(newBc);
      barcodeByValue.set(bc, newBc);
      added++;
    }

    const bcWrite = this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
    if (!bcWrite.ok) {
      return bcWrite;
    }

    return {
      ok: true,
      summary: {
        added,
        duplicatesIgnored,
        unknownReferences: Array.from(unknownSet),
        conflicts,
      },
    };
  }

  /** @inheritdoc */
  applyUnifiedBarcodes(
    rows: BarcodeImportRow[]
  ): { ok: true; created: number; updated: number; ignored: number } | { ok: false; error: string } {
    const refs = this.getReferences();
    const barcodes = this.getBarcodes();
    const refById = new Map<string, StockReference>(refs.map((r) => [r.id, r]));
    const refByCode = new Map<string, StockReference>(refs.map((r) => [r.code_article, r]));
    const barcodeIdxByValue = new Map<string, number>();
    for (let i = 0; i < barcodes.length; i++) {
      barcodeIdxByValue.set(barcodes[i].barcode, i);
    }

    let created = 0;
    let updated = 0;
    let ignored = 0;
    const now = new Date().toISOString();

    for (const row of rows) {
      const bcVal = normalizeCode(row.barcode);
      const codeArt = normalizeCode(row.code_article);
      if (!bcVal) {
        ignored++;
        continue;
      }

      const targetRef = row.ref_id
        ? refById.get(row.ref_id)
        : codeArt
        ? refByCode.get(codeArt)
        : undefined;

      if (!targetRef) {
        ignored++;
        continue;
      }
      if (row.ref_id && codeArt && targetRef.code_article !== codeArt) {
        ignored++;
        continue;
      }

      const qty =
        typeof row.quantite_colis === 'number' &&
        Number.isFinite(row.quantite_colis) &&
        row.quantite_colis > 0
          ? roundQty(row.quantite_colis)
          : 1;
      const cleanQty = qty > 0 ? qty : 1;
      const emp = row.emplacement ? normalizeCode(row.emplacement) : undefined;

      const existingIdx = barcodeIdxByValue.get(bcVal);
      if (existingIdx !== undefined) {
        const existing = barcodes[existingIdx];
        if (existing.ref_id !== targetRef.id && existing.code_article !== targetRef.code_article) {
          ignored++;
          continue;
        }
        const nextEmp = emp !== undefined ? emp : existing.emplacement;
        const hasChanged =
          roundQty(existing.quantite_colis) !== cleanQty ||
          (nextEmp ?? '') !== (existing.emplacement ?? '');

        if (!hasChanged) {
          ignored++;
          continue;
        }

        barcodes[existingIdx] = {
          ...existing,
          id: existing.id,
          ref_id: targetRef.id,
          code_article: targetRef.code_article,
          quantite_colis: cleanQty,
          ...(nextEmp ? { emplacement: nextEmp } : {}),
          updated_at: now,
        };
        updated++;
        continue;
      }

      const newBc: ProductBarcode = {
        id: generateId('bc'),
        ref_id: targetRef.id,
        code_article: targetRef.code_article,
        barcode: bcVal,
        quantite_colis: cleanQty,
        ...(emp ? { emplacement: emp } : {}),
        updated_at: now,
      };
      barcodeIdxByValue.set(bcVal, barcodes.length);
      barcodes.push(newBc);
      created++;
    }

    const writeRes = this.writeTable(STORAGE_KEYS.BARCODES, barcodes);
    if (!writeRes.ok) {
      return writeRes;
    }
    return { ok: true, created, updated, ignored };
  }

  /** @inheritdoc */
  applyUnifiedEntries(
    rows: EntryImportRow[]
  ): { ok: true; created: number; updated: number; ignored: number } | { ok: false; error: string } {
    const refs = this.getReferences();
    const entries = this.getEntries();
    const refById = new Map<string, StockReference>(refs.map((r) => [r.id, r]));
    const refByCode = new Map<string, StockReference>(refs.map((r) => [r.code_article, r]));
    const entryIdxById = new Map<string, number>();
    for (let i = 0; i < entries.length; i++) {
      entryIdxById.set(entries[i].id, i);
    }

    let created = 0;
    let updated = 0;
    let ignored = 0;
    const newEntries: InventoryEntry[] = [];

    for (const row of rows) {
      const codeArt = normalizeCode(row.code_article);
      const targetRef = row.ref_id
        ? refById.get(row.ref_id)
        : codeArt
        ? refByCode.get(codeArt)
        : undefined;

      if (!targetRef) {
        ignored++;
        continue;
      }
      if (row.ref_id && codeArt && targetRef.code_article !== codeArt) {
        ignored++;
        continue;
      }
      if (typeof row.quantite !== 'number' || !Number.isFinite(row.quantite) || row.quantite <= 0) {
        ignored++;
        continue;
      }

      const cleanQty = roundQty(row.quantite);
      if (cleanQty <= 0) {
        ignored++;
        continue;
      }

      const emplacement =
        normalizeCode(row.emplacement || '') || targetRef.emplacement_defaut || 'NON DÉFINI';
      const designation = (row.designation ?? '').trim() || targetRef.designation;
      const barcode_scanned =
        normalizeCode(row.barcode_scanned ?? '') || targetRef.code_article;
      const timestamp = row.timestamp || new Date().toISOString();

      if (row.id && entryIdxById.has(row.id)) {
        const idx = entryIdxById.get(row.id)!;
        const existing = entries[idx];
        const hasChanged =
          existing.ref_id !== targetRef.id ||
          existing.code_article !== targetRef.code_article ||
          existing.emplacement !== emplacement ||
          existing.designation !== designation ||
          existing.barcode_scanned !== barcode_scanned ||
          roundQty(existing.quantite) !== cleanQty ||
          existing.timestamp !== timestamp;

        if (!hasChanged) {
          ignored++;
          continue;
        }

        entries[idx] = {
          ...existing,
          id: existing.id,
          ref_id: targetRef.id,
          code_article: targetRef.code_article,
          emplacement,
          designation,
          barcode_scanned,
          quantite: cleanQty,
          timestamp,
        };
        updated++;
        continue;
      }

      const id = row.id && !entryIdxById.has(row.id) ? row.id : generateId('ent');
      const createdEntry: InventoryEntry = {
        id,
        emplacement,
        ref_id: targetRef.id,
        code_article: targetRef.code_article,
        designation,
        barcode_scanned,
        quantite: cleanQty,
        timestamp,
      };
      newEntries.push(createdEntry);
      created++;
    }

    // Préserve strictement l'historique existant en ajoutant les nouvelles saisies en tête
    const mergedEntries = [...newEntries.reverse(), ...entries];
    const writeRes = this.writeTable(STORAGE_KEYS.ENTRIES, mergedEntries);
    if (!writeRes.ok) {
      return writeRes;
    }
    return { ok: true, created, updated, ignored };
  }

  /** @inheritdoc */
  applyNonDestructiveBackupMerge(input: {
    references: StockReference[];
    barcodes: ProductBarcode[];
    entries: InventoryEntry[];
  }):
    | {
        ok: true;
        counts: {
          references: { created: number; updated: number; ignored: number };
          barcodes: { created: number; updated: number; ignored: number };
          entries: { created: number; updated: number; ignored: number };
        };
      }
    | { ok: false; error: string } {
    const prevRefs = this.getReferences();
    const prevBarcodes = this.getBarcodes();
    const prevEntries = this.getEntries();

    const nextRefs = prevRefs.slice();
    const nextBarcodes = prevBarcodes.slice();
    const nextEntries = prevEntries.slice();

    const refIdxById = new Map<string, number>();
    const refIdxByCode = new Map<string, number>();
    for (let i = 0; i < nextRefs.length; i++) {
      refIdxById.set(nextRefs[i].id, i);
      refIdxByCode.set(nextRefs[i].code_article, i);
    }

    const incomingRefIdMap = new Map<string, string>();
    const refCounts = { created: 0, updated: 0, ignored: 0 };
    const now = new Date().toISOString();

    for (const inRef of input.references) {
      const code = normalizeCode(inRef.code_article);
      if (!code || inRef.stock_theorique < 0) {
        refCounts.ignored++;
        continue;
      }
      const existingIdx = refIdxByCode.get(code);
      if (existingIdx !== undefined) {
        const existing = nextRefs[existingIdx];
        incomingRefIdMap.set(inRef.id, existing.id);
        const desig = inRef.designation.trim() || code;
        const emp = normalizeCode(inRef.emplacement_defaut || '');
        const stock = roundQty(inRef.stock_theorique);
        const changed =
          desig !== existing.designation ||
          (emp && emp !== existing.emplacement_defaut) ||
          stock !== roundQty(existing.stock_theorique);

        if (!changed) {
          refCounts.ignored++;
          continue;
        }
        nextRefs[existingIdx] = {
          ...existing,
          id: existing.id,
          designation: desig,
          emplacement_defaut: emp || existing.emplacement_defaut,
          stock_theorique: stock,
          updated_at: now,
        };
        refCounts.updated++;
      } else {
        const finalId = refIdxById.has(inRef.id) ? generateId('ref') : inRef.id;
        incomingRefIdMap.set(inRef.id, finalId);
        const createdRef: StockReference = {
          id: finalId,
          code_article: code,
          designation: inRef.designation.trim() || code,
          emplacement_defaut: normalizeCode(inRef.emplacement_defaut || ''),
          stock_theorique: roundQty(inRef.stock_theorique),
          updated_at: inRef.updated_at || now,
        };
        const idx = nextRefs.length;
        nextRefs.push(createdRef);
        refIdxById.set(createdRef.id, idx);
        refIdxByCode.set(createdRef.code_article, idx);
        refCounts.created++;
      }
    }

    const bcIdxById = new Map<string, number>();
    const bcIdxByVal = new Map<string, number>();
    for (let i = 0; i < nextBarcodes.length; i++) {
      bcIdxById.set(nextBarcodes[i].id, i);
      bcIdxByVal.set(nextBarcodes[i].barcode, i);
    }

    const bcCounts = { created: 0, updated: 0, ignored: 0 };
    for (const inBc of input.barcodes) {
      const bcVal = normalizeCode(inBc.barcode);
      const codeArt = normalizeCode(inBc.code_article);
      if (!bcVal) {
        bcCounts.ignored++;
        continue;
      }
      const mappedRefId = incomingRefIdMap.get(inBc.ref_id) ?? inBc.ref_id;
      let targetIdx = refIdxById.get(mappedRefId);
      if (targetIdx === undefined && codeArt) {
        targetIdx = refIdxByCode.get(codeArt);
      }
      if (targetIdx === undefined) {
        bcCounts.ignored++;
        continue;
      }
      const targetRef = nextRefs[targetIdx];
      const qty =
        Number.isFinite(inBc.quantite_colis) && inBc.quantite_colis > 0
          ? roundQty(inBc.quantite_colis)
          : 1;
      const emp = inBc.emplacement ? normalizeCode(inBc.emplacement) : undefined;

      const existingBcIdx = bcIdxByVal.get(bcVal);
      if (existingBcIdx !== undefined) {
        const existingBc = nextBarcodes[existingBcIdx];
        if (existingBc.ref_id !== targetRef.id && existingBc.code_article !== targetRef.code_article) {
          bcCounts.ignored++;
          continue;
        }
        const nextEmp = emp !== undefined ? emp : existingBc.emplacement;
        const changed =
          roundQty(existingBc.quantite_colis) !== qty ||
          (nextEmp ?? '') !== (existingBc.emplacement ?? '');
        if (!changed) {
          bcCounts.ignored++;
          continue;
        }
        nextBarcodes[existingBcIdx] = {
          ...existingBc,
          id: existingBc.id,
          ref_id: targetRef.id,
          code_article: targetRef.code_article,
          quantite_colis: qty,
          ...(nextEmp ? { emplacement: nextEmp } : {}),
          updated_at: now,
        };
        bcCounts.updated++;
      } else {
        const finalId = bcIdxById.has(inBc.id) ? generateId('bc') : inBc.id;
        const createdBc: ProductBarcode = {
          id: finalId,
          ref_id: targetRef.id,
          code_article: targetRef.code_article,
          barcode: bcVal,
          quantite_colis: qty,
          ...(emp ? { emplacement: emp } : {}),
          updated_at: inBc.updated_at || now,
        };
        const idx = nextBarcodes.length;
        nextBarcodes.push(createdBc);
        bcIdxById.set(createdBc.id, idx);
        bcIdxByVal.set(createdBc.barcode, idx);
        bcCounts.created++;
      }
    }

    const entryIdxById = new Map<string, number>();
    for (let i = 0; i < nextEntries.length; i++) {
      entryIdxById.set(nextEntries[i].id, i);
    }

    const entryCounts = { created: 0, updated: 0, ignored: 0 };
    const newlyCreatedEntries: InventoryEntry[] = [];

    for (const inEnt of input.entries) {
      const codeArt = normalizeCode(inEnt.code_article);
      const mappedRefId = incomingRefIdMap.get(inEnt.ref_id) ?? inEnt.ref_id;
      let targetIdx = mappedRefId ? refIdxById.get(mappedRefId) : undefined;
      if (targetIdx === undefined && codeArt) {
        targetIdx = refIdxByCode.get(codeArt);
      }
      if (targetIdx === undefined) {
        entryCounts.ignored++;
        continue;
      }
      const targetRef = nextRefs[targetIdx];
      const qty =
        Number.isFinite(inEnt.quantite) && inEnt.quantite > 0 ? roundQty(inEnt.quantite) : 0;
      if (qty <= 0) {
        entryCounts.ignored++;
        continue;
      }

      const emplacement =
        normalizeCode(inEnt.emplacement || '') || targetRef.emplacement_defaut || 'NON DÉFINI';
      const designation = (inEnt.designation || '').trim() || targetRef.designation;
      const barcode_scanned =
        normalizeCode(inEnt.barcode_scanned || '') || targetRef.code_article;
      const timestamp = inEnt.timestamp || now;

      const existingIdx = entryIdxById.get(inEnt.id);
      if (existingIdx !== undefined) {
        const existing = nextEntries[existingIdx];
        const changed =
          existing.ref_id !== targetRef.id ||
          existing.code_article !== targetRef.code_article ||
          existing.emplacement !== emplacement ||
          existing.designation !== designation ||
          existing.barcode_scanned !== barcode_scanned ||
          roundQty(existing.quantite) !== qty ||
          existing.timestamp !== timestamp;

        if (!changed) {
          entryCounts.ignored++;
          continue;
        }
        nextEntries[existingIdx] = {
          ...existing,
          id: existing.id,
          ref_id: targetRef.id,
          code_article: targetRef.code_article,
          emplacement,
          designation,
          barcode_scanned,
          quantite: qty,
          timestamp,
        };
        entryCounts.updated++;
      } else {
        const createdEntry: InventoryEntry = {
          id: inEnt.id || generateId('ent'),
          emplacement,
          ref_id: targetRef.id,
          code_article: targetRef.code_article,
          designation,
          barcode_scanned,
          quantite: qty,
          timestamp,
        };
        newlyCreatedEntries.push(createdEntry);
        entryCounts.created++;
      }
    }

    const finalEntries = [...newlyCreatedEntries, ...nextEntries];

    const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, nextRefs);
    if (!r1.ok) return r1;
    const r2 = this.writeTable(STORAGE_KEYS.BARCODES, nextBarcodes);
    if (!r2.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      return r2;
    }
    const r3 = this.writeTable(STORAGE_KEYS.ENTRIES, finalEntries);
    if (!r3.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      return r3;
    }

    return {
      ok: true,
      counts: {
        references: refCounts,
        barcodes: bcCounts,
        entries: entryCounts,
      },
    };
  }

  /** @inheritdoc */
  loadDemoData(): StorageWriteResult {
    const prevRefs = this.getReferences();
    const prevBarcodes = this.getBarcodes();
    const prevEntries = this.getEntries();
    const prevSession = this.getSessionConfig();

    const seed = createDemoSeed();
    const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, seed.references);
    if (!r1.ok) return r1;

    const r2 = this.writeTable(STORAGE_KEYS.BARCODES, seed.barcodes);
    if (!r2.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      return r2;
    }

    const r3 = this.writeTable(STORAGE_KEYS.ENTRIES, seed.entries);
    if (!r3.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      return r3;
    }

    const r4 = this.writeTable(STORAGE_KEYS.SESSION, DEFAULT_SESSION);
    if (!r4.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      this.writeTable(STORAGE_KEYS.ENTRIES, prevEntries);
      this.writeTable(STORAGE_KEYS.SESSION, prevSession);
      return r4;
    }

    clearSessionActiveEmplacement();
    try {
      localStorage.setItem(STORAGE_KEYS.INITIALIZED, '1');
    } catch (error) {
      return { ok: false, error: formatStorageWriteError(error) };
    }
    return { ok: true };
  }

  /** @inheritdoc */
  loadStressTestData(
    targetBarcodes = 5400
  ):
    | { ok: true; referencesCount: number; barcodesCount: number }
    | { ok: false; error: string } {
    const prevRefs = this.getReferences();
    const prevBarcodes = this.getBarcodes();
    const prevEntries = this.getEntries();
    const prevSession = this.getSessionConfig();

    const seed = createStressSeed(targetBarcodes);
    const rEntries = this.writeTable(STORAGE_KEYS.ENTRIES, []);
    if (!rEntries.ok) return rEntries;

    const rRefs = this.writeTable(STORAGE_KEYS.REFERENCES, seed.references);
    if (!rRefs.ok) {
      this.writeTable(STORAGE_KEYS.ENTRIES, prevEntries);
      return rRefs;
    }

    const rBarcodes = this.writeTable(STORAGE_KEYS.BARCODES, seed.barcodes);
    if (!rBarcodes.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.ENTRIES, prevEntries);
      return rBarcodes;
    }

    const rSession = this.writeTable(STORAGE_KEYS.SESSION, DEFAULT_SESSION);
    if (!rSession.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      this.writeTable(STORAGE_KEYS.ENTRIES, prevEntries);
      this.writeTable(STORAGE_KEYS.SESSION, prevSession);
      return rSession;
    }

    clearSessionActiveEmplacement();
    try {
      localStorage.setItem(STORAGE_KEYS.INITIALIZED, '1');
    } catch (error) {
      return { ok: false, error: formatStorageWriteError(error) };
    }

    return {
      ok: true,
      referencesCount: seed.references.length,
      barcodesCount: seed.barcodes.length,
    };
  }

  /** @inheritdoc */
  exportBackupPayload(): DatabaseBackupPayload {
    const references = this.getReferences();
    const barcodes = this.getBarcodes();
    const entries = this.getEntries();
    const session = this.getSessionConfig();

    return {
      schemaVersion: 1,
      app: 'inventaire-douchette',
      exportedAt: new Date().toISOString(),
      counts: {
        stock_references: references.length,
        product_barcodes: barcodes.length,
        inventory_entries: entries.length,
      },
      tables: {
        stock_references: references,
        product_barcodes: barcodes,
        inventory_entries: entries,
        session_config: session,
      },
    };
  }

  /** @inheritdoc */
  validateBackupPayload(raw: unknown): BackupValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!isPlainObject(raw)) {
      return { ok: false, errors: ['Le fichier JSON doit contenir un objet racine valide.'] };
    }

    if (raw.app !== 'inventaire-douchette') {
      errors.push('Identifiant applicatif invalide ou absent (`app: "inventaire-douchette"` attendu).');
    }
    if (raw.schemaVersion !== 1) {
      errors.push('Version de schéma non prise en charge (`schemaVersion: 1` attendu).');
    }
    if (!isPlainObject(raw.tables)) {
      errors.push('Section `tables` manquante ou invalide.');
      return { ok: false, errors };
    }

    const tablesRaw = raw.tables;
    if (!Array.isArray(tablesRaw.stock_references)) {
      errors.push('La table `tables.stock_references` doit être un tableau.');
    }
    if (!Array.isArray(tablesRaw.product_barcodes)) {
      errors.push('La table `tables.product_barcodes` doit être un tableau.');
    }
    if (!Array.isArray(tablesRaw.inventory_entries)) {
      errors.push('La table `tables.inventory_entries` doit être un tableau.');
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    const rawRefs = tablesRaw.stock_references as unknown[];
    const rawBarcodes = tablesRaw.product_barcodes as unknown[];
    const rawEntries = tablesRaw.inventory_entries as unknown[];

    const cleanRefs: StockReference[] = [];
    const refIdSet = new Set<string>();
    const refCodeSet = new Set<string>();

    for (let i = 0; i < rawRefs.length; i++) {
      const item = rawRefs[i];
      if (!isPlainObject(item) || typeof item.stock_theorique !== 'number' || item.stock_theorique < 0) {
        errors.push(`stock_references[${i}] : enregistrement invalide ou stock théorique négatif.`);
        continue;
      }
      const clean = sanitizeStockReference(item);
      if (!clean) {
        errors.push(`stock_references[${i}] : champs obligatoires (id, code_article) manquants ou invalides.`);
        continue;
      }
      if (refIdSet.has(clean.id)) {
        errors.push(`stock_references[${i}] : identifiant dupliqué « ${clean.id} ».`);
        continue;
      }
      if (refCodeSet.has(clean.code_article)) {
        errors.push(`stock_references[${i}] : code article dupliqué « ${clean.code_article} ».`);
        continue;
      }
      refIdSet.add(clean.id);
      refCodeSet.add(clean.code_article);
      cleanRefs.push(clean);
    }

    const cleanBarcodes: ProductBarcode[] = [];
    const bcIdSet = new Set<string>();
    const bcValSet = new Set<string>();

    for (let i = 0; i < rawBarcodes.length; i++) {
      const item = rawBarcodes[i];
      if (!isPlainObject(item) || typeof item.quantite_colis !== 'number' || item.quantite_colis <= 0) {
        errors.push(`product_barcodes[${i}] : quantité colis invalide (doit être > 0).`);
        continue;
      }
      const clean = sanitizeProductBarcode(item);
      if (!clean) {
        errors.push(`product_barcodes[${i}] : champs obligatoires (id, ref_id, barcode) manquants.`);
        continue;
      }
      if (bcIdSet.has(clean.id)) {
        errors.push(`product_barcodes[${i}] : identifiant dupliqué « ${clean.id} ».`);
        continue;
      }
      if (bcValSet.has(clean.barcode)) {
        errors.push(`product_barcodes[${i}] : code-barre dupliqué « ${clean.barcode} ».`);
        continue;
      }
      if (!refIdSet.has(clean.ref_id)) {
        errors.push(
          `product_barcodes[${i}] (${clean.barcode}) : clé étrangère ref_id « ${clean.ref_id} » introuvable dans stock_references.`
        );
        continue;
      }
      bcIdSet.add(clean.id);
      bcValSet.add(clean.barcode);
      cleanBarcodes.push(clean);
    }

    const cleanEntries: InventoryEntry[] = [];
    const entryIdSet = new Set<string>();
    const refById = new Map(cleanRefs.map((ref) => [ref.id, ref]));
    const refIdByCode = new Map(cleanRefs.map((ref) => [ref.code_article, ref.id]));

    for (let i = 0; i < rawEntries.length; i++) {
      const item = rawEntries[i];
      if (!isPlainObject(item) || typeof item.quantite !== 'number' || item.quantite <= 0) {
        errors.push(`inventory_entries[${i}] : quantité invalide (doit être > 0).`);
        continue;
      }
      const clean = sanitizeInventoryEntry(item);
      if (!clean) {
        errors.push(`inventory_entries[${i}] : champs obligatoires manquants.`);
        continue;
      }
      if (entryIdSet.has(clean.id)) {
        errors.push(`inventory_entries[${i}] : identifiant dupliqué « ${clean.id} ».`);
        continue;
      }

      const parentByCode = refIdByCode.get(clean.code_article);
      const hasValidRefId = Boolean(clean.ref_id && refIdSet.has(clean.ref_id));
      let resolvedRefId = hasValidRefId ? clean.ref_id : parentByCode;
      if (!resolvedRefId) {
        errors.push(
          `inventory_entries[${i}] : référence parente introuvable (ref_id « ${
            clean.ref_id || '—'
          } », code article « ${clean.code_article} »).`
        );
        continue;
      }
      if (!hasValidRefId && parentByCode) {
        warnings.push(
          `inventory_entries[${i}] : ref_id « ${
            clean.ref_id || 'absent'
          } » introuvable, réattaché à « ${parentByCode} » via le code article ${
            clean.code_article
          }.`
        );
        resolvedRefId = parentByCode;
      }

      const parentRef = refById.get(resolvedRefId);
      const canonicalCode = parentRef?.code_article ?? clean.code_article;
      const normalizedEntry: InventoryEntry = {
        ...clean,
        ref_id: resolvedRefId,
        code_article: canonicalCode,
        designation: clean.designation || canonicalCode,
        barcode_scanned: clean.barcode_scanned || canonicalCode,
      };
      entryIdSet.add(normalizedEntry.id);
      cleanEntries.push(normalizedEntry);
    }

    if (errors.length > 0) {
      return { ok: false, errors: errors.slice(0, 20) };
    }

    const cleanSession = isPlainObject(tablesRaw.session_config)
      ? sanitizeSessionConfig(tablesRaw.session_config)
      : { ...DEFAULT_SESSION };

    const payload: DatabaseBackupPayload = {
      schemaVersion: 1,
      app: 'inventaire-douchette',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : new Date().toISOString(),
      counts: {
        stock_references: cleanRefs.length,
        product_barcodes: cleanBarcodes.length,
        inventory_entries: cleanEntries.length,
      },
      tables: {
        stock_references: cleanRefs,
        product_barcodes: cleanBarcodes,
        inventory_entries: cleanEntries,
        session_config: cleanSession,
      },
    };

    return { ok: true, payload, warnings };
  }

  /** @inheritdoc */
  restoreFromBackup(
    raw: unknown
  ):
    | { ok: true; counts: { references: number; barcodes: number; entries: number } }
    | { ok: false; errors: string[] } {
    const validation = this.validateBackupPayload(raw);
    if (!validation.ok) {
      return validation;
    }

    const prevRefs = this.getReferences();
    const prevBarcodes = this.getBarcodes();
    const prevEntries = this.getEntries();
    const prevSession = this.getSessionConfig();

    const { stock_references, product_barcodes, inventory_entries, session_config } =
      validation.payload.tables;

    const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, stock_references);
    if (!r1.ok) return { ok: false, errors: [r1.error] };

    const r2 = this.writeTable(STORAGE_KEYS.BARCODES, product_barcodes);
    if (!r2.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      return { ok: false, errors: [r2.error] };
    }

    const r3 = this.writeTable(STORAGE_KEYS.ENTRIES, inventory_entries);
    if (!r3.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      return { ok: false, errors: [r3.error] };
    }

    const r4 = this.writeTable(STORAGE_KEYS.SESSION, session_config ?? DEFAULT_SESSION);
    if (!r4.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      this.writeTable(STORAGE_KEYS.ENTRIES, prevEntries);
      this.writeTable(STORAGE_KEYS.SESSION, prevSession);
      return { ok: false, errors: [r4.error] };
    }

    clearSessionActiveEmplacement();
    try {
      localStorage.setItem(STORAGE_KEYS.INITIALIZED, '1');
    } catch (error) {
      return { ok: false, errors: [formatStorageWriteError(error)] };
    }

    return {
      ok: true,
      counts: {
        references: stock_references.length,
        barcodes: product_barcodes.length,
        entries: inventory_entries.length,
      },
    };
  }

  /** @inheritdoc */
  clearStockReferences(): StorageWriteResult {
    return this.resetAllData();
  }

  /** @inheritdoc */
  resetAllData(): StorageWriteResult {
    const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, []);
    if (!r1.ok) return r1;
    const r2 = this.writeTable(STORAGE_KEYS.BARCODES, []);
    if (!r2.ok) return r2;
    const r3 = this.writeTable(STORAGE_KEYS.ENTRIES, []);
    if (!r3.ok) return r3;
    const r4 = this.writeTable(STORAGE_KEYS.SESSION, {
      ...this.getSessionConfig(),
      activeEmplacement: '',
    });
    if (!r4.ok) return r4;

    clearSessionActiveEmplacement();
    try {
      localStorage.setItem(STORAGE_KEYS.INITIALIZED, '1');
    } catch (error) {
      return { ok: false, error: formatStorageWriteError(error) };
    }
    return { ok: true };
  }

  /** @inheritdoc */
  resetAllTablesPreservingSession(): StorageWriteResult {
    const prevRefs = this.getReferences();
    const prevBarcodes = this.getBarcodes();
    const prevEntries = this.getEntries();

    // Invalide explicitement les entrées du cache mémoire avant d'écrire les tables vides.
    this.tableCache.delete(STORAGE_KEYS.REFERENCES);
    this.tableCache.delete(STORAGE_KEYS.BARCODES);
    this.tableCache.delete(STORAGE_KEYS.ENTRIES);

    const r1 = this.writeTable(STORAGE_KEYS.REFERENCES, []);
    if (!r1.ok) return r1;
    const r2 = this.writeTable(STORAGE_KEYS.BARCODES, []);
    if (!r2.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      return r2;
    }
    const r3 = this.writeTable(STORAGE_KEYS.ENTRIES, []);
    if (!r3.ok) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      return r3;
    }

    // La configuration de session (emplacement actif, son, focus) et le thème restent intacts.
    try {
      localStorage.setItem(STORAGE_KEYS.INITIALIZED, '1');
    } catch (error) {
      this.writeTable(STORAGE_KEYS.REFERENCES, prevRefs);
      this.writeTable(STORAGE_KEYS.BARCODES, prevBarcodes);
      this.writeTable(STORAGE_KEYS.ENTRIES, prevEntries);
      return { ok: false, error: formatStorageWriteError(error) };
    }
    return { ok: true };
  }
}

/**
 * Instance singleton du repository d'inventaire utilisée par les hooks et composants UI.
 */
export const inventoryRepo: InventoryRepository = new LocalStorageInventoryRepository();
