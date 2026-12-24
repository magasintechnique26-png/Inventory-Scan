/**
 * @fileoverview Vue « Historique de scan » listant les mouvements unitaires
 * `inventory_entries` avec tri, filtres persistants, pagination et suppression
 * confirmée via l'API FastAPI / le repository existant.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  Filter,
  ListFilter,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import {
  createViewFieldSetter,
  useSessionViewState,
} from '../../hooks/useSessionViewState';
import {
  AppColumnLabelKey,
  resolveColumnLabel,
  useAppCustomization,
} from '../../services/appCustomizationService';
import type { StorageWriteResult } from '../../services/inventoryRepository';
import { InventoryEntry } from '../../types/inventory';
import { roundQty } from '../../utils/codeUtils';
import { normalizeSearchText } from '../../utils/hybridSearch';
import {
  applyAdvancedFilters,
  applyMultiColumnSort,
  FilterColumnKind,
  FilterColumnValue,
  FilterLogic,
  FilterRule,
  isFilterRuleActive,
  matchesNumericFilter,
  matchesTextFilter,
  sanitizeFilterRules,
  SortColumnSpec,
  SortCriterion,
} from '../../utils/tableUtils';
import { PaginationBar } from '../common/PaginationBar';
import {
  AdvancedFilterColumnOption,
  AdvancedFilterModal,
} from '../modals/AdvancedFilterModal';

/**
 * Propriétés du composant {@link ScanHistoryView}.
 */
export interface ScanHistoryViewProps {
  /** Journal complet des mouvements unitaires (`inventory_entries`). */
  entries: InventoryEntry[];
  /** Libellé de la session courante affiché dans la colonne « Session ». */
  sessionLabel: string;
  /** Indique si la barre latérale est ouverte afin d'adapter la densité de l'entête. */
  isSidebarOpen: boolean;
  /** Supprime un mouvement via l'API FastAPI (avec repli local) ou le repository. */
  onDeleteScanEntry: (entryId: string) => Promise<StorageWriteResult>;
  /** Callback notifiant une mutation pour recalculer immédiatement les compteurs. */
  onDataChanged: () => void;
  /** Affiche une notification globale (succès ou erreur de suppression). */
  onNotifyToast?: (notice: {
    kind: 'copy' | 'info' | 'warn';
    title: string;
    detail?: string;
  }) => void;
  /** Ouvre la vue « Écarts & Export » pour consulter les totaux recalculés. */
  onOpenReport?: () => void;
}

type HistorySortKey =
  | 'timestamp'
  | 'session'
  | 'emplacement'
  | 'code_article'
  | 'designation'
  | 'quantite'
  | 'mode_source';

interface HistoryColumnFilters {
  timestamp: string;
  session: string;
  emplacement: string;
  code_article: string;
  designation: string;
  quantite: string;
  mode_source: string;
}

/** Ligne enrichie pour l'affichage, le filtrage et le tri sans modifier le schéma. */
interface ScanHistoryRow {
  entry: InventoryEntry;
  session: string;
  dateTimeText: string;
  modeSource: string;
  sourceDetail: string;
  searchText: string;
}

interface ScanHistoryViewState {
  searchInput: string;
  currentPage: number;
  pageSize: number;
  showColumnFilters: boolean;
  colFilters: HistoryColumnFilters;
  advFilters: FilterRule<HistorySortKey>[];
  advFilterLogic: FilterLogic;
  sortCriteria: SortCriterion<HistorySortKey>[];
}

const EMPTY_HISTORY_FILTERS: HistoryColumnFilters = {
  timestamp: '',
  session: '',
  emplacement: '',
  code_article: '',
  designation: '',
  quantite: '',
  mode_source: '',
};

const DEFAULT_HISTORY_VIEW_STATE: ScanHistoryViewState = {
  searchInput: '',
  currentPage: 1,
  pageSize: 25,
  showColumnFilters: true,
  colFilters: EMPTY_HISTORY_FILTERS,
  advFilters: [],
  advFilterLogic: 'AND',
  sortCriteria: [{ column: 'timestamp', direction: 'desc' }],
};

const HISTORY_SORT_SPECS: Record<
  HistorySortKey,
  SortColumnSpec<ScanHistoryRow, HistorySortKey>
