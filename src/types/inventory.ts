/**
 * @fileoverview Définitions des types et interfaces métier de l'application Inventory-Scan.
 * Le modèle de données est structuré pour refléter un schéma relationnel à trois tables
 * (`stock_references`, `product_barcodes`, `inventory_entries`) compatible avec une future
 * migration vers SQLite ou un backend REST.
 */

/**
 * Représente une référence article du catalogue de stock.
 * Correspond à la table `stock_references`.
 */
export interface StockReference {
  /** Identifiant technique unique de la référence (préfixé par `ref_`). */
  id: string;
  /** Code article normalisé en majuscules (clé métier unique). */
  code_article: string;
  /** Libellé ou description lisible de l'article. */
  designation: string;
  /** Emplacement de stockage par défaut dans l'entrepôt (ex. `A-01-02`). */
  emplacement_defaut: string;
  /** Quantité théorique attendue en stock avant inventaire. */
  stock_theorique: number;
  /** Date ISO 8601 de dernière modification de la fiche article. */
  updated_at: string;
}

/**
 * Représente un code-barres associé à une référence article (relation 1:N).
 * Correspond à la table `product_barcodes`.
 */
export interface ProductBarcode {
  /** Identifiant technique unique du code-barres (préfixé par `bc_`). */
  id: string;
  /** Identifiant de la référence parente (`StockReference.id`). */
  ref_id: string;
  /** Code article dénormalisé pour faciliter les jointures rapides. */
  code_article: string;
  /** Valeur du code-barres normalisée en majuscules (unique sur toute la base). */
  barcode: string;
  /** Quantité d'unités incrémentée lors du scan de ce code-barres (ex. 10 pour un carton). */
  quantite_colis: number;
  /** Emplacement spécifique éventuellement rattaché à ce conditionnement. */
  emplacement?: string;
  /** Date ISO 8601 de dernière mise à jour du code-barres. */
  updated_at: string;
}

/**
 * Ligne préparée pour l'export CSV ou Excel (.xlsx) du référentiel des codes-barres.
 */
export interface BarcodeExportRow {
  /** Valeur du code-barres. */
  barcode: string;
  /** Code article associé. */
  code_article: string;
  /** Désignation de l'article associé. */
  designation: string;
  /** Emplacement effectif de l'article ou du code-barres. */
  emplacement: string;
  /** Multiplicateur / quantité par colis appliquée au scan. */
  quantite_colis: number;
}

/**
 * Représente une ligne de comptage enregistrée lors d'un scan à la douchette.
 * Correspond à la table `inventory_entries`.
 */
export interface InventoryEntry {
  /** Identifiant technique unique de la saisie (préfixé par `ent_`). */
  id: string;
  /** Emplacement effectif enregistré pour ce comptage. */
  emplacement: string;
  /** Identifiant de la référence article comptée. */
  ref_id: string;
  /** Code article compté. */
  code_article: string;
  /** Désignation de l'article au moment du scan. */
  designation: string;
  /** Code brut (code-barres ou code article) saisi ou scanné. */
  barcode_scanned: string;
  /** Quantité comptabilisée lors de cette saisie. */
  quantite: number;
  /** Horodatage ISO 8601 de la saisie. */
  timestamp: string;
}

/**
 * Paramètres de session persistés localement pour le poste de douchette.
 */
export interface SessionConfig {
  /** Emplacement actif forcé pour tous les scans suivants (vide = emplacement par défaut de l'article). */
  activeEmplacement: string;
  /** Indique si les retours sonores Web Audio API sont activés. */
  soundEnabled: boolean;
  /** Indique si le focus doit revenir automatiquement sur le champ de scan. */
  lockFocus: boolean;
}

/**
 * Résultat de résolution d'un code scanné contre le référentiel local.
 */
export interface ResolvedScanTarget {
  /** Référence article identifiée. */
  reference: StockReference;
  /** Code-barres correspondant s'il a été trouvé dans `product_barcodes`, sinon `null`. */
  matchedBarcode: ProductBarcode | null;
  /** Quantité par défaut proposée (issue du conditionnement ou `1` par défaut). */
  defaultQty: number;
}

/**
 * Ligne normalisée extraite d'un fichier ou collage tabulaire pour l'import du stock.
 */
export interface StockImportRow {
  /** Emplacement par défaut (optionnel). */
  emplacement: string;
  /** Code article (obligatoire). */
  code_article: string;
  /** Désignation de l'article. */
  designation: string;
  /** Stock théorique initial. */
  stock_theorique: number;
  /** Code-barres principal optionnel à associer lors de l'import. */
  barcode?: string;
}

/**
 * Ligne normalisée extraite d'un import dédié au multi-codes-barres.
 */
export interface BarcodeImportRow {
  /** Identifiant de référence parente optionnel (pour contrôle strict de clé étrangère). */
  ref_id?: string;
  /** Code article cible existant en base. */
  code_article: string;
  /** Code-barres à rattacher. */
  barcode: string;
  /** Quantité / incrément par colis associé au code-barres. */
  quantite_colis: number;
  /** Emplacement spécifique optionnel. */
  emplacement?: string;
}

