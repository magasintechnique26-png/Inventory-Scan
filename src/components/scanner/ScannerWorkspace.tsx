/**
 * @fileoverview Espace de travail principal de saisie par douchette code-barres.
 * Orchestre la barre d'emplacement actif, le champ de scan verrouillable au focus,
 * la résolution des codes inconnus et le journal des saisies récentes.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { RecordScanResult } from '../../hooks/useInventoryData';
import { inventoryRepo, StorageWriteResult } from '../../services/inventoryRepository';
import {
  InventoryEntry,
  ProductBarcode,
  SessionConfig,
  StockReference,
} from '../../types/inventory';
import {
  normalizeCode,
  parseScanTrame,
  parseStrictDecimal,
  roundQty,
} from '../../utils/codeUtils';
import { buildEntryGroups, GroupedEntryRow } from '../../utils/entryGrouping';
import { playErrorBuzz, playLocationTone, playSuccessBeep } from '../../utils/sound';
import { RecentEntriesTable } from './RecentEntriesTable';
import { SessionLocationBar } from './SessionLocationBar';
import { UnknownCodePanel, UnknownResolutionFeedback } from './UnknownCodePanel';

/**
 * Propriétés du composant {@link ScannerWorkspace}.
 */
export interface ScannerWorkspaceProps {
  /** Catalogue des références articles en base. */
  references: StockReference[];
  /** Codes-barres rattachés (résolution de la désignation à l'affichage). */
  barcodes: ProductBarcode[];
  /** Journal des saisies déjà enregistrées. */
  entries: InventoryEntry[];
  /** Paramètres actifs de la session de douchette. */
  session: SessionConfig;
  /** Liste des emplacements distincts pour les raccourcis rapides. */
  distinctLocations: string[];
  /** Indique si la barre latérale est ouverte. */
  isSidebarOpen: boolean;
  /** Cible de scan transmise depuis la vue Références articles (clic sur un code article). */
  pendingScanTarget?: { codeArticle: string; requestId: number } | null;
  /** Callback notifiant la consommation unique de la cible de scan. */
  onPendingScanConsumed?: () => void;
  /** Callback déclenché après toute mutation de données. */
  onDataChanged: () => void;
  /** Callback déclenché lorsque seule la configuration de session change (son, focus, emplacement). */
  onSessionChanged?: () => void;
  /** Callback renvoyant vers la vue « Base de données » lorsque la base est vide. */
  onNavigateToDatabase: () => void;
  /** Enregistre une saisie via l'API FastAPI (avec repli local). */
  onRecordScanEntry?: (input: {
    reference: StockReference;
    barcodeScanned: string;
    quantite: number;
    emplacementOverride?: string;
  }) => Promise<RecordScanResult>;
  /** Met à jour la quantité d'une saisie via l'API FastAPI (avec repli local). */
  onUpdateScanQuantity?: (entryId: string, quantite: number) => Promise<StorageWriteResult>;
  /** Met à jour l'emplacement d'une saisie existante via l'API FastAPI (avec repli local). */
  onUpdateScanLocation?: (
    entryId: string,
    emplacement: string
  ) => Promise<{ ok: true; syncedToApi: boolean } | { ok: false; error: string }>;
  /** Supprime une saisie via l'API FastAPI (avec repli local). */
  onDeleteScanEntry?: (entryId: string) => Promise<StorageWriteResult>;
  /** Vide le journal des saisies via l'API FastAPI (avec repli local). */
  onClearAllScans?: () => Promise<StorageWriteResult>;
  /** Affiche une notification toast globale (confirmation SQLite ou alerte mode local/échec). */
  onNotifyToast?: (notice: {
    kind: 'copy' | 'info' | 'warn';
    title: string;
    detail?: string;
  }) => void;
}

/** Données affichées dans la bannière de confirmation après un scan valide. */
interface LastScanFeedback {
  type: 'success' | 'info';
  entry: InventoryEntry;
  stockTheorique: number;
  totalCompte: number;
  matchedViaBarcode: boolean;
  quantiteColis: number | null;
  syncedToApi: boolean;
}

/** Modes de détermination de la quantité lors d'un scan d'article reconnu. */
type ScanMode = 'normal' | 'stock';

/** Clé de persistance locale du mode de scan (indépendante des tables SQLite). */
const SCAN_MODE_STORAGE_KEY = 'inventaire-douchette.scanMode';

/**
 * Valide et normalise une valeur brute de mode de scan.
 * Toute valeur absente ou inconnue retombe sur le mode `normal`.
 */
function parseScanMode(raw: string | null): ScanMode {
  return raw === 'stock' ? 'stock' : 'normal';
}

/** Lit le mode de scan persisté localement, avec repli silencieux sur `normal`. */
function readStoredScanMode(): ScanMode {
  try {
    return parseScanMode(window.localStorage.getItem(SCAN_MODE_STORAGE_KEY));
  } catch {
    return 'normal';
  }
}

