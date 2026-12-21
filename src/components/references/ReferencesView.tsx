/**
 * @fileoverview Vue de gestion du référentiel Articles & Multi-Codes-Barres.
 * Fournit la recherche hybride instantanée, le filtrage par emplacement, l'édition inline
 * d'emplacement, les exports CSV & Excel sous forme d'icônes avec info-bulles et la pagination
 * performante (5 000+ lignes). Les imports sont centralisés dans la vue « Base de données ».
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  MapPin,
  Minus,
  Plus,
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
  resolveMenuLabel,
  useAppCustomization,
} from '../../services/appCustomizationService';
import {
  buildBarcodesCsv,
  downloadBarcodesXlsx,
  downloadTextFile,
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
  BarcodeExportRow,
  ProductBarcode,
  StockReference,
} from '../../types/inventory';
import { roundQty } from '../../utils/codeUtils';
import {
  buildSearchableFields,
  runHybridSearchScored,
  SearchableFields,
} from '../../utils/hybridSearch';
import {
  applyMultiColumnSort,
  copyTextToClipboard,
  isInteractiveRowTarget,
  matchesNumericFilter,
  matchesTextFilter,
  SortColumnSpec,
  SortCriterion,
} from '../../utils/tableUtils';
import { CopyToast, ToastNotice } from '../common/CopyToast';
import { InlineLocationEditor } from '../common/InlineLocationEditor';
import { PaginationBar } from '../common/PaginationBar';
import { AdvancedSortModal } from '../modals/AdvancedSortModal';
import { PdfExportModal, PdfExportMode } from '../modals/PdfExportModal';
import { ArticleBarcodesPanel } from './ArticleBarcodesPanel';
import { IndexedReferenceOption, ManualBarcodeForm } from './ManualBarcodeForm';
import { NewReferenceForm } from './NewReferenceForm';

/**
 * Propriétés du composant {@link ReferencesView}.
 */
export interface ReferencesViewProps {
  /** Vue affichée : liste complète des codes-barres ou base des références articles. */
  viewMode: SubTab;
  /** Liste des références articles enregistrées. */
  references: StockReference[];
  /** Liste complète des codes-barres enregistrés. */
  barcodes: ProductBarcode[];
  /** Liste des emplacements distincts pour le filtre et l'autocomplétion. */
  distinctLocations: string[];
  /** Compteur d'imports utilisé pour réinitialiser la pagination après un import. */
  importRevision: number;
  /** Indique si la barre latérale est ouverte afin d'adapter les colonnes secondaires. */
  isSidebarOpen: boolean;
  /** Callback notifiant toute modification des données locales. */
  onDataChanged: () => void;
  /** Callback de navigation directe : ouvre la Saisie Douchette sur le code article cliqué. */
  onSelectReferenceForScan?: (codeArticle: string) => void;
}

/** Onglet actif dans la vue Références. */
type SubTab = 'barcodes' | 'references';

/** Ligne de code-barres enrichie de sa référence parente et de son index de recherche. */
interface IndexedBarcodeRow {
  barcode: ProductBarcode;
  reference: StockReference | null;
  code_article: string;
  designation: string;
  emplacement: string;
  searchFields: SearchableFields;
}

/** Référence article enrichie du nombre de codes-barres liés pour la liste paginée. */
interface IndexedReferenceRow extends IndexedReferenceOption {
  barcodeCount: number;
}

type BarcodeSortKey =
  | 'barcode'
  | 'code_article'
  | 'designation'
  | 'emplacement'
  | 'stock_theorique'
  | 'quantite_colis';

type ReferenceSortKey =
  | 'emplacement'
  | 'code_article'
  | 'designation'
  | 'stock_theorique'
  | 'barcodeCount'
  | 'updated_at';

interface BarcodeColumnFilters {
  barcode: string;
  code_article: string;
  designation: string;
  emplacement: string;
  stock_theorique: string;
  quantite_colis: string;
}

interface ReferenceColumnFilters {
  emplacement: string;
  code_article: string;
  designation: string;
  stock_theorique: string;
  barcodeCount: string;
}

const EMPTY_BARCODE_FILTERS: BarcodeColumnFilters = {
  barcode: '',
  code_article: '',
  designation: '',
  emplacement: '',
  stock_theorique: '',
  quantite_colis: '',
};

const EMPTY_REFERENCE_FILTERS: ReferenceColumnFilters = {
  emplacement: '',
  code_article: '',
  designation: '',
  stock_theorique: '',
  barcodeCount: '',
};

/** État persistant de recherche, filtres, tri et pagination par vue. */
interface ReferencesViewState {
  searchInput: string;
  locationFilter: string;
  showColumnFilters: boolean;
  barcodeColFilters: BarcodeColumnFilters;
  refColFilters: ReferenceColumnFilters;
  barcodeSort: SortCriterion<BarcodeSortKey>[];
  refSort: SortCriterion<ReferenceSortKey>[];
  currentPage: number;
  pageSize: number;
}

const DEFAULT_REFERENCES_VIEW_STATE: ReferencesViewState = {
  searchInput: '',
  locationFilter: 'ALL',
  showColumnFilters: true,
  barcodeColFilters: EMPTY_BARCODE_FILTERS,
  refColFilters: EMPTY_REFERENCE_FILTERS,
  barcodeSort: [],
  refSort: [],
  currentPage: 1,
  pageSize: 50,
};

const BARCODE_SORT_SPECS: Record<BarcodeSortKey, SortColumnSpec<IndexedBarcodeRow, BarcodeSortKey>> = {
  barcode: { key: 'barcode', label: 'Code-Barre', kind: 'text', get: (r) => r.barcode.barcode },
  code_article: { key: 'code_article', label: 'Référence', kind: 'text', get: (r) => r.code_article },
  designation: { key: 'designation', label: 'Désignation', kind: 'text', get: (r) => r.designation },
  emplacement: { key: 'emplacement', label: 'Emplacement', kind: 'text', get: (r) => r.emplacement },
  stock_theorique: {
    key: 'stock_theorique',
    label: 'Stock Théo.',
    kind: 'number',
    get: (r) => (r.reference ? r.reference.stock_theorique : null),
  },
  quantite_colis: {
    key: 'quantite_colis',
    label: 'Quantité / Incrément',
    kind: 'number',
    get: (r) => r.barcode.quantite_colis,
  },
};

const REFERENCE_SORT_SPECS: Record<
  ReferenceSortKey,
  SortColumnSpec<IndexedReferenceRow, ReferenceSortKey>
> = {
  emplacement: {
    key: 'emplacement',
    label: 'Emplacement',
    kind: 'text',
    get: (r) => r.reference.emplacement_defaut,
  },
  code_article: {
    key: 'code_article',
    label: 'Référence',
    kind: 'text',
    get: (r) => r.reference.code_article,
  },
  designation: {
    key: 'designation',
    label: 'Désignation',
    kind: 'text',
    get: (r) => r.reference.designation,
  },
  stock_theorique: {
    key: 'stock_theorique',
    label: 'Stock Théo.',
    kind: 'number',
    get: (r) => r.reference.stock_theorique,
  },
  barcodeCount: {
    key: 'barcodeCount',
    label: 'Codes-Barres',
    kind: 'number',
    get: (r) => r.barcodeCount,
  },
  updated_at: {
    key: 'updated_at',
    label: 'Mise à jour',
    kind: 'date',
    get: (r) => r.reference.updated_at,
  },
};

