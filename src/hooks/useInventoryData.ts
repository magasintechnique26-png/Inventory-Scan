/**
 * @fileoverview Hook React centralisant l'état des données d'inventaire lues depuis
 * {@link inventoryRepo} et synchronisées avec les endpoints FastAPI (`/api/health`,
 * `/api/summary`, `/api/scans`), avec repli automatique vers `localStorage`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, ApiHttpError, ApiUnreachableError } from '../services/apiClient';
import {
  clearPendingFullRestore,
  hasPendingFullRestore,
  inventoryRepo,
  StorageWriteResult,
} from '../services/inventoryRepository';
import {
  BackendStatus,
  ConsolidatedStockRow,
  InventoryEntry,
  ProductBarcode,
  SessionConfig,
  StockReference,
} from '../types/inventory';
import { normalizeCode, roundQty } from '../utils/codeUtils';

/** Clé `localStorage` des écritures de scans en attente de synchronisation SQLite. */
const PENDING_ENTRY_OPS_KEY = 'inv_sqlite_pending_entry_ops_v1';

/**
 * File d'attente persistante des écritures de scans effectuées hors ligne.
 * Rejouée de façon idempotente au retour de l'API : les `upserts` sont des `POST /api/scans`
 * avec identifiant explicite (upsert SQLite), les `deletes` sont des `DELETE /api/scans/{id}`,
 * et `clear` suppose la suppression de toutes les saisies distantes.
 */
interface PendingEntryOps {
  upserts: Set<string>;
  deletes: Set<string>;
  clear: boolean;
  /** Un import local doit pousser les saisies absentes de SQLite au prochain retour API. */
  importPending: boolean;
}

function loadPendingEntryOps(): PendingEntryOps {
  const empty: PendingEntryOps = {
    upserts: new Set<string>(),
    deletes: new Set<string>(),
    clear: false,
    importPending: false,
  };
  if (typeof window === 'undefined') return empty;

  try {
    const raw = window.localStorage.getItem(PENDING_ENTRY_OPS_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;

    const record = parsed as {
      upserts?: unknown;
      deletes?: unknown;
      clear?: unknown;
      importPending?: unknown;
    };
    const upserts = Array.isArray(record.upserts)
      ? record.upserts.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const deletes = Array.isArray(record.deletes)
      ? record.deletes.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];

    return {
      upserts: new Set(upserts),
      deletes: new Set(deletes),
      clear: record.clear === true,
      importPending: record.importPending === true,
    };
  } catch {
    return empty;
  }
}

/** Persiste la file d'attente sans jamais faire échouer l'opération métier. */
function savePendingEntryOps(ops: PendingEntryOps): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PENDING_ENTRY_OPS_KEY,
      JSON.stringify({
        upserts: Array.from(ops.upserts),
        deletes: Array.from(ops.deletes),
        clear: ops.clear,
        importPending: ops.importPending,
      })
    );
  } catch {
    // Quota / mode privé : la synchronisation restera simplement en mémoire pour cette session.
  }
}

/**
 * Résultat d'enregistrement d'une saisie de comptage (API SQLite ou repli local).
 */
export type RecordScanResult =
  | { ok: true; entry: InventoryEntry; syncedToApi: boolean }
  | { ok: false; error: string };

/**
 * Valeur de retour du hook {@link useInventoryData}.
 */
