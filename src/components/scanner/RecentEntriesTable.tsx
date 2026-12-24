/**
 * @fileoverview Journal des saisies scannées à la douchette, affiché en lignes
 * regroupées (article + emplacement ou article consolidé) dérivées du journal brut
 * append-only `inventory_entries`, avec comparaison directe au stock théorique.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Minus,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  createViewFieldSetter,
  useSessionViewState,
} from '../../hooks/useSessionViewState';
import {
  AppColumnLabelKey,
  resolveColumnLabel,
  useAppCustomization,
} from '../../services/appCustomizationService';
import { inventoryRepo, StorageWriteResult } from '../../services/inventoryRepository';
import { InventoryEntry } from '../../types/inventory';
import { normalizeCode, parseStrictDecimal, roundQty } from '../../utils/codeUtils';
import {
  EntryGroupFilter,
  EntryGroupMode,
  EntryGroupStatus,
  EntryGroups,
  filterEntryGroups,
  getEntryGroupStatusLabel,
  GroupedEntryRow,
} from '../../utils/entryGrouping';
import { InlineLocationEditor } from '../common/InlineLocationEditor';
import { PaginationBar } from '../common/PaginationBar';

/**
 * Propriétés du composant {@link RecentEntriesTable}.
 */
export interface RecentEntriesTableProps {
  /** Liste complète des saisies brutes (triées de la plus récente à la plus ancienne). */
  entries: InventoryEntry[];
  /** Vues agrégées dérivées du journal brut (par emplacement et par article). */
  entryGroups: EntryGroups;
  /** Indique si la barre latérale est ouverte afin d'adapter la densité de l'entête. */
  isSidebarOpen: boolean;
  /** Callback notifiant une modification des saisies. */
  onDataChanged: () => void;
  /** Callback appelé après vidage complet du journal pour réinitialiser la bannière de retour. */
  onCleared: () => void;
  /** Callback remontant une erreur de sauvegarde locale. */
  onStorageError?: (error: string | null) => void;
  /** Emplacement actif de la session utilisé pour réinitialiser la pagination lors d'un changement de session. */
  activeEmplacement?: string;
  /** Callback restaurant le focus sur le champ de scan principal. */
  onRequestFocusScanner: () => void;
  /** Met à jour la quantité d'une saisie via l'API FastAPI (avec repli local). */
  onUpdateScanQuantity?: (entryId: string, quantite: number) => Promise<StorageWriteResult>;
  /** Met à jour l'emplacement d'une saisie via l'API FastAPI (avec repli local). */
  onUpdateScanLocation?: (
    entryId: string,
    emplacement: string
  ) => Promise<{ ok: true; syncedToApi: boolean } | { ok: false; error: string }>;
  /** Emplacements connus proposés en autocomplétion lors de l'édition sur ligne. */
  distinctLocations?: string[];
  /** Affiche une notification globale (succès SQLite ou repli local). */
  onNotifyToast?: (notice: {
    kind: 'copy' | 'info' | 'warn';
    title: string;
    detail?: string;
  }) => void;
  /** Supprime une saisie via l'API FastAPI (avec repli local). */
  onDeleteScanEntry?: (entryId: string) => Promise<StorageWriteResult>;
  /** Vide le journal des saisies via l'API FastAPI (avec repli local). */
  onClearAllScans?: () => Promise<StorageWriteResult>;
  /** Identifiant de la saisie actuellement sélectionnée pour modification dans la zone de saisie. */
  selectedEntryId?: string | null;
  /** Callback appelé lorsqu'une ligne est sélectionnée pour être modifiée dans la zone de saisie. */
  onSelectEntry?: (entry: InventoryEntry) => void;
  /** Callback appelé après la suppression effective d'une saisie brute. */
  onEntryDeleted?: (entry: InventoryEntry) => void;
  /**
   * Ajuste un groupe agrégé de `delta` unités.
   * `delta > 0` ajoute un scan brut ; `delta < 0` ajuste ou supprime le scan le plus récent.
   */
  onAdjustGroup?: (group: GroupedEntryRow, delta: number) => Promise<StorageWriteResult>;
}

/** État persistant des filtres de regroupement et de la pagination du journal. */
interface RecentEntriesViewState {
  currentPage: number;
  pageSize: number;
  groupMode: EntryGroupMode;
  groupFilter: EntryGroupFilter;
}

const DEFAULT_RECENT_ENTRIES_VIEW_STATE: RecentEntriesViewState = {
  currentPage: 1,
  pageSize: 25,
  groupMode: 'location',
  groupFilter: 'all',
};

function sanitizeRecentEntriesViewState(
  state: RecentEntriesViewState
): RecentEntriesViewState {
  return {
    ...state,
    currentPage:
      Number.isFinite(state.currentPage) && state.currentPage >= 1
        ? Math.floor(state.currentPage)
        : 1,
    pageSize:
      Number.isFinite(state.pageSize) && state.pageSize > 0
        ? Math.floor(state.pageSize)
        : 25,
    groupMode: state.groupMode === 'article' ? 'article' : 'location',
    groupFilter:
      state.groupFilter === 'shortage' || state.groupFilter === 'variance'
        ? state.groupFilter
        : 'all',
  };
}

/** Classes de badge associées au statut d'un groupe. */
const GROUP_STATUS_BADGE_CLASS: Record<EntryGroupStatus, string> = {
  shortage: 'bg-danger-bg text-danger-ink border-danger/30',
  surplus: 'bg-secondary/10 text-secondary border-secondary/30',
  match: 'bg-success-bg text-success-ink border-success/30',
  zero: 'bg-surface-subtle text-ink-muted border-border-hairline',
  uncounted: 'bg-warning-bg text-warning-ink border-warning/30',
  unknown: 'bg-surface-subtle text-ink-muted border-border-hairline',
};