const BARCODE_SORT_COLUMN_KEYS: Record<BarcodeSortKey, AppColumnLabelKey> = {
  barcode: 'barcodes.barcode',
  code_article: 'barcodes.reference',
  designation: 'barcodes.designation',
  emplacement: 'barcodes.emplacement',
  stock_theorique: 'barcodes.stockTheorique',
  quantite_colis: 'barcodes.quantite',
};

const REFERENCE_SORT_COLUMN_KEYS: Record<ReferenceSortKey, AppColumnLabelKey> = {
  emplacement: 'references.emplacement',
  code_article: 'references.reference',
  designation: 'references.designation',
  stock_theorique: 'references.stockTheorique',
  barcodeCount: 'references.barcodeCount',
  updated_at: 'references.updatedAt',
};

const BARCODE_SORT_KEYS = Object.keys(BARCODE_SORT_SPECS) as BarcodeSortKey[];
const REFERENCE_SORT_KEYS = Object.keys(REFERENCE_SORT_SPECS) as ReferenceSortKey[];

function sanitizeSortCriteria<K extends string>(
  criteria: unknown,
  allowedKeys: readonly K[]
): SortCriterion<K>[] {
  if (!Array.isArray(criteria)) return [];
  const allowed = new Set<string>(allowedKeys);
  const result: SortCriterion<K>[] = [];
  for (const entry of criteria) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as { column?: unknown; direction?: unknown };
    if (
      typeof candidate.column === 'string' &&
      allowed.has(candidate.column) &&
      (candidate.direction === 'asc' || candidate.direction === 'desc')
    ) {
      result.push({ column: candidate.column as K, direction: candidate.direction });
    }
  }
  return result.slice(0, 3);
}

function sanitizeReferencesViewState(state: ReferencesViewState): ReferencesViewState {
  return {
    ...state,
    currentPage:
      Number.isFinite(state.currentPage) && state.currentPage >= 1
        ? Math.floor(state.currentPage)
        : 1,
    pageSize:
      Number.isFinite(state.pageSize) && state.pageSize > 0
        ? Math.floor(state.pageSize)
        : 50,
    barcodeSort: sanitizeSortCriteria(state.barcodeSort, BARCODE_SORT_KEYS),
    refSort: sanitizeSortCriteria(state.refSort, REFERENCE_SORT_KEYS),
  };
}

/**
 * Orchestre les deux onglets du référentiel (« Liste des codes-barres » et « Références articles »),
 * les exports CSV/XLSX filtrés, le chargement de jeux de test et la création/édition directe.
 *
 * @param props - Collections métier et callbacks d'action.
 * @returns La vue complète Articles & Multi-Codes-Barres.
 */