> = {
  timestamp: {
    key: 'timestamp',
    label: 'Date / Heure',
    kind: 'date',
    get: (row) => row.entry.timestamp,
  },
  session: {
    key: 'session',
    label: 'Session',
    kind: 'text',
    get: (row) => row.session,
  },
  emplacement: {
    key: 'emplacement',
    label: 'Emplacement',
    kind: 'text',
    get: (row) => row.entry.emplacement,
  },
  code_article: {
    key: 'code_article',
    label: 'Code Article',
    kind: 'text',
    get: (row) => row.entry.code_article,
  },
  designation: {
    key: 'designation',
    label: 'Désignation',
    kind: 'text',
    get: (row) => row.entry.designation,
  },
  quantite: {
    key: 'quantite',
    label: 'Quantité',
    kind: 'number',
    get: (row) => row.entry.quantite,
  },
  mode_source: {
    key: 'mode_source',
    label: 'Mode / Source',
    kind: 'text',
    get: (row) => `${row.modeSource} ${row.sourceDetail}`,
  },
};

const HISTORY_SORT_KEYS = Object.keys(HISTORY_SORT_SPECS) as HistorySortKey[];

const HISTORY_FILTER_KINDS: Record<HistorySortKey, FilterColumnKind> = {
  timestamp: 'text',
  session: 'text',
  emplacement: 'text',
  code_article: 'text',
  designation: 'text',
  quantite: 'number',
  mode_source: 'text',
};

const HISTORY_FILTER_COLUMN_KEYS: Record<HistorySortKey, AppColumnLabelKey> = {
  timestamp: 'history.dateTime',
  session: 'history.session',
  emplacement: 'history.emplacement',
  code_article: 'history.codeArticle',
  designation: 'history.designation',
  quantite: 'history.quantity',
  mode_source: 'history.modeSource',
};

function getHistoryFilterValue(
  row: ScanHistoryRow,
  column: HistorySortKey
): FilterColumnValue {
  switch (column) {
    case 'timestamp':
      return row.dateTimeText;
    case 'session':
      return row.session;
    case 'emplacement':
      return row.entry.emplacement;
    case 'code_article':
      return row.entry.code_article;
    case 'designation':
      return row.entry.designation;
    case 'quantite':
      return row.entry.quantite;
    case 'mode_source':
      return `${row.modeSource} ${row.sourceDetail}`;
  }
}

/** Formate une quantité avec au maximum 4 décimales, au format français. */
function formatQty(value: number): string {
  return value.toLocaleString('fr-FR', { maximumFractionDigits: 4 });
}

/** Formate un horodatage ISO 8601 en date et heure locales lisibles. */
function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || date.getTime() === 0) return '—';
  return date.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Déduit le mode / la source du mouvement à partir des champs persistés
 * (`barcode_scanned` et `code_article`) sans ajouter de colonne SQLite.
 */
function describeModeSource(entry: InventoryEntry): {
  modeSource: string;
  sourceDetail: string;
} {
  const scanned = entry.barcode_scanned.trim();
  if (scanned && scanned !== entry.code_article) {
    return { modeSource: 'Code-barres', sourceDetail: scanned };
  }
  return { modeSource: 'Code article', sourceDetail: 'Saisie unitaire' };
}

function sanitizeHistorySortCriteria(
  criteria: unknown
): SortCriterion<HistorySortKey>[] {
  if (!Array.isArray(criteria)) return [];
  const allowed = new Set<string>(HISTORY_SORT_KEYS);
  const result: SortCriterion<HistorySortKey>[] = [];
  for (const item of criteria) {
    if (typeof item !== 'object' || item === null) continue;
    const candidate = item as { column?: unknown; direction?: unknown };
    if (
      typeof candidate.column === 'string' &&
      allowed.has(candidate.column) &&
      (candidate.direction === 'asc' || candidate.direction === 'desc')
    ) {
      result.push({
        column: candidate.column as HistorySortKey,
        direction: candidate.direction,
      });
    }
  }
  return result.slice(0, 1);
}