/**
 * Ligne normalisée extraite d'un import de saisies / mouvements d'inventaire.
 */
export interface EntryImportRow {
  /** Identifiant technique existant optionnel (pour mise à jour sur place sans doublon). */
  id?: string;
  /** Horodatage ISO 8601 optionnel. */
  timestamp?: string;
  /** Emplacement effectif du comptage. */
  emplacement: string;
  /** Identifiant de référence parente optionnel (`stock_references.id`). */
  ref_id?: string;
  /** Code article cible. */
  code_article: string;
  /** Désignation optionnelle (complétée depuis la référence parente si absente). */
  designation?: string;
  /** Code brut scanné optionnel. */
  barcode_scanned?: string;
  /** Quantité comptabilisée (> 0). */
  quantite: number;
}

/**
 * Compte rendu statistique d'un import de stock.
 */
export interface StockImportSummary {
  /** Nombre de nouvelles références créées. */
  createdRefs: number;
  /** Nombre de références existantes mises à jour. */
  updatedRefs: number;
  /** Nombre de nouveaux codes-barres ajoutés depuis la colonne optionnelle. */
  addedBarcodes: number;
  /** Nombre de lignes ignorées (code article manquant). */
  ignoredRows: number;
}

/**
 * Compte rendu statistique d'un import de codes-barres.
 */
export interface BarcodeImportSummary {
  /** Nombre de codes-barres ajoutés avec succès. */
  added: number;
  /** Nombre de doublons exacts ignorés (même code-barres sur le même article). */
  duplicatesIgnored: number;
  /** Liste des codes articles introuvables en base. */
  unknownReferences: string[];
  /** Liste des conflits détectés (code-barres déjà attribué à un autre article). */
  conflicts: string[];
}

/**
 * Vue consolidée d'une référence croisant stock théorique, comptages réels et écart.
 */
export interface ConsolidatedStockRow {
  /** Référence article concernée. */
  reference: StockReference;
  /** Ensemble des codes-barres rattachés à cette référence. */
  barcodes: ProductBarcode[];
  /** Somme des quantités scannées pour cet article. */
  quantite_comptee: number;
  /** Différence algébrique (`quantite_comptee - stock_theorique`). */
  ecart: number;
  /** Horodatage ISO 8601 du dernier scan enregistré, ou `null` si non compté. */
  last_scan_at: string | null;
  /** Liste des emplacements distincts sur lesquels l'article a été scanné. */
  emplacements_scannes: string[];
}

/**
 * Identifiant des vues principales de l'application.
 */
export type AppView =
  | 'dashboard'
  | 'scanner'
  | 'history'
  | 'references'
  | 'barcodes'
  | 'report'
  | 'zebra-print'
  | 'database'
  | 'settings';

/**
 * Structure complète d'une sauvegarde JSON horodatée de la base locale.
 */
export interface DatabaseBackupPayload {
  schemaVersion: 1;
  app: 'inventaire-douchette';
  exportedAt: string;
  counts: {
    stock_references: number;
    product_barcodes: number;
    inventory_entries: number;
  };
  tables: {
    stock_references: StockReference[];
    product_barcodes: ProductBarcode[];
    inventory_entries: InventoryEntry[];
    session_config?: SessionConfig;
  };
}

/**
 * Résultat de validation structurelle et relationnelle d'une sauvegarde JSON.
 */
export type BackupValidationResult =
  | { ok: true; payload: DatabaseBackupPayload; warnings: string[] }
  | { ok: false; errors: string[] };

/**
 * Doublon détecté au sein même d'un fichier importé (Étape A).
 */
export interface ImportInternalDuplicate {
  field: 'code_article' | 'barcode';
  value: string;
  lineNumbers: number[];
}

/**
 * Différence champ par champ entre la base existante et une ligne importée.
 */
export interface StockFieldDiff {
  field: 'designation' | 'emplacement_defaut' | 'stock_theorique' | 'barcode';
  label: string;
  oldValue: string;
  newValue: string;
}

/**
 * Ligne d'article existante présentant au moins une modification par rapport au fichier importé (Étape B).
 */
export interface StockImportDiffRow {
  lineNumber: number;
  existingRef: StockReference;
  incomingRow: StockImportRow;
  diffs: StockFieldDiff[];
  barcodeConflict?: string;
}

/**
 * Résultat complet de l'analyse préalable d'un import de stock (Étapes A & B).
 */
export interface StockImportPreview {
  internalDuplicates: ImportInternalDuplicate[];
  newRows: Array<{ lineNumber: number; row: StockImportRow }>;
  modifiedRows: StockImportDiffRow[];
  unchangedCount: number;
  barcodeConflicts: string[];
}

/**
 * Résultat de l'analyse préalable d'un import multi-codes-barres (Étapes A & B).
 */