export interface UseInventoryDataResult {
  /** Liste des références articles en base. */
  references: StockReference[];
  /** Liste complète des codes-barres associés. */
  barcodes: ProductBarcode[];
  /** Journal des saisies d'inventaire. */
  entries: InventoryEntry[];
  /** Configuration active de la session douchette. */
  session: SessionConfig;
  /** Emplacements distincts triés par ordre alphabétique. */
  distinctLocations: string[];
  /** Vue consolidée croisant stock théorique et comptages. */
  consolidated: ConsolidatedStockRow[];
  /** Compteur incrémenté à chaque import CSV/TSV pour réinitialiser la pagination. */
  importRevision: number;
  /** État courant de la connexion FastAPI + SQLite (`api` vs `local`). */
  backendStatus: BackendStatus;
  /** Force la relecture synchrone des données et de la session depuis le repository. */
  refreshData: () => void;
  /** Force uniquement la relecture de la configuration de session (son, focus, emplacement). */
  refreshSession: () => void;
  /** Marque la fin d'un import et rafraîchit toutes les vues. */
  notifyImported: () => void;
  /** Vérifie `/api/health` puis synchronise `/api/summary` et `/api/scans` avec repli local. */
  syncWithBackend: () => Promise<void>;
  /** Enregistre une saisie via `POST /api/scans` avec repli propre vers `localStorage`. */
  recordScanEntry: (input: {
    reference: StockReference;
    barcodeScanned: string;
    quantite: number;
    emplacementOverride?: string;
  }) => Promise<RecordScanResult>;
  /** Met à jour la quantité d'une saisie via `PATCH /api/scans/{id}` avec repli local. */
  updateScanQuantity: (entryId: string, quantite: number) => Promise<StorageWriteResult>;
  /** Met à jour l'emplacement d'une saisie via `PATCH /api/scans/{id}` avec repli local. */
  updateScanLocation: (entryId: string, emplacement: string) => Promise<{ ok: true; syncedToApi: boolean } | { ok: false; error: string }>;
  /** Supprime une saisie via `DELETE /api/scans/{id}` avec repli local. */
  deleteScanEntry: (entryId: string) => Promise<StorageWriteResult>;
  /** Vide le journal des saisies (SQLite + cache local). */
  clearAllScans: () => Promise<StorageWriteResult>;
}

/**
 * Synchronise l'état React applicatif avec le repository d'inventaire local et l'API FastAPI.
 *
 * @returns Les collections métier mémorisées, l'état backend et les callbacks de mise à jour.
 */
