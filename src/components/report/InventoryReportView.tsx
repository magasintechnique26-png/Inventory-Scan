/**
 * @fileoverview Vue de synthèse des écarts d'inventaire (Stock théorique vs Quantité comptée),
 * incluant la recherche hybride, les exports CSV et la maintenance de la base locale.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  ListFilter,
  Mail,
  MapPin,
  RotateCcw,
  Search,
  Trash2,
  X,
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
import {
  buildEntriesCsv,
  downloadEtatInventaireXlsx,
  downloadTextFile,
  ETAT_INVENTAIRE_FILENAME,
} from '../../services/exportService';
import { inventoryRepo } from '../../services/inventoryRepository';
import {
  exportInventorySheetPdf,
  exportLocationsPdf,
  extractUniqueLocationsStats,
  PdfExportRow,
  PdfExportSettings,
} from '../../services/pdfExportService';
import {
  ConsolidatedStockRow,
  InventoryEntry,
} from '../../types/inventory';
import { roundQty } from '../../utils/codeUtils';
import { computeStockVariance } from '../../utils/entryGrouping';
import {
  buildSearchableFields,
  runHybridSearchScored,
  SearchableFields,
} from '../../utils/hybridSearch';
import {
  applyAdvancedFilters,
  applyMultiColumnSort,
  copyTextToClipboard,
  FilterColumnKind,
  FilterColumnValue,
  FilterLogic,
  FilterRule,
  isFilterRuleActive,
  isInteractiveRowTarget,
  matchesNumericFilter,
  matchesTextFilter,
  sanitizeFilterRules,
  SortColumnSpec,
  SortCriterion,
} from '../../utils/tableUtils';
import { CopyToast, ToastNotice } from '../common/CopyToast';
import { PaginationBar } from '../common/PaginationBar';
import {
  AdvancedFilterColumnOption,
  AdvancedFilterModal,
} from '../modals/AdvancedFilterModal';
import { AdvancedSortModal } from '../modals/AdvancedSortModal';
import { MailRecipientsModal } from '../modals/MailRecipientsModal';
import {
  PdfExportModal,
  PdfExportMode,
  ReportQuantitySource,
} from '../modals/PdfExportModal';

/** Filtre d'état appliqué au tableau de rapprochement. */
export type ReportFilter = 'all' | 'variance' | 'match' | 'uncounted';
/** Statut calculé d'une ligne consolidée (surplus, manquant, conforme, non compté ou à zéro). */
type ReportRowStatus = 'surplus' | 'shortage' | 'match' | 'uncounted' | 'zero';

/**
 * Propriétés du composant {@link InventoryReportView}.
 */
export interface InventoryReportViewProps {
  /** Lignes consolidées calculées pour chaque référence article. */
  consolidated: ConsolidatedStockRow[];
  /** Journal complet des saisies scannées. */
  entries: InventoryEntry[];
  /** Indique si la barre latérale est ouverte afin d'adapter la densité des colonnes. */
  isSidebarOpen: boolean;
  /** Filtre initial imposé lors d'une navigation ciblée (ex. Tableau de bord -> Écarts). */
  initialFilter?: ReportFilter;
  /** Compteur d'impulsion permettant de réappliquer `initialFilter` à la demande. */
  filterSyncKey?: number;
  /** Callback notifiant que le filtre imposé a été appliqué (pour ne pas le réappliquer au retour). */
  onFilterSyncHandled?: () => void;
  /** Callback déclenché après réinitialisation ou chargement d'un jeu d'essai. */
  onDataChanged: () => void;
}

/** Ligne consolidée associée à son index pré-normalisé pour la recherche hybride. */
interface IndexedConsolidatedRow {
  row: ConsolidatedStockRow;
  searchFields: SearchableFields;
}

/**
 * Détermine le statut métier unique d'une ligne consolidée afin de garantir
 * la cohérence stricte entre le filtrage, les statistiques et le badge affiché.
 */
function getReportRowStatus(row: ConsolidatedStockRow): ReportRowStatus {
  // Règles partagées avec le journal douchette et le repository :
  // stock 0 + article compté => surplus « hors stock », jamais un faux manque.
  const variance = computeStockVariance(
    row.quantite_comptee,
    row.reference.stock_theorique
  );
  switch (variance.status) {
    case 'surplus':
      return 'surplus';
    case 'shortage':
      return 'shortage';
    case 'match':
      return 'match';
    case 'zero':
      return 'zero';
    case 'uncounted':
      return 'uncounted';
    case 'unknown':
      return 'uncounted';
  }
}

function getReportStatusLabel(status: ReportRowStatus): string {
  switch (status) {
    case 'match':
      return 'Conforme';
    case 'surplus':
      return 'Surplus';
    case 'shortage':
      return 'Manquant';
    case 'uncounted':
      return 'Non compté';
    case 'zero':
      return 'À zéro';
  }
}

function getRowLocationDisplay(row: ConsolidatedStockRow): string {
  return row.emplacements_scannes.length > 0
    ? row.emplacements_scannes.join(', ')
    : row.reference.emplacement_defaut || '';
}

function getRowPrimaryLocation(row: ConsolidatedStockRow): string {
  return row.emplacements_scannes[0] || row.reference.emplacement_defaut || '';
}