function sanitizeHistoryViewState(state: ScanHistoryViewState): ScanHistoryViewState {
  const filters = state.colFilters ?? EMPTY_HISTORY_FILTERS;
  return {
    searchInput: typeof state.searchInput === 'string' ? state.searchInput : '',
    currentPage:
      Number.isFinite(state.currentPage) && state.currentPage >= 1
        ? Math.floor(state.currentPage)
        : 1,
    pageSize:
      Number.isFinite(state.pageSize) && state.pageSize > 0
        ? Math.floor(state.pageSize)
        : 25,
    showColumnFilters:
      typeof state.showColumnFilters === 'boolean' ? state.showColumnFilters : true,
    colFilters: {
      timestamp: typeof filters.timestamp === 'string' ? filters.timestamp : '',
      session: typeof filters.session === 'string' ? filters.session : '',
      emplacement: typeof filters.emplacement === 'string' ? filters.emplacement : '',
      code_article: typeof filters.code_article === 'string' ? filters.code_article : '',
      designation: typeof filters.designation === 'string' ? filters.designation : '',
      quantite: typeof filters.quantite === 'string' ? filters.quantite : '',
      mode_source: typeof filters.mode_source === 'string' ? filters.mode_source : '',
    },
    sortCriteria: sanitizeHistorySortCriteria(state.sortCriteria),
    advFilters: sanitizeFilterRules(state.advFilters, HISTORY_FILTER_KINDS),
    advFilterLogic: state.advFilterLogic === 'OR' ? 'OR' : 'AND',
  };
}

/**
 * Affiche l'historique complet des mouvements unitaires avec suppression
 * confirmée et recalcul immédiat des totaux.
 *
 * @param props - Journal des saisies, session courante et callbacks de mutation.
 * @returns La vue « Historique de scan ».
 */