export interface BarcodeImportPreview {
  internalDuplicates: ImportInternalDuplicate[];
  toAdd: Array<{ lineNumber: number; row: BarcodeImportRow }>;
  duplicatesInDb: number;
  unknownReferences: string[];
  conflictsInDb: string[];
}

/** Cible sélectionnée dans l'assistant d'importation centralisé. */
export type UnifiedImportTarget = 'references' | 'barcodes' | 'entries' | 'json_backup';

/** Mode d'alimentation des données dans l'étape 1 de l'assistant. */
export type UnifiedImportInputMode = 'file' | 'clipboard';

/** Table cible effective d'une ligne analysée. */
export type ImportTableName = 'stock_references' | 'product_barcodes' | 'inventory_entries';

/** Statut de prévisualisation calculé par les règles de gestion. */
export type ImportPreviewRowStatus = 'create' | 'update' | 'unchanged' | 'error';

/** Filtres rapides disponibles à l'étape 2 de l'assistant. */
export type ImportPreviewFilter = 'all' | 'valid' | 'updates' | 'errors';

/** Différence détaillée champ par champ pour toute table dans l'assistant d'import. */
export interface ImportPreviewFieldDiff {
  field: string;
  label: string;
  oldValue: string;
  newValue: string;
}

/** Ligne unifiée affichée dans le tableau de prévisualisation et de contrôle. */
export interface UnifiedImportPreviewRow {
  rowKey: string;
  lineNumber: number;
  table: ImportTableName;
  primaryCode: string;
  secondaryLabel: string;
  refIdLabel: string;
  valueSummary: string;
  status: ImportPreviewRowStatus;
  diffs: ImportPreviewFieldDiff[];
  errors: string[];
  warnings: string[];
  payload: unknown;
}

/** Rapport détaillé généré à l'étape 3 après exécution non destructive. */
export interface UnifiedImportExecutionReport {
  target: UnifiedImportTarget;
  executedAt: string;
  created: number;
  updated: number;
  ignored: number;
  errorsExcluded: number;
  unchanged: number;
  totalProcessed: number;
  byTable: Record<
    ImportTableName,
    { created: number; updated: number; ignored: number }
  >;
  notes: string[];
  details: Array<{
    lineNumber: number;
    table: ImportTableName;
    primaryCode: string;
    action: 'created' | 'updated' | 'ignored';
    reason?: string;
  }>;
}

/**
 * Réponse de l'endpoint FastAPI `GET /api/health`.
 */
export interface ApiHealthResponse {
  status: string;
  db_path: string;
  data_dir: string;
  frontend_available: boolean;
  timestamp: string;
}

/**
 * Réponse de l'endpoint FastAPI `GET /api/summary`.
 */
export interface ApiSummaryResponse {
  stock_references_count: number;
  product_barcodes_count: number;
  inventory_entries_count: number;
  total_stock_theorique: number;
  total_quantite_comptee: number;
  references_counted_count: number;
  distinct_locations_count: number;
  last_scan_at: string | null;
}

/**
 * Charge utile envoyée à `POST /api/scans`.
 */
export interface ApiScanCreatePayload {
  code?: string | null;
  ref_id?: string | null;
  code_article?: string | null;
  barcode_scanned?: string | null;
  quantite?: number | null;
  emplacement?: string | null;
  id?: string | null;
  timestamp?: string | null;
}

/**
 * Charge utile envoyée à `PATCH /api/scans/{entry_id}`.
 */
export interface ApiScanUpdatePayload {
  quantite?: number | null;
  emplacement?: string | null;
}

export interface ApiCatalogResponse {
  references: StockReference[];
  barcodes: ProductBarcode[];
}

export interface ApiCatalogSyncPayload {
  references: StockReference[];
  barcodes: ProductBarcode[];
  replace?: boolean;
}

/**
 * Mode de persistance actif côté frontend.
 * - `checking` : vérification initiale de l'API FastAPI en cours
 * - `api` : connecté au backend FastAPI + SQLite
 * - `local` : repli automatique sur `localStorage` (API injoignable)
 */
export type BackendConnectionMode = 'checking' | 'api' | 'local';

/**
 * État courant de la connexion au backend FastAPI.
 */
export interface BackendStatus {
  mode: BackendConnectionMode;
  lastCheckedAt: string | null;
  dbPath: string | null;
  dataDir: string | null;
  summary: ApiSummaryResponse | null;
  error: string | null;
}

declare global {
  interface Window {
    electronApp?: {
      isDesktop: boolean;
      platform: string;
      onSavingBeforeQuit?: (callback: () => void) => () => void;
      /** Ouvre un protocole externe (ex. `mailto:`) via le shell du système. */
      openExternal?: (url: string) => Promise<boolean>;
      /** Ouvre une nouvelle session/fenêtre Electron indépendante (Ctrl+N). */
      openNewWindow?: () => Promise<boolean>;
    };
  }
}

