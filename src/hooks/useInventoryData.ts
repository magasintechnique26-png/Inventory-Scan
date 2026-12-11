/**
 * @fileoverview Hook React centralisant l'état des données d'inventaire lues depuis
 * {@link inventoryRepo} et synchronisées avec les endpoints FastAPI (`/api/health`,
 * `/api/summary`, `/api/scans`), avec repli automatique vers `localStorage`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, ApiHttpError, ApiUnreachableError } from '../services/apiClient';
import { inventoryRepo, StorageWriteResult } from '../services/inventoryRepository';
import {
  BackendStatus,
  ConsolidatedStockRow,
  InventoryEntry,
  ProductBarcode,
  SessionConfig,
  StockReference,
} from '../types/inventory';
import { normalizeCode, roundQty } from '../utils/codeUtils';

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
  const pendingOfflineIdsRef = useRef<Set<string>>(new Set());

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

  const syncCatalogToApi = useCallback(async (replace = false) => {
    try {
      const refs = inventoryRepo.getReferences();
      const bcs = inventoryRepo.getBarcodes();
      await apiClient.syncCatalog({
        references: refs,
        barcodes: bcs,
        replace,
      });
    } catch (error) {
      if (error instanceof ApiUnreachableError) {
        markLocalFallback(error.message);
      }
    }
  }, [markLocalFallback]);

  const syncWithBackend = useCallback(async () => {
    setBackendStatus((prev) => ({
      ...prev,
      mode: 'checking',
      error: null,
    }));

    try {
      const health = await apiClient.checkHealth();
      dbPathRef.current = health.db_path;
      dataDirRef.current = health.data_dir;

      let [catalog, scans] = await Promise.all([
        apiClient.getCatalog(),
        apiClient.listAllScans(),
      ]);

      const localRefs = inventoryRepo.getReferences();
      const localBarcodes = inventoryRepo.getBarcodes();

      if (catalog.references.length === 0 && localRefs.length > 0) {
        catalog = await apiClient.syncCatalog({
          references: localRefs,
          barcodes: localBarcodes,
          replace: false,
        });
      } else if (catalog.references.length > 0) {
        inventoryRepo.syncCatalogFromApi(catalog.references, catalog.barcodes);
      }

      if (pendingOfflineIdsRef.current.size > 0) {
        const remoteIds = new Set(scans.map((s) => s.id));
        const localEntries = inventoryRepo.getEntries();
        const toPush = localEntries.filter(
          (e) => pendingOfflineIdsRef.current.has(e.id) && !remoteIds.has(e.id)
        );
        for (const pending of toPush) {
          try {
            await apiClient.createScan({
              id: pending.id,
              ref_id: pending.ref_id,
              code_article: pending.code_article,
              barcode_scanned: pending.barcode_scanned,
              quantite: pending.quantite,
              emplacement: pending.emplacement,
              timestamp: pending.timestamp,
            });
          } catch {
            // Ignore individual push failure; next sync will retry if needed
          }
        }
        pendingOfflineIdsRef.current.clear();
        scans = await apiClient.listAllScans();
      }

      const summary = await apiClient.getSummary();
      inventoryRepo.syncEntriesFromApi(scans);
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
  }, [markLocalFallback]);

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

  const refreshData = useCallback(() => {
    setDataRevision((r) => r + 1);
    setSessionRevision((r) => r + 1);
    if (backendModeRef.current === 'api') {
      void syncCatalogToApi(inventoryRepo.getReferences().length === 0).then(() =>
        refreshSummaryFromApi()
      );
    }
  }, [refreshSummaryFromApi, syncCatalogToApi]);

  const refreshSession = useCallback(() => {
    setSessionRevision((r) => r + 1);
  }, []);

  const notifyImported = useCallback(() => {
    setImportRevision((r) => r + 1);
    setDataRevision((r) => r + 1);
    setSessionRevision((r) => r + 1);
    if (backendModeRef.current === 'api') {
      void syncCatalogToApi(inventoryRepo.getReferences().length === 0).then(() =>
        refreshSummaryFromApi()
      );
    }
  }, [refreshSummaryFromApi, syncCatalogToApi]);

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

      const roundedQty =
        Number.isFinite(input.quantite) && input.quantite > 0 ? roundQty(input.quantite) : 1;
      const cleanQty = roundedQty > 0 ? roundedQty : 1;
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
              const retried = await apiClient.createScan({
                ref_id: input.reference.id,
                code_article: input.reference.code_article,
                barcode_scanned: cleanBarcode,
                quantite: cleanQty,
                emplacement: chosenLocation,
              });
              const cacheRes = inventoryRepo.upsertEntryFromApi(retried);
              if (!cacheRes.ok) {
                return cacheRes;
              }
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
      pendingOfflineIdsRef.current.add(localRes.entry.id);
      setDataRevision((r) => r + 1);
      return { ok: true, entry: localRes.entry, syncedToApi: false };
    },
    [markLocalFallback, refreshSummaryFromApi]
  );

  const updateScanQuantity = useCallback(
    async (entryId: string, quantite: number): Promise<StorageWriteResult> => {
      const rounded = Number.isFinite(quantite) && quantite > 0 ? roundQty(quantite) : 1;
      const cleanQty = rounded > 0 ? rounded : 1;

      if (backendModeRef.current === 'api') {
        try {
          const updated = await apiClient.updateScan(entryId, { quantite: cleanQty });
          const cacheRes = inventoryRepo.upsertEntryFromApi(updated);
          if (!cacheRes.ok) {
            return cacheRes;
          }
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
        setDataRevision((r) => r + 1);
      }
      return localRes;
    },
    [markLocalFallback, refreshSummaryFromApi]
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
      setDataRevision((r) => r + 1);
      return { ok: true, syncedToApi: false };
    },
    [markLocalFallback, refreshSummaryFromApi]
  );

  const deleteScanEntry = useCallback(
    async (entryId: string): Promise<StorageWriteResult> => {
      if (backendModeRef.current === 'api') {
        try {
          await apiClient.deleteScan(entryId);
          const localRes = inventoryRepo.deleteEntry(entryId);
          if (localRes.ok) {
            setDataRevision((r) => r + 1);
          }
          void refreshSummaryFromApi();
          return localRes;
        } catch (error) {
          if (error instanceof ApiUnreachableError) {
            markLocalFallback(error.message);
          } else if (error instanceof ApiHttpError && error.status === 404) {
            // Déjà absente côté SQLite : suppression locale.
          } else if (error instanceof ApiHttpError) {
            return { ok: false, error: error.message };
          } else {
            markLocalFallback('Erreur réseau lors de la suppression de saisie.');
          }
        }
      }

      const localRes = inventoryRepo.deleteEntry(entryId);
      if (localRes.ok) {
        setDataRevision((r) => r + 1);
      }
      return localRes;
    },
    [markLocalFallback, refreshSummaryFromApi]
  );

  const clearAllScans = useCallback(async (): Promise<StorageWriteResult> => {
    if (backendModeRef.current === 'api') {
      const currentEntries = inventoryRepo.getEntries();
      let apiReachable = true;
      for (const entry of currentEntries) {
        try {
          await apiClient.deleteScan(entry.id);
        } catch (error) {
          if (error instanceof ApiUnreachableError) {
            markLocalFallback(error.message);
            apiReachable = false;
            break;
          }
          if (!(error instanceof ApiHttpError && error.status === 404)) {
            if (error instanceof ApiHttpError) {
              return { ok: false, error: error.message };
            }
          }
        }
      }
      if (apiReachable) {
        void refreshSummaryFromApi();
      }
    }

    const localRes = inventoryRepo.clearEntries();
    if (localRes.ok) {
      setDataRevision((r) => r + 1);
    }
    return localRes;
  }, [markLocalFallback, refreshSummaryFromApi]);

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