export const ScanHistoryView: React.FC<ScanHistoryViewProps> = ({
  entries,
  sessionLabel,
  isSidebarOpen,
  onDeleteScanEntry,
  onDataChanged,
  onNotifyToast,
  onOpenReport,
}) => {
  const customization = useAppCustomization();
  const getColumnLabel = (key: AppColumnLabelKey) =>
    resolveColumnLabel(customization, key);
  const [viewState, setViewState] = useSessionViewState<ScanHistoryViewState>(
    'scan_history',
    DEFAULT_HISTORY_VIEW_STATE,
    sanitizeHistoryViewState
  );
  const {
    searchInput,
    currentPage,
    pageSize,
    showColumnFilters,
    colFilters,
    advFilters,
    advFilterLogic,
    sortCriteria,
  } = viewState;
  const setSearchInput = createViewFieldSetter(setViewState, 'searchInput');
  const setCurrentPage = createViewFieldSetter(setViewState, 'currentPage');
  const setPageSize = createViewFieldSetter(setViewState, 'pageSize');
  const setShowColumnFilters = createViewFieldSetter(setViewState, 'showColumnFilters');
  const setColFilters = createViewFieldSetter(setViewState, 'colFilters');
  const setAdvFilters = createViewFieldSetter(setViewState, 'advFilters');
  const setAdvFilterLogic = createViewFieldSetter(setViewState, 'advFilterLogic');
  const setSortCriteria = createViewFieldSetter(setViewState, 'sortCriteria');
  const debouncedSearch = useDebouncedValue(searchInput, 150);
  const historyFilterOptions = useMemo<AdvancedFilterColumnOption<HistorySortKey>[]>(
    () =>
      HISTORY_SORT_KEYS.map((key) => ({
        key,
        label: resolveColumnLabel(customization, HISTORY_FILTER_COLUMN_KEYS[key]),
        kind: HISTORY_FILTER_KINDS[key],
      })),
    [customization]
  );

  const [isAdvancedFilterOpen, setIsAdvancedFilterOpen] = useState(false);
  const [pendingDeleteEntryId, setPendingDeleteEntryId] = useState<string | null>(null);
  const [deletingEntryIds, setDeletingEntryIds] = useState<Record<string, boolean>>({});
  const [storageError, setStorageError] = useState<string | null>(null);
  const deleteInFlightRef = useRef<Set<string>>(new Set());

  const skipInitialPageResetRef = useRef(true);
  useEffect(() => {
    if (skipInitialPageResetRef.current) {
      skipInitialPageResetRef.current = false;
      return;
    }
    setCurrentPage(1);
  }, [debouncedSearch, pageSize, colFilters, advFilters, advFilterLogic, sortCriteria]);

  useEffect(() => {
    if (
      pendingDeleteEntryId !== null &&
      !entries.some((entry) => entry.id === pendingDeleteEntryId)
    ) {
      setPendingDeleteEntryId(null);
    }
  }, [entries, pendingDeleteEntryId]);

  const sessionDisplay =
    sessionLabel.trim().length > 0 ? `Session ${sessionLabel.trim()}` : 'Session courante';

  const allRows = useMemo<ScanHistoryRow[]>(
    () =>
      entries.map((entry) => {
        const { modeSource, sourceDetail } = describeModeSource(entry);
        const dateTimeText = formatDateTime(entry.timestamp);
        return {
          entry,
          session: sessionDisplay,
          dateTimeText,
          modeSource,
          sourceDetail,
          searchText: normalizeSearchText(
            [
              entry.code_article,
              entry.designation,
              entry.emplacement,
              entry.barcode_scanned,
              sessionDisplay,
              modeSource,
              dateTimeText,
            ].join(' ')
          ),
        };
      }),
    [entries, sessionDisplay]
  );

  const stats = useMemo(() => {
    const scannedArticles = new Set<string>();
    let totalUnits = 0;
    for (const entry of entries) {
      scannedArticles.add(entry.code_article);
      totalUnits += entry.quantite;
    }
    return {
      movements: entries.length,
      articles: scannedArticles.size,
      units: roundQty(totalUnits),
    };
  }, [entries]);

  const activeColumnFilterCount = useMemo(
    () => Object.values(colFilters).filter((value) => value.trim().length > 0).length,
    [colFilters]
  );

  const activeAdvancedFilterCount = useMemo(
    () => advFilters.filter((rule) => isFilterRuleActive(rule)).length,
    [advFilters]
  );

  const baseFilteredRows = useMemo(() => {
    const normalizedSearch = normalizeSearchText(debouncedSearch);
    return allRows.filter((row) => {
      if (normalizedSearch && !row.searchText.includes(normalizedSearch)) {
        return false;
      }
      return (
        matchesTextFilter(row.dateTimeText, colFilters.timestamp) &&
        matchesTextFilter(row.session, colFilters.session) &&
        matchesTextFilter(row.entry.emplacement, colFilters.emplacement) &&
        matchesTextFilter(row.entry.code_article, colFilters.code_article) &&
        matchesTextFilter(row.entry.designation, colFilters.designation) &&
        matchesNumericFilter(row.entry.quantite, colFilters.quantite) &&
        matchesTextFilter(
          `${row.modeSource} ${row.sourceDetail}`,
          colFilters.mode_source
        )
      );
    });
  }, [allRows, debouncedSearch, colFilters]);

  const filteredRows = useMemo(() => {
    const advanced = applyAdvancedFilters(
      baseFilteredRows,
      advFilters,
      advFilterLogic,
      getHistoryFilterValue
    );
    return sortCriteria.length > 0
      ? applyMultiColumnSort(advanced, sortCriteria, HISTORY_SORT_SPECS)
      : advanced;
  }, [baseFilteredRows, advFilters, advFilterLogic, sortCriteria]);

  const previewAdvancedFilters = useCallback(
    (draftRules: FilterRule<HistorySortKey>[], draftLogic: FilterLogic) =>
      applyAdvancedFilters(
        baseFilteredRows,
        draftRules,
        draftLogic,
        getHistoryFilterValue
      ).length,
    [baseFilteredRows]
  );

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const visibleRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, safePage, pageSize]);

  const handleToggleSort = (column: HistorySortKey) => {
    setSortCriteria((prev) => {
      if (prev.length === 1 && prev[0].column === column) {
        return [
          {
            column,
            direction: prev[0].direction === 'asc' ? 'desc' : 'asc',
          },
        ];
      }
      return [
        {
          column,
          direction: column === 'timestamp' ? 'desc' : 'asc',
        },
      ];
    });
  };

  const renderSortIcon = (column: HistorySortKey) => {
    const active =
      sortCriteria.length === 1 && sortCriteria[0].column === column
        ? sortCriteria[0]
        : null;
    if (!active) {
      return <ArrowUpDown className="w-3 h-3 opacity-45 shrink-0" aria-hidden="true" />;
    }
    return active.direction === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-primary shrink-0" aria-hidden="true" />
    ) : (
      <ArrowDown className="w-3 h-3 text-primary shrink-0" aria-hidden="true" />
    );
  };

  const handleResetFilters = () => {
    setColFilters({ ...EMPTY_HISTORY_FILTERS });
    setAdvFilters([]);
    setAdvFilterLogic('AND');
    setSearchInput('');
    setCurrentPage(1);
  };

  const handleConfirmDelete = async (entry: InventoryEntry) => {
    if (deleteInFlightRef.current.has(entry.id)) return;
    deleteInFlightRef.current.add(entry.id);
    setDeletingEntryIds((prev) => ({ ...prev, [entry.id]: true }));
    try {
      const res = await onDeleteScanEntry(entry.id);
      if (!res.ok) {
        setStorageError(res.error);
        onNotifyToast?.({
          kind: 'warn',
          title: 'Suppression du mouvement impossible',
          detail: `${entry.code_article} — ${res.error}`,
        });
        return;
      }
      setStorageError(null);
      setPendingDeleteEntryId((prev) => (prev === entry.id ? null : prev));
      onDataChanged();
      onNotifyToast?.({
        kind: 'info',
        title: 'Mouvement supprimé de l’historique',
        detail: `${entry.code_article} (−${formatQty(entry.quantite)}) — ${entry.emplacement}`,
      });
    } finally {
      deleteInFlightRef.current.delete(entry.id);
      setDeletingEntryIds((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
    }
  };

  const filterInputClass =
    'w-full min-w-[90px] px-2 py-1 text-xs bg-surface border border-border-hairline rounded text-ink placeholder:text-ink-muted focus:outline-none focus:border-primary';

  return (
    <div className="space-y-6">
      <section className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink">Historique de scan</h1>
          <p
            className={`mt-1 text-xs text-ink-muted ${
              isSidebarOpen ? '' : 'lg:max-w-3xl'
            }`}
          >
            Mouvements unitaires enregistrés dans <code className="font-mono">inventory_entries</code> :
            tri, filtres et suppression confirmée avec recalcul immédiat des totaux et écarts.
          </p>
        </div>
        {onOpenReport && (
          <button
            type="button"
            onClick={onOpenReport}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BarChart3 className="w-4 h-4 text-primary shrink-0" />
            <span>Écarts &amp; Export</span>
          </button>
        )}
      </section>

      {/* Compteurs recalculés à chaque suppression */}
      <section
        aria-label="Compteurs de l'historique de scan"
        className="bg-surface border border-border-hairline rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border-hairline"
      >
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Mouvements</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-ink">
            {stats.movements.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Articles scannés</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-secondary">
            {stats.articles.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Total unités comptées</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-primary">
            {formatQty(stats.units)}
          </div>
        </div>
        <div className="p-5 flex flex-col justify-between gap-1">
          <div className="text-xs font-medium text-ink-muted">Écarts &amp; Export</div>
          {onOpenReport ? (
            <button
              type="button"
              onClick={onOpenReport}
              className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline cursor-pointer text-left"
            >
              <BarChart3 className="w-4 h-4 shrink-0" />
              <span>Consulter le rapprochement</span>
            </button>
          ) : (
            <span className="mt-1 text-sm font-semibold text-ink-muted">—</span>
          )}
        </div>
      </section>

      {/* Recherche, filtres et état de suppression */}
      <section className="bg-surface border border-border-hairline rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Rechercher article, désignation, emplacement, code scanné..."
              aria-label="Rechercher dans l'historique de scan"
              className="w-full pl-9 pr-3 py-1.5 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsAdvancedFilterOpen(true)}
              title="Filtrer avec plusieurs conditions combinées (ET / OU)"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                activeAdvancedFilterCount > 0
                  ? 'border-secondary bg-secondary/10 text-secondary'
                  : 'border-border-hairline bg-surface-subtle text-ink hover:bg-surface'
              }`}
            >
              <ListFilter className="w-3.5 h-3.5" />
              <span>Filtre avancé</span>
              {activeAdvancedFilterCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-secondary text-secondary-fg text-[10px] font-semibold tabular-nums">
                  {activeAdvancedFilterCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowColumnFilters((value) => !value)}
              aria-pressed={showColumnFilters}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                showColumnFilters || activeColumnFilterCount > 0
                  ? 'border-secondary bg-secondary/10 text-secondary'
                  : 'border-border-hairline bg-surface-subtle text-ink hover:bg-surface'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span className="tabular-nums">
                Filtres colonnes
                {activeColumnFilterCount > 0 ? ` (${activeColumnFilterCount})` : ''}
              </span>
            </button>

            {(activeColumnFilterCount > 0 ||
              activeAdvancedFilterCount > 0 ||
              searchInput.trim() !== '') && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline rounded-md cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Réinitialiser</span>
              </button>
            )}

            <span className="text-xs font-mono tabular-nums text-ink-muted">
              {filteredRows.length.toLocaleString('fr-FR')} mouvement
              {filteredRows.length > 1 ? 's' : ''}
              {filteredRows.length !== entries.length
                ? ` · sur ${entries.length.toLocaleString('fr-FR')}`
                : ''}
            </span>
          </div>
        </div>

        {storageError && (
          <div
            role="alert"
            className="px-3 py-2 rounded-md border border-danger/30 bg-danger-bg text-danger-ink text-xs"
          >
            {storageError}
          </div>
        )}
      </section>

      {/* Table des mouvements unitaires */}
      <section className="bg-surface border border-border-hairline rounded-lg overflow-hidden">
        {entries.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-ink">
              Aucun mouvement enregistré dans l’historique
            </p>
            <p className="text-xs text-ink-muted mt-1">
              Les scans unitaires réalisés à la douchette apparaîtront ici.
            </p>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-ink">
              Aucun mouvement ne correspond aux filtres sélectionnés
            </p>
            <p className="text-xs text-ink-muted mt-1">
              Modifiez la recherche ou réinitialisez les filtres pour afficher tout l’historique.
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              className="mt-3 px-3 py-1.5 text-xs font-medium text-primary bg-primary/10 border border-primary/25 rounded-md hover:bg-primary/15 transition-colors cursor-pointer"
            >
              Réinitialiser les filtres
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto w-full">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border-hairline bg-surface-subtle/70 text-xs font-medium text-ink-muted">
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('timestamp')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.dateTime')}</span>
                        {renderSortIcon('timestamp')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('session')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.session')}</span>
                        {renderSortIcon('session')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('emplacement')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.emplacement')}</span>
                        {renderSortIcon('emplacement')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('code_article')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.codeArticle')}</span>
                        {renderSortIcon('code_article')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-3 min-w-[200px]">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('designation')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.designation')}</span>
                        {renderSortIcon('designation')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('quantite')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.quantity')}</span>
                        {renderSortIcon('quantite')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('mode_source')}
                        className="inline-flex items-center gap-1 font-medium hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('history.modeSource')}</span>
                        {renderSortIcon('mode_source')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                      {getColumnLabel('history.actions')}
                    </th>
                  </tr>

                  {showColumnFilters && (
                    <tr className="border-b border-border-hairline bg-surface/60 align-top">
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[150px]">
                        <input
                          type="text"
                          value={colFilters.timestamp}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              timestamp: e.target.value,
                            }))
                          }
                          placeholder="Filtrer date / heure"
                          aria-label="Filtrer par date et heure"
                          className={filterInputClass}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[120px]">
                        <input
                          type="text"
                          value={colFilters.session}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              session: e.target.value,
                            }))
                          }
                          placeholder="Filtrer session"
                          aria-label="Filtrer par session"
                          className={filterInputClass}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[120px]">
                        <input
                          type="text"
                          value={colFilters.emplacement}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              emplacement: e.target.value,
                            }))
                          }
                          placeholder="Filtrer emplacement"
                          aria-label="Filtrer par emplacement"
                          className={filterInputClass}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[120px]">
                        <input
                          type="text"
                          value={colFilters.code_article}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              code_article: e.target.value,
                            }))
                          }
                          placeholder="Filtrer code article"
                          aria-label="Filtrer par code article"
                          className={filterInputClass}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[150px]">
                        <input
                          type="text"
                          value={colFilters.designation}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              designation: e.target.value,
                            }))
                          }
                          placeholder="Filtrer désignation"
                          aria-label="Filtrer par désignation"
                          className={filterInputClass}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[90px]">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={colFilters.quantite}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              quantite: e.target.value,
                            }))
                          }
                          placeholder="=1, >2..."
                          aria-label="Filtrer par quantité"
                          className={`${filterInputClass} text-right font-mono`}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-3 font-normal min-w-[130px]">
                        <input
                          type="text"
                          value={colFilters.mode_source}
                          onChange={(e) =>
                            setColFilters((prev) => ({
                              ...prev,
                              mode_source: e.target.value,
                            }))
                          }
                          placeholder="Filtrer mode / source"
                          aria-label="Filtrer par mode ou source"
                          className={filterInputClass}
                        />
                      </th>
                      <th scope="col" className="py-1.5 px-4" />
                    </tr>
                  )}
                </thead>
                <tbody className="divide-y divide-border-hairline/70 text-xs">
                  {visibleRows.map((row) => {
                    const entry = row.entry;
                    const isDeleting = Boolean(deletingEntryIds[entry.id]);
                    const isConfirmingDelete = pendingDeleteEntryId === entry.id;
                    return (
                      <tr
                        key={entry.id}
                        className="hover:bg-surface-subtle/60 transition-colors"
                      >
                        <td
                          className="py-2.5 px-3 font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap"
                          title={entry.timestamp}
                        >
                          {row.dateTimeText}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className="inline-flex items-center px-2 py-0.5 rounded border border-border-hairline bg-surface-subtle text-[11px] font-medium text-ink-muted whitespace-nowrap"
                            title="Session courante de l’application (inventory_entries ne stocke pas d’identifiant de session)"
                          >
                            {row.session}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs font-semibold text-ink whitespace-nowrap">
                          {entry.emplacement}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs font-semibold text-primary whitespace-nowrap">
                          {entry.code_article}
                        </td>
                        <td
                          className="py-2.5 px-3 text-ink max-w-[280px] truncate"
                          title={entry.designation}
                        >
                          {entry.designation}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-ink whitespace-nowrap">
                          +{formatQty(entry.quantite)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              row.modeSource === 'Code-barres'
                                ? 'bg-secondary/10 text-secondary border-secondary/30'
                                : 'bg-surface-subtle text-ink-muted border-border-hairline'
                            }`}
                          >
                            {row.modeSource}
                          </span>
                          <div
                            className="mt-0.5 text-[11px] font-mono text-ink-muted truncate max-w-[180px]"
                            title={row.sourceDetail}
                          >
                            {row.sourceDetail}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {isConfirmingDelete ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1 text-[11px]">
                              <span className="text-danger font-medium whitespace-nowrap">
                                Supprimer ?
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleConfirmDelete(entry)}
                                disabled={isDeleting}
                                aria-label={`Confirmer la suppression du mouvement ${entry.code_article}`}
                                className="px-2 py-1 bg-danger text-danger-fg rounded font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Confirmer
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteEntryId(null)}
                                disabled={isDeleting}
                                aria-label={`Annuler la suppression du mouvement ${entry.code_article}`}
                                className="px-2 py-1 bg-surface-subtle text-ink rounded font-medium cursor-pointer disabled:opacity-50"
                              >
                                Annuler
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setPendingDeleteEntryId(entry.id)}
                              disabled={isDeleting}
                              aria-label={`Supprimer le mouvement ${entry.code_article}`}
                              title="Supprimer ce mouvement unitaire (confirmation demandée)"
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-ink-muted hover:text-danger hover:bg-danger-bg border border-border-hairline hover:border-danger/30 rounded transition-colors cursor-pointer disabled:opacity-35"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Supprimer</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <PaginationBar
              currentPage={safePage}
              totalItems={filteredRows.length}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
              itemLabel="mouvements"
            />
          </>
        )}
      </section>

      <AdvancedFilterModal
        isOpen={isAdvancedFilterOpen}
        columns={historyFilterOptions}
        rules={advFilters}
        logic={advFilterLogic}
        previewCount={previewAdvancedFilters}
        totalCount={baseFilteredRows.length}
        onApply={(nextRules, nextLogic) => {
          setAdvFilters(nextRules);
          setAdvFilterLogic(nextLogic);
          setCurrentPage(1);
        }}
        onClose={() => setIsAdvancedFilterOpen(false)}
      />
    </div>
  );
};