/** Construit un lien `mailto:` avec destinataires, objet et message encodés. */
function buildMailtoUrl(recipients: readonly string[], subject: string, body: string): string {
  const to = recipients.map((recipient) => encodeURIComponent(recipient)).join(',');
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Ouvre un brouillon e-mail via le pont Electron ou le client de messagerie du navigateur. */
async function openMailDraft(url: string): Promise<void> {
  if (window.electronApp?.openExternal) {
    await window.electronApp.openExternal(url);
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

type ReportSortKey =
  | 'emplacement'
  | 'code_article'
  | 'designation'
  | 'barcodes_count'
  | 'stock_theorique'
  | 'quantite_comptee'
  | 'ecart'
  | 'last_scan_at'
  | 'statut';

interface ReportColumnFilters {
  emplacement: string;
  code_article: string;
  designation: string;
  barcodes_count: string;
  stock_theorique: string;
  quantite_comptee: string;
  ecart: string;
  statut: string;
}

const EMPTY_REPORT_FILTERS: ReportColumnFilters = {
  emplacement: '',
  code_article: '',
  designation: '',
  barcodes_count: '',
  stock_theorique: '',
  quantite_comptee: '',
  ecart: '',
  statut: '',
};

/** État persistant de recherche, filtres, tri et pagination de la vue Écarts. */
interface ReportViewState {
  filter: ReportFilter;
  searchInput: string;
  currentPage: number;
  pageSize: number;
  showColumnFilters: boolean;
  colFilters: ReportColumnFilters;
  advFilters: FilterRule<ReportSortKey>[];
  advFilterLogic: FilterLogic;
  sortCriteria: SortCriterion<ReportSortKey>[];
}

const DEFAULT_REPORT_VIEW_STATE: ReportViewState = {
  filter: 'all',
  searchInput: '',
  currentPage: 1,
  pageSize: 50,
  showColumnFilters: true,
  colFilters: EMPTY_REPORT_FILTERS,
  advFilters: [],
  advFilterLogic: 'AND',
  sortCriteria: [],
};

const REPORT_SORT_SPECS: Record<ReportSortKey, SortColumnSpec<ConsolidatedStockRow, ReportSortKey>> = {
  emplacement: {
    key: 'emplacement',
    label: 'Emplacement',
    kind: 'text',
    get: (r) => getRowLocationDisplay(r),
  },
  code_article: {
    key: 'code_article',
    label: 'Code Article',
    kind: 'text',
    get: (r) => r.reference.code_article,
  },
  designation: {
    key: 'designation',
    label: 'Désignation',
    kind: 'text',
    get: (r) => r.reference.designation,
  },
  barcodes_count: {
    key: 'barcodes_count',
    label: 'Codes-Barres',
    kind: 'number',
    get: (r) => r.barcodes.length,
  },
  stock_theorique: {
    key: 'stock_theorique',
    label: 'Stock Théo.',
    kind: 'number',
    get: (r) => r.reference.stock_theorique,
  },
  quantite_comptee: {
    key: 'quantite_comptee',
    label: 'Compté',
    kind: 'number',
    get: (r) => r.quantite_comptee,
  },
  ecart: {
    key: 'ecart',
    label: 'Écart',
    kind: 'number',
    get: (r) => r.ecart,
  },
  last_scan_at: {
    key: 'last_scan_at',
    label: 'Dernier scan',
    kind: 'date',
    get: (r) => r.last_scan_at,
  },
  statut: {
    key: 'statut',
    label: 'Statut',
    kind: 'text',
    get: (r) => getReportStatusLabel(getReportRowStatus(r)),
  },
};

const REPORT_SORT_COLUMN_KEYS: Record<ReportSortKey, AppColumnLabelKey> = {
  emplacement: 'report.emplacement',
  code_article: 'report.reference',
  designation: 'report.designation',
  barcodes_count: 'report.barcodeCount',
  stock_theorique: 'report.stockTheorique',
  quantite_comptee: 'report.quantiteComptee',
  ecart: 'report.ecart',
  last_scan_at: 'report.lastScan',
  statut: 'report.statut',
};

const REPORT_FILTER_VALUES: readonly ReportFilter[] = [
  'all',
  'variance',
  'match',
  'uncounted',
];
const REPORT_SORT_KEYS = Object.keys(REPORT_SORT_SPECS) as ReportSortKey[];

const REPORT_FILTER_KINDS: Record<ReportSortKey, FilterColumnKind> = {
  emplacement: 'text',
  code_article: 'text',
  designation: 'text',
  barcodes_count: 'number',
  stock_theorique: 'number',
  quantite_comptee: 'number',
  ecart: 'number',
  last_scan_at: 'text',
  statut: 'boolean',
};

function getReportFilterValue(
  row: ConsolidatedStockRow,
  column: ReportSortKey
): FilterColumnValue {
  switch (column) {
    case 'emplacement':
      return getRowLocationDisplay(row);
    case 'code_article':
      return row.reference.code_article;
    case 'designation':
      return row.reference.designation;
    case 'barcodes_count':
      return row.barcodes.length;
    case 'stock_theorique':
      return row.reference.stock_theorique;
    case 'quantite_comptee':
      return row.quantite_comptee;
    case 'ecart':
      return row.ecart;
    case 'last_scan_at':
      return row.last_scan_at ?? '';
    case 'statut':
      return getReportStatusLabel(getReportRowStatus(row));
  }
}

function sanitizeReportSortCriteria(criteria: unknown): SortCriterion<ReportSortKey>[] {
  if (!Array.isArray(criteria)) return [];
  const allowed = new Set<string>(REPORT_SORT_KEYS);
  const result: SortCriterion<ReportSortKey>[] = [];
  for (const entry of criteria) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as { column?: unknown; direction?: unknown };
    if (
      typeof candidate.column === 'string' &&
      allowed.has(candidate.column) &&
      (candidate.direction === 'asc' || candidate.direction === 'desc')
    ) {
      result.push({
        column: candidate.column as ReportSortKey,
        direction: candidate.direction,
      });
    }
  }
  return result.slice(0, 3);
}

function sanitizeReportViewState(state: ReportViewState): ReportViewState {
  return {
    ...state,
    filter: REPORT_FILTER_VALUES.includes(state.filter) ? state.filter : 'all',
    currentPage:
      Number.isFinite(state.currentPage) && state.currentPage >= 1
        ? Math.floor(state.currentPage)
        : 1,
    pageSize:
      Number.isFinite(state.pageSize) && state.pageSize > 0
        ? Math.floor(state.pageSize)
        : 50,
    sortCriteria: sanitizeReportSortCriteria(state.sortCriteria),
    advFilters: sanitizeFilterRules(state.advFilters, REPORT_FILTER_KINDS),
    advFilterLogic: state.advFilterLogic === 'OR' ? 'OR' : 'AND',
  };
}

/**
 * Affiche les indicateurs clés de l'inventaire, les filtres de rapprochement,
 * le tableau paginé des écarts et les actions d'export / maintenance.
 *
 * @param props - Données consolidées, journal des scans et callbacks.
 * @returns La vue Écarts & Export.
 */
export const InventoryReportView: React.FC<InventoryReportViewProps> = ({
  consolidated,
  entries,
  isSidebarOpen,
  initialFilter,
  filterSyncKey,
  onFilterSyncHandled,
  onDataChanged,
}) => {
  const customization = useAppCustomization();
  const getColumnLabel = (key: AppColumnLabelKey) =>
    resolveColumnLabel(customization, key);
  const reportSortOptions = useMemo(
    () =>
      REPORT_SORT_KEYS.map((key) => ({
        key,
        label: resolveColumnLabel(customization, REPORT_SORT_COLUMN_KEYS[key]),
      })),
    [customization]
  );
  const reportFilterOptions = useMemo<AdvancedFilterColumnOption<ReportSortKey>[]>(
    () =>
      REPORT_SORT_KEYS.map((key) => ({
        key,
        label: resolveColumnLabel(customization, REPORT_SORT_COLUMN_KEYS[key]),
        kind: REPORT_FILTER_KINDS[key],
      })),
    [customization]
  );
  const [viewState, setViewState] = useSessionViewState<ReportViewState>(
    'report_view',
    DEFAULT_REPORT_VIEW_STATE,
    sanitizeReportViewState
  );
  const {
    filter,
    searchInput,
    currentPage,
    pageSize,
    showColumnFilters,
    colFilters,
    advFilters,
    advFilterLogic,
    sortCriteria,
  } = viewState;
  const setFilter = createViewFieldSetter(setViewState, 'filter');
  const setSearchInput = createViewFieldSetter(setViewState, 'searchInput');
  const setCurrentPage = createViewFieldSetter(setViewState, 'currentPage');
  const setPageSize = createViewFieldSetter(setViewState, 'pageSize');
  const setShowColumnFilters = createViewFieldSetter(setViewState, 'showColumnFilters');
  const setColFilters = createViewFieldSetter(setViewState, 'colFilters');
  const setAdvFilters = createViewFieldSetter(setViewState, 'advFilters');
  const setAdvFilterLogic = createViewFieldSetter(setViewState, 'advFilterLogic');
  const setSortCriteria = createViewFieldSetter(setViewState, 'sortCriteria');
  const debouncedSearch = useDebouncedValue(searchInput, 150);
  const [confirmAction, setConfirmAction] = useState<'demo' | 'reset' | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Tableau enrichi : tri multi-colonnes, filtre avancé, filtres rapides par colonne, copie & PDF
  const [isAdvancedSortOpen, setIsAdvancedSortOpen] = useState(false);
  const [isAdvancedFilterOpen, setIsAdvancedFilterOpen] = useState(false);
  const [pdfModalMode, setPdfModalMode] = useState<PdfExportMode | null>(null);
  const [isMailModalOpen, setIsMailModalOpen] = useState(false);
  const [isXlsxExporting, setIsXlsxExporting] = useState(false);
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (notice: Omit<ToastNotice, 'id'>, durationMs = 2800) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastNotice({ ...notice, id: Date.now() });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastNotice(null);
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialFilter && filterSyncKey !== undefined && filterSyncKey > 0) {
      setFilter(initialFilter);
      setCurrentPage(1);
      onFilterSyncHandled?.();
    }
  }, [initialFilter, filterSyncKey, onFilterSyncHandled]);

  const skipInitialPageResetRef = useRef(true);
  useEffect(() => {
    if (skipInitialPageResetRef.current) {
      skipInitialPageResetRef.current = false;
      return;
    }
    setCurrentPage(1);
  }, [debouncedSearch, filter, pageSize, colFilters, advFilters, advFilterLogic, sortCriteria]);

  const stats = useMemo(() => {
    const totalRefs = consolidated.length;
    const countedRefs = consolidated.filter((r) => r.quantite_comptee > 0).length;
    const totalUnits = roundQty(entries.reduce((sum, e) => sum + e.quantite, 0));
    const varianceRefs = consolidated.filter((r) => {
      const status = getReportRowStatus(r);
      return status === 'surplus' || status === 'shortage';
    }).length;
    return { totalRefs, countedRefs, totalUnits, varianceRefs };
  }, [consolidated, entries]);

  const indexedRows = useMemo<IndexedConsolidatedRow[]>(() => {
    return consolidated.map((row) => ({
      row,
      searchFields: buildSearchableFields({
        barcode: row.barcodes.map((b) => b.barcode).join(' '),
        code_article: row.reference.code_article,
        designation: row.reference.designation,
        emplacement: [
          row.reference.emplacement_defaut,
          ...row.emplacements_scannes,
        ]
          .filter(Boolean)
          .join(' '),
      }),
    }));
  }, [consolidated]);

  const activeColumnFilterCount = useMemo(
    () => Object.values(colFilters).filter((v) => v.trim().length > 0).length,
    [colFilters]
  );

  const activeAdvancedFilterCount = useMemo(
    () => advFilters.filter((rule) => isFilterRuleActive(rule)).length,
    [advFilters]
  );

  const reportBaseSearchResult = useMemo(() => {
    const hasColFilter = activeColumnFilterCount > 0;
    const byStatusAndCols = indexedRows.filter(({ row }) => {
      const status = getReportRowStatus(row);
      if (filter === 'variance' && status !== 'surplus' && status !== 'shortage') {
        return false;
      }
      if (filter === 'match' && status !== 'match') {
        return false;
      }
      if (filter === 'uncounted' && status !== 'uncounted' && status !== 'zero') {
        return false;
      }

      if (!hasColFilter) return true;

      return (
        matchesTextFilter(getRowLocationDisplay(row), colFilters.emplacement) &&
        matchesTextFilter(row.reference.code_article, colFilters.code_article) &&
        matchesTextFilter(row.reference.designation, colFilters.designation) &&
        matchesNumericFilter(row.barcodes.length, colFilters.barcodes_count) &&
        matchesNumericFilter(row.reference.stock_theorique, colFilters.stock_theorique) &&
        matchesNumericFilter(row.quantite_comptee, colFilters.quantite_comptee) &&
        matchesNumericFilter(row.ecart, colFilters.ecart) &&
        matchesTextFilter(getReportStatusLabel(status), colFilters.statut)
      );
    });

    const scored = runHybridSearchScored(byStatusAndCols, debouncedSearch);
    return {
      rows: scored.map((entry) => entry.item.row),
      topIds: new Set(
        scored
          .filter((entry) => entry.isTopMatch)
          .map((entry) => entry.item.row.reference.id)
      ),
    };
  }, [indexedRows, filter, colFilters, activeColumnFilterCount, debouncedSearch]);

  const reportSearchResult = useMemo(() => {
    const advanced = applyAdvancedFilters(
      reportBaseSearchResult.rows,
      advFilters,
      advFilterLogic,
      getReportFilterValue
    );
    return {
      rows:
        sortCriteria.length > 0
          ? applyMultiColumnSort(advanced, sortCriteria, REPORT_SORT_SPECS)
          : advanced,
      topIds: reportBaseSearchResult.topIds,
    };
  }, [reportBaseSearchResult, advFilters, advFilterLogic, sortCriteria]);

  const filteredRows = reportSearchResult.rows;
  const topReportMatchIds = reportSearchResult.topIds;

  const previewReportAdvancedFilters = useCallback(
    (draftRules: FilterRule<ReportSortKey>[], draftLogic: FilterLogic) =>
      applyAdvancedFilters(
        reportBaseSearchResult.rows,
        draftRules,
        draftLogic,
        getReportFilterValue
      ).length,
    [reportBaseSearchResult.rows]
  );

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const visibleRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, safePage, pageSize]);

  const handleToggleSort = (col: ReportSortKey) => {
    setSortCriteria((prev) => {
      if (prev.length === 1 && prev[0].column === col) {
        return [{ column: col, direction: prev[0].direction === 'asc' ? 'desc' : 'asc' }];
      }
      return [{ column: col, direction: 'asc' }];
    });
  };

  const handleResetFilters = () => {
    setColFilters(EMPTY_REPORT_FILTERS);
    setAdvFilters([]);
    setAdvFilterLogic('AND');
    setSearchInput('');
    setFilter('all');
    setCurrentPage(1);
  };

  const handleRowDoubleClickCopy = async (
    event: React.MouseEvent<HTMLTableRowElement>,
    row: ConsolidatedStockRow
  ) => {
    if (isInteractiveRowTarget(event.target)) return;
    const text = `${row.reference.code_article}@${roundQty(row.quantite_comptee)}`;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      showToast({
        kind: 'copy',
        title: 'Copié :',
        detail: text,
      });
    } else {
      showToast({
        kind: 'warn',
        title: 'Copie impossible',
        detail: 'Le presse-papier est bloqué par le navigateur.',
      });
    }
  };

  const buildPdfRows = (source: ReportQuantitySource): PdfExportRow[] =>
    filteredRows.map((row) => ({
      emplacement: getRowPrimaryLocation(row),
      codeArticle: row.reference.code_article,
      designation: row.reference.designation,
      quantite:
        source === 'theoretical' ? row.reference.stock_theorique : row.quantite_comptee,
    }));

  const uniqueLocationsCount = useMemo(
    () => extractUniqueLocationsStats(buildPdfRows('counted')).length,
    [filteredRows]
  );

  const handleConfirmPdfExport = (
    settings: PdfExportSettings,
    quantitySource: ReportQuantitySource
  ) => {
    const mode = pdfModalMode;
    setPdfModalMode(null);
    if (!mode) return;

    try {
      const pdfRows = buildPdfRows(quantitySource);
      const result =
        mode === 'inventory'
          ? exportInventorySheetPdf(pdfRows, settings)
          : exportLocationsPdf(pdfRows, settings);

      if (result.moduleWarning) {
        showToast(
          {
            kind: 'warn',
            title: `PDF généré (${result.pageCount} page${result.pageCount > 1 ? 's' : ''})`,
            detail:
              'Certains codes longs ont réduit le module < 0,25 mm. Passez en Paysage ou décochez « code-barre Quantité ».',
          },
          5500
        );
      } else {
        showToast({
          kind: 'info',
          title: `PDF généré : ${result.filename}`,
          detail:
            mode === 'inventory'
              ? `${result.rowCount} ligne(s) · ${result.pageCount} page(s)`
              : `${result.rowCount} emplacement(s) · ${result.pageCount} page(s)`,
        });
      }
    } catch (err) {
      setStorageError(
        err instanceof Error ? err.message : 'Erreur lors de la génération du PDF.'
      );
    }
  };

  const renderSortIcon = (colKey: ReportSortKey) => {
    const match =
      sortCriteria.length === 1 && sortCriteria[0].column === colKey
        ? sortCriteria[0]
        : null;
    if (!match) {
      return <ArrowUpDown className="w-3 h-3 opacity-45 shrink-0" aria-hidden="true" />;
    }
    return match.direction === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-primary shrink-0" aria-hidden="true" />
    ) : (
      <ArrowDown className="w-3 h-3 text-primary shrink-0" aria-hidden="true" />
    );
  };

  const activeSortSummary = useMemo(() => {
    if (sortCriteria.length === 0) return null;
    return sortCriteria
      .map(
        (c) =>
          `${resolveColumnLabel(customization, REPORT_SORT_COLUMN_KEYS[c.column])} (${c.direction === 'asc' ? 'Croiss.' : 'Décroiss.'})`
      )
      .join(' → ');
  }, [sortCriteria, customization]);

  const handleExportConsolidated = async () => {
    setIsXlsxExporting(true);
    try {
      await downloadEtatInventaireXlsx(ETAT_INVENTAIRE_FILENAME, consolidated);
      showToast({
        kind: 'info',
        title: 'Export Excel généré',
        detail: `${ETAT_INVENTAIRE_FILENAME} · ${consolidated.length.toLocaleString('fr-FR')} ligne(s)`,
      });
    } catch (err) {
      setStorageError(
        err instanceof Error ? err.message : 'Erreur lors de la génération du fichier Excel.'
      );
    } finally {
      setIsXlsxExporting(false);
    }
  };

  const handleConfirmMailPreparation = async (
    recipients: string[],
    subject: string,
    body: string
  ) => {
    await downloadEtatInventaireXlsx(ETAT_INVENTAIRE_FILENAME, consolidated);
    const finalSubject = subject || `État d'inventaire — ${new Date().toLocaleDateString('fr-FR')}`;
    await openMailDraft(buildMailtoUrl(recipients, finalSubject, body));
    setIsMailModalOpen(false);
    showToast(
      {
        kind: 'info',
        title: 'Brouillon e-mail préparé',
        detail: `${ETAT_INVENTAIRE_FILENAME} téléchargé · ${recipients.length} destinataire(s) · aucun envoi automatique`,
      },
      5500
    );
  };

  const handleExportEntries = () => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `inventaire_journal_scans_${dateStamp}.csv`,
      buildEntriesCsv(entries)
    );
  };

  return (
    <div className="space-y-6">
      {/* Synthèse chiffrée */}
      <section className="bg-surface border border-border-hairline rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border-hairline">
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Références en base</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-ink">
            {stats.totalRefs}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Articles scannés</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-secondary">
            {stats.countedRefs}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Total unités comptées</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-primary">
            {stats.totalUnits}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-ink-muted">Références en écart</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-warning">
            {stats.varianceRefs}
          </div>
        </div>
      </section>

      {/* Filtres & Exports */}
      <section className="bg-surface border border-border-hairline rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex-1 flex flex-wrap items-center gap-3 min-w-0">
            <div className="flex items-center gap-1 p-1 bg-surface-subtle border border-border-hairline rounded-md shrink-0">
              {(
                [
                  { id: 'all', label: 'Tous' },
                  { id: 'variance', label: 'Écarts' },
                  { id: 'match', label: 'Conformes' },
                  { id: 'uncounted', label: 'Non comptés' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    filter === tab.id
                      ? 'bg-surface text-ink shadow-xs border border-border-hairline/70'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Filtrer article, code-barre, désignation..."
                className="w-full pl-9 pr-3 py-1.5 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label="Exports de la vue Écarts"
              className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface-subtle/60 p-1"
            >
              <button
                type="button"
                onClick={() => void handleExportConsolidated()}
                disabled={consolidated.length === 0 || isXlsxExporting}
                title={`Exporter l'état d'inventaire au format Excel (${ETAT_INVENTAIRE_FILENAME}, feuille Etat_invantaire, ${consolidated.length.toLocaleString('fr-FR')} ligne(s))`}
                aria-label={`Exporter l'état d'inventaire au format Excel (${consolidated.length.toLocaleString('fr-FR')} ligne(s))`}
                className="inline-flex h-8 w-8 items-center justify-center rounded text-primary hover:bg-primary/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setIsMailModalOpen(true)}
                disabled={consolidated.length === 0}
                title={`Préparer l'envoi de l'état d'inventaire par e-mail (${consolidated.length.toLocaleString('fr-FR')} ligne(s), confirmation requise, aucun envoi automatique)`}
                aria-label="Préparer l'envoi de l'état d'inventaire par e-mail"
                className="inline-flex h-8 w-8 items-center justify-center rounded text-ink hover:bg-surface disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <Mail className="w-4 h-4 text-primary" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={handleExportEntries}
                disabled={entries.length === 0}
                title={`Exporter le journal des scans au format CSV (${entries.length.toLocaleString('fr-FR')} saisie(s), UTF-8 BOM, séparateur ;)`}
                aria-label={`Exporter le journal des scans au format CSV (${entries.length.toLocaleString('fr-FR')} saisie(s))`}
                className="inline-flex h-8 w-8 items-center justify-center rounded text-secondary hover:bg-secondary/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setPdfModalMode('inventory')}
                disabled={filteredRows.length === 0}
                title={`Exporter la fiche d'inventaire PDF Code 128 (${filteredRows.length.toLocaleString('fr-FR')} lignes filtrées/triées)`}
                aria-label={`Exporter la fiche d'inventaire au format PDF Code 128 (${filteredRows.length.toLocaleString('fr-FR')} ligne(s))`}
                className="inline-flex h-8 w-8 items-center justify-center rounded text-ink hover:bg-surface disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <FileText className="w-4 h-4 text-primary" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setPdfModalMode('locations')}
                disabled={uniqueLocationsCount === 0}
                title={`Exporter la liste des emplacements PDF Code 128 (${uniqueLocationsCount} emplacement(s) unique(s))`}
                aria-label={`Exporter la liste des emplacements au format PDF Code 128 (${uniqueLocationsCount} emplacement(s))`}
                className="inline-flex h-8 w-8 items-center justify-center rounded text-ink hover:bg-surface disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <MapPin className="w-4 h-4 text-secondary" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Tableau consolidé Stock vs Compté */}
      <section className="bg-surface border border-border-hairline rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-border-hairline flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-semibold text-ink">
              Rapprochement Stock Théorique vs Compté
            </h2>
            <span className="text-xs text-ink-muted hidden sm:inline">
              Double-clic sur une ligne = copier <code className="font-mono">REF@QTE</code>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIsAdvancedSortOpen(true)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                sortCriteria.length > 1
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border-hairline bg-surface-subtle text-ink hover:bg-surface'
              }`}
            >
              <ArrowDownWideNarrow className="w-3.5 h-3.5" />
              <span>Tri avancé</span>
            </button>

            <button
              type="button"
              onClick={() => setIsAdvancedFilterOpen(true)}
              title="Filtrer avec plusieurs conditions combinées (ET / OU)"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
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
              onClick={() => setShowColumnFilters((v) => !v)}
              aria-pressed={showColumnFilters}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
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
              filter !== 'all' ||
              searchInput.trim() !== '') && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline rounded-md cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Réinitialiser</span>
              </button>
            )}

            <span className="text-xs font-mono tabular-nums text-ink-muted ml-1">
              {filteredRows.length.toLocaleString('fr-FR')} ligne
              {filteredRows.length > 1 ? 's' : ''}
              {filteredRows.length !== consolidated.length
                ? ` · sur ${consolidated.length.toLocaleString('fr-FR')}`
                : ''}
            </span>
          </div>
        </div>

        {activeSortSummary && (
          <div className="px-5 py-1.5 bg-surface-subtle/50 border-b border-border-hairline flex items-center justify-between gap-2 text-xs">
            <span className="text-ink-muted">
              Tri actif : <strong className="text-primary font-medium">{activeSortSummary}</strong>
            </span>
            <button
              type="button"
              onClick={() => setSortCriteria([])}
              className="text-ink-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Effacer le tri</span>
            </button>
          </div>
        )}

        {filteredRows.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-ink">
              Aucune ligne ne correspond au filtre sélectionné
            </p>
            <p className="text-xs text-ink-muted mt-1">
              Modifiez votre recherche ou vos filtres par colonne, ou effectuez des scans depuis l’écran Douchette.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto w-full">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border-hairline bg-surface-subtle/70 text-xs font-medium text-ink-muted">
                    <th scope="col" className="py-2.5 px-3 text-center whitespace-nowrap w-12 font-mono text-xs font-semibold text-ink-muted">
                      {getColumnLabel('report.lineNumber')}
                    </th>
                    <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('emplacement')}
                        className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('report.emplacement')}</span>
                        {renderSortIcon('emplacement')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('code_article')}
                        className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('report.reference')}</span>
                        {renderSortIcon('code_article')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-4 min-w-[200px]">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('designation')}
                        className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('report.designation')}</span>
                        {renderSortIcon('designation')}
                      </button>
                    </th>
                    {!isSidebarOpen && (
                      <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap hidden md:table-cell">
                        <button
                          type="button"
                          onClick={() => handleToggleSort('barcodes_count')}
                          className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                        >
                          <span>{getColumnLabel('report.barcodeCount')}</span>
                          {renderSortIcon('barcodes_count')}
                        </button>
                      </th>
                    )}
                    <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('stock_theorique')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                      >
                        <span>{getColumnLabel('report.stockTheorique')}</span>
                        {renderSortIcon('stock_theorique')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('quantite_comptee')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                      >
                        <span>{getColumnLabel('report.quantiteComptee')}</span>
                        {renderSortIcon('quantite_comptee')}
                      </button>
                    </th>
                    <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('ecart')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                      >
                        <span>{getColumnLabel('report.ecart')}</span>
                        {renderSortIcon('ecart')}
                      </button>
                    </th>
                    {!isSidebarOpen && (
                      <th scope="col" className="py-2.5 px-4 whitespace-nowrap hidden xl:table-cell">
                        <button
                          type="button"
                          onClick={() => handleToggleSort('last_scan_at')}
                          className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                        >
                          <span>{getColumnLabel('report.lastScan')}</span>
                          {renderSortIcon('last_scan_at')}
                        </button>
                      </th>
                    )}
                    <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('statut')}
                        className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                      >
                        <span>{getColumnLabel('report.statut')}</span>
                        {renderSortIcon('statut')}
                      </button>
                    </th>
                  </tr>
                  {showColumnFilters && (
                    <tr className="border-b border-border-hairline bg-canvas/60">
                      <th className="py-1.5 px-2 text-center">
                        {activeColumnFilterCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setColFilters(EMPTY_REPORT_FILTERS)}
                            title="Effacer les filtres colonnes"
                            aria-label="Effacer les filtres colonnes"
                            className="p-1 text-ink-muted hover:text-ink cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </th>
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.emplacement}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, emplacement: e.target.value }))
                          }
                          placeholder="Filtrer..."
                          aria-label="Filtrer par Emplacement"
                          className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.code_article}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, code_article: e.target.value }))
                          }
                          placeholder="Filtrer..."
                          aria-label="Filtrer par Code Article"
                          className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.designation}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, designation: e.target.value }))
                          }
                          placeholder="Filtrer désignation..."
                          aria-label="Filtrer par Désignation"
                          className="w-full px-2 py-1 text-xs bg-surface border border-border-hairline rounded text-ink placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                      {!isSidebarOpen && (
                        <th className="py-1.5 px-2.5 hidden md:table-cell">
                          <input
                            type="text"
                            value={colFilters.barcodes_count}
                            onChange={(e) =>
                              setColFilters((p) => ({ ...p, barcodes_count: e.target.value }))
                            }
                            placeholder="ex. >0"
                            aria-label="Filtrer par nombre de codes-barres"
                            className="w-16 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                          />
                        </th>
                      )}
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.stock_theorique}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, stock_theorique: e.target.value }))
                          }
                          placeholder="ex. >0"
                          aria-label="Filtrer par Stock théorique"
                          className="w-20 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.quantite_comptee}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, quantite_comptee: e.target.value }))
                          }
                          placeholder="ex. >=1"
                          aria-label="Filtrer par Quantité comptée"
                          className="w-20 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.ecart}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, ecart: e.target.value }))
                          }
                          placeholder="ex. !=0"
                          aria-label="Filtrer par Écart"
                          className="w-20 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                      {!isSidebarOpen && <th className="py-1.5 px-2.5 hidden xl:table-cell" />}
                      <th className="py-1.5 px-2.5">
                        <input
                          type="text"
                          value={colFilters.statut}
                          onChange={(e) =>
                            setColFilters((p) => ({ ...p, statut: e.target.value }))
                          }
                          placeholder="Statut..."
                          aria-label="Filtrer par Statut"
                          className="w-24 px-2 py-1 text-xs bg-surface border border-border-hairline rounded text-ink placeholder:text-ink-muted focus:outline-none focus:border-primary"
                        />
                      </th>
                    </tr>
                  )}
                </thead>
                <tbody className="divide-y divide-border-hairline/70 text-xs">
                  {visibleRows.map((row, index) => {
                    const lineNumber = (safePage - 1) * pageSize + index + 1;
                    const locationsDisplay = getRowLocationDisplay(row) || '—';

                    const status = getReportRowStatus(row);
                    const isTopMatch = topReportMatchIds.has(row.reference.id);

                    return (
                      <tr
                        key={row.reference.id}
                        onDoubleClick={(e) => void handleRowDoubleClickCopy(e, row)}
                        title={`Double-clic pour copier ${row.reference.code_article}@${row.quantite_comptee}`}
                        className={`transition-colors ${
                          isTopMatch
                            ? 'bg-primary/5 hover:bg-primary/10 border-l-2 border-l-primary'
                            : 'hover:bg-surface-subtle/60'
                        }`}
                      >
                        <td className="py-2.5 px-3 text-center font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap w-12">
                          {lineNumber}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-ink whitespace-nowrap">
                          {locationsDisplay}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs font-semibold text-primary whitespace-nowrap">
                          <span>{row.reference.code_article}</span>
                          {isTopMatch && (
                            <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary border border-primary/25">
                              Pertinent
                            </span>
                          )}
                        </td>
                        <td
                          className="py-2.5 px-4 text-ink max-w-[240px] sm:max-w-none truncate"
                          title={row.reference.designation}
                        >
                          {row.reference.designation}
                        </td>
                        {!isSidebarOpen && (
                          <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-secondary font-semibold whitespace-nowrap hidden md:table-cell">
                            {row.barcodes.length}
                          </td>
                        )}
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-ink-muted">
                          {row.reference.stock_theorique}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-ink">
                          {row.quantite_comptee}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                            status === 'match'
                              ? 'text-success'
                              : status === 'surplus'
                              ? 'text-secondary'
                              : status === 'shortage'
                              ? 'text-danger'
                              : 'text-ink-muted'
                          }`}
                        >
                          {status === 'uncounted'
                            ? '—'
                            : row.ecart > 0
                            ? `+${row.ecart}`
                            : row.ecart}
                        </td>
                        {!isSidebarOpen && (
                          <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-ink-muted whitespace-nowrap hidden xl:table-cell">
                            {row.last_scan_at
                              ? new Date(row.last_scan_at).toLocaleTimeString('fr-FR', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                })
                              : '—'}
                          </td>
                        )}
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          {status === 'match' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Conforme</span>
                            </span>
                          ) : status === 'uncounted' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
                              <AlertCircle className="w-3.5 h-3.5" />
                              <span>Non compté</span>
                            </span>
                          ) : status === 'zero' ? (
                            <span className="text-xs text-ink-muted">À zéro</span>
                          ) : status === 'surplus' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary">
                              <AlertCircle className="w-3.5 h-3.5" />
                              <span>Surplus</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-danger">
                              <AlertCircle className="w-3.5 h-3.5" />
                              <span>Manquant</span>
                            </span>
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
              itemLabel="références"
            />
          </>
        )}
      </section>

      {/* Maintenance base locale (préparation SQLite) */}
      <section className="bg-surface border border-border-hairline rounded-lg p-5 space-y-3">
        {storageError && (
          <div
            role="alert"
            className="p-3 bg-danger-bg border border-danger/40 rounded-md flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
              <span className="text-xs font-medium text-danger-ink">{storageError}</span>
            </div>
            <button
              type="button"
              onClick={() => setStorageError(null)}
              aria-label="Fermer le message d'erreur"
              className="text-danger-sub hover:text-ink cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              Gestion de la base locale
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Données persistées localement via le repository isolé (tables <span className="font-mono">stock_references</span>, <span className="font-mono">product_barcodes</span>, <span className="font-mono">inventory_entries</span>).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {confirmAction === null ? (
              <>
                <button
                  type="button"
                  onClick={() => setConfirmAction('demo')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-secondary" />
                  <span>Charger jeu d’essai</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction('reset')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-danger bg-surface border border-border-hairline hover:bg-danger-bg rounded-md transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Tout effacer</span>
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium text-ink">
                  {confirmAction === 'demo'
                    ? 'Remplacer par les données d’exemple ?'
                    : 'Supprimer toutes les références et saisies ?'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const res =
                      confirmAction === 'demo'
                        ? inventoryRepo.loadDemoData()
                        : inventoryRepo.resetAllData();
                    setConfirmAction(null);
                    if (!res.ok) {
                      setStorageError(res.error);
                      return;
                    }
                    setStorageError(null);
                    onDataChanged();
                  }}
                  className="px-3 py-1.5 bg-primary hover:bg-primary-hover text-primary-fg font-medium rounded-md cursor-pointer"
                >
                  Confirmer
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-3 py-1.5 bg-surface-subtle text-ink font-medium rounded-md cursor-pointer"
                >
                  Annuler
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      <AdvancedSortModal
        isOpen={isAdvancedSortOpen}
        columns={reportSortOptions}
        currentCriteria={sortCriteria}
        onApply={setSortCriteria}
        onClose={() => setIsAdvancedSortOpen(false)}
      />

      <AdvancedFilterModal
        isOpen={isAdvancedFilterOpen}
        columns={reportFilterOptions}
        rules={advFilters}
        logic={advFilterLogic}
        previewCount={previewReportAdvancedFilters}
        totalCount={reportBaseSearchResult.rows.length}
        onApply={(nextRules, nextLogic) => {
          setAdvFilters(nextRules);
          setAdvFilterLogic(nextLogic);
          setCurrentPage(1);
        }}
        onClose={() => setIsAdvancedFilterOpen(false)}
      />

      {pdfModalMode && (
        <PdfExportModal
          isOpen={true}
          mode={pdfModalMode}
          itemCount={filteredRows.length}
          locationCount={uniqueLocationsCount}
          showQuantitySourceOption={true}
          defaultQuantitySource={entries.length > 0 ? 'counted' : 'theoretical'}
          rows={(qtySource) => buildPdfRows(qtySource)}
          onConfirm={(settings, qtySource) => handleConfirmPdfExport(settings, qtySource)}
          onClose={() => setPdfModalMode(null)}
        />
      )}

      <MailRecipientsModal
        isOpen={isMailModalOpen}
        filename={ETAT_INVENTAIRE_FILENAME}
        rowCount={consolidated.length}
        onConfirm={handleConfirmMailPreparation}
        onClose={() => setIsMailModalOpen(false)}
      />

      <CopyToast notice={toastNotice} onDismiss={() => setToastNotice(null)} />
    </div>
  );
};