/**
 * Détermine la quantité à utiliser en mode « Quantité stock (fichier) ».
 * Un stock théorique strictement positif et fini est retenu (arrondi métier) ;
 * une valeur nulle, négative, non finie ou absente déclenche un repli à 1
 * accompagné d'un avertissement non bloquant.
 */
function resolveStockModeQuantity(reference: StockReference): {
  qty: number;
  warning: string | null;
} {
  const rawStock = reference.stock_theorique;
  if (typeof rawStock === 'number' && Number.isFinite(rawStock) && rawStock > 0) {
    const rounded = roundQty(rawStock);
    if (rounded > 0) {
      return { qty: rounded, warning: null };
    }
  }
  return {
    qty: 1,
    warning: `Stock théorique indisponible pour ${reference.code_article} : quantité de repli 1 appliquée.`,
  };
}

/**
 * Vue opérationnelle de comptage à la douchette avec retour instantané visuel et sonore.
 *
 * @param props - Collections métier, configuration de session et callbacks d'orchestration.
 * @returns L'espace complet de saisie douchette.
 */
export const ScannerWorkspace: React.FC<ScannerWorkspaceProps> = ({
  references,
  barcodes,
  entries,
  session,
  distinctLocations,
  isSidebarOpen,
  pendingScanTarget,
  onPendingScanConsumed,
  onDataChanged,
  onSessionChanged,
  onNavigateToDatabase,
  onRecordScanEntry,
  onUpdateScanQuantity,
  onUpdateScanLocation,
  onDeleteScanEntry,
  onClearAllScans,
  onNotifyToast,
}) => {
  const scanInputRef = useRef<HTMLInputElement>(null);
  const overrideQtyInputRef = useRef<HTMLInputElement>(null);
  const blurTimerRef = useRef<number | null>(null);
  const pendingScanHandledRef = useRef<number | null>(null);

  const [scanValue, setScanValue] = useState('');
  const [overrideQty, setOverrideQty] = useState<string>('');
  const [editLocation, setEditLocation] = useState('');
  const [editingEntry, setEditingEntry] = useState<InventoryEntry | null>(null);
  const [isUpdatingEntry, setIsUpdatingEntry] = useState(false);
  const [isEditingLocation, setIsEditingLocation] = useState(false);
  const [lastFeedback, setLastFeedback] = useState<LastScanFeedback | null>(null);
  const [unknownScan, setUnknownScan] = useState<{ code: string; qty: number } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanWarning, setScanWarning] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [scanMode, setScanMode] = useState<ScanMode>(() => readStoredScanMode());

  const scannerStateRef = useRef({
    lockFocus: session.lockFocus,
    isEditingLocation,
    unknownScan,
    isEditingEntry: Boolean(editingEntry),
  });
  scannerStateRef.current = {
    lockFocus: session.lockFocus,
    isEditingLocation,
    unknownScan,
    isEditingEntry: Boolean(editingEntry),
  };

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };
  }, []);

  const forceFocusScanner = useCallback(() => {
    window.requestAnimationFrame(() => {
      scanInputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  /**
   * Replace le focus sur la douchette uniquement lorsque le verrouillage est actif.
   * Utilisé après chaque validation/action pour ne jamais voler le focus d'un champ
   * en cours d'édition volontaire.
   */
  const focusScanner = useCallback(() => {
    if (session.lockFocus) {
      forceFocusScanner();
    }
  }, [session.lockFocus, forceFocusScanner]);

  useEffect(() => {
    if (isEditingLocation || unknownScan || editingEntry) return;
    focusScanner();
  }, [isEditingLocation, unknownScan, editingEntry, focusScanner]);

  const countedByCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) {
      map.set(e.code_article, roundQty((map.get(e.code_article) ?? 0) + e.quantite));
    }
    return map;
  }, [entries]);

  /**
   * Vue agrégée dérivée du journal brut append-only.
   * Aucune fusion n'est persistée : le cumul et la comparaison au `stock_th`
   * sont recalculés de façon synchrone dès que `entries` ou `references` changent.
   */
  const entryGroups = useMemo(
    () => buildEntryGroups(entries, references),
    [entries, references]
  );

  /** Référence article indexée par code article et code-barres (affichage live à côté du champ de scan). */
  const articleByCode = useMemo(() => {
    const refById = new Map<string, StockReference>();
    for (const r of references) refById.set(r.id, r);
    const map = new Map<string, StockReference>();
    for (const r of references) map.set(r.code_article, r);
    for (const b of barcodes) {
      const reference = refById.get(b.ref_id) ?? map.get(b.code_article);
      if (reference) map.set(b.barcode, reference);
    }
    return map;
  }, [references, barcodes]);

  /**
   * Article résolu en direct pour la valeur saisie/scannée.
   * La trame `CODE@QTE` est décodée afin d'afficher la désignation même avant validation.
   */
  const liveArticle = useMemo(() => {
    const { code } = parseScanTrame(scanValue);
    if (!code) return null;
    return articleByCode.get(code) ?? null;
  }, [scanValue, articleByCode]);

  /**
   * Analyse la trame scannée, applique la priorité des quantités (`CODE@QTE` > champ forcé > conditionnement colis)
   * puis enregistre la saisie ou bascule vers le panneau de résolution de code inconnu.
   */
  const processScanCode = async (rawInput: string, presetQty?: number | null) => {
    const { code, explicitQty, invalidQtyError } = parseScanTrame(rawInput);
    if (invalidQtyError) {
      playErrorBuzz(session.soundEnabled);
      setScanError(invalidQtyError);
      setScanWarning(null);
      setStorageError(null);
      setLastFeedback(null);
      setUnknownScan(null);
      setScanValue('');
      focusScanner();
      return;
    }

    if (!code) {
      focusScanner();
      return;
    }

    let manualQty: number | null = null;
    if (explicitQty === null && presetQty !== undefined) {
      manualQty = presetQty;
    } else if (explicitQty === null && overrideQty.trim() !== '') {
      const parsedOverride = parseStrictDecimal(overrideQty);
      if (parsedOverride === null || parsedOverride <= 0) {
        playErrorBuzz(session.soundEnabled);
        setScanError(
          parsedOverride !== null && parsedOverride <= 0
            ? 'La quantité forcée doit être strictement supérieure à 0.'
            : `Quantité forcée invalide (« ${overrideQty.trim()} »).`
        );
        setStorageError(null);
        setLastFeedback(null);
        setUnknownScan(null);
        setScanWarning(null);
        focusScanner();
        return;
      }
      manualQty = parsedOverride;
    }

    const resolved = inventoryRepo.resolveCode(code);

    if (resolved) {
      // Priorité inchangée : CODE@QTE > quantité forcée > (mode stock ou défaut colis/article).
      let qtyToRecord: number;
      let stockFallbackWarning: string | null = null;
      if (explicitQty !== null) {
        qtyToRecord = explicitQty;
      } else if (manualQty !== null) {
        qtyToRecord = manualQty;
      } else if (scanMode === 'stock') {
        const stockQty = resolveStockModeQuantity(resolved.reference);
        qtyToRecord = stockQty.qty;
        stockFallbackWarning = stockQty.warning;
      } else {
        qtyToRecord = resolved.defaultQty;
      }

      const recordRes = onRecordScanEntry
        ? await onRecordScanEntry({
            reference: resolved.reference,
            barcodeScanned: code,
            quantite: qtyToRecord,
          })
        : inventoryRepo.recordEntry({
            reference: resolved.reference,
            barcodeScanned: code,
            quantite: qtyToRecord,
          });

      if (!recordRes.ok) {
        playErrorBuzz(session.soundEnabled);
        setStorageError(recordRes.error);
        setScanError(null);
        setScanWarning(null);
        setLastFeedback(null);
        setUnknownScan(null);
        onNotifyToast?.({
          kind: 'warn',
          title: 'Échec de sauvegarde du scan',
          detail: recordRes.error,
        });
        focusScanner();
        return;
      }

      const entry = recordRes.entry;
      const syncedToApi = Boolean('syncedToApi' in recordRes && recordRes.syncedToApi);
      setStorageError(null);
      setScanError(null);
      setScanWarning(stockFallbackWarning);
      playSuccessBeep(session.soundEnabled);
      const prevTotal = countedByCode.get(resolved.reference.code_article) ?? 0;

      setLastFeedback({
        type: 'success',
        entry,
        stockTheorique: resolved.reference.stock_theorique,
        totalCompte: roundQty(prevTotal + entry.quantite),
        matchedViaBarcode: resolved.matchedBarcode !== null,
        quantiteColis: resolved.matchedBarcode ? resolved.matchedBarcode.quantite_colis : null,
        syncedToApi,
      });
      onNotifyToast?.(
        syncedToApi
          ? {
              kind: 'info',
              title: 'Scan sauvegardé dans SQLite',
              detail: `${entry.code_article} (+${entry.quantite}) — ${entry.emplacement}`,
            }
          : {
              kind: 'warn',
              title: 'Enregistré en mode local uniquement (hors SQLite)',
              detail: `${entry.code_article} (+${entry.quantite}) — API SQLite indisponible`,
            }
      );
      setUnknownScan(null);
      setScanValue('');
      setOverrideQty('');
      onDataChanged();
      focusScanner();
      return;
    }

    // Code inconnu : bascule sur le panneau de résolution immédiate
    playErrorBuzz(session.soundEnabled);
    const fallbackQty = explicitQty ?? manualQty ?? 1;

    setStorageError(null);
    setScanError(null);
    setScanWarning(null);
    setUnknownScan({ code, qty: fallbackQty });
    setScanValue('');
  };

  /**
   * Consomme une seule fois la cible de scan transmise depuis la vue Références articles :
   * pré-alimente le champ de scan et la quantité résolue (colisage ou 1 selon `resolveCode`)
   * sans enregistrer automatiquement la saisie ; la validation reste manuelle.
   */
  useEffect(() => {
    if (!pendingScanTarget) return;
    if (pendingScanHandledRef.current === pendingScanTarget.requestId) return;
    pendingScanHandledRef.current = pendingScanTarget.requestId;

    const codeArticle = pendingScanTarget.codeArticle.trim();
    onPendingScanConsumed?.();
    if (!codeArticle) {
      focusScanner();
      return;
    }

    const resolved = inventoryRepo.resolveCode(codeArticle);
    let autoQty = resolved ? resolved.defaultQty : null;
    let stockFallbackWarning: string | null = null;
    if (resolved && scanMode === 'stock') {
      const stockQty = resolveStockModeQuantity(resolved.reference);
      autoQty = stockQty.qty;
      stockFallbackWarning = stockQty.warning;
    }
    setEditingEntry(null);
    setUnknownScan(null);
    setScanError(null);
    setScanWarning(stockFallbackWarning);
    setStorageError(null);
    setScanValue(codeArticle);
    setOverrideQty(autoQty !== null ? String(autoQty) : '');
    if (session.lockFocus) {
      forceFocusScanner();
    }
  }, [
    pendingScanTarget,
    onPendingScanConsumed,
    session.lockFocus,
    scanMode,
    focusScanner,
    forceFocusScanner,
  ]);

  const handleSelectEntryForEdit = (entry: InventoryEntry) => {
    setEditingEntry(entry);
    setScanValue(entry.code_article);
    setOverrideQty(String(entry.quantite));
    setEditLocation(entry.emplacement);
    setScanError(null);
    setStorageError(null);
    setUnknownScan(null);
    window.requestAnimationFrame(() => {
      overrideQtyInputRef.current?.focus({ preventScroll: true });
      overrideQtyInputRef.current?.select();
    });
  };

  const handleCancelEditEntry = () => {
    setEditingEntry(null);
    setScanValue('');
    setOverrideQty('');
    setEditLocation('');
    setScanError(null);
    focusScanner();
  };

  const processEditEntrySubmit = async () => {
    if (!editingEntry || isUpdatingEntry) return;
    const parsedQty = parseStrictDecimal(overrideQty);
    if (parsedQty === null || parsedQty <= 0) {
      playErrorBuzz(session.soundEnabled);
      setScanError(
        parsedQty !== null && parsedQty <= 0
          ? 'La quantité doit être strictement supérieure à 0.'
          : `Quantité invalide (« ${overrideQty.trim()} »).`
      );
      setStorageError(null);
      return;
    }

    const nextQty = roundQty(parsedQty);
    const nextLocation = normalizeCode(editLocation);
    const qtyChanged = nextQty !== editingEntry.quantite;
    const locChanged = nextLocation !== editingEntry.emplacement;
    if (!qtyChanged && !locChanged) {
      setEditingEntry(null);
      setScanValue('');
      setOverrideQty('');
      setEditLocation('');
      setScanError(null);
      setStorageError(null);
      focusScanner();
      return;
    }

    setIsUpdatingEntry(true);
    try {
      if (qtyChanged) {
        const res = onUpdateScanQuantity
          ? await onUpdateScanQuantity(editingEntry.id, nextQty)
          : inventoryRepo.updateEntryQuantity(editingEntry.id, nextQty);
        if (!res.ok) {
          playErrorBuzz(session.soundEnabled);
          setStorageError(res.error);
          setScanError(null);
          onNotifyToast?.({
            kind: 'warn',
            title: 'Échec de mise à jour de la quantité',
            detail: res.error,
          });
          return;
        }
      }

      let syncedToApi = false;
      if (locChanged) {
        const res = onUpdateScanLocation
          ? await onUpdateScanLocation(editingEntry.id, nextLocation)
          : inventoryRepo.updateEntryLocation(editingEntry.id, nextLocation);
        if (!res.ok) {
          playErrorBuzz(session.soundEnabled);
          setStorageError(res.error);
          setScanError(null);
          onNotifyToast?.({
            kind: 'warn',
            title: 'Échec de mise à jour de l’emplacement',
            detail: res.error,
          });
          return;
        }
        syncedToApi = Boolean('syncedToApi' in res && res.syncedToApi);
      }

      playSuccessBeep(session.soundEnabled);
      const apiLabel = syncedToApi ? 'API SQLite' : 'API SQLite indisponible';
      const modeLabel = syncedToApi ? 'dans SQLite' : 'en local uniquement';
      const detailParts = [`${editingEntry.code_article}`];
      if (locChanged) {
        detailParts.push(`emplacement ${editingEntry.emplacement} → ${nextLocation}`);
      }
      if (qtyChanged) {
        detailParts.push(`quantité → ${nextQty}`);
      }
      detailParts.push(`— ${apiLabel}`);
      onNotifyToast?.({
        kind: syncedToApi ? 'info' : 'warn',
        title: `${locChanged ? 'Emplacement' : 'Quantité'} mis à jour ${modeLabel}`,
        detail: detailParts.join(' | '),
      });

      setEditingEntry(null);
      setScanValue('');
      setOverrideQty('');
      setEditLocation('');
      setScanError(null);
      setStorageError(null);
      onDataChanged();
      focusScanner();
    } finally {
      setIsUpdatingEntry(false);
    }
  };

  const handleScanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (editingEntry) {
      void processEditEntrySubmit();
      return;
    }
    void processScanCode(scanValue);
  };

  const handleUnknownResolved = (res: UnknownResolutionFeedback) => {
    const prevTotal = countedByCode.get(res.codeArticle) ?? 0;
    const syncedToApi = Boolean(res.syncedToApi);
    setStorageError(null);
    setScanError(null);
    setScanWarning(null);
    setLastFeedback({
      type: 'success',
      entry: res.entry,
      stockTheorique: res.stockTheorique,
      totalCompte: roundQty(prevTotal + res.addedQty),
      matchedViaBarcode: res.matchedViaBarcode,
      quantiteColis: res.quantiteColis,
      syncedToApi,
    });
    onNotifyToast?.(
      syncedToApi
        ? {
            kind: 'info',
            title: 'Scan sauvegardé dans SQLite',
            detail: `${res.entry.code_article} (+${res.entry.quantite}) — ${res.entry.emplacement}`,
          }
        : {
            kind: 'warn',
            title: 'Enregistré en mode local uniquement (hors SQLite)',
            detail: `${res.entry.code_article} (+${res.entry.quantite}) — API SQLite indisponible`,
          }
    );
    setUnknownScan(null);
    setOverrideQty('');
    onDataChanged();
    focusScanner();
  };

  /**
   * Ajustement rapide d'un groupe agrégé depuis le journal :
   * - `delta > 0` : ajoute un nouveau scan positif (journal append-only) sur l'emplacement du groupe ;
   * - `delta < 0` : consomme la réduction sur les scans bruts du groupe, du plus récent au plus
   *   ancien, en supprimant une ligne si elle tombe à zéro ou en réduisant sa quantité sinon.
   *
   * La réduction est plafonnée au cumul réel du groupe afin de ne jamais produire de quantité
   * négative. Plusieurs appels API peuvent être nécessaires si le delta dépasse la quantité du
   * scan le plus récent : le résultat reste déterministe et vérifiable ligne par ligne.
   *
   * Le cumul, le stock théorique et le manque sont recalculés par `buildEntryGroups`
   * dès que le journal est rafraîchi (`onDataChanged`).
   */
  const handleGroupAdjust = useCallback(
    async (group: GroupedEntryRow, delta: number): Promise<StorageWriteResult> => {
      if (!Number.isFinite(delta) || delta === 0) {
        return { ok: true };
      }

      if (delta > 0) {
        const addQty = roundQty(delta);
        if (addQty <= 0) {
          return { ok: false, error: 'La quantité à ajouter est trop faible.' };
        }

        const reference = references.find(
          (r) => r.code_article === group.code_article
        );
        if (!reference) {
          return {
            ok: false,
            error: `Référence article ${group.code_article} introuvable pour l’ajout.`,
          };
        }

        const input = {
          reference,
          barcodeScanned: group.code_article,
          quantite: addQty,
          emplacementOverride: group.primaryLocation,
        };

        if (onRecordScanEntry) {
          const res = await onRecordScanEntry(input);
          return res.ok ? { ok: true } : res;
        }

        const localRes = inventoryRepo.recordEntry(input);
        return localRes.ok ? { ok: true } : localRes;
      }

      if (group.entries.length === 0) {
        return { ok: false, error: 'Aucun scan brut à ajuster pour ce groupe.' };
      }

      // Plafonne la réduction au cumul réel : jamais de quantité négative, jamais de dépassement.
      let remaining = roundQty(
        Math.min(Math.abs(delta), Math.max(0, group.total_entree))
      );
      if (remaining <= 0) {
        return { ok: true };
      }

      for (const entry of group.entries) {
        if (remaining <= 0) break;
        if (!Number.isFinite(entry.quantite) || entry.quantite <= 0) continue;

        const take = roundQty(Math.min(entry.quantite, remaining));
        if (take <= 0) continue;

        if (take >= entry.quantite) {
          // La ligne est entièrement consommée : suppression du scan brut.
          const res = onDeleteScanEntry
            ? await onDeleteScanEntry(entry.id)
            : inventoryRepo.deleteEntry(entry.id);
          if (!res.ok) return res;
        } else {
          // Réduction partielle : la quantité restante reste strictement positive.
          const nextQty = roundQty(entry.quantite - take);
          if (nextQty <= 0) {
            const res = onDeleteScanEntry
              ? await onDeleteScanEntry(entry.id)
              : inventoryRepo.deleteEntry(entry.id);
            if (!res.ok) return res;
          } else {
            const res = onUpdateScanQuantity
              ? await onUpdateScanQuantity(entry.id, nextQty)
              : inventoryRepo.updateEntryQuantity(entry.id, nextQty);
            if (!res.ok) return res;
          }
        }

        remaining = roundQty(remaining - take);
      }

      return { ok: true };
    },
    [
      references,
      onRecordScanEntry,
      onUpdateScanQuantity,
      onDeleteScanEntry,
    ]
  );

  /**
   * Synchronise l'édition en cours lorsqu'un mouvement est supprimé depuis le journal :
   * si la saisie éditée dans la zone de scan a été supprimée, on quitte proprement le mode
   * édition pour éviter de tenter une mise à jour sur une ligne inexistante.
   */
  const handleEntryDeleted = useCallback(
    (deletedEntry: InventoryEntry) => {
      if (editingEntry?.id !== deletedEntry.id) return;
      setEditingEntry(null);
      setScanValue('');
      setOverrideQty('');
      setEditLocation('');
      setScanError(null);
      focusScanner();
    },
    [editingEntry, focusScanner]
  );

  const notifySessionChanged = onSessionChanged ?? onDataChanged;

  const handleScanModeChange = (nextValue: string) => {
    const nextMode = parseScanMode(nextValue);
    setScanMode(nextMode);
    setScanWarning(null);
    try {
      window.localStorage.setItem(SCAN_MODE_STORAGE_KEY, nextMode);
    } catch {
      onNotifyToast?.({
        kind: 'warn',
        title: 'Mode de scan non mémorisé',
        detail: 'Le stockage local est indisponible : le mode reste actif pour cette session.',
      });
    }
    focusScanner();
  };

  const handleToggleSound = () => {
    const nextSoundEnabled = !session.soundEnabled;
    const res = inventoryRepo.updateSessionConfig({ soundEnabled: nextSoundEnabled });
    if (!res.ok) {
      setStorageError(res.error);
      focusScanner();
      return;
    }
    setStorageError(null);
    if (nextSoundEnabled) {
      // Confirme immédiatement que le retour sonore est opérationnel.
      playLocationTone(true);
    }
    notifySessionChanged();
    focusScanner();
  };

  const handleToggleLockFocus = () => {
    const nextLockFocus = !session.lockFocus;
    const res = inventoryRepo.updateSessionConfig({ lockFocus: nextLockFocus });
    if (!res.ok) {
      setStorageError(res.error);
      focusScanner();
      return;
    }
    setStorageError(null);
    notifySessionChanged();
    // Ne force le focus qu'à l'activation du verrouillage.
    if (nextLockFocus) {
      forceFocusScanner();
    }
  };

  /** Restaure le focus sur le champ douchette après un court délai si le verrouillage est actif hors édition. */
  const handleScannerBlur = () => {
    if (!session.lockFocus || isEditingLocation || unknownScan || editingEntry) return;
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
    }
    blurTimerRef.current = window.setTimeout(() => {
      blurTimerRef.current = null;
      const latest = scannerStateRef.current;
      const activeTag = document.activeElement?.tagName;
      if (
        latest.lockFocus &&
        !latest.isEditingLocation &&
        !latest.unknownScan &&
        !latest.isEditingEntry &&
        activeTag !== 'INPUT' &&
        activeTag !== 'SELECT' &&
        activeTag !== 'TEXTAREA'
      ) {
        scanInputRef.current?.focus({ preventScroll: true });
      }
    }, 120);
  };

  return (
    <div className="space-y-6">
      <SessionLocationBar
        activeEmplacement={session.activeEmplacement}
        soundEnabled={session.soundEnabled}
        distinctLocations={distinctLocations}
        onEditingChange={setIsEditingLocation}
        onDataChanged={notifySessionChanged}
        onStorageError={setStorageError}
        onRequestFocusScanner={focusScanner}
      />

      {/* Zone Principale de Scan Douchette */}
      <section className="bg-surface border border-border-hairline rounded-lg p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
          <div>
            <h1 className="text-lg font-semibold text-ink">
              Saisie rapide par douchette
            </h1>
            <p className="text-sm text-ink-muted">
              Scannez un code-barre ou un code article (format{' '}
              <span className="font-mono text-ink">CODE@QTE</span> accepté).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted shrink-0">
            <label className="flex items-center gap-1.5">
              <span className="font-medium whitespace-nowrap">Mode de scan</span>
              <select
                value={scanMode}
                onChange={(e) => handleScanModeChange(e.target.value)}
                aria-label="Mode de scan"
                className="px-2.5 py-1.5 rounded-md border border-border-hairline bg-surface text-xs font-medium text-ink focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 cursor-pointer"
              >
                <option value="normal">Normal</option>
                <option value="stock">Quantité stock (fichier)</option>
              </select>
            </label>

            <button
              type="button"
              onClick={handleToggleLockFocus}
              className={`px-3 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                session.lockFocus
                  ? 'border-secondary bg-secondary/10 text-secondary'
                  : 'border-border-hairline bg-surface text-ink-muted hover:text-ink'
              }`}
            >
              {session.lockFocus ? 'Focus douchette verrouillé' : 'Focus libre'}
            </button>

            <button
              type="button"
              onClick={handleToggleSound}
              aria-label={session.soundEnabled ? 'Désactiver le bip sonore' : 'Activer le bip sonore'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border-hairline bg-surface hover:bg-surface-subtle text-ink font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {session.soundEnabled ? (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-secondary" />
                  <span>Son actif</span>
                </>
              ) : (
                <>
                  <VolumeX className="w-3.5 h-3.5 text-ink-muted" />
                  <span>Muet</span>
                </>
              )}
            </button>
          </div>
        </div>

        {editingEntry && (
          <div className="mb-4 px-3.5 py-2.5 rounded-md border border-primary/40 bg-primary/10 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-ink">
              <span className="font-semibold text-primary">Modification en cours :</span>
              <span className="font-mono font-semibold">{editingEntry.code_article}</span>
              <span className="text-ink-muted">— {editingEntry.designation}</span>
              <span className="text-ink-muted font-mono">({editingEntry.emplacement})</span>
            </div>
            <button
              type="button"
              onClick={handleCancelEditEntry}
              className="px-2.5 py-1 rounded border border-border-hairline bg-surface text-ink hover:bg-surface-subtle font-medium cursor-pointer"
            >
              Annuler
            </button>
          </div>
        )}

        <form onSubmit={handleScanSubmit} className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Barcode className="w-5 h-5 text-primary absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={scanInputRef}
              type="text"
              value={scanValue}
              onChange={(e) => setScanValue(e.target.value)}
              onBlur={handleScannerBlur}
              readOnly={Boolean(editingEntry)}
              placeholder="Scanner un code-barre ou saisir Code Article..."
              autoComplete="off"
              spellCheck={false}
              className={`w-full pl-11 pr-4 py-3 text-base font-mono border border-border-hairline rounded-md text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 ${
                editingEntry ? 'bg-surface-subtle/70 opacity-80 cursor-not-allowed' : 'bg-surface-subtle focus:bg-surface'
              }`}
            />
            {liveArticle && (
              <div
                className="mt-1.5 pl-11 flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
                aria-live="polite"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                  Désignation
                </span>
                <span className="text-xs font-medium text-ink">{liveArticle.designation}</span>
                <span className="font-mono text-[10px] text-ink-muted">
                  {liveArticle.code_article}
                </span>
              </div>
            )}
          </div>

          <div className="w-full md:w-40 lg:w-48 shrink-0">
            <input
              ref={overrideQtyInputRef}
              type="number"
              min="0.0001"
              step="any"
              value={overrideQty}
              onChange={(e) => setOverrideQty(e.target.value)}
              placeholder="Qté (auto)"
              aria-label={editingEntry ? 'Nouvelle quantité' : 'Quantité forcée optionnelle'}
              className="w-full px-3.5 py-3 text-base font-mono tabular-nums bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:font-sans placeholder:text-sm placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
          </div>
          {editingEntry && (
            <div className="w-full md:w-56 shrink-0">
              <input
                type="text"
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                placeholder="Emplacement"
                aria-label="Nouvel emplacement de la saisie"
                className="w-full px-3.5 py-3 text-base font-mono uppercase bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:font-sans placeholder:text-sm placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={isUpdatingEntry}
            className="px-6 py-3 text-sm font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {editingEntry ? 'Mettre à jour' : 'Valider Scan'}
          </button>
        </form>

        {/* Aide rapide si base vide ou pour test immédiat */}
        {references.length === 0 ? (
          <div className="mt-4 pt-4 border-t border-border-hairline flex flex-wrap items-center justify-between gap-3 text-sm text-ink-muted">
            <span>Aucune référence en base. Ouvrez « Base de données » pour importer votre stock et démarrer le scan.</span>
            <button
              type="button"
              onClick={onNavigateToDatabase}
              className="px-3.5 py-1.5 text-xs font-semibold text-secondary-fg bg-secondary hover:bg-secondary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Ouvrir Base de données
            </button>
          </div>
        ) : (
          <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-muted">
            <span>Test rapide sans douchette :</span>
            {references.slice(0, 3).map((ref) => (
              <button
                key={ref.id}
                type="button"
                onClick={() => processScanCode(ref.code_article)}
                className="font-mono text-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                {ref.code_article}
              </button>
            ))}
            <button
              type="button"
              onClick={() => processScanCode('BOX-6204-10')}
              className="font-mono text-secondary hover:underline cursor-pointer whitespace-nowrap"
            >
              BOX-6204-10 (colis x10)
            </button>
          </div>
        )}

        {/* Alerte visible en cas d'erreur de trame ou de quantité */}
        {scanError && (
          <div
            role="alert"
            className="mt-5 p-4 bg-danger-bg border border-danger/40 rounded-md flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-semibold text-danger-ink">
                  Trame ou quantité invalide
                </div>
                <p className="text-xs text-danger-sub mt-0.5">{scanError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setScanError(null);
                focusScanner();
              }}
              aria-label="Fermer le message d'erreur"
              className="p-1 text-danger-sub hover:text-ink cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Avertissement non bloquant : repli de quantité en mode stock */}
        {scanWarning && (
          <div
            role="status"
            className="mt-5 p-4 bg-warning-bg border border-warning/40 rounded-md flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-warning-ink shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-semibold text-warning-ink">
                  Quantité théorique indisponible
                </div>
                <p className="text-xs text-warning-ink/80 mt-0.5">{scanWarning}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setScanWarning(null);
                focusScanner();
              }}
              aria-label="Fermer l'avertissement"
              className="p-1 text-warning-ink hover:text-ink cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Alerte visible en cas d'erreur d'écriture / quota localStorage */}
        {storageError && (
          <div
            role="alert"
            className="mt-5 p-4 bg-danger-bg border border-danger/40 rounded-md flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-semibold text-danger-ink">
                  Échec de l’enregistrement local
                </div>
                <p className="text-xs text-danger-sub mt-0.5">{storageError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setStorageError(null);
                focusScanner();
              }}
              aria-label="Fermer le message d'erreur"
              className="p-1 text-danger-sub hover:text-ink cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Retour instantané de scan valide */}
        {lastFeedback && !unknownScan && !storageError && !scanError && (
          <div className="mt-5 pt-4 border-t border-border-hairline flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" />
              <div>
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <span className="font-mono text-sm font-bold text-ink">
                    {lastFeedback.entry.code_article}
                  </span>
                  <span className="text-sm font-medium text-ink">
                    {lastFeedback.entry.designation}
                  </span>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
                      lastFeedback.syncedToApi
                        ? 'bg-success-bg text-success-ink border-success/30'
                        : 'bg-warning-bg text-warning-ink border-warning/30'
                    }`}
                  >
                    {lastFeedback.syncedToApi ? 'Sauvegardé SQLite' : 'Mode local hors SQLite'}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
                  <span>
                    Emplacement :{' '}
                    <strong className="font-mono text-ink">
                      {lastFeedback.entry.emplacement}
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Scanné :{' '}
                    <strong className="font-mono text-ink">
                      {lastFeedback.entry.barcode_scanned}
                    </strong>
                  </span>
                  {lastFeedback.matchedViaBarcode &&
                    lastFeedback.quantiteColis &&
                    lastFeedback.quantiteColis > 1 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-secondary font-medium tabular-nums">
                          Conditionnement x{lastFeedback.quantiteColis}
                        </span>
                      </>
                    )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-5 shrink-0 font-mono tabular-nums text-sm">
              <div className="text-right">
                <div className="text-[11px] font-sans text-ink-muted">Ajouté</div>
                <div className="font-bold text-success">+{lastFeedback.entry.quantite}</div>
              </div>
              <div className="text-right">
                <div className="text-[11px] font-sans text-ink-muted">Compté / Théo.</div>
                <div className="font-semibold text-ink">
                  {countedByCode.get(lastFeedback.entry.code_article) ?? 0} /{' '}
                  {lastFeedback.stockTheorique}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Résolution immédiate d'un code inconnu */}
        {unknownScan && (
          <UnknownCodePanel
            key={unknownScan.code}
            unknownScan={unknownScan}
            references={references}
            activeEmplacement={session.activeEmplacement}
            soundEnabled={session.soundEnabled}
            onRecordScanEntry={onRecordScanEntry}
            onResolved={handleUnknownResolved}
            onDismiss={() => {
              setUnknownScan(null);
              setOverrideQty('');
              setScanError(null);
              setScanWarning(null);
              focusScanner();
            }}
          />
        )}
      </section>

      <RecentEntriesTable
        entries={entries}
        entryGroups={entryGroups}
        isSidebarOpen={isSidebarOpen}
        onDataChanged={onDataChanged}
        onCleared={() => setLastFeedback(null)}
        onStorageError={setStorageError}
        activeEmplacement={session.activeEmplacement}
        onRequestFocusScanner={focusScanner}
        onUpdateScanQuantity={onUpdateScanQuantity}
        onUpdateScanLocation={onUpdateScanLocation}
        distinctLocations={distinctLocations}
        onNotifyToast={onNotifyToast}
        onDeleteScanEntry={onDeleteScanEntry}
        onClearAllScans={onClearAllScans}
        selectedEntryId={editingEntry?.id ?? null}
        onSelectEntry={handleSelectEntryForEdit}
        onEntryDeleted={handleEntryDeleted}
        onAdjustGroup={handleGroupAdjust}
      />
    </div>
  );
};