export function useInventoryData(): UseInventoryDataResult {
  const [dataRevision, setDataRevision] = useState(0);
  const [sessionRevision, setSessionRevision] = useState(0);
  const [importRevision, setImportRevision] = useState(0);
  const [backendStatus, setBackendStatus] = useState<BackendStatus>({
    mode: 'checking',
    lastCheckedAt: null,
    dbPath: null,
    dataDir: null,
    summary: null,
    error: null,
  });

  const backendModeRef = useRef(backendStatus.mode);
  backendModeRef.current = backendStatus.mode;
  const dbPathRef = useRef<string | null>(backendStatus.dbPath);
  dbPathRef.current = backendStatus.dbPath;
  const dataDirRef = useRef<string | null>(backendStatus.dataDir);
  dataDirRef.current = backendStatus.dataDir;
  const pendingEntryOpsRef = useRef<PendingEntryOps>(loadPendingEntryOps());

  const persistPendingEntryOps = useCallback(() => {
    savePendingEntryOps(pendingEntryOpsRef.current);
  }, []);

  const markPendingUpsert = useCallback(
    (entryId: string) => {
      const ops = pendingEntryOpsRef.current;
      // Ne jamais annuler un vidage global en attente : le scan sera poussé après le clear.
      ops.deletes.delete(entryId);
      ops.upserts.add(entryId);
      persistPendingEntryOps();
    },
    [persistPendingEntryOps]
  );

  const markPendingDelete = useCallback(
    (entryId: string) => {
      const ops = pendingEntryOpsRef.current;
      ops.upserts.delete(entryId);
      ops.deletes.add(entryId);
      persistPendingEntryOps();
    },
    [persistPendingEntryOps]
  );

  const markPendingClear = useCallback(() => {
    const ops = pendingEntryOpsRef.current;
    ops.clear = true;
    ops.upserts.clear();
    ops.deletes.clear();
    persistPendingEntryOps();
  }, [persistPendingEntryOps]);

  /** Retire une écriture de la file quand l'API a confirmé l'état correspondant. */
  const clearPendingEntry = useCallback(
    (entryId: string) => {
      const ops = pendingEntryOpsRef.current;
      const removed = ops.upserts.delete(entryId);
      const removedDelete = ops.deletes.delete(entryId);
      if (removed || removedDelete) {
        persistPendingEntryOps();
      }
    },
    [persistPendingEntryOps]
  );

  /** Marque qu'un import local doit être réconcilié avec SQLite dès que possible. */
  const markImportPending = useCallback(() => {
    pendingEntryOpsRef.current.importPending = true;
    persistPendingEntryOps();
  }, [persistPendingEntryOps]);

  /**
   * Pousse vers SQLite les saisies locales absentes ou différentes (import, mise à jour
   * hors ligne). L'upsert par `id` est idempotent et ne recrée pas de doublon.
   */
  const pushLocalEntriesToApi = useCallback(async () => {
    const remote = await apiClient.listAllScans();
    const remoteById = new Map(remote.map((scan) => [scan.id, scan]));
    const localEntries = inventoryRepo.getEntries();
    for (const entry of localEntries) {
      const existing = remoteById.get(entry.id);
      const needsPush =
        !existing ||
        existing.quantite !== entry.quantite ||
        existing.emplacement !== entry.emplacement ||
        existing.code_article !== entry.code_article ||
        existing.barcode_scanned !== entry.barcode_scanned ||
        existing.timestamp !== entry.timestamp;
      if (!needsPush) continue;

      // Résolution par `code_article` (et non `ref_id`) : les identifiants locaux et SQLite
      // peuvent diverger pour un même code ; le backend réattache alors l'id canonique.
      await apiClient.createScan({
        id: entry.id,
        code_article: entry.code_article,
        barcode_scanned: entry.barcode_scanned,
        quantite: entry.quantite,
        emplacement: entry.emplacement,
        timestamp: entry.timestamp,
      });
    }
  }, []);

  const markLocalFallback = useCallback((errorMessage: string | null) => {
    setBackendStatus((prev) => ({
      mode: 'local',
      lastCheckedAt: new Date().toISOString(),
      dbPath: prev.dbPath,
      dataDir: prev.dataDir,
      summary: null,
      error: errorMessage,
    }));
  }, []);

  const refreshSummaryFromApi = useCallback(async () => {
    try {
      const summary = await apiClient.getSummary();
      setBackendStatus((prev) => ({
        mode: 'api',
        lastCheckedAt: new Date().toISOString(),
        dbPath: prev.dbPath ?? dbPathRef.current,
        dataDir: prev.dataDir ?? dataDirRef.current,
        summary,
        error: null,
      }));
    } catch (error) {
      if (error instanceof ApiUnreachableError) {
        markLocalFallback(error.message);
      }
    }
  }, [markLocalFallback]);

  /**
   * Pousse le catalogue local vers SQLite en mode non destructif (`replace: false`).
   * Aucun appel ne doit jamais supprimer le catalogue distant sur la seule base d'un
   * catalogue local vide : la synchronisation descendante s'occupe de ce cas.
   */
  const syncCatalogToApi = useCallback(async () => {
    try {
      const refs = inventoryRepo.getReferences();
      const bcs = inventoryRepo.getBarcodes();
      await apiClient.syncCatalog({
        references: refs,
        barcodes: bcs,
        replace: false,
      });
    } catch (error) {
      if (error instanceof ApiUnreachableError) {
        markLocalFallback(error.message);
      }
    }
  }, [markLocalFallback]);

  /**
   * Rejoue la file d'attente locale vers SQLite, de façon idempotente.
   * Chaque opération réussie est retirée immédiatement de la file persistée afin qu'une
   * coupure réseau en cours de rejeu ne provoque ni doublon ni perte.
   */
  const replayPendingEntryOps = useCallback(async () => {
    const ops = pendingEntryOpsRef.current;

    if (ops.clear) {
      const remote = await apiClient.listAllScans();
      for (const scan of remote) {
        try {
          await apiClient.deleteScan(scan.id);
        } catch (error) {
          if (!(error instanceof ApiHttpError && error.status === 404)) {
            throw error;
          }
        }
      }
      ops.clear = false;
      // Conserve les écritures créées APRÈS le vidage hors ligne : elles seront poussées ci-dessous.
      persistPendingEntryOps();
    }

    for (const entryId of Array.from(ops.deletes)) {
      try {
        await apiClient.deleteScan(entryId);
      } catch (error) {
        if (!(error instanceof ApiHttpError && error.status === 404)) {
          throw error;
        }
      }
      ops.deletes.delete(entryId);
      persistPendingEntryOps();
    }

    const localEntries = inventoryRepo.getEntries();
    for (const entryId of Array.from(ops.upserts)) {
      const entry = localEntries.find((candidate) => candidate.id === entryId);
      if (!entry) {
        ops.upserts.delete(entryId);
        persistPendingEntryOps();
        continue;
      }
      try {
        // `POST /api/scans` avec `id` explicite réalise un upsert SQLite idempotent.
        // `code_article` est utilisé seul pour éviter un 404 si les ids locaux/SQLite divergent.
        await apiClient.createScan({
          id: entry.id,
          code_article: entry.code_article,
          barcode_scanned: entry.barcode_scanned,
          quantite: entry.quantite,
          emplacement: entry.emplacement,
          timestamp: entry.timestamp,
        });
      } catch (error) {
        if (error instanceof ApiHttpError && error.status === 404) {
          // Référence pas encore connue côté SQLite : l'écriture reste en attente.
          continue;
        }
        throw error;
      }
      ops.upserts.delete(entryId);
      persistPendingEntryOps();
    }
  }, [persistPendingEntryOps]);

  const syncWithBackend = useCallback(async () => {
    setBackendStatus((prev) =>
      prev.mode === 'api'
        ? { ...prev, error: null }
        : {
            ...prev,
            mode: 'checking',
            error: null,
          }
    );

    try {
      const health = await apiClient.checkHealth();
      dbPathRef.current = health.db_path;
      dataDirRef.current = health.data_dir;

      // Une restauration complète effectuée hors ligne doit remplacer SQLite dès le retour de l'API.
      if (hasPendingFullRestore()) {
        await apiClient.importDatabase(inventoryRepo.exportBackupPayload(), 'replace');
        clearPendingFullRestore();
        pendingEntryOpsRef.current = {
          upserts: new Set<string>(),
          deletes: new Set<string>(),
          clear: false,
          importPending: false,
        };
        persistPendingEntryOps();
      }

      let catalog = await apiClient.getCatalog();

      const localRefs = inventoryRepo.getReferences();
      const localBarcodes = inventoryRepo.getBarcodes();
      const remoteCatalogEmpty =
        catalog.references.length === 0 && catalog.barcodes.length === 0;

      // Une base SQLite vide ne doit jamais être repeuplée automatiquement par un cache
      // local obsolète (ancien jeu de test). Seul un import local explicitement en attente
      // est autorisé à pousser son catalogue vers une base vide.
      if (!remoteCatalogEmpty || pendingEntryOpsRef.current.importPending) {
        // Fusion non destructive : seules les références absentes de SQLite ou plus récentes
        // localement sont poussées. Un catalogue local vide ne supprime jamais le distant.
        const remoteRefByCode = new Map(
          catalog.references.map((ref) => [normalizeCode(ref.code_article), ref])
        );
        const refsToPush = localRefs.filter((ref) => {
          const remote = remoteRefByCode.get(ref.code_article);
          if (!remote) return true;
          return Boolean(ref.updated_at && ref.updated_at > remote.updated_at);
        });
        const pushedCodes = new Set(refsToPush.map((ref) => ref.code_article));
        const remoteBarcodes = new Set(catalog.barcodes.map((barcode) => barcode.barcode));
        const barcodesToPush = localBarcodes.filter(
          (barcode) =>
            !remoteBarcodes.has(barcode.barcode) || pushedCodes.has(barcode.code_article)
        );

        if (refsToPush.length > 0 || barcodesToPush.length > 0) {
          await apiClient.syncCatalog({
            references: refsToPush,
            barcodes: barcodesToPush,
            replace: false,
          });
          catalog = await apiClient.getCatalog();
        }
      }

      inventoryRepo.syncCatalogFromApi(catalog.references, catalog.barcodes);

      // Rejoue les écritures de scans effectuées hors ligne avant de relire l'état serveur.
      await replayPendingEntryOps();

      // Import local (éventuellement réalisé hors ligne) : pousse les lignes absentes de SQLite.
      if (pendingEntryOpsRef.current.importPending) {
        await pushLocalEntriesToApi();
        pendingEntryOpsRef.current.importPending = false;
        persistPendingEntryOps();
      }

      const scans = await apiClient.listAllScans();
      const remoteIds = new Set(scans.map((scan) => scan.id));
      const pendingUpserts = pendingEntryOpsRef.current.upserts;
      const pendingDeletes = pendingEntryOpsRef.current.deletes;

      // Préserve les scans locaux encore en attente (ex. référence 404 côté SQLite)
      // et applique les suppressions qui n'auraient pas encore été confirmées.
      const preservedLocal = inventoryRepo
        .getEntries()
        .filter((entry) => pendingUpserts.has(entry.id) && !remoteIds.has(entry.id));
      const mergedScans = [...scans, ...preservedLocal].filter(
        (entry) => !pendingDeletes.has(entry.id)
      );

      inventoryRepo.syncEntriesFromApi(mergedScans);
      const summary = await apiClient.getSummary();

      setDataRevision((r) => r + 1);
      setBackendStatus({
        mode: 'api',
        lastCheckedAt: new Date().toISOString(),
        dbPath: health.db_path,
        dataDir: health.data_dir,
        summary,
        error: null,
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'API FastAPI indisponible, bascule en mode local.';
      markLocalFallback(message);
    }
  }, [
    markLocalFallback,
    persistPendingEntryOps,
    pushLocalEntriesToApi,
    replayPendingEntryOps,
  ]);

  useEffect(() => {
    void syncWithBackend();
  }, [syncWithBackend]);

  useEffect(() => {
    if (backendStatus.mode !== 'local') {
      return;
    }
    if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        await apiClient.checkHealth();
        await syncWithBackend();
      } catch {
        // API toujours indisponible, prochaine tentative au prochain intervalle
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [backendStatus.mode, syncWithBackend]);

  const syncWithBackendRef = useRef(syncWithBackend);
  syncWithBackendRef.current = syncWithBackend;

  /**
   * Synchronisation multi-fenêtres : les écritures du repository local sont persistées
   * dans `localStorage`, qui émet un événement `storage` dans les autres fenêtres.
   * On invalide ici les mémos React (le cache du repository est déjà invalidé par son
   * propre listener) pour refléter immédiatement les scans, imports et emplacements.
   */
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) {
        return;
      }
      const key = event.key;
      const isDataKey =
        key === null ||
        key === PENDING_ENTRY_OPS_KEY ||
        key.startsWith('inv_sqlite_ready_');
      if (!isDataKey) {
        return;
      }
      setDataRevision((r) => r + 1);
      setSessionRevision((r) => r + 1);
      setImportRevision((r) => r + 1);
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  /**
   * Revalidation API à l'activation d'une fenêtre : garantit que la session affichée
   * reflète les écritures SQLite réalisées par une autre fenêtre, même si le cache
   * `localStorage` a été contourné ou si la base a été modifiée entre-temps.
   */
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    let lastFocusSyncAt = Date.now();
    const handleFocus = () => {
      if (backendModeRef.current !== 'api') {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const now = Date.now();
      if (now - lastFocusSyncAt < 4000) {
        return;
      }
      lastFocusSyncAt = now;
      void syncWithBackendRef.current();
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  const refreshData = useCallback(() => {
    setDataRevision((r) => r + 1);
    setSessionRevision((r) => r + 1);
    if (backendModeRef.current === 'api') {
      void syncCatalogToApi().then(() => refreshSummaryFromApi());
    }
  }, [refreshSummaryFromApi, syncCatalogToApi]);

  const refreshSession = useCallback(() => {
    setSessionRevision((r) => r + 1);
  }, []);

  const notifyImported = useCallback(() => {
    setImportRevision((r) => r + 1);
    setDataRevision((r) => r + 1);
    setSessionRevision((r) => r + 1);

    // Même hors ligne, l'import est mémorisé : au retour de l'API, les saisies locales
    // absentes de SQLite seront poussées avant toute synchronisation descendante.
    markImportPending();

    if (backendModeRef.current === 'api') {
      void (async () => {
        try {
          await syncCatalogToApi();
          await syncWithBackend();
        } catch (error) {
          const message =
            error instanceof Error && error.message
              ? error.message
              : 'Synchronisation post-import impossible, bascule en mode local.';
          markLocalFallback(message);
        }
      })();
    }
  }, [markImportPending, markLocalFallback, syncCatalogToApi, syncWithBackend]);

  const recordScanEntry = useCallback(
    async (input: {
      reference: StockReference;
      barcodeScanned: string;
      quantite: number;
      emplacementOverride?: string;
    }): Promise<RecordScanResult> => {
      const activeSession = inventoryRepo.getSessionConfig();
      const chosenLocation =
        normalizeCode(input.emplacementOverride ?? '') ||
        activeSession.activeEmplacement ||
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
      const cleanQty = roundQty(input.quantite);
      if (cleanQty <= 0) {
        return { ok: false, error: 'La quantité est trop faible (arrondie à 0).' };
      }
      const cleanBarcode =
        normalizeCode(input.barcodeScanned) || input.reference.code_article;

      if (backendModeRef.current !== 'local') {
        try {
          const entry = await apiClient.createScan({
            ref_id: input.reference.id,
            code_article: input.reference.code_article,
            barcode_scanned: cleanBarcode,
            quantite: cleanQty,
            emplacement: chosenLocation,
          });
          const cacheRes = inventoryRepo.upsertEntryFromApi(entry);
          if (!cacheRes.ok) {
            return cacheRes;
          }
          clearPendingEntry(entry.id);
          setDataRevision((r) => r + 1);
          void refreshSummaryFromApi();
          return { ok: true, entry, syncedToApi: true };
        } catch (error) {
          if (error instanceof ApiUnreachableError) {
            markLocalFallback(error.message);
          } else if (error instanceof ApiHttpError && error.status === 404) {
            // Référence absente côté SQLite : synchroniser la référence et réessayer immédiatement.
            try {
              const refBarcodes = inventoryRepo.getBarcodesForReference(input.reference.id);
              await apiClient.syncCatalog({
                references: [input.reference],
                barcodes: refBarcodes,
                replace: false,
              });
              // Repli par code article : l'id local peut différer de l'id canonique SQLite.
              const retried = await apiClient.createScan({
                code_article: input.reference.code_article,
                barcode_scanned: cleanBarcode,
                quantite: cleanQty,
                emplacement: chosenLocation,
              });
              const cacheRes = inventoryRepo.upsertEntryFromApi(retried);
              if (!cacheRes.ok) {
                return cacheRes;
              }
              clearPendingEntry(retried.id);
              setDataRevision((r) => r + 1);
              void refreshSummaryFromApi();
              return { ok: true, entry: retried, syncedToApi: true };
            } catch (retryError) {
              if (retryError instanceof ApiUnreachableError) {
                markLocalFallback(retryError.message);
              } else if (retryError instanceof ApiHttpError) {
                return { ok: false, error: retryError.message };
              } else {
                markLocalFallback('Erreur réseau lors de l’enregistrement du scan.');
              }
            }
          } else if (error instanceof ApiHttpError) {
            return { ok: false, error: error.message };
          } else {
            markLocalFallback('Erreur réseau lors de l’enregistrement du scan.');
          }
        }
      }

      const localRes = inventoryRepo.recordEntry(input);
      if (!localRes.ok) {
        return localRes;
      }
      // Écriture hors ligne : sera rejouée telle quelle au retour de l'API.
      markPendingUpsert(localRes.entry.id);
      setDataRevision((r) => r + 1);
      return { ok: true, entry: localRes.entry, syncedToApi: false };
    },
    [clearPendingEntry, markLocalFallback, markPendingUpsert, refreshSummaryFromApi]
  );

  const updateScanQuantity = useCallback(
    async (entryId: string, quantite: number): Promise<StorageWriteResult> => {
      if (
        typeof quantite !== 'number' ||
        !Number.isFinite(quantite) ||
        quantite <= 0
      ) {
        return {
          ok: false,
          error: 'La quantité doit être un nombre strictement supérieur à 0.',
        };
      }
      const cleanQty = roundQty(quantite);
      if (cleanQty <= 0) {
        return { ok: false, error: 'La quantité est trop faible (arrondie à 0).' };
      }

      if (backendModeRef.current === 'api') {
        try {
          const updated = await apiClient.updateScan(entryId, { quantite: cleanQty });
          const cacheRes = inventoryRepo.upsertEntryFromApi(updated);
          if (!cacheRes.ok) {
            return cacheRes;
          }
          clearPendingEntry(updated.id);
          setDataRevision((r) => r + 1);
          void refreshSummaryFromApi();
          return { ok: true };
        } catch (error) {
          if (error instanceof ApiUnreachableError) {
            markLocalFallback(error.message);
          } else if (error instanceof ApiHttpError && error.status === 404) {
            // Saisie locale absente de SQLite : mise à jour locale.
          } else if (error instanceof ApiHttpError) {
            return { ok: false, error: error.message };
          } else {
            markLocalFallback('Erreur réseau lors de la mise à jour de quantité.');
          }
        }
      }

      const localRes = inventoryRepo.updateEntryQuantity(entryId, cleanQty);
      if (localRes.ok) {
        markPendingUpsert(entryId);
        setDataRevision((r) => r + 1);
      }
      return localRes;
    },
    [clearPendingEntry, markLocalFallback, markPendingUpsert, refreshSummaryFromApi]
  );

  /** Met à jour l'emplacement d'une saisie via `PATCH /api/scans/{id}` avec repli local. */
  const updateScanLocation = useCallback(
    async (
      entryId: string,
      emplacement: string
    ): Promise<{ ok: true; syncedToApi: boolean } | { ok: false; error: string }> => {
      const cleanEmplacement = normalizeCode(emplacement) || 'NON DÉFINI';

      if (backendModeRef.current === 'api') {
        try {
          const updated = await apiClient.updateScan(entryId, { emplacement: cleanEmplacement });
          const cacheRes = inventoryRepo.upsertEntryFromApi(updated);
          if (!cacheRes.ok) {
            return cacheRes;
          }
          clearPendingEntry(updated.id);
          setDataRevision((r) => r + 1);
          void refreshSummaryFromApi();
          return { ok: true, syncedToApi: true };
        } catch (error) {
          if (error instanceof ApiUnreachableError) {
            markLocalFallback(error.message);
          } else if (error instanceof ApiHttpError && error.status === 404) {
            // Saisie absente côté SQLite : mise à jour locale.
          } else if (error instanceof ApiHttpError) {
            return { ok: false, error: error.message };
          } else {
            markLocalFallback('Erreur réseau lors de la mise à jour d’emplacement.');
          }
        }
      }

      const localRes = inventoryRepo.updateEntryLocation(entryId, cleanEmplacement);
      if (!localRes.ok) {
        return localRes;
      }
      markPendingUpsert(entryId);
      setDataRevision((r) => r + 1);
      return { ok: true, syncedToApi: false };
    },
    [clearPendingEntry, markLocalFallback, markPendingUpsert, refreshSummaryFromApi]
  );

  const deleteScanEntry = useCallback(
    async (entryId: string): Promise<StorageWriteResult> => {
      let remoteDeleteConfirmed = false;

      if (backendModeRef.current === 'api') {
        try {
          await apiClient.deleteScan(entryId);
          remoteDeleteConfirmed = true;
          const localRes = inventoryRepo.deleteEntry(entryId);
          if (localRes.ok) {
            clearPendingEntry(entryId);
            setDataRevision((r) => r + 1);
          }
          void refreshSummaryFromApi();
          return localRes;
        } catch (error) {
          if (error instanceof ApiUnreachableError) {
            markLocalFallback(error.message);
          } else if (error instanceof ApiHttpError && error.status === 404) {
            // Déjà absente côté SQLite : la suppression locale suffit.
            remoteDeleteConfirmed = true;
          } else if (error instanceof ApiHttpError) {
            return { ok: false, error: error.message };
          } else {
            markLocalFallback('Erreur réseau lors de la suppression de saisie.');
          }
        }
      }

      const localRes = inventoryRepo.deleteEntry(entryId);
      if (localRes.ok) {
        if (remoteDeleteConfirmed) {
          clearPendingEntry(entryId);
        } else {
          // Suppression hors ligne : sera rejouée au retour de l'API.
          markPendingDelete(entryId);
        }
        setDataRevision((r) => r + 1);
      }
      return localRes;
    },
    [clearPendingEntry, markLocalFallback, markPendingDelete, refreshSummaryFromApi]
  );

  const clearAllScans = useCallback(async (): Promise<StorageWriteResult> => {
    if (backendModeRef.current === 'api') {
      try {
        // Source autoritative : toutes les saisies distantes, pas seulement le cache local.
        const remoteScans = await apiClient.listAllScans();
        for (const scan of remoteScans) {
          try {
            await apiClient.deleteScan(scan.id);
          } catch (error) {
            if (!(error instanceof ApiHttpError && error.status === 404)) {
              throw error;
            }
          }
        }
        const localRes = inventoryRepo.clearEntries();
        if (localRes.ok) {
          const ops = pendingEntryOpsRef.current;
          ops.clear = false;
          ops.upserts.clear();
          ops.deletes.clear();
          persistPendingEntryOps();
          setDataRevision((r) => r + 1);
        }
        void refreshSummaryFromApi();
        return localRes;
      } catch (error) {
        if (error instanceof ApiHttpError) {
          return { ok: false, error: error.message };
        }
        markLocalFallback(
          error instanceof Error && error.message
            ? error.message
            : 'Erreur réseau lors du vidage des saisies.'
        );
      }
    }

    const localRes = inventoryRepo.clearEntries();
    if (localRes.ok) {
      // Vidage hors ligne : la suppression globale sera rejouée au retour de l'API.
      markPendingClear();
      setDataRevision((r) => r + 1);
    }
    return localRes;
  }, [
    markLocalFallback,
    markPendingClear,
    persistPendingEntryOps,
    refreshSummaryFromApi,
  ]);

  const references = useMemo(() => {
    void dataRevision;
    return inventoryRepo.getReferences();
  }, [dataRevision]);

  const barcodes = useMemo(() => {
    void dataRevision;
    return inventoryRepo.getBarcodes();
  }, [dataRevision]);

  const entries = useMemo(() => {
    void dataRevision;
    return inventoryRepo.getEntries();
  }, [dataRevision]);

  const session = useMemo(() => {
    void sessionRevision;
    return inventoryRepo.getSessionConfig();
  }, [sessionRevision]);

  const distinctLocations = useMemo(() => {
    void dataRevision;
    void session.activeEmplacement;
    return inventoryRepo.getDistinctLocations();
  }, [dataRevision, session.activeEmplacement]);

  const consolidated = useMemo(() => {
    void dataRevision;
    return inventoryRepo.getConsolidatedReport();
  }, [dataRevision]);

  return {
    references,
    barcodes,
    entries,
    session,
    distinctLocations,
    consolidated,
    importRevision,
    backendStatus,
    refreshData,
    refreshSession,
    notifyImported,
    syncWithBackend,
    recordScanEntry,
    updateScanQuantity,
    updateScanLocation,
    deleteScanEntry,
    clearAllScans,
  };
}