export const ReferencesView: React.FC<ReferencesViewProps> = ({
  viewMode,
  references,
  barcodes,
  distinctLocations,
  importRevision,
  isSidebarOpen,
  onDataChanged,
  onSelectReferenceForScan,
}) => {
  const activeTab: SubTab = viewMode;
  const customization = useAppCustomization();
  const getColumnLabel = (key: AppColumnLabelKey) =>
    resolveColumnLabel(customization, key);
  const barcodesMenuLabel = resolveMenuLabel(customization, 'barcodes');
  const referencesMenuLabel = resolveMenuLabel(customization, 'references');
  const barcodeSortOptions = useMemo(
    () =>
      BARCODE_SORT_KEYS.map((key) => ({
        key,
        label: resolveColumnLabel(customization, BARCODE_SORT_COLUMN_KEYS[key]),
      })),
    [customization]
  );
  const referenceSortOptions = useMemo(
    () =>
      REFERENCE_SORT_KEYS.map((key) => ({
        key,
        label: resolveColumnLabel(customization, REFERENCE_SORT_COLUMN_KEYS[key]),
      })),
    [customization]
  );
  const [viewState, setViewState] = useSessionViewState<ReferencesViewState>(
    `references_view:${viewMode}`,
    DEFAULT_REFERENCES_VIEW_STATE,
    sanitizeReferencesViewState
  );
  const {
    searchInput,
    locationFilter,
    showColumnFilters,
    barcodeColFilters,
    refColFilters,
    barcodeSort,
    refSort,
    currentPage,
    pageSize,
  } = viewState;
  const setSearchInput = createViewFieldSetter(setViewState, 'searchInput');
  const setLocationFilter = createViewFieldSetter(setViewState, 'locationFilter');
  const setShowColumnFilters = createViewFieldSetter(setViewState, 'showColumnFilters');
  const setBarcodeColFilters = createViewFieldSetter(setViewState, 'barcodeColFilters');
  const setRefColFilters = createViewFieldSetter(setViewState, 'refColFilters');
  const setBarcodeSort = createViewFieldSetter(setViewState, 'barcodeSort');
  const setRefSort = createViewFieldSetter(setViewState, 'refSort');
  const setCurrentPage = createViewFieldSetter(setViewState, 'currentPage');
  const setPageSize = createViewFieldSetter(setViewState, 'pageSize');
  const debouncedSearch = useDebouncedValue(searchInput, 150);
  const [locationSearchText, setLocationSearchText] = useState('');
  const [isLocationDropdownOpen, setIsLocationDropdownOpen] = useState(false);
  const locationDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (locationFilter === 'ALL') {
      setLocationSearchText('');
    } else {
      setLocationSearchText(locationFilter);
    }
  }, [locationFilter]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        locationDropdownRef.current &&
        !locationDropdownRef.current.contains(event.target as Node)
      ) {
        setIsLocationDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredDistinctLocations = useMemo(() => {
    const q = locationSearchText.trim().toLowerCase();
    if (!q) return distinctLocations;
    return distinctLocations.filter((loc) => loc.toLowerCase().includes(q));
  }, [distinctLocations, locationSearchText]);

  const [showNewRefForm, setShowNewRefForm] = useState(false);
  const [barcodeEditorRef, setBarcodeEditorRef] = useState<StockReference | null>(null);

  // État contrôlé du formulaire d'ajout manuel de code-barres
  const manualBarcodeInputRef = useRef<HTMLInputElement>(null);
  const [manualRefQuery, setManualRefQuery] = useState(references[0]?.code_article ?? '');
  const [manualSelectedRefId, setManualSelectedRefId] = useState(references[0]?.id ?? '');
  const [showRefSuggestions, setShowRefSuggestions] = useState(false);
  const [manualBarcodeMsg, setManualBarcodeMsg] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [datasetNotice, setDatasetNotice] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Édition inline d'emplacement
  const inlineLocationInputRef = useRef<HTMLInputElement>(null);
  const [editingLocationKey, setEditingLocationKey] = useState<string | null>(null);
  const [editingLocationDraft, setEditingLocationDraft] = useState('');

  // Tri avancé multi-colonnes, filtres rapides par colonne, copie double-clic & exports PDF
  const [isAdvancedSortOpen, setIsAdvancedSortOpen] = useState(false);
  const [pdfModalMode, setPdfModalMode] = useState<PdfExportMode | null>(null);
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

  const skipInitialPageResetRef = useRef(true);
  useEffect(() => {
    if (skipInitialPageResetRef.current) {
      skipInitialPageResetRef.current = false;
      return;
    }
    setCurrentPage(1);
  }, [
    debouncedSearch,
    locationFilter,
    pageSize,
    activeTab,
    importRevision,
    barcodeColFilters,
    refColFilters,
    barcodeSort,
    refSort,
  ]);

  const refByIdMap = useMemo(() => {
    const map = new Map<string, StockReference>();
    for (let i = 0; i < references.length; i++) {
      map.set(references[i].id, references[i]);
    }
    return map;
  }, [references]);

  const refByCodeMap = useMemo(() => {
    const map = new Map<string, StockReference>();
    for (let i = 0; i < references.length; i++) {
      map.set(references[i].code_article, references[i]);
    }
    return map;
  }, [references]);

  const barcodeCountByRef = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < barcodes.length; i++) {
      const refId = barcodes[i].ref_id;
      map.set(refId, (map.get(refId) ?? 0) + 1);
    }
    return map;
  }, [barcodes]);

  const indexedBarcodes = useMemo<IndexedBarcodeRow[]>(() => {
    const result: IndexedBarcodeRow[] = new Array(barcodes.length);
    for (let i = 0; i < barcodes.length; i++) {
      const bc = barcodes[i];
      const ref = refByIdMap.get(bc.ref_id) ?? refByCodeMap.get(bc.code_article) ?? null;
      const code_article = ref?.code_article ?? bc.code_article;
      const designation = ref?.designation ?? '—';
      const emplacement = ref?.emplacement_defaut || bc.emplacement || '';
      result[i] = {
        barcode: bc,
        reference: ref,
        code_article,
        designation,
        emplacement,
        searchFields: buildSearchableFields({
          barcode: bc.barcode,
          code_article,
          designation,
          emplacement,
        }),
      };
    }
    return result;
  }, [barcodes, refByIdMap, refByCodeMap]);

  const indexedReferences = useMemo<IndexedReferenceRow[]>(() => {
    const result: IndexedReferenceRow[] = new Array(references.length);
    for (let i = 0; i < references.length; i++) {
      const ref = references[i];
      result[i] = {
        reference: ref,
        barcodeCount: barcodeCountByRef.get(ref.id) ?? 0,
        searchFields: buildSearchableFields({
          code_article: ref.code_article,
          designation: ref.designation,
          emplacement: ref.emplacement_defaut,
        }),
      };
    }
    return result;
  }, [references, barcodeCountByRef]);

  const activeColumnFilterCount = useMemo(() => {
    const obj = activeTab === 'barcodes' ? barcodeColFilters : refColFilters;
    return Object.values(obj).filter((v) => v.trim().length > 0).length;
  }, [activeTab, barcodeColFilters, refColFilters]);

  const barcodeSearchResult = useMemo(() => {
    if (activeTab !== 'barcodes') {
      return { rows: [] as IndexedBarcodeRow[], topIds: new Set<string>() };
    }
    const byLocation =
      locationFilter === 'ALL'
        ? indexedBarcodes
        : indexedBarcodes.filter((row) => row.emplacement === locationFilter);

    const hasColFilter = Object.values(barcodeColFilters).some((v) => v.trim().length > 0);
    const byCols = hasColFilter
      ? byLocation.filter(
          (row) =>
            matchesTextFilter(row.barcode.barcode, barcodeColFilters.barcode) &&
            matchesTextFilter(row.code_article, barcodeColFilters.code_article) &&
            matchesTextFilter(row.designation, barcodeColFilters.designation) &&
            matchesTextFilter(row.emplacement, barcodeColFilters.emplacement) &&
            matchesNumericFilter(
              row.reference ? row.reference.stock_theorique : null,
              barcodeColFilters.stock_theorique
            ) &&
            matchesNumericFilter(row.barcode.quantite_colis, barcodeColFilters.quantite_colis)
        )
      : byLocation;

    const scored = runHybridSearchScored(byCols, debouncedSearch);
    const searched = scored.map((entry) => entry.item);
    return {
      rows:
        barcodeSort.length > 0
          ? applyMultiColumnSort(searched, barcodeSort, BARCODE_SORT_SPECS)
          : searched,
      topIds: new Set(
        scored.filter((entry) => entry.isTopMatch).map((entry) => entry.item.barcode.id)
      ),
    };
  }, [activeTab, indexedBarcodes, locationFilter, barcodeColFilters, debouncedSearch, barcodeSort]);

  const filteredBarcodes = barcodeSearchResult.rows;
  const topBarcodeMatchIds = barcodeSearchResult.topIds;

  const referenceSearchResult = useMemo(() => {
    if (activeTab !== 'references') {
      return { rows: [] as IndexedReferenceRow[], topIds: new Set<string>() };
    }
    const byLocation =
      locationFilter === 'ALL'
        ? indexedReferences
        : indexedReferences.filter(
            (row) => row.reference.emplacement_defaut === locationFilter
          );

    const hasColFilter = Object.values(refColFilters).some((v) => v.trim().length > 0);
    const byCols = hasColFilter
      ? byLocation.filter(
          (row) =>
            matchesTextFilter(row.reference.emplacement_defaut, refColFilters.emplacement) &&
            matchesTextFilter(row.reference.code_article, refColFilters.code_article) &&
            matchesTextFilter(row.reference.designation, refColFilters.designation) &&
            matchesNumericFilter(row.reference.stock_theorique, refColFilters.stock_theorique) &&
            matchesNumericFilter(row.barcodeCount, refColFilters.barcodeCount)
        )
      : byLocation;

    const scored = runHybridSearchScored(byCols, debouncedSearch);
    const searched = scored.map((entry) => entry.item);
    return {
      rows:
        refSort.length > 0
          ? applyMultiColumnSort(searched, refSort, REFERENCE_SORT_SPECS)
          : searched,
      topIds: new Set(
        scored.filter((entry) => entry.isTopMatch).map((entry) => entry.item.reference.id)
      ),
    };
  }, [activeTab, indexedReferences, locationFilter, refColFilters, debouncedSearch, refSort]);

  const filteredReferences = referenceSearchResult.rows;
  const topReferenceMatchIds = referenceSearchResult.topIds;

  const activeTotalCount =
    activeTab === 'barcodes' ? filteredBarcodes.length : filteredReferences.length;
  const totalPages = Math.max(1, Math.ceil(activeTotalCount / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  const visibleBarcodeRows = useMemo(() => {
    if (activeTab !== 'barcodes') return [];
    const start = (safePage - 1) * pageSize;
    return filteredBarcodes.slice(start, start + pageSize);
  }, [activeTab, filteredBarcodes, safePage, pageSize]);

  const visibleReferenceRows = useMemo(() => {
    if (activeTab !== 'references') return [];
    const start = (safePage - 1) * pageSize;
    return filteredReferences.slice(start, start + pageSize);
  }, [activeTab, filteredReferences, safePage, pageSize]);

  useEffect(() => {
    if (!manualSelectedRefId && references.length > 0) {
      setManualSelectedRefId(references[0].id);
      setManualRefQuery(references[0].code_article);
    } else if (manualSelectedRefId && !refByIdMap.has(manualSelectedRefId)) {
      const first = references[0];
      setManualSelectedRefId(first?.id ?? '');
      setManualRefQuery(first?.code_article ?? '');
    }
  }, [references, manualSelectedRefId, refByIdMap]);

  const handleLoadStressDataset = () => {
    const res = inventoryRepo.loadStressTestData(5400);
    if (!res.ok) {
      setDatasetNotice({ type: 'err', text: res.error });
      return;
    }
    setCurrentPage(1);
    setSearchInput('');
    setLocationFilter('ALL');
    setDatasetNotice({
      type: 'ok',
      text: `Jeu de charge chargé : ${res.barcodesCount.toLocaleString('fr-FR')} codes-barres répartis sur ${res.referencesCount.toLocaleString('fr-FR')} références.`,
    });
    onDataChanged();
  };

  const handleLoadStandardDemo = () => {
    const res = inventoryRepo.loadDemoData();
    if (!res.ok) {
      setDatasetNotice({ type: 'err', text: res.error });
      return;
    }
    setCurrentPage(1);
    setSearchInput('');
    setLocationFilter('ALL');
    setEditingLocationKey(null);
    setDatasetNotice({ type: 'ok', text: 'Jeu d’essai standard restauré.' });
    onDataChanged();
  };

  const getFilteredBarcodeExportRows = (): BarcodeExportRow[] =>
    filteredBarcodes.map((row) => ({
      barcode: row.barcode.barcode,
      code_article: row.code_article,
      designation: row.designation,
      emplacement: row.emplacement,
      quantite_colis: row.barcode.quantite_colis,
    }));

  const handleExportBarcodesCsv = () => {
    const exportRows = getFilteredBarcodeExportRows();
    if (exportRows.length === 0) return;
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`codes_barres_${dateStamp}.csv`, buildBarcodesCsv(exportRows));
    setDatasetNotice({
      type: 'ok',
      text: `Export CSV généré : ${exportRows.length.toLocaleString('fr-FR')} code(s)-barres.`,
    });
  };

  const handleExportBarcodesXlsx = async () => {
    const exportRows = getFilteredBarcodeExportRows();
    if (exportRows.length === 0) return;
    const dateStamp = new Date().toISOString().slice(0, 10);
    try {
      await downloadBarcodesXlsx(`codes_barres_${dateStamp}.xlsx`, exportRows);
      setDatasetNotice({
        type: 'ok',
        text: `Export Excel (.xlsx) généré : ${exportRows.length.toLocaleString('fr-FR')} code(s)-barres.`,
      });
    } catch {
      setDatasetNotice({
        type: 'err',
        text: 'Impossible de générer le fichier Excel (.xlsx).',
      });
    }
  };

  const startEditLocation = (rowKey: string, currentEmplacement: string) => {
    setEditingLocationKey(rowKey);
    setEditingLocationDraft(currentEmplacement);
    window.requestAnimationFrame(() => {
      inlineLocationInputRef.current?.focus();
      inlineLocationInputRef.current?.select();
    });
  };

  const saveInlineLocation = (target: {
    refId?: string;
    barcodeId?: string;
    codeArticle: string;
  }) => {
    const res = inventoryRepo.updateLocation({
      refId: target.refId,
      barcodeId: target.barcodeId,
      emplacement: editingLocationDraft,
    });
    if (!res.ok) {
      setDatasetNotice({ type: 'err', text: res.error });
      return;
    }
    setEditingLocationKey(null);
    setEditingLocationDraft('');
    setDatasetNotice({
      type: 'ok',
      text: res.emplacement
        ? `Emplacement de ${target.codeArticle} mis à jour : ${res.emplacement}`
        : `Emplacement de ${target.codeArticle} effacé.`,
    });
    onDataChanged();
  };

  const cancelInlineLocation = () => {
    setEditingLocationKey(null);
    setEditingLocationDraft('');
  };

  const handleToggleBarcodeSort = (col: BarcodeSortKey) => {
    setBarcodeSort((prev) => {
      if (prev.length === 1 && prev[0].column === col) {
        return [{ column: col, direction: prev[0].direction === 'asc' ? 'desc' : 'asc' }];
      }
      return [{ column: col, direction: 'asc' }];
    });
  };

  const handleToggleRefSort = (col: ReferenceSortKey) => {
    setRefSort((prev) => {
      if (prev.length === 1 && prev[0].column === col) {
        return [{ column: col, direction: prev[0].direction === 'asc' ? 'desc' : 'asc' }];
      }
      return [{ column: col, direction: 'asc' }];
    });
  };

  const handleResetActiveFilters = () => {
    if (activeTab === 'barcodes') {
      setBarcodeColFilters(EMPTY_BARCODE_FILTERS);
    } else {
      setRefColFilters(EMPTY_REFERENCE_FILTERS);
    }
    setLocationFilter('ALL');
    setSearchInput('');
  };

  const handleRowDoubleClickCopy = async (
    event: React.MouseEvent<HTMLTableRowElement>,
    codeArticle: string,
    quantite: number
  ) => {
    if (isInteractiveRowTarget(event.target)) return;
    const text = `${codeArticle}@${roundQty(quantite)}`;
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

  const activePdfRows = useMemo<PdfExportRow[]>(() => {
    if (activeTab === 'barcodes') {
      return filteredBarcodes.map((row) => ({
        emplacement: row.emplacement,
        codeArticle: row.code_article,
        designation: row.designation,
        quantite: row.barcode.quantite_colis,
      }));
    }
    return filteredReferences.map((row) => ({
      emplacement: row.reference.emplacement_defaut,
      codeArticle: row.reference.code_article,
      designation: row.reference.designation,
      quantite: row.reference.stock_theorique,
    }));
  }, [activeTab, filteredBarcodes, filteredReferences]);

  const uniquePdfLocationCount = useMemo(
    () => extractUniqueLocationsStats(activePdfRows).length,
    [activePdfRows]
  );

  const handleConfirmPdfExport = (settings: PdfExportSettings) => {
    const mode = pdfModalMode;
    setPdfModalMode(null);
    if (!mode) return;

    try {
      const result =
        mode === 'inventory'
          ? exportInventorySheetPdf(activePdfRows, settings)
          : exportLocationsPdf(activePdfRows, settings);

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
      setDatasetNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erreur lors de la génération du PDF.',
      });
    }
  };

  const renderSortIcon = (
    criteria: ReadonlyArray<SortCriterion<string>>,
    colKey: string
  ) => {
    const match = criteria.length === 1 && criteria[0].column === colKey ? criteria[0] : null;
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
    if (activeTab === 'barcodes') {
      if (barcodeSort.length === 0) return null;
      return barcodeSort
        .map(
          (c) =>
            `${resolveColumnLabel(customization, BARCODE_SORT_COLUMN_KEYS[c.column])} (${c.direction === 'asc' ? 'Croiss.' : 'Décroiss.'})`
        )
        .join(' → ');
    }
    if (refSort.length === 0) return null;
    return refSort
      .map(
        (c) =>
          `${resolveColumnLabel(customization, REFERENCE_SORT_COLUMN_KEYS[c.column])} (${c.direction === 'asc' ? 'Croiss.' : 'Décroiss.'})`
      )
      .join(' → ');
  }, [activeTab, barcodeSort, refSort, customization]);

  return (
    <div className="space-y-5">
      <datalist id="refs-warehouse-locations">
        {distinctLocations.map((loc) => (
          <option key={loc} value={loc} />
        ))}
      </datalist>

      {/* Barre supérieure : recherche hybride instantanée + filtres + actions */}
      <section className="bg-surface border border-border-hairline rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 flex-1 min-w-0">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Recherche instantanée : code-barre, référence, désignation (tolère les fautes) ou emplacement..."
                aria-label="Recherche hybride dans les codes-barres et références"
                className="w-full pl-9 pr-8 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  aria-label="Effacer la recherche"
                  className="p-1 text-ink-muted hover:text-ink absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="relative shrink-0 w-full sm:w-[260px]" ref={locationDropdownRef}>
              <div className="relative">
                <MapPin className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={locationSearchText}
                  onChange={(e) => {
                    setLocationSearchText(e.target.value);
                    setIsLocationDropdownOpen(true);
                    if (!e.target.value.trim()) {
                      setLocationFilter('ALL');
                    }
                  }}
                  onFocus={() => setIsLocationDropdownOpen(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setIsLocationDropdownOpen(false);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      if (
                        !locationSearchText.trim() ||
                        locationSearchText.toLowerCase().includes('tous')
                      ) {
                        setLocationFilter('ALL');
                        setLocationSearchText('');
                        setIsLocationDropdownOpen(false);
                      } else {
                        const match = distinctLocations.find(
                          (loc) => loc.toLowerCase() === locationSearchText.trim().toLowerCase()
                        );
                        if (match) {
                          setLocationFilter(match);
                          setLocationSearchText(match);
                        } else if (filteredDistinctLocations.length > 0) {
                          setLocationFilter(filteredDistinctLocations[0]);
                          setLocationSearchText(filteredDistinctLocations[0]);
                        }
                        setIsLocationDropdownOpen(false);
                      }
                    }
                  }}
                  placeholder={`Tous emplacements (${distinctLocations.length})`}
                  aria-label="Filtrer par emplacement"
                  className="w-full pl-9 pr-8 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
                />
                <button
                  type="button"
                  onClick={() => setIsLocationDropdownOpen((prev) => !prev)}
                  aria-label="Ouvrir la liste des emplacements"
                  className="p-1 text-ink-muted hover:text-ink absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
              </div>

              {isLocationDropdownOpen && (
                <div className="absolute left-0 right-0 mt-1 bg-surface border border-border-hairline rounded-md shadow-lg z-50 max-h-60 overflow-y-auto text-sm">
                  <div
                    onClick={() => {
                      setLocationFilter('ALL');
                      setLocationSearchText('');
                      setIsLocationDropdownOpen(false);
                    }}
                    className={`px-3 py-2 cursor-pointer hover:bg-surface-subtle flex items-center justify-between font-medium ${
                      locationFilter === 'ALL' ? 'bg-primary/10 text-primary' : 'text-ink'
                    }`}
                  >
                    <span>Tous emplacements ({distinctLocations.length})</span>
                    {locationFilter === 'ALL' && <span className="text-xs font-semibold">Actif</span>}
                  </div>
                  {filteredDistinctLocations.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-ink-muted">Aucun emplacement trouvé</div>
                  ) : (
                    filteredDistinctLocations.map((loc) => {
                      const isSelected = locationFilter === loc;
                      return (
                        <div
                          key={loc}
                          onClick={() => {
                            setLocationFilter(loc);
                            setLocationSearchText(loc);
                            setIsLocationDropdownOpen(false);
                          }}
                          className={`px-3 py-2 cursor-pointer hover:bg-surface-subtle font-mono flex items-center justify-between ${
                            isSelected ? 'bg-primary/10 text-primary font-semibold' : 'text-ink'
                          }`}
                        >
                          <span>{loc}</span>
                          {isSelected && <span className="text-xs font-sans font-semibold">Actif</span>}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label="Exports de la vue Articles & Codes-Barres"
              className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface-subtle/60 p-1"
            >
              {activeTab === 'barcodes' && (
                <>
                  <button
                    type="button"
                    onClick={handleExportBarcodesCsv}
                    disabled={filteredBarcodes.length === 0}
                    title={`Exporter les ${filteredBarcodes.length.toLocaleString('fr-FR')} code(s)-barres filtrés au format CSV (UTF-8 BOM, séparateur ;)`}
                    aria-label={`Exporter les codes-barres filtrés au format CSV (${filteredBarcodes.length.toLocaleString('fr-FR')} ligne(s))`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-primary hover:bg-primary/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={handleExportBarcodesXlsx}
                    disabled={filteredBarcodes.length === 0}
                    title={`Exporter les ${filteredBarcodes.length.toLocaleString('fr-FR')} code(s)-barres filtrés au format Excel (.xlsx)`}
                    aria-label={`Exporter les codes-barres filtrés au format Excel .xlsx (${filteredBarcodes.length.toLocaleString('fr-FR')} ligne(s))`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-ink hover:bg-surface disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-secondary" aria-hidden="true" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setPdfModalMode('inventory')}
                disabled={activePdfRows.length === 0}
                title={`Exporter la fiche d'inventaire PDF Code 128 (${activePdfRows.length.toLocaleString('fr-FR')} lignes filtrées/triées)`}
                aria-label={`Exporter la fiche d'inventaire au format PDF Code 128 (${activePdfRows.length.toLocaleString('fr-FR')} ligne(s))`}
                className="inline-flex h-8 w-8 items-center justify-center rounded text-ink hover:bg-surface disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <FileText className="w-4 h-4 text-primary" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setPdfModalMode('locations')}
                disabled={uniquePdfLocationCount === 0}
                title={`Exporter la liste des emplacements PDF Code 128 (${uniquePdfLocationCount} emplacement(s) unique(s))`}
                aria-label={`Exporter la liste des emplacements au format PDF Code 128 (${uniquePdfLocationCount} emplacement(s))`}
                className="inline-flex h-8 w-8 items-center justify-center rounded text-ink hover:bg-surface disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <MapPin className="w-4 h-4 text-secondary" aria-hidden="true" />
              </button>
            </div>

            {activeTab === 'references' && (
              <button
                type="button"
                onClick={() => setShowNewRefForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Nouvel Article</span>
              </button>
            )}
          </div>
        </div>

        {/* Identification de la vue et jeu de charge 5 400 lignes */}
        <div className="pt-3 border-t border-border-hairline/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-surface-subtle border border-border-hairline rounded-md w-fit text-xs font-medium text-ink">
            <span>
              {activeTab === 'barcodes' ? barcodesMenuLabel : referencesMenuLabel}
            </span>
            <span
              className={`font-mono tabular-nums ${
                activeTab === 'barcodes' ? 'text-primary' : 'text-secondary'
              }`}
            >
              ({activeTab === 'barcodes'
                ? barcodes.length.toLocaleString('fr-FR')
                : references.length.toLocaleString('fr-FR')})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={handleLoadStressDataset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-ink bg-surface-subtle hover:bg-surface-subtle/80 border border-border-hairline rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Database className="w-3.5 h-3.5 text-primary" />
              <span>Charger jeu de test (5 400 codes-barres)</span>
            </button>
            {barcodes.length > 50 && (
              <button
                type="button"
                onClick={handleLoadStandardDemo}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Jeu standard</span>
              </button>
            )}
          </div>
        </div>

        {datasetNotice && (
          <div
            role={datasetNotice.type === 'err' ? 'alert' : undefined}
            className={`text-xs font-medium flex items-center justify-between gap-2 pt-1 ${
              datasetNotice.type === 'err' ? 'text-danger' : 'text-secondary'
            }`}
          >
            <span>{datasetNotice.text}</span>
            <button
              type="button"
              onClick={() => setDatasetNotice(null)}
              aria-label="Fermer la notification"
              className="text-ink-muted hover:text-ink cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {showNewRefForm && (
          <NewReferenceForm
            onCreated={(reference) => {
              setShowNewRefForm(false);
              setManualSelectedRefId(reference.id);
              setManualRefQuery(reference.code_article);
              onDataChanged();
            }}
          />
        )}
      </section>

      {activeTab === 'barcodes' ? (
        <>
          <ManualBarcodeForm
            referencesCount={references.length}
            indexedReferences={indexedReferences}
            refByIdMap={refByIdMap}
            refByCodeMap={refByCodeMap}
            selectedRefId={manualSelectedRefId}
            refQuery={manualRefQuery}
            showSuggestions={showRefSuggestions}
            statusMessage={manualBarcodeMsg}
            barcodeInputRef={manualBarcodeInputRef}
            onSelectedRefIdChange={setManualSelectedRefId}
            onRefQueryChange={setManualRefQuery}
            onShowSuggestionsChange={setShowRefSuggestions}
            onStatusMessageChange={setManualBarcodeMsg}
            onBarcodeAdded={onDataChanged}
          />

          {/* Tableau complet des codes-barres */}
          <section className="bg-surface border border-border-hairline rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-border-hairline flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-sm font-semibold text-ink">
                  Liste complète des codes-barres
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
                    barcodeSort.length > 1
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border-hairline bg-surface-subtle text-ink hover:bg-surface'
                  }`}
                >
                  <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                  <span>Tri avancé</span>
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
                  <span>
                    Filtres colonnes
                    {activeColumnFilterCount > 0 ? ` (${activeColumnFilterCount})` : ''}
                  </span>
                </button>

                {(activeColumnFilterCount > 0 ||
                  locationFilter !== 'ALL' ||
                  searchInput.trim() !== '') && (
                  <button
                    type="button"
                    onClick={handleResetActiveFilters}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline rounded-md cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Réinitialiser</span>
                  </button>
                )}

                <span className="text-xs font-mono tabular-nums text-ink-muted ml-1">
                  {filteredBarcodes.length.toLocaleString('fr-FR')} résultat
                  {filteredBarcodes.length > 1 ? 's' : ''}
                  {filteredBarcodes.length !== barcodes.length
                    ? ` · sur ${barcodes.length.toLocaleString('fr-FR')}`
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
                  onClick={() => setBarcodeSort([])}
                  className="text-ink-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  <span>Effacer le tri</span>
                </button>
              </div>
            )}

            {filteredBarcodes.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-ink">
                  Aucun code-barre ne correspond à votre recherche
                </p>
                <p className="text-xs text-ink-muted mt-1">
                  Ajustez les termes ou filtres par colonne, ajoutez un code-barre manuellement ou importez un fichier depuis « Base de données ».
                </p>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto w-full">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-border-hairline bg-surface-subtle/70 text-xs font-medium text-ink-muted">
                        <th scope="col" className="py-2.5 px-3 text-center whitespace-nowrap w-12 font-mono text-xs font-semibold text-ink-muted">
                          {getColumnLabel('barcodes.lineNumber')}
                        </th>
                        <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleToggleBarcodeSort('barcode')}
                            className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                          >
                            <span>{getColumnLabel('barcodes.barcode')}</span>
                            {renderSortIcon(barcodeSort, 'barcode')}
                          </button>
                        </th>
                        <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleToggleBarcodeSort('code_article')}
                            className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                          >
                            <span>{getColumnLabel('barcodes.reference')}</span>
                            {renderSortIcon(barcodeSort, 'code_article')}
                          </button>
                        </th>
                        <th scope="col" className="py-2.5 px-4 min-w-[200px]">
                          <button
                            type="button"
                            onClick={() => handleToggleBarcodeSort('designation')}
                            className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                          >
                            <span>{getColumnLabel('barcodes.designation')}</span>
                            {renderSortIcon(barcodeSort, 'designation')}
                          </button>
                        </th>
                        <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleToggleBarcodeSort('emplacement')}
                            className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                          >
                            <span>{getColumnLabel('barcodes.emplacement')}</span>
                            {renderSortIcon(barcodeSort, 'emplacement')}
                          </button>
                        </th>
                        {!isSidebarOpen && (
                          <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap hidden md:table-cell">
                            <button
                              type="button"
                              onClick={() => handleToggleBarcodeSort('stock_theorique')}
                              className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                            >
                              <span>{getColumnLabel('barcodes.stockTheorique')}</span>
                              {renderSortIcon(barcodeSort, 'stock_theorique')}
                            </button>
                          </th>
                        )}
                        <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleToggleBarcodeSort('quantite_colis')}
                            className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                          >
                            <span>{getColumnLabel('barcodes.quantite')}</span>
                            {renderSortIcon(barcodeSort, 'quantite_colis')}
                          </button>
                        </th>
                        <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                          {getColumnLabel('barcodes.actions')}
                        </th>
                      </tr>
                      {showColumnFilters && (
                        <tr className="border-b border-border-hairline bg-canvas/60">
                          <th className="py-1.5 px-2 text-center">
                            {activeColumnFilterCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setBarcodeColFilters(EMPTY_BARCODE_FILTERS)}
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
                              value={barcodeColFilters.barcode}
                              onChange={(e) =>
                                setBarcodeColFilters((p) => ({ ...p, barcode: e.target.value }))
                              }
                              placeholder="Filtrer..."
                              aria-label="Filtrer par Code-Barre"
                              className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                            />
                          </th>
                          <th className="py-1.5 px-2.5">
                            <input
                              type="text"
                              value={barcodeColFilters.code_article}
                              onChange={(e) =>
                                setBarcodeColFilters((p) => ({
                                  ...p,
                                  code_article: e.target.value,
                                }))
                              }
                              placeholder="Filtrer..."
                              aria-label="Filtrer par Référence"
                              className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                            />
                          </th>
                          <th className="py-1.5 px-2.5">
                            <input
                              type="text"
                              value={barcodeColFilters.designation}
                              onChange={(e) =>
                                setBarcodeColFilters((p) => ({
                                  ...p,
                                  designation: e.target.value,
                                }))
                              }
                              placeholder="Filtrer désignation..."
                              aria-label="Filtrer par Désignation"
                              className="w-full px-2 py-1 text-xs bg-surface border border-border-hairline rounded text-ink placeholder:text-ink-muted focus:outline-none focus:border-primary"
                            />
                          </th>
                          <th className="py-1.5 px-2.5">
                            <input
                              type="text"
                              value={barcodeColFilters.emplacement}
                              onChange={(e) =>
                                setBarcodeColFilters((p) => ({
                                  ...p,
                                  emplacement: e.target.value,
                                }))
                              }
                              placeholder="Filtrer..."
                              aria-label="Filtrer par Emplacement"
                              className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                            />
                          </th>
                          {!isSidebarOpen && (
                            <th className="py-1.5 px-2.5 hidden md:table-cell">
                              <input
                                type="text"
                                value={barcodeColFilters.stock_theorique}
                                onChange={(e) =>
                                  setBarcodeColFilters((p) => ({
                                    ...p,
                                    stock_theorique: e.target.value,
                                  }))
                                }
                                placeholder="ex. >0"
                                aria-label="Filtrer par Stock théorique"
                                className="w-20 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                              />
                            </th>
                          )}
                          <th className="py-1.5 px-2.5">
                            <input
                              type="text"
                              value={barcodeColFilters.quantite_colis}
                              onChange={(e) =>
                                setBarcodeColFilters((p) => ({
                                  ...p,
                                  quantite_colis: e.target.value,
                                }))
                              }
                              placeholder="ex. >1"
                              aria-label="Filtrer par Quantité colis"
                              className="w-20 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                            />
                          </th>
                          <th className="py-1.5 px-2.5" />
                        </tr>
                      )}
                    </thead>
                    <tbody className="divide-y divide-border-hairline/70 text-sm">
                      {visibleBarcodeRows.map((row, index) => {
                        const lineNumber = (safePage - 1) * pageSize + index + 1;
                        const rowLocKey = `bc:${row.barcode.id}`;
                        const isEditingLoc = editingLocationKey === rowLocKey;
                        const isTopMatch = topBarcodeMatchIds.has(row.barcode.id);
                        return (
                          <tr
                            key={row.barcode.id}
                            onDoubleClick={(e) =>
                              void handleRowDoubleClickCopy(
                                e,
                                row.code_article,
                                row.barcode.quantite_colis
                              )
                            }
                            title={`Double-clic pour copier ${row.code_article}@${row.barcode.quantite_colis}`}
                            className={`transition-colors ${
                              isTopMatch
                                ? 'bg-primary/5 hover:bg-primary/10 border-l-2 border-l-primary'
                                : 'hover:bg-surface-subtle/70'
                            }`}
                          >
                            <td className="py-2.5 px-3 text-center font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap w-12">
                              {lineNumber}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-xs font-semibold text-ink whitespace-nowrap">
                              <span>{row.barcode.barcode}</span>
                              {isTopMatch && (
                                <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary border border-primary/25">
                                  Pertinent
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-xs font-semibold text-primary whitespace-nowrap">
                              {row.code_article}
                            </td>
                            <td
                              className="py-2.5 px-4 text-ink max-w-[240px] sm:max-w-none truncate"
                              title={row.designation}
                            >
                              {row.designation}
                            </td>
                            <td className="py-2 px-4 whitespace-nowrap">
                              <InlineLocationEditor
                                isEditing={isEditingLoc}
                                currentLocation={row.emplacement}
                                draftValue={editingLocationDraft}
                                itemLabel={row.barcode.barcode}
                                datalistId="refs-warehouse-locations"
                                inputRef={inlineLocationInputRef}
                                onStartEdit={() => startEditLocation(rowLocKey, row.emplacement)}
                                onDraftChange={setEditingLocationDraft}
                                onSave={() =>
                                  saveInlineLocation({
                                    refId: row.reference?.id,
                                    barcodeId: row.barcode.id,
                                    codeArticle: row.code_article,
                                  })
                                }
                                onCancel={cancelInlineLocation}
                              />
                            </td>
                            {!isSidebarOpen && (
                              <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-ink-muted whitespace-nowrap hidden md:table-cell">
                                {row.reference ? row.reference.stock_theorique : '—'}
                              </td>
                            )}
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (row.barcode.quantite_colis > 1) {
                                      const res = inventoryRepo.updateBarcodeQuantity(
                                        row.barcode.id,
                                        roundQty(row.barcode.quantite_colis - 1)
                                      );
                                      if (!res.ok) {
                                        setDatasetNotice({ type: 'err', text: res.error });
                                        return;
                                      }
                                      onDataChanged();
                                    }
                                  }}
                                  disabled={row.barcode.quantite_colis <= 1}
                                  aria-label={`Diminuer l'incrément de ${row.barcode.barcode}`}
                                  className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="font-mono text-xs font-semibold tabular-nums min-w-[2.75rem] text-center text-secondary">
                                  x{row.barcode.quantite_colis}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const res = inventoryRepo.updateBarcodeQuantity(
                                      row.barcode.id,
                                      roundQty(row.barcode.quantite_colis + 1)
                                    );
                                    if (!res.ok) {
                                      setDatasetNotice({ type: 'err', text: res.error });
                                      return;
                                    }
                                    onDataChanged();
                                  }}
                                  aria-label={`Augmenter l'incrément de ${row.barcode.barcode}`}
                                  className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {row.reference && (
                                  <button
                                    type="button"
                                    onClick={() => setBarcodeEditorRef(row.reference!)}
                                    title={`Ajouter un autre code-barre pour ${row.code_article}`}
                                    aria-label={`Ajouter un autre code-barre pour ${row.code_article}`}
                                    className="p-1.5 rounded text-secondary hover:bg-secondary/10 transition-colors cursor-pointer"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    const res = inventoryRepo.deleteBarcode(row.barcode.id);
                                    if (!res.ok) {
                                      setDatasetNotice({ type: 'err', text: res.error });
                                      return;
                                    }
                                    onDataChanged();
                                  }}
                                  title={`Supprimer le code-barre ${row.barcode.barcode}`}
                                  aria-label={`Supprimer le code-barre ${row.barcode.barcode}`}
                                  className="p-1.5 rounded text-ink-muted hover:text-danger hover:bg-danger-bg transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <PaginationBar
                  currentPage={safePage}
                  totalItems={filteredBarcodes.length}
                  pageSize={pageSize}
                  onPageChange={setCurrentPage}
                  onPageSizeChange={setPageSize}
                  itemLabel="codes-barres"
                />
              </>
            )}
          </section>
        </>
      ) : (
        /* Onglet Références Articles */
        <section className="bg-surface border border-border-hairline rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-border-hairline flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-sm font-semibold text-ink">
                Base Articles (stock_references)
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
                  refSort.length > 1
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border-hairline bg-surface-subtle text-ink hover:bg-surface'
                }`}
              >
                <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                <span>Tri avancé</span>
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
                <span>
                  Filtres colonnes
                  {activeColumnFilterCount > 0 ? ` (${activeColumnFilterCount})` : ''}
                </span>
              </button>

              {(activeColumnFilterCount > 0 ||
                locationFilter !== 'ALL' ||
                searchInput.trim() !== '') && (
                <button
                  type="button"
                  onClick={handleResetActiveFilters}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline rounded-md cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Réinitialiser</span>
                </button>
              )}

              <span className="text-xs font-mono tabular-nums text-ink-muted ml-1">
                {filteredReferences.length.toLocaleString('fr-FR')} référence
                {filteredReferences.length > 1 ? 's' : ''}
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
                onClick={() => setRefSort([])}
                className="text-ink-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Effacer le tri</span>
              </button>
            </div>
          )}

          {filteredReferences.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-ink">
                Aucune référence trouvée
              </p>
              <p className="text-xs text-ink-muted mt-1">
                Ajustez les filtres par colonne, importez votre liste de stock Excel/CSV depuis « Base de données » ou créez un nouvel article.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto w-full">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-border-hairline bg-surface-subtle/70 text-xs font-medium text-ink-muted">
                      <th scope="col" className="py-2.5 px-3 text-center whitespace-nowrap w-12 font-mono text-xs font-semibold text-ink-muted">
                        {getColumnLabel('references.lineNumber')}
                      </th>
                      <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleRefSort('emplacement')}
                          className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                        >
                          <span>{getColumnLabel('references.emplacement')}</span>
                          {renderSortIcon(refSort, 'emplacement')}
                        </button>
                      </th>
                      <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleRefSort('code_article')}
                          className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                        >
                          <span>{getColumnLabel('references.reference')}</span>
                          {renderSortIcon(refSort, 'code_article')}
                        </button>
                      </th>
                      <th scope="col" className="py-2.5 px-4 min-w-[200px]">
                        <button
                          type="button"
                          onClick={() => handleToggleRefSort('designation')}
                          className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer"
                        >
                          <span>{getColumnLabel('references.designation')}</span>
                          {renderSortIcon(refSort, 'designation')}
                        </button>
                      </th>
                      <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleRefSort('stock_theorique')}
                          className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                        >
                          <span>{getColumnLabel('references.stockTheorique')}</span>
                          {renderSortIcon(refSort, 'stock_theorique')}
                        </button>
                      </th>
                      <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleRefSort('barcodeCount')}
                          className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                        >
                          <span>{getColumnLabel('references.barcodeCount')}</span>
                          {renderSortIcon(refSort, 'barcodeCount')}
                        </button>
                      </th>
                      {!isSidebarOpen && (
                        <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap hidden md:table-cell">
                          <button
                            type="button"
                            onClick={() => handleToggleRefSort('updated_at')}
                            className="inline-flex items-center justify-end gap-1.5 hover:text-ink cursor-pointer ml-auto"
                          >
                            <span>{getColumnLabel('references.updatedAt')}</span>
                            {renderSortIcon(refSort, 'updated_at')}
                          </button>
                        </th>
                      )}
                      <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                        {getColumnLabel('references.actions')}
                      </th>
                    </tr>
                    {showColumnFilters && (
                      <tr className="border-b border-border-hairline bg-canvas/60">
                        <th className="py-1.5 px-2 text-center">
                          {activeColumnFilterCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setRefColFilters(EMPTY_REFERENCE_FILTERS)}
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
                            value={refColFilters.emplacement}
                            onChange={(e) =>
                              setRefColFilters((p) => ({ ...p, emplacement: e.target.value }))
                            }
                            placeholder="Filtrer..."
                            aria-label="Filtrer par Emplacement"
                            className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                          />
                        </th>
                        <th className="py-1.5 px-2.5">
                          <input
                            type="text"
                            value={refColFilters.code_article}
                            onChange={(e) =>
                              setRefColFilters((p) => ({ ...p, code_article: e.target.value }))
                            }
                            placeholder="Filtrer..."
                            aria-label="Filtrer par Référence"
                            className="w-full px-2 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                          />
                        </th>
                        <th className="py-1.5 px-2.5">
                          <input
                            type="text"
                            value={refColFilters.designation}
                            onChange={(e) =>
                              setRefColFilters((p) => ({ ...p, designation: e.target.value }))
                            }
                            placeholder="Filtrer désignation..."
                            aria-label="Filtrer par Désignation"
                            className="w-full px-2 py-1 text-xs bg-surface border border-border-hairline rounded text-ink placeholder:text-ink-muted focus:outline-none focus:border-primary"
                          />
                        </th>
                        <th className="py-1.5 px-2.5">
                          <input
                            type="text"
                            value={refColFilters.stock_theorique}
                            onChange={(e) =>
                              setRefColFilters((p) => ({
                                ...p,
                                stock_theorique: e.target.value,
                              }))
                            }
                            placeholder="ex. >0"
                            aria-label="Filtrer par Stock théorique"
                            className="w-20 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                          />
                        </th>
                        <th className="py-1.5 px-2.5">
                          <input
                            type="text"
                            value={refColFilters.barcodeCount}
                            onChange={(e) =>
                              setRefColFilters((p) => ({ ...p, barcodeCount: e.target.value }))
                            }
                            placeholder="ex. >1"
                            aria-label="Filtrer par nombre de codes-barres"
                            className="w-16 ml-auto block px-2 py-1 text-xs font-mono text-right bg-surface border border-border-hairline rounded text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none focus:border-primary"
                          />
                        </th>
                        {!isSidebarOpen && <th className="py-1.5 px-2.5 hidden md:table-cell" />}
                        <th className="py-1.5 px-2.5" />
                      </tr>
                    )}
                  </thead>
                  <tbody className="divide-y divide-border-hairline/70 text-sm">
                    {visibleReferenceRows.map((row, index) => {
                      const lineNumber = (safePage - 1) * pageSize + index + 1;
                      const rowLocKey = `ref:${row.reference.id}`;
                      const isEditingLoc = editingLocationKey === rowLocKey;
                      const isTopMatch = topReferenceMatchIds.has(row.reference.id);
                      return (
                        <tr
                          key={row.reference.id}
                          onDoubleClick={(e) =>
                            void handleRowDoubleClickCopy(
                              e,
                              row.reference.code_article,
                              row.reference.stock_theorique
                            )
                          }
                          title={`Double-clic pour copier ${row.reference.code_article}@${row.reference.stock_theorique}`}
                          className={`transition-colors ${
                            isTopMatch
                              ? 'bg-primary/5 hover:bg-primary/10 border-l-2 border-l-primary'
                              : 'hover:bg-surface-subtle/70'
                          }`}
                        >
                          <td className="py-2.5 px-3 text-center font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap w-12">
                            {lineNumber}
                          </td>
                          <td className="py-2 px-4 whitespace-nowrap">
                            <InlineLocationEditor
                              isEditing={isEditingLoc}
                              currentLocation={row.reference.emplacement_defaut}
                              draftValue={editingLocationDraft}
                              itemLabel={row.reference.code_article}
                              datalistId="refs-warehouse-locations"
                              inputRef={inlineLocationInputRef}
                              onStartEdit={() =>
                                startEditLocation(rowLocKey, row.reference.emplacement_defaut)
                              }
                              onDraftChange={setEditingLocationDraft}
                              onSave={() =>
                                saveInlineLocation({
                                  refId: row.reference.id,
                                  codeArticle: row.reference.code_article,
                                })
                              }
                              onCancel={cancelInlineLocation}
                            />
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs font-semibold text-primary whitespace-nowrap">
                            {onSelectReferenceForScan ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectReferenceForScan(row.reference.code_article)
                                }
                                title={`Ouvrir ${row.reference.code_article} dans la vue Saisie Douchette`}
                                aria-label={`Saisir la référence ${row.reference.code_article} dans la vue Saisie Douchette`}
                                className="font-mono text-xs font-semibold text-primary hover:underline underline-offset-2 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                              >
                                {row.reference.code_article}
                              </button>
                            ) : (
                              <span>{row.reference.code_article}</span>
                            )}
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
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-ink">
                            {row.reference.stock_theorique}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-secondary font-semibold">
                            {row.barcodeCount}
                          </td>
                          {!isSidebarOpen && (
                            <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-ink-muted whitespace-nowrap hidden md:table-cell">
                              {new Date(row.reference.updated_at).toLocaleDateString('fr-FR')}
                            </td>
                          )}
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setBarcodeEditorRef(row.reference)}
                                title={`Gérer les codes-barres de ${row.reference.code_article}`}
                                aria-label={`Gérer les codes-barres de ${row.reference.code_article}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-secondary hover:bg-secondary/10 rounded transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>Code-barres ({row.barcodeCount})</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const res = inventoryRepo.deleteReference(row.reference.id);
                                  if (!res.ok) {
                                    setDatasetNotice({ type: 'err', text: res.error });
                                    return;
                                  }
                                  onDataChanged();
                                }}
                                aria-label={`Supprimer la référence ${row.reference.code_article}`}
                                className="p-1.5 text-ink-muted hover:text-danger hover:bg-danger-bg rounded transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <PaginationBar
                currentPage={safePage}
                totalItems={filteredReferences.length}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                onPageSizeChange={setPageSize}
                itemLabel="références"
              />
            </>
          )}
        </section>
      )}

      {activeTab === 'barcodes' ? (
        <AdvancedSortModal
          isOpen={isAdvancedSortOpen}
          columns={barcodeSortOptions}
          currentCriteria={barcodeSort}
          onApply={setBarcodeSort}
          onClose={() => setIsAdvancedSortOpen(false)}
        />
      ) : (
        <AdvancedSortModal
          isOpen={isAdvancedSortOpen}
          columns={referenceSortOptions}
          currentCriteria={refSort}
          onApply={setRefSort}
          onClose={() => setIsAdvancedSortOpen(false)}
        />
      )}

      {pdfModalMode && (
        <PdfExportModal
          isOpen={true}
          mode={pdfModalMode}
          itemCount={activePdfRows.length}
          locationCount={uniquePdfLocationCount}
          rows={activePdfRows}
          onConfirm={(settings) => handleConfirmPdfExport(settings)}
          onClose={() => setPdfModalMode(null)}
        />
      )}

      {barcodeEditorRef && (
        <ArticleBarcodesPanel
          reference={barcodeEditorRef}
          barcodes={barcodes}
          onDataChanged={onDataChanged}
          onClose={() => setBarcodeEditorRef(null)}
        />
      )}

      <CopyToast notice={toastNotice} onDismiss={() => setToastNotice(null)} />
    </div>
  );
};