/** Formate une quantité avec au maximum 4 décimales, au format français. */
function formatQty(value: number): string {
  return value.toLocaleString('fr-FR', { maximumFractionDigits: 4 });
}

/** Affiche le badge d'écart / manque d'un groupe. */
const GroupVarianceBadge: React.FC<{ group: GroupedEntryRow }> = ({ group }) => {
  const baseClass =
    'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border whitespace-nowrap';
  const statusLabel = getEntryGroupStatusLabel(group.status);

  if (group.stock_theorique === null || group.status === 'unknown') {
    return (
      <span
        title={`${statusLabel} : stock théorique indisponible, aucun manque calculé.`}
        className={`${baseClass} ${GROUP_STATUS_BADGE_CLASS.unknown}`}
      >
        <AlertCircle className="w-3 h-3" />
        Réf. absente
      </span>
    );
  }

  if (group.status === 'shortage') {
    return (
      <span
        title={`Manque = stock théorique − cumul article = ${formatQty(
          group.stock_theorique
        )} − ${formatQty(group.total_article)} = ${formatQty(group.manque)}`}
        className={`${baseClass} ${GROUP_STATUS_BADGE_CLASS.shortage}`}
      >
        <AlertCircle className="w-3 h-3" />
        Manque −{formatQty(group.manque)}
      </span>
    );
  }

  if (group.status === 'surplus') {
    const label = group.isUnplanned ? 'Hors stock' : 'Surplus';
    return (
      <span
        title={
          group.isUnplanned
            ? `Stock théorique nul mais article compté : ${formatQty(
                group.total_article
              )} unité(s) hors stock prévu. Aucun manque n’est calculé.`
            : `Surplus = cumul article − stock théorique = ${formatQty(
                group.total_article
              )} − ${formatQty(group.stock_theorique)} = +${formatQty(group.surplus)}`
        }
        className={`${baseClass} ${GROUP_STATUS_BADGE_CLASS.surplus}`}
      >
        <AlertCircle className="w-3 h-3" />
        {label} +{formatQty(group.surplus)}
      </span>
    );
  }

  if (group.status === 'uncounted' || group.status === 'zero') {
    return (
      <span
        title={`${statusLabel} : aucun manque affiché tant que l’article n’est pas compté.`}
        className={`${baseClass} ${GROUP_STATUS_BADGE_CLASS[group.status]}`}
      >
        <AlertCircle className="w-3 h-3" />
        {statusLabel}
      </span>
    );
  }

  return (
    <span
      title={`${statusLabel} : cumul article = stock théorique = ${formatQty(
        group.total_article
      )}.`}
      className={`${baseClass} ${GROUP_STATUS_BADGE_CLASS.match}`}
    >
      <CheckCircle2 className="w-3 h-3" />
      Conforme
    </span>
  );
};

/**
 * Affiche le journal regroupé des saisies récentes avec :
 * - cumul par article + emplacement ou par article consolidé ;
 * - comparaison directe au `stock_th` et badge manque / surplus / conforme ;
 * - dépliage `×N` vers l'historique brut append-only ;
 * - ajustements `+` / `-` et édition / suppression des scans unitaires.
 */
export const RecentEntriesTable: React.FC<RecentEntriesTableProps> = ({
  entries,
  entryGroups,
  isSidebarOpen,
  onDataChanged,
  onCleared,
  onStorageError,
  activeEmplacement = '',
  onRequestFocusScanner,
  onUpdateScanQuantity,
  onUpdateScanLocation,
  distinctLocations = [],
  onNotifyToast,
  onDeleteScanEntry,
  onClearAllScans,
  selectedEntryId = null,
  onSelectEntry,
  onEntryDeleted,
  onAdjustGroup,
}) => {
  const customization = useAppCustomization();
  const getColumnLabel = (key: AppColumnLabelKey) =>
    resolveColumnLabel(customization, key);
  const [confirmClearEntries, setConfirmClearEntries] = useState(false);
  const [viewState, setViewState] = useSessionViewState<RecentEntriesViewState>(
    'scanner_entries',
    DEFAULT_RECENT_ENTRIES_VIEW_STATE,
    sanitizeRecentEntriesViewState
  );
  const { currentPage, pageSize, groupMode, groupFilter } = viewState;
  const setCurrentPage = createViewFieldSetter(setViewState, 'currentPage');
  const setPageSize = createViewFieldSetter(setViewState, 'pageSize');
  const setGroupMode = createViewFieldSetter(setViewState, 'groupMode');
  const setGroupFilter = createViewFieldSetter(setViewState, 'groupFilter');
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [updatingGroupKeys, setUpdatingGroupKeys] = useState<Record<string, boolean>>({});
  const [updatingEntryIds, setUpdatingEntryIds] = useState<Record<string, boolean>>({});
  const [editingQtyId, setEditingQtyId] = useState<string | null>(null);
  const [editingQtyValue, setEditingQtyValue] = useState('');
  const [editingLocationEntryId, setEditingLocationEntryId] = useState<string | null>(null);
  const [editingLocationValue, setEditingLocationValue] = useState('');
  const [updatingLocationEntryId, setUpdatingLocationEntryId] = useState<string | null>(
    null
  );
  const [pendingDeleteEntryId, setPendingDeleteEntryId] = useState<string | null>(null);
  const inlineLocationInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  // Verrous synchrones : `setState` est asynchrone, un double-clic rapide pourrait
  // lancer deux écritures concurrentes sur la même ligne.
  const groupActionInFlightRef = useRef<Set<string>>(new Set());
  const entryActionInFlightRef = useRef<Set<string>>(new Set());

  const setEntryUpdating = (entryId: string, updating: boolean) => {
    setUpdatingEntryIds((prev) => {
      if (updating) {
        return { ...prev, [entryId]: true };
      }
      const next = { ...prev };
      delete next[entryId];
      return next;
    });
  };

  const setGroupUpdating = (groupKey: string, updating: boolean) => {
    setUpdatingGroupKeys((prev) => {
      if (updating) {
        return { ...prev, [groupKey]: true };
      }
      const next = { ...prev };
      delete next[groupKey];
      return next;
    });
  };

  const applyQuantityUpdate = async (entryId: string, nextQty: number): Promise<boolean> => {
    if (entryActionInFlightRef.current.has(entryId)) return false;
    if (!Number.isFinite(nextQty) || nextQty <= 0) {
      onStorageError?.('La quantité doit être strictement supérieure à 0.');
      onRequestFocusScanner();
      return false;
    }
    entryActionInFlightRef.current.add(entryId);
    setEntryUpdating(entryId, true);
    try {
      const res = onUpdateScanQuantity
        ? await onUpdateScanQuantity(entryId, nextQty)
        : inventoryRepo.updateEntryQuantity(entryId, nextQty);
      if (!res.ok) {
        onStorageError?.(res.error);
        onRequestFocusScanner();
        return false;
      }
      onStorageError?.(null);
      onDataChanged();
      onRequestFocusScanner();
      return true;
    } finally {
      entryActionInFlightRef.current.delete(entryId);
      setEntryUpdating(entryId, false);
    }
  };

  /**
   * Ajustement d'un groupe :
   * - `+` ajoute un nouveau scan de 1 unité (aucune fusion en base) ;
   * - `-` consomme la réduction sur les scans bruts du groupe, du plus récent au plus ancien,
   *   sans jamais descendre sous 0 ni fusionner les lignes du journal.
   */
  const applyGroupAdjust = async (group: GroupedEntryRow, delta: number) => {
    if (!onAdjustGroup) return;
    if (!Number.isFinite(delta) || delta === 0) return;
    if (delta < 0 && group.total_entree <= 0) return;
    if (groupActionInFlightRef.current.has(group.key)) return;

    groupActionInFlightRef.current.add(group.key);
    setGroupUpdating(group.key, true);
    try {
      const res = await onAdjustGroup(group, delta);
      if (!res.ok) {
        onStorageError?.(res.error);
        onNotifyToast?.({
          kind: 'warn',
          title: 'Ajustement du groupe impossible',
          detail: `${group.code_article} — ${res.error}`,
        });
        onRequestFocusScanner();
        return;
      }
      onStorageError?.(null);
      onDataChanged();
      onRequestFocusScanner();
    } finally {
      groupActionInFlightRef.current.delete(group.key);
      setGroupUpdating(group.key, false);
    }
  };

  const commitInlineQtyEdit = async (entry: InventoryEntry) => {
    if (editingQtyId !== entry.id) return;
    const parsed = parseStrictDecimal(editingQtyValue);
    if (parsed === null || parsed <= 0) {
      onStorageError?.(
        parsed !== null && parsed <= 0
          ? 'La quantité doit être strictement supérieure à 0.'
          : `Quantité invalide (« ${editingQtyValue.trim()} »).`
      );
      setEditingQtyId(null);
      setEditingQtyValue('');
      // Ne jamais laisser le focus perdu après une saisie refusée.
      onRequestFocusScanner();
      return;
    }
    const nextQty = roundQty(parsed);
    setEditingQtyId(null);
    if (nextQty <= 0) {
      onStorageError?.('La quantité est trop faible (arrondie à 0).');
      setEditingQtyValue('');
      onRequestFocusScanner();
      return;
    }
    if (nextQty === entry.quantite) {
      onStorageError?.(null);
      setEditingQtyValue('');
      onRequestFocusScanner();
      return;
    }
    setEditingQtyValue('');
    await applyQuantityUpdate(entry.id, nextQty);
  };

  const startInlineLocationEdit = (entry: InventoryEntry) => {
    if (updatingLocationEntryId === entry.id) return;
    setEditingQtyId(null);
    setEditingQtyValue('');
    setEditingLocationEntryId(entry.id);
    setEditingLocationValue(entry.emplacement);
    window.requestAnimationFrame(() => {
      inlineLocationInputRef.current?.focus({ preventScroll: true });
      inlineLocationInputRef.current?.select();
    });
  };

  const cancelInlineLocationEdit = () => {
    setEditingLocationEntryId(null);
    setEditingLocationValue('');
    onRequestFocusScanner();
  };

  /**
   * Persiste l'emplacement modifié directement sur le scan brut, avec repli local
   * et statut explicite (SQLite vs mode local). Le groupe source est recalculé
   * immédiatement : le scan peut changer de ligne d'emplacement ou de cumul.
   */
  const commitInlineLocationEdit = async (entry: InventoryEntry) => {
    if (editingLocationEntryId !== entry.id || updatingLocationEntryId === entry.id) return;
    if (entryActionInFlightRef.current.has(entry.id)) return;
    const nextLocation = normalizeCode(editingLocationValue) || 'NON DÉFINI';
    if (nextLocation === entry.emplacement) {
      setEditingLocationEntryId(null);
      setEditingLocationValue('');
      onStorageError?.(null);
      onRequestFocusScanner();
      return;
    }

    entryActionInFlightRef.current.add(entry.id);
    setUpdatingLocationEntryId(entry.id);
    try {
      const res = onUpdateScanLocation
        ? await onUpdateScanLocation(entry.id, nextLocation)
        : inventoryRepo.updateEntryLocation(entry.id, nextLocation);
      if (!res.ok) {
        onStorageError?.(res.error);
        onNotifyToast?.({
          kind: 'warn',
          title: 'Échec de mise à jour de l’emplacement',
          detail: `${entry.code_article} — ${res.error}`,
        });
        onRequestFocusScanner();
        return;
      }
      const syncedToApi = 'syncedToApi' in res && res.syncedToApi;
      onStorageError?.(null);
      setEditingLocationEntryId(null);
      setEditingLocationValue('');
      onDataChanged();
      onNotifyToast?.(
        syncedToApi
          ? {
              kind: 'info',
              title: 'Emplacement mis à jour dans SQLite',
              detail: `${entry.code_article} : ${entry.emplacement} → ${nextLocation}`,
            }
          : {
              kind: 'warn',
              title: 'Emplacement mis à jour en local uniquement (hors SQLite)',
              detail: `${entry.code_article} : ${entry.emplacement} → ${nextLocation} — API SQLite indisponible`,
            }
      );
      onRequestFocusScanner();
    } finally {
      entryActionInFlightRef.current.delete(entry.id);
      setUpdatingLocationEntryId(null);
    }
  };

  /** Supprime un scan brut ; le groupe se recalcule ou disparaît s'il devient vide. */
  const deleteEntry = async (entry: InventoryEntry): Promise<boolean> => {
    if (entryActionInFlightRef.current.has(entry.id)) return false;
    entryActionInFlightRef.current.add(entry.id);
    setEntryUpdating(entry.id, true);
    try {
      const res = onDeleteScanEntry
        ? await onDeleteScanEntry(entry.id)
        : inventoryRepo.deleteEntry(entry.id);
      if (!res.ok) {
        onStorageError?.(res.error);
        onNotifyToast?.({
          kind: 'warn',
          title: 'Suppression du scan impossible',
          detail: `${entry.code_article} — ${res.error}`,
        });
        onRequestFocusScanner();
        return false;
      }
      onStorageError?.(null);
      setPendingDeleteEntryId(null);
      if (editingQtyId === entry.id) {
        setEditingQtyId(null);
        setEditingQtyValue('');
      }
      if (editingLocationEntryId === entry.id) {
        setEditingLocationEntryId(null);
        setEditingLocationValue('');
      }
      onDataChanged();
      onEntryDeleted?.(entry);
      onNotifyToast?.({
        kind: 'info',
        title: 'Scan supprimé du journal',
        detail: `${entry.code_article} (−${entry.quantite}) — ${entry.emplacement}`,
      });
      onRequestFocusScanner();
      return true;
    } finally {
      entryActionInFlightRef.current.delete(entry.id);
      setEntryUpdating(entry.id, false);
    }
  };

  const cancelPendingDelete = () => {
    setPendingDeleteEntryId(null);
    onRequestFocusScanner();
  };

  const toggleGroup = (groupKey: string) => {
    setExpandedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  };

  const skipInitialPageResetRef = useRef(true);
  useEffect(() => {
    if (skipInitialPageResetRef.current) {
      skipInitialPageResetRef.current = false;
      return;
    }
    setCurrentPage(1);
  }, [pageSize, activeEmplacement, groupMode, groupFilter]);

  useEffect(() => {
    setExpandedGroupKeys(new Set());
    setEditingQtyId(null);
    setEditingQtyValue('');
    setEditingLocationEntryId(null);
    setEditingLocationValue('');
    setPendingDeleteEntryId(null);
  }, [groupMode]);

  useEffect(() => {
    if (
      pendingDeleteEntryId !== null &&
      !entries.some((entry) => entry.id === pendingDeleteEntryId)
    ) {
      setPendingDeleteEntryId(null);
    }
  }, [entries, pendingDeleteEntryId]);

  const sourceGroups = entryGroups[groupMode];

  const shortageCount = useMemo(
    () => sourceGroups.filter((group) => group.status === 'shortage').length,
    [sourceGroups]
  );

  const varianceCount = useMemo(
    () =>
      sourceGroups.filter(
        (group) => group.status === 'shortage' || group.status === 'surplus'
      ).length,
    [sourceGroups]
  );

  const filteredGroups = useMemo(
    () => filterEntryGroups(sourceGroups, groupFilter),
    [sourceGroups, groupFilter]
  );

  useEffect(() => {
    if (filteredGroups.length === 0) {
      setCurrentPage(1);
    }
  }, [filteredGroups.length]);

  const totalUnitsScanned = useMemo(
    () => roundQty(entries.reduce((sum, entry) => sum + entry.quantite, 0)),
    [entries]
  );

  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  const visibleGroups = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredGroups.slice(start, start + pageSize);
  }, [filteredGroups, safePage, pageSize]);

  const resetFilters = () => {
    setGroupFilter('all');
    setCurrentPage(1);
  };

  return (
    <section className="bg-surface border border-border-hairline rounded-lg overflow-hidden">
      <div className="px-5 py-3.5 border-b border-border-hairline flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-sm font-semibold text-ink">Saisies regroupées</h2>
          <span className="text-xs text-ink-muted font-mono tabular-nums">
            {sourceGroups.length} groupe{sourceGroups.length > 1 ? 's' : ''} ·{' '}
            {entries.length} scan{entries.length > 1 ? 's' : ''} · {totalUnitsScanned} unité
            {totalUnitsScanned > 1 ? 's' : ''}
          </span>
        </div>

        {entries.length > 0 && (
          <div className="flex items-center gap-2">
            {!confirmClearEntries ? (
              <button
                type="button"
                onClick={() => setConfirmClearEntries(true)}
                className="text-xs font-medium text-ink-muted hover:text-danger transition-colors cursor-pointer whitespace-nowrap"
              >
                Vider les saisies
              </button>
            ) : (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-danger font-medium">Effacer toutes les saisies ?</span>
                <button
                  type="button"
                  onClick={async () => {
                    const res = onClearAllScans
                      ? await onClearAllScans()
                      : inventoryRepo.clearEntries();
                    setConfirmClearEntries(false);
                    if (!res.ok) {
                      onStorageError?.(res.error);
                      onRequestFocusScanner();
                      return;
                    }
                    onStorageError?.(null);
                    onCleared();
                    onDataChanged();
                    onRequestFocusScanner();
                  }}
                  className="px-2.5 py-1 bg-danger text-danger-fg rounded font-medium cursor-pointer"
                >
                  Confirmer
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearEntries(false)}
                  className="px-2.5 py-1 bg-surface-subtle text-ink rounded font-medium cursor-pointer"
                >
                  Non
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {entries.length > 0 && (
        <div className="px-5 py-2 border-b border-border-hairline bg-surface-subtle/40 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-border-hairline overflow-hidden">
              <button
                type="button"
                onClick={() => setGroupMode('location')}
                aria-pressed={groupMode === 'location'}
                className={`px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  groupMode === 'location'
                    ? 'bg-primary text-primary-fg'
                    : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                }`}
              >
                Par emplacement
              </button>
              <button
                type="button"
                onClick={() => setGroupMode('article')}
                aria-pressed={groupMode === 'article'}
                className={`px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap border-l border-border-hairline ${
                  groupMode === 'article'
                    ? 'bg-primary text-primary-fg'
                    : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                }`}
              >
                Article consolidé
              </button>
            </div>

            <div className="inline-flex rounded-md border border-border-hairline overflow-hidden">
              <button
                type="button"
                onClick={() => setGroupFilter('all')}
                aria-pressed={groupFilter === 'all'}
                className={`px-2.5 py-1 text-xs font-medium tabular-nums transition-colors cursor-pointer whitespace-nowrap ${
                  groupFilter === 'all'
                    ? 'bg-primary text-primary-fg'
                    : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                }`}
              >
                Tous ({sourceGroups.length})
              </button>
              <button
                type="button"
                onClick={() => setGroupFilter('shortage')}
                aria-pressed={groupFilter === 'shortage'}
                className={`px-2.5 py-1 text-xs font-medium tabular-nums transition-colors cursor-pointer whitespace-nowrap border-l border-border-hairline ${
                  groupFilter === 'shortage'
                    ? 'bg-danger text-danger-fg'
                    : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                }`}
              >
                Manques ({shortageCount})
              </button>
              <button
                type="button"
                onClick={() => setGroupFilter('variance')}
                aria-pressed={groupFilter === 'variance'}
                className={`px-2.5 py-1 text-xs font-medium tabular-nums transition-colors cursor-pointer whitespace-nowrap border-l border-border-hairline ${
                  groupFilter === 'variance'
                    ? 'bg-secondary text-secondary-fg'
                    : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                }`}
              >
                Écarts ({varianceCount})
              </button>
            </div>
          </div>

          {!isSidebarOpen && (
            <p className="text-[11px] text-ink-muted lg:text-right">
              {groupMode === 'location'
                ? 'Cumul local par emplacement. Le manque reste calculé sur le total article pour rester cohérent avec « Écarts & Export ».'
                : 'Cumul consolidé par article, comparé directement au stock théorique.'}
            </p>
          )}
        </div>
      )}

      {entries.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-ink">
            Aucun scan enregistré pour le moment
          </p>
          <p className="text-xs text-ink-muted mt-1">
            Placez le curseur dans le champ de scan ci-dessus et scannez votre premier article à la douchette.
          </p>
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-ink">
            Aucun groupe ne correspond au filtre sélectionné
          </p>
          <p className="text-xs text-ink-muted mt-1">
            Aucun article en manque n’a été détecté pour cette vue.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-3 px-3 py-1.5 text-xs font-medium text-primary bg-primary/10 border border-primary/25 rounded-md hover:bg-primary/15 transition-colors cursor-pointer"
          >
            Afficher tous les groupes
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto w-full">
          <datalist id="recent-entries-locations">
            {distinctLocations.map((loc) => (
              <option key={loc} value={loc} />
            ))}
          </datalist>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border-hairline bg-surface-subtle/70 text-xs font-medium text-ink-muted">
                <th
                  scope="col"
                  className="py-2.5 px-3 text-center whitespace-nowrap w-12 font-mono text-xs font-semibold text-ink-muted"
                >
                  {getColumnLabel('entries.lineNumber')}
                </th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                  {getColumnLabel('entries.lastScan')}
                </th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                  {getColumnLabel('entries.emplacement')}
                </th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                  {getColumnLabel('entries.reference')}
                </th>
                <th scope="col" className="py-2.5 px-4 min-w-[200px]">
                  {getColumnLabel('entries.designation')}
                </th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                  {getColumnLabel('entries.scans')}
                </th>
                <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                  {getColumnLabel('entries.total')}
                </th>
                <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                  {getColumnLabel('entries.stockTheorique')}
                </th>
                <th
                  scope="col"
                  className="py-2.5 px-4 text-right whitespace-nowrap"
                  title="Écart = cumul article − stock théorique. Un écart négatif indique un manque."
                >
                  {getColumnLabel('entries.variance')}
                </th>
                <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                  {getColumnLabel('entries.actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline/70 text-xs">
              {visibleGroups.map((group, index) => {
                const lineNumber = (safePage - 1) * pageSize + index + 1;
                const isExpanded = expandedGroupKeys.has(group.key);
                const isGroupUpdating = Boolean(updatingGroupKeys[group.key]);
                const isGroupSelected = group.entries.some(
                  (entry) => entry.id === selectedEntryId
                );
                const latestEntry = group.entries[0];
                const rowTone =
                  group.status === 'shortage'
                    ? 'bg-danger-bg/50 hover:bg-danger-bg/70 border-l-2 border-l-danger'
                    : group.status === 'surplus'
                    ? 'bg-secondary/5 hover:bg-secondary/10 border-l-2 border-l-secondary'
                    : isGroupSelected
                    ? 'bg-primary/5 hover:bg-primary/10 border-l-2 border-l-primary'
                    : 'hover:bg-surface-subtle/60 border-l-2 border-l-transparent';

                return (
                  <React.Fragment key={group.key}>
                    <tr className={`transition-colors ${rowTone}`}>
                      <td className="py-2.5 px-3 text-center font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap w-12">
                        {lineNumber}
                      </td>
                      <td
                        className="py-2.5 px-4 font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap"
                        title={new Date(group.last_scan_at).toLocaleString('fr-FR')}
                      >
                        {new Date(group.last_scan_at).toLocaleTimeString('fr-FR', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </td>
                      <td
                        className="py-2.5 px-4 whitespace-nowrap"
                        title={group.locations.join(', ')}
                      >
                        <span className="font-mono text-xs font-semibold text-ink">
                          {groupMode === 'location'
                            ? group.primaryLocation || '—'
                            : group.locations.length > 0
                            ? group.locations.join(', ')
                            : group.primaryLocation || '—'}
                        </span>
                        {groupMode === 'article' && group.isMultiLocationArticle && (
                          <span
                            className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium tabular-nums bg-secondary/10 text-secondary border border-secondary/25"
                            title={group.articleLocations.join(', ')}
                          >
                            {group.articleLocations.length} empl.
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs font-semibold text-primary whitespace-nowrap">
                        {group.code_article}
                      </td>
                      <td
                        className="py-2.5 px-4 text-ink max-w-[260px] sm:max-w-none truncate"
                        title={group.designation}
                      >
                        {group.designation}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.key)}
                          aria-expanded={isExpanded}
                          aria-label={`${
                            isExpanded ? 'Replier' : 'Déplier'
                          } l’historique des ${group.scanCount} scan${
                            group.scanCount > 1 ? 's' : ''
                          } de ${group.code_article}`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border-hairline bg-surface text-xs font-semibold text-ink hover:bg-surface-subtle hover:border-primary/40 transition-colors cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                          <span className="font-mono tabular-nums">×{group.scanCount}</span>
                        </button>
                      </td>
                      <td
                        className="py-2.5 px-4 text-right whitespace-nowrap"
                        title={
                          group.ecart_local !== null
                            ? `Écart local (informatif) = total groupe − stock théorique = ${formatQty(
                                group.total_entree
                              )} − ${formatQty(group.stock_theorique ?? 0)} = ${
                                group.ecart_local > 0 ? '+' : ''
                              }${formatQty(group.ecart_local)}`
                            : undefined
                        }
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void applyGroupAdjust(group, -1)}
                            disabled={!onAdjustGroup || isGroupUpdating}
                            title="Retirer 1 au groupe (consomme les scans les plus récents sans jamais passer sous 0)"
                            aria-label={`Retirer 1 au groupe ${group.code_article}`}
                            className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="font-mono font-semibold tabular-nums min-w-[2.25rem] text-center text-ink">
                            {formatQty(group.total_entree)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void applyGroupAdjust(group, 1)}
                            disabled={!onAdjustGroup || isGroupUpdating}
                            title={`Ajouter 1 sur ${group.primaryLocation || 'l’emplacement du dernier scan'} (nouveau scan append-only)`}
                            aria-label={`Ajouter 1 au groupe ${group.code_article}`}
                            className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        {groupMode === 'location' &&
                          group.isMultiLocationArticle &&
                          group.total_article !== group.total_entree && (
                            <div
                              className="mt-0.5 text-[10px] font-mono text-ink-muted"
                              title="Total article tous emplacements confondus (base de calcul du manque)."
                            >
                              art. {formatQty(group.total_article)}
                            </div>
                          )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-ink-muted whitespace-nowrap">
                        {group.stock_theorique !== null ? (
                          <span className="font-semibold text-ink">
                            {formatQty(group.stock_theorique)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <GroupVarianceBadge group={group} />
                        {groupMode === 'location' && group.isMultiLocationArticle && (
                          <div
                            className="mt-0.5 text-[10px] font-mono text-ink-muted"
                            title={`Écart calculé sur le total article (${group.articleLocations.join(
                              ', '
                            )}).`}
                          >
                            article {formatQty(group.total_article)} / stock{' '}
                            {group.stock_theorique !== null
                              ? formatQty(group.stock_theorique)
                              : '—'}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          {latestEntry && pendingDeleteEntryId === latestEntry.id ? (
                            <div className="inline-flex items-center gap-1 text-[11px]">
                              <span className="text-danger font-medium whitespace-nowrap">
                                Supprimer +{formatQty(latestEntry.quantite)} ?
                              </span>
                              <button
                                type="button"
                                onClick={() => void deleteEntry(latestEntry)}
                                disabled={
                                  isGroupUpdating ||
                                  Boolean(updatingEntryIds[latestEntry.id])
                                }
                                aria-label={`Confirmer la suppression du dernier scan de ${group.code_article}`}
                                className="px-2 py-1 bg-danger text-danger-fg rounded font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Confirmer
                              </button>
                              <button
                                type="button"
                                onClick={cancelPendingDelete}
                                aria-label={`Annuler la suppression du dernier scan de ${group.code_article}`}
                                className="px-2 py-1 bg-surface-subtle text-ink rounded font-medium cursor-pointer"
                              >
                                Annuler
                              </button>
                            </div>
                          ) : (
                            <>
                              {onSelectEntry && latestEntry && (
                                <button
                                  type="button"
                                  onClick={() => onSelectEntry(latestEntry)}
                                  aria-label={`Modifier le dernier scan de ${group.code_article} dans la zone de saisie`}
                                  title="Charger le dernier scan dans la zone de saisie"
                                  className={`p-1.5 rounded transition-colors cursor-pointer ${
                                    isGroupSelected
                                      ? 'text-primary bg-primary/15'
                                      : 'text-ink-muted hover:text-primary hover:bg-primary/10'
                                  }`}
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                              )}
                              {latestEntry && (
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteEntryId(latestEntry.id)}
                                  disabled={
                                    isGroupUpdating ||
                                    Boolean(updatingEntryIds[latestEntry.id])
                                  }
                                  aria-label={`Supprimer le dernier scan de ${group.code_article}`}
                                  title="Supprimer le dernier mouvement de ce groupe (confirmation demandée)"
                                  className="p-1.5 rounded text-ink-muted hover:text-danger hover:bg-danger-bg transition-colors cursor-pointer disabled:opacity-35"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr key={`${group.key}-history`} className="bg-surface-subtle/30">
                        <td colSpan={10} className="px-4 pb-3 pt-0">
                          <div className="ml-6 border-l-2 border-primary/20 pl-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 py-2">
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted tabular-nums">
                                Historique brut — {group.scanCount} scan
                                {group.scanCount > 1 ? 's' : ''} (journal append-only)
                              </span>
                              <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                                {group.code_article} · total groupe{' '}
                                {formatQty(group.total_entree)}
                              </span>
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-left border-collapse">
                                <thead>
                                  <tr className="border-b border-border-hairline text-[10px] uppercase tracking-wide text-ink-muted">
                                    <th scope="col" className="py-1.5 px-2 whitespace-nowrap">
                                      {getColumnLabel('history.time')}
                                    </th>
                                    <th scope="col" className="py-1.5 px-2 whitespace-nowrap">
                                      {getColumnLabel('history.barcode')}
                                    </th>
                                    <th scope="col" className="py-1.5 px-2 whitespace-nowrap">
                                      {getColumnLabel('history.emplacement')}
                                    </th>
                                    <th
                                      scope="col"
                                      className="py-1.5 px-2 text-right whitespace-nowrap"
                                    >
                                      {getColumnLabel('history.quantity')}
                                    </th>
                                    <th
                                      scope="col"
                                      className="py-1.5 px-2 text-right whitespace-nowrap"
                                    >
                                      {getColumnLabel('history.actions')}
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-border-hairline/60">
                                  {group.entries.map((entry) => {
                                    const isUpdating = Boolean(updatingEntryIds[entry.id]);
                                    const isEditingInline = editingQtyId === entry.id;
                                    const isSelected = selectedEntryId === entry.id;
                                    return (
                                      <tr
                                        key={entry.id}
                                        className={`transition-colors ${
                                          isSelected
                                            ? 'bg-primary/10'
                                            : 'hover:bg-surface-subtle/60'
                                        }`}
                                      >
                                        <td
                                          className="py-1.5 px-2 font-mono text-[11px] text-ink-muted tabular-nums whitespace-nowrap"
                                          title={new Date(entry.timestamp).toLocaleString(
                                            'fr-FR'
                                          )}
                                        >
                                          {new Date(entry.timestamp).toLocaleTimeString(
                                            'fr-FR',
                                            {
                                              hour: '2-digit',
                                              minute: '2-digit',
                                              second: '2-digit',
                                            }
                                          )}
                                        </td>
                                        <td className="py-1.5 px-2 font-mono text-[11px] text-ink-muted whitespace-nowrap">
                                          {entry.barcode_scanned}
                                        </td>
                                        <td className="py-1.5 px-2 whitespace-nowrap">
                                          <InlineLocationEditor
                                            isEditing={editingLocationEntryId === entry.id}
                                            currentLocation={entry.emplacement}
                                            draftValue={editingLocationValue}
                                            itemLabel={entry.code_article}
                                            datalistId="recent-entries-locations"
                                            inputRef={inlineLocationInputRef}
                                            onStartEdit={() => startInlineLocationEdit(entry)}
                                            onDraftChange={setEditingLocationValue}
                                            onSave={() => void commitInlineLocationEdit(entry)}
                                            onCancel={cancelInlineLocationEdit}
                                          />
                                        </td>
                                        <td className="py-1.5 px-2 text-right whitespace-nowrap">
                                          <div className="inline-flex items-center gap-1.5">
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                if (entry.quantite > 1 && !isUpdating) {
                                                  await applyQuantityUpdate(
                                                    entry.id,
                                                    roundQty(entry.quantite - 1)
                                                  );
                                                }
                                              }}
                                              disabled={entry.quantite <= 1 || isUpdating}
                                              aria-label="Diminuer la quantité du scan"
                                              className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 cursor-pointer"
                                            >
                                              <Minus className="w-3 h-3" />
                                            </button>
                                            {isEditingInline ? (
                                              <input
                                                type="text"
                                                inputMode="decimal"
                                                autoFocus
                                                value={editingQtyValue}
                                                onChange={(e) =>
                                                  setEditingQtyValue(e.target.value)
                                                }
                                                onFocus={(e) => e.currentTarget.select()}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter') {
                                                    e.preventDefault();
                                                    skipBlurCommitRef.current = true;
                                                    void commitInlineQtyEdit(entry).finally(
                                                      () => {
                                                        skipBlurCommitRef.current = false;
                                                      }
                                                    );
                                                  } else if (e.key === 'Escape') {
                                                    e.preventDefault();
                                                    skipBlurCommitRef.current = true;
                                                    setEditingQtyId(null);
                                                    onRequestFocusScanner();
                                                  }
                                                }}
                                                onBlur={() => {
                                                  if (skipBlurCommitRef.current) {
                                                    skipBlurCommitRef.current = false;
                                                    return;
                                                  }
                                                  void commitInlineQtyEdit(entry);
                                                }}
                                                disabled={isUpdating}
                                                aria-label={`Modifier la quantité du scan ${entry.code_article}`}
                                                className="w-20 px-1.5 py-0.5 text-center font-mono text-xs font-semibold tabular-nums bg-surface border border-primary rounded text-ink focus:outline-none focus:ring-2 focus:ring-primary/25"
                                              />
                                            ) : (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  if (isUpdating) return;
                                                  skipBlurCommitRef.current = false;
                                                  setEditingLocationEntryId(null);
                                                  setEditingLocationValue('');
                                                  setEditingQtyId(entry.id);
                                                  setEditingQtyValue(String(entry.quantite));
                                                }}
                                                disabled={isUpdating}
                                                title="Cliquer pour saisir la quantité au clavier"
                                                aria-label={`Éditer la quantité du scan ${entry.code_article} (${entry.quantite})`}
                                                className="font-mono font-semibold tabular-nums min-w-[2.25rem] px-1.5 py-0.5 rounded text-center text-ink hover:bg-surface-subtle border border-transparent hover:border-border-hairline transition-colors cursor-text disabled:opacity-50"
                                              >
                                                {entry.quantite}
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                if (!isUpdating) {
                                                  await applyQuantityUpdate(
                                                    entry.id,
                                                    roundQty(entry.quantite + 1)
                                                  );
                                                }
                                              }}
                                              disabled={isUpdating}
                                              aria-label="Augmenter la quantité du scan"
                                              className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 cursor-pointer"
                                            >
                                              <Plus className="w-3 h-3" />
                                            </button>
                                          </div>
                                        </td>
                                        <td className="py-1.5 px-2 text-right whitespace-nowrap">
                                          <div className="inline-flex flex-wrap items-center justify-end gap-1">
                                            {pendingDeleteEntryId === entry.id ? (
                                              <div className="inline-flex items-center gap-1 text-[11px]">
                                                <span className="text-danger font-medium whitespace-nowrap">
                                                  Supprimer +{formatQty(entry.quantite)} ?
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() => void deleteEntry(entry)}
                                                  disabled={isUpdating}
                                                  aria-label={`Confirmer la suppression du scan ${entry.code_article}`}
                                                  className="px-2 py-1 bg-danger text-danger-fg rounded font-semibold cursor-pointer disabled:opacity-50"
                                                >
                                                  Confirmer
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={cancelPendingDelete}
                                                  aria-label={`Annuler la suppression du scan ${entry.code_article}`}
                                                  className="px-2 py-1 bg-surface-subtle text-ink rounded font-medium cursor-pointer"
                                                >
                                                  Annuler
                                                </button>
                                              </div>
                                            ) : (
                                              <>
                                                {onSelectEntry && (
                                                  <button
                                                    type="button"
                                                    onClick={() => onSelectEntry(entry)}
                                                    aria-label={`Modifier le scan ${entry.code_article} dans la zone de saisie`}
                                                    title="Charger dans la zone de saisie"
                                                    className={`p-1.5 rounded transition-colors cursor-pointer ${
                                                      isSelected
                                                        ? 'text-primary bg-primary/15'
                                                        : 'text-ink-muted hover:text-primary hover:bg-primary/10'
                                                    }`}
                                                  >
                                                    <Pencil className="w-3.5 h-3.5" />
                                                  </button>
                                                )}
                                                <button
                                                  type="button"
                                                  onClick={() => setPendingDeleteEntryId(entry.id)}
                                                  disabled={isUpdating}
                                                  aria-label="Supprimer ce scan"
                                                  title="Supprimer ce scan du journal (confirmation demandée)"
                                                  className="p-1.5 rounded text-ink-muted hover:text-danger hover:bg-danger-bg transition-colors cursor-pointer disabled:opacity-35"
                                                >
                                                  <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                              </>
                                            )}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {filteredGroups.length > 0 && (
        <PaginationBar
          currentPage={safePage}
          totalItems={filteredGroups.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={setPageSize}
          itemLabel="groupes"
        />
      )}
    </section>
  );
};
