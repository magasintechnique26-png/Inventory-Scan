/**
 * @fileoverview Vue dédiée à l'impression d'étiquettes Zebra.
 * Permet de filtrer les articles par rayon/emplacement et code/désignation, de sélectionner
 * un lot avec quantité d'étiquettes par produit, de choisir le format et le type de code,
 * de prévisualiser l'étiquette en temps réel puis de générer l'impression, le PDF, l'Excel
 * ou le flux ZPL.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { apiClient } from '../../services/apiClient';
import {
  DEFAULT_ZEBRA_PRINT_PREFERENCES,
  loadZebraPrintPreferences,
  resetZebraPrintPreferences,
  saveZebraPrintPreferences,
  ZebraPrintPreferences,
} from '../../services/zebraPreferencesService';
import {
  buildZebraFileStamp,
  buildZebraLabel,
  buildZebraLabelCopies,
  buildZplJob,
  clampZebraAdvancedSettings,
  compareZebraLabelItems,
  DEFAULT_ZEBRA_ADVANCED_SETTINGS,
  downloadZebraPdf,
  downloadZebraZpl,
  exportZebraLabelsXlsx,
  generateZebraLabelsPdf,
  getZebraCodeType,
  getZebraLabelFormat,
  printZebraLabels,
  renderZebraLabelSvg,
  resolveZebraLabelFormat,
  ZEBRA_CODE_TYPES,
  ZEBRA_LABEL_FORMATS,
  ZebraAdvancedSettings,
  ZebraCodeTypeId,
  ZebraLabelBuildOptions,
  ZebraLabelFormatId,
  ZebraLabelSourceItem,
  ZebraRenderedLabel,
} from '../../services/zebraLabelService';
import { ProductBarcode, StockReference } from '../../types/inventory';
import { normalizeSearchText } from '../../utils/hybridSearch';
import { copyTextToClipboard } from '../../utils/tableUtils';
import { CopyToast, ToastNotice } from '../common/CopyToast';

/** Propriétés de la vue d'impression d'étiquettes Zebra. */
export interface ZebraPrintViewProps {
  /** Références articles disponibles en base. */
  references: StockReference[];
  /** Codes-barres associés aux références. */
  barcodes: ProductBarcode[];
}

/** Ligne article enrichie pour la liste d'impression. */
interface ZebraPrintRow {
  id: string;
  emplacement: string;
  codeArticle: string;
  designation: string;
  barcode: string;
  stockTheorique: number;
  searchText: string;
}

type ZebraBusyAction = 'test' | 'batch' | 'preview-print' | 'pdf' | 'excel' | null;

const ZEBRA_PAGE_SIZES = [10, 25, 50, 100] as const;
const MAX_ZEBRA_BATCH_LABELS = 2000;
const MAX_ZPL_PREVIEW_CHARS = 6000;
const MAX_PREVIEW_THUMBNAILS = 24;
const MAX_VISIBLE_SELECTED_LOCATIONS = 4;

function resolveQuantity(quantities: Record<string, number>, id: string): number {
  const value = quantities[id];
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(999, Math.round(value)));
}

const ZEBRA_PRINTER_KEYWORDS = [
  'zebra',
  'zpl',
  'zd',
  'gk',
  'gc',
  'gx',
  'zt',
  'codebarre',
  'code-barre',
  'barcode',
  'label',
  'etiquette',
  'étiquette',
] as const;

/** Détecte un nom d'imprimante Zebra / code-barres (insensible à la casse). */
export function isZebraOrBarcodePrinter(printerName: string): boolean {
  const normalized = printerName.trim().toLocaleLowerCase('fr-FR');
  if (!normalized) return false;
  return ZEBRA_PRINTER_KEYWORDS.some((keyword) => normalized.includes(keyword));
}

/**
 * Priorité de sélection : imprimante sauvegardée encore présente, sinon
 * imprimante Zebra / code-barres détectée, sinon imprimante par défaut système.
 */
export function selectPreferredPrinter(
  printers: readonly string[],
  defaultPrinter: string,
  savedPrinter: string
): string {
  if (savedPrinter && printers.includes(savedPrinter)) {
    return savedPrinter;
  }
  const detectedPrinter = printers.find((name) => isZebraOrBarcodePrinter(name));
  if (detectedPrinter) return detectedPrinter;
  if (defaultPrinter && printers.includes(defaultPrinter)) {
    return defaultPrinter;
  }
  return printers[0] ?? '';
}

interface ZebraPrintFeedback {
  kind: 'success' | 'error';
  title: string;
  detail?: string;
}

function toSourceItem(row: ZebraPrintRow, copies: number): ZebraLabelSourceItem {
  return {
    id: row.id,
    emplacement: row.emplacement,
    codeArticle: row.codeArticle,
    designation: row.designation,
    barcode: row.barcode,
    copies,
    stockTheorique: row.stockTheorique,
  };
}

function waitForUiPaint(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 30);
  });
}

/**
 * Vue complète « Impression Étiquettes Zebra » : liste de produits sélectionnables,
 * aperçu temps réel et génération d'impression / PDF / Excel / ZPL.
 */
export const ZebraPrintView: React.FC<ZebraPrintViewProps> = ({
  references,
  barcodes,
}) => {
  const rows = useMemo<ZebraPrintRow[]>(() => {
    const barcodesByRefId = new Map<string, ProductBarcode[]>();
    const barcodesByCode = new Map<string, ProductBarcode[]>();

    for (const barcode of barcodes) {
      const byId = barcodesByRefId.get(barcode.ref_id);
      if (byId) {
        byId.push(barcode);
      } else {
        barcodesByRefId.set(barcode.ref_id, [barcode]);
      }
      const codeKey = normalizeSearchText(barcode.code_article);
      const byCode = barcodesByCode.get(codeKey);
      if (byCode) {
        byCode.push(barcode);
      } else {
        barcodesByCode.set(codeKey, [barcode]);
      }
    }

    return references
      .map((reference) => {
        const merged = new Map<string, ProductBarcode>();
        const linked = [
          ...(barcodesByRefId.get(reference.id) ?? []),
          ...(barcodesByCode.get(normalizeSearchText(reference.code_article)) ?? []),
        ];
        for (const barcode of linked) {
          merged.set(barcode.id, barcode);
        }
        const sortedBarcodes = Array.from(merged.values()).sort((a, b) => {
          const qtyDiff = a.quantite_colis - b.quantite_colis;
          if (qtyDiff !== 0) return qtyDiff;
          return a.barcode.localeCompare(b.barcode, 'fr');
        });
        const primaryBarcode =
          sortedBarcodes.find((item) => item.barcode.trim())?.barcode ?? '';
        return {
          id: reference.id,
          emplacement: reference.emplacement_defaut || '',
          codeArticle: reference.code_article,
          designation: reference.designation,
          barcode: primaryBarcode,
          stockTheorique: Number.isFinite(reference.stock_theorique)
            ? reference.stock_theorique
            : 0,
          searchText: normalizeSearchText(
            `${reference.code_article} ${reference.designation}`
          ),
        };
      })
      .sort(compareZebraLabelItems);
  }, [references, barcodes]);

  const locations = useMemo<string[]>(
    () =>
      Array.from(new Set(rows.map((row) => row.emplacement).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' })
      ),
    [rows]
  );

  const [initialPreferences] = useState<ZebraPrintPreferences>(() =>
    loadZebraPrintPreferences()
  );
  const [selectedPrinter, setSelectedPrinter] = useState(
    initialPreferences.selectedPrinter
  );
  const [printers, setPrinters] = useState<string[]>([]);
  const [defaultPrinter, setDefaultPrinter] = useState('');
  const [isLoadingPrinters, setIsLoadingPrinters] = useState(false);
  const [printerLoadError, setPrinterLoadError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 120);
  const [selectedLocations, setSelectedLocations] = useState<string[]>([]);
  const [locationQuery, setLocationQuery] = useState('');
  const [isLocationDropdownOpen, setIsLocationDropdownOpen] = useState(false);
  const locationComboboxRef = useRef<HTMLDivElement>(null);
  const locationInputRef = useRef<HTMLInputElement>(null);
  const skipNextLocationFocusOpenRef = useRef(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set<string>());
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(ZEBRA_PAGE_SIZES[0]);
  const [formatId, setFormatId] = useState<ZebraLabelFormatId>(
    initialPreferences.labelFormat
  );
  const [codeTypeId, setCodeTypeId] = useState<ZebraCodeTypeId>(
    initialPreferences.barcodeType
  );
  const [advancedSettings, setAdvancedSettings] = useState<ZebraAdvancedSettings>(() =>
    clampZebraAdvancedSettings({
      ...DEFAULT_ZEBRA_ADVANCED_SETTINGS,
      labelWidthMm: initialPreferences.labelWidthMm,
      labelHeightMm: initialPreferences.labelHeightMm,
      labelHomeX: initialPreferences.offsetX,
      labelHomeY: initialPreferences.offsetY,
      darkness: initialPreferences.zplDarkness,
      speed: initialPreferences.zplSpeed,
      gapDetection: initialPreferences.gapDetection,
      showQuantity: initialPreferences.showQuantity,
    })
  );
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [advancedPreviewMode, setAdvancedPreviewMode] = useState<'zpl' | 'label'>('zpl');
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<ZebraBusyAction>(null);
  const [printFeedback, setPrintFeedback] = useState<ZebraPrintFeedback | null>(null);
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const skipNextPreferenceSaveRef = useRef(false);
  const [preferencesResetToken, setPreferencesResetToken] = useState(0);

  const showToast = useCallback((notice: Omit<ToastNotice, 'id'>) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToastNotice({ id, ...notice });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(
      () => {
        setToastNotice((prev) => (prev?.id === id ? null : prev));
        toastTimerRef.current = null;
      },
      notice.kind === 'warn' ? 5000 : 3200
    );
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const persistPreferences = useCallback(
    (selectedPrinterOverride?: string) => {
      saveZebraPrintPreferences({
        selectedPrinter: selectedPrinterOverride ?? selectedPrinter,
        labelFormat: formatId,
        barcodeType: codeTypeId,
        labelWidthMm: advancedSettings.labelWidthMm,
        labelHeightMm: advancedSettings.labelHeightMm,
        offsetX: advancedSettings.labelHomeX,
        offsetY: advancedSettings.labelHomeY,
        zplDarkness: advancedSettings.darkness,
        zplSpeed: advancedSettings.speed,
        gapDetection: advancedSettings.gapDetection,
        showQuantity: advancedSettings.showQuantity,
      });
    },
    [
      selectedPrinter,
      formatId,
      codeTypeId,
      advancedSettings.labelWidthMm,
      advancedSettings.labelHeightMm,
      advancedSettings.labelHomeX,
      advancedSettings.labelHomeY,
      advancedSettings.darkness,
      advancedSettings.speed,
      advancedSettings.gapDetection,
      advancedSettings.showQuantity,
    ]
  );

  const handlePrinterChange = (nextPrinter: string) => {
    setSelectedPrinter(nextPrinter);
    persistPreferences(nextPrinter);
  };

  const refreshPrinters = useCallback(
    async (announce = false) => {
      setIsLoadingPrinters(true);
      try {
        const response = await apiClient.getPrinters();
        const available = response.printers;
        const defaultName = response.default_printer ?? '';
        setPrinters(available);
        setDefaultPrinter(defaultName);
        setSelectedPrinter((current) =>
          selectPreferredPrinter(available, defaultName, current)
        );
        setPrinterLoadError(null);
        if (announce) {
          showToast({
            kind: 'info',
            title: 'Imprimantes actualisées',
            detail:
              available.length > 0
                ? `${available.length} imprimante${available.length > 1 ? 's' : ''} détectée${
                    available.length > 1 ? 's' : ''
                  }.`
                : 'Aucune imprimante Windows détectée.',
          });
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Erreur inconnue.';
        setPrinterLoadError(message);
        if (announce) {
          showToast({
            kind: 'warn',
            title: 'Liste des imprimantes indisponible',
            detail: message,
          });
        }
      } finally {
        setIsLoadingPrinters(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void refreshPrinters(false);
  }, [refreshPrinters]);

  useEffect(() => {
    if (skipNextPreferenceSaveRef.current) {
      skipNextPreferenceSaveRef.current = false;
      return;
    }
    persistPreferences();
  }, [persistPreferences, preferencesResetToken]);

  const printerOptions = useMemo(() => {
    const options = [...printers];
    if (selectedPrinter && !options.includes(selectedPrinter)) {
      options.unshift(selectedPrinter);
    }
    return options;
  }, [printers, selectedPrinter]);

  const normalizedLocationQuery = useMemo(
    () => normalizeSearchText(locationQuery.trim()),
    [locationQuery]
  );

  const filteredLocationOptions = useMemo(() => {
    const tokens = normalizedLocationQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return locations;
    return locations.filter((location) => {
      const normalizedLocation = normalizeSearchText(location);
      return tokens.every((token) => normalizedLocation.includes(token));
    });
  }, [locations, normalizedLocationQuery]);

  const selectedLocationSet = useMemo(
    () => new Set(selectedLocations),
    [selectedLocations]
  );

  const allFilteredLocationsSelected =
    filteredLocationOptions.length > 0 &&
    filteredLocationOptions.every((location) => selectedLocationSet.has(location));
  const someFilteredLocationsSelected = filteredLocationOptions.some((location) =>
    selectedLocationSet.has(location)
  );

  const visibleSelectedLocations = selectedLocations.slice(0, MAX_VISIBLE_SELECTED_LOCATIONS);
  const hiddenSelectedLocationsCount =
    selectedLocations.length - visibleSelectedLocations.length;

  const toggleLocation = useCallback((location: string) => {
    setSelectedLocations((prev) =>
      prev.includes(location)
        ? prev.filter((item) => item !== location)
        : [...prev, location]
    );
  }, []);

  const removeLocation = useCallback((location: string) => {
    setSelectedLocations((prev) => prev.filter((item) => item !== location));
  }, []);

  const clearLocationFilter = useCallback(() => {
    setSelectedLocations([]);
    setLocationQuery('');
  }, []);

  useEffect(() => {
    if (!isLocationDropdownOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        locationComboboxRef.current &&
        !locationComboboxRef.current.contains(event.target as Node)
      ) {
        setIsLocationDropdownOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isLocationDropdownOpen]);

  const handleLocationComboboxKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !isLocationDropdownOpen) return;
    event.preventDefault();
    event.stopPropagation();
    setIsLocationDropdownOpen(false);
    const input = locationInputRef.current;
    if (input && document.activeElement !== input) {
      skipNextLocationFocusOpenRef.current = true;
      input.focus({ preventScroll: true });
    }
  };

  const normalizedQuery = normalizeSearchText(debouncedSearch.trim());
  const filteredRows = useMemo<ZebraPrintRow[]>(() => {
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const locationTokens = normalizedLocationQuery.split(/\s+/).filter(Boolean);
    const hasLocationFilter = selectedLocationSet.size > 0;
    return rows
      .filter((row) => {
        if (hasLocationFilter && !selectedLocationSet.has(row.emplacement)) {
          return false;
        }
        if (locationTokens.length > 0) {
          const normalizedLocation = normalizeSearchText(row.emplacement);
          if (!locationTokens.every((token) => normalizedLocation.includes(token))) {
            return false;
          }
        }
        if (tokens.length > 0 && !tokens.every((token) => row.searchText.includes(token))) {
          return false;
        }
        return true;
      })
      .sort(compareZebraLabelItems);
  }, [rows, selectedLocationSet, normalizedQuery, normalizedLocationQuery]);

  const handleSelectAllFilteredLocations = () => {
    const nextLocationSet = new Set([...selectedLocations, ...filteredLocationOptions]);
    setSelectedLocations((prev) =>
      Array.from(new Set([...prev, ...filteredLocationOptions])).sort((a, b) =>
        a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' })
      )
    );
    const locationTokens = normalizedLocationQuery.split(/\s+/).filter(Boolean);
    const productTokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const idsToSelect = rows
      .filter((row) => {
        if (!nextLocationSet.has(row.emplacement)) return false;
        if (locationTokens.length > 0) {
          const normalizedLocation = normalizeSearchText(row.emplacement);
          if (!locationTokens.every((token) => normalizedLocation.includes(token))) {
            return false;
          }
        }
        if (
          productTokens.length > 0 &&
          !productTokens.every((token) => row.searchText.includes(token))
        ) {
          return false;
        }
        return true;
      })
      .map((row) => row.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of idsToSelect) next.add(id);
      return next;
    });
  };

  const handleDeselectAllFilteredLocations = () => {
    const removedLocations = new Set(filteredLocationOptions);
    if (removedLocations.size === 0) return;
    setSelectedLocations((prev) =>
      prev.filter((location) => !removedLocations.has(location))
    );
    const idsToRemove = rows
      .filter((row) => removedLocations.has(row.emplacement))
      .map((row) => row.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of idsToRemove) next.delete(id);
      return next;
    });
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, selectedLocations, pageSize, normalizedLocationQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = filteredRows.length === 0 ? 0 : (safePage - 1) * pageSize;
  const paginatedRows = filteredRows.slice(startIndex, startIndex + pageSize);
  const endIndex = Math.min(filteredRows.length, startIndex + pageSize);

  const selectedRows = useMemo(
    () => filteredRows.filter((row) => selectedIds.has(row.id)),
    [filteredRows, selectedIds]
  );
  const selectedCount = selectedRows.length;
  const totalLabels = useMemo(
    () =>
      selectedRows.reduce(
        (sum, row) => sum + resolveQuantity(quantities, row.id),
        0
      ),
    [selectedRows, quantities]
  );

  const allFilteredSelected =
    filteredRows.length > 0 && filteredRows.every((row) => selectedIds.has(row.id));
  const someFilteredSelected = filteredRows.some((row) => selectedIds.has(row.id));

  const handleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const row of filteredRows) {
        next.add(row.id);
      }
      return next;
    });
  };

  const handleDeselectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const row of filteredRows) {
        next.delete(row.id);
      }
      return next;
    });
  };

  const handleToggleRow = (id: string) => {
    setActiveId(id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleQuantityChange = (id: string, rawValue: string) => {
    setActiveId(id);
    const digits = rawValue.replace(/[^0-9]/g, '');
    const parsed = digits ? Number.parseInt(digits, 10) : 1;
    const next = Number.isFinite(parsed) ? Math.max(1, Math.min(999, parsed)) : 1;
    setQuantities((prev) => ({ ...prev, [id]: next }));
  };

  const hasActiveFilter =
    selectedLocations.length > 0 ||
    normalizedLocationQuery.length > 0 ||
    normalizedQuery.length > 0;
  const activeRow = useMemo<ZebraPrintRow | null>(() => {
    const byId = activeId ? rows.find((row) => row.id === activeId) ?? null : null;
    if (!hasActiveFilter) {
      return byId ?? selectedRows[0] ?? filteredRows[0] ?? rows[0] ?? null;
    }
    return (
      filteredRows.find((row) => row.id === activeId) ??
      filteredRows.find((row) => selectedIds.has(row.id)) ??
      filteredRows[0] ??
      byId ??
      rows[0] ??
      null
    );
  }, [activeId, rows, hasActiveFilter, selectedRows, filteredRows, selectedIds]);

  const activeQuantity = activeRow ? resolveQuantity(quantities, activeRow.id) : 1;

  const format = useMemo(() => getZebraLabelFormat(formatId), [formatId]);
  const effectiveFormat = useMemo(
    () => resolveZebraLabelFormat(format, advancedSettings),
    [format, advancedSettings.labelWidthMm, advancedSettings.labelHeightMm]
  );
  const codeType = useMemo(() => getZebraCodeType(codeTypeId), [codeTypeId]);
  const labelOptions = useMemo<ZebraLabelBuildOptions>(
    () => ({
      showQuantity: advancedSettings.showQuantity,
      dpi: advancedSettings.dpi,
    }),
    [advancedSettings.showQuantity, advancedSettings.dpi]
  );

  const activeSourceItem = useMemo<ZebraLabelSourceItem | null>(
    () => (activeRow ? toSourceItem(activeRow, activeQuantity) : null),
    [activeRow, activeQuantity]
  );

  const activeLabel = useMemo<ZebraRenderedLabel | null>(() => {
    if (!activeSourceItem) return null;
    return buildZebraLabel(activeSourceItem, effectiveFormat, codeType, labelOptions);
  }, [activeSourceItem, effectiveFormat, codeType, labelOptions]);

  const batchSourceItems = useMemo<ZebraLabelSourceItem[]>(
    () =>
      selectedRows.map((row) =>
        toSourceItem(row, resolveQuantity(quantities, row.id))
      ),
    [selectedRows, quantities]
  );

  const exportSourceItems = useMemo<ZebraLabelSourceItem[]>(() => {
    if (batchSourceItems.length > 0) return batchSourceItems;
    return activeSourceItem ? [activeSourceItem] : [];
  }, [batchSourceItems, activeSourceItem]);

  const exportLabelCount = useMemo(
    () => exportSourceItems.reduce((sum, item) => sum + item.copies, 0),
    [exportSourceItems]
  );
  const exportUsesSelection = batchSourceItems.length > 0;

  const zplLabels = useMemo<ZebraRenderedLabel[]>(() => {
    if (!isAdvancedOpen) return [];
    const estimatedCount = exportSourceItems.reduce((sum, item) => sum + item.copies, 0);
    if (estimatedCount === 0 || estimatedCount > MAX_ZEBRA_BATCH_LABELS) {
      return [];
    }
    return buildZebraLabelCopies(
      exportSourceItems,
      effectiveFormat,
      codeType,
      labelOptions
    );
  }, [isAdvancedOpen, exportSourceItems, effectiveFormat, codeType, labelOptions]);

  const previewModalLabels = useMemo<ZebraRenderedLabel[]>(() => {
    if (!isPreviewOpen) return [];
    const previews: ZebraRenderedLabel[] = [];
    let remaining = MAX_PREVIEW_THUMBNAILS;
    for (const item of exportSourceItems) {
      if (remaining <= 0) break;
      const boundedItem: ZebraLabelSourceItem = {
        ...item,
        copies: Math.min(item.copies, remaining),
      };
      const rendered = buildZebraLabelCopies(
        [boundedItem],
        effectiveFormat,
        codeType,
        labelOptions
      );
      previews.push(...rendered);
      remaining -= rendered.length;
    }
    return previews;
  }, [isPreviewOpen, exportSourceItems, effectiveFormat, codeType, labelOptions]);

  const zplJobText = useMemo(
    () => (zplLabels.length > 0 ? buildZplJob(zplLabels, advancedSettings) : ''),
    [zplLabels, advancedSettings]
  );

  const zplDisplayText = useMemo(() => {
    if (!zplJobText) return '';
    if (zplJobText.length <= MAX_ZPL_PREVIEW_CHARS) return zplJobText;
    return `${zplJobText.slice(0, MAX_ZPL_PREVIEW_CHARS)}\n... (${zplLabels.length} étiquettes au total)`;
  }, [zplJobText, zplLabels.length]);

  const isBusy = busyAction !== null;

  const handlePrintTest = async () => {
    if (isBusy || !activeRow) return;
    setBusyAction('test');
    setPrintFeedback(null);
    try {
      await waitForUiPaint();
      const labels = buildZebraLabelCopies(
        [toSourceItem(activeRow, 1)],
        effectiveFormat,
        codeType,
        labelOptions
      );
      printZebraLabels(labels, 'Test étiquette Zebra', selectedPrinter);
      const detail = `1 étiquette — ${format.label} — ${advancedSettings.dpi} DPI${
        selectedPrinter ? ` — ${selectedPrinter}` : ' — imprimante par défaut système'
      }.`;
      setPrintFeedback({
        kind: 'success',
        title: 'Impression test envoyée',
        detail,
      });
      showToast({
        kind: 'info',
        title: 'Impression test envoyée',
        detail,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erreur inconnue.';
      setPrintFeedback({
        kind: 'error',
        title: 'Impression test impossible',
        detail: message,
      });
      showToast({
        kind: 'warn',
        title: 'Impression test impossible',
        detail: message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrintBatch = async () => {
    if (isBusy || selectedCount === 0) return;
    if (totalLabels > MAX_ZEBRA_BATCH_LABELS) {
      const detail = `Limitez le lot à ${MAX_ZEBRA_BATCH_LABELS} étiquettes maximum (${totalLabels} demandées).`;
      setPrintFeedback({
        kind: 'error',
        title: 'Impression du lot impossible',
        detail,
      });
      showToast({
        kind: 'warn',
        title: 'Lot trop volumineux',
        detail,
      });
      return;
    }
    setBusyAction('batch');
    setPrintFeedback(null);
    try {
      await waitForUiPaint();
      const labels = buildZebraLabelCopies(
        batchSourceItems,
        effectiveFormat,
        codeType,
        labelOptions
      );
      printZebraLabels(
        labels,
        `Lot étiquettes Zebra (${labels.length})`,
        selectedPrinter
      );
      const detail = `${labels.length} étiquette${
        labels.length > 1 ? 's' : ''
      } — ${format.label} — ${advancedSettings.dpi} DPI${
        selectedPrinter ? ` — ${selectedPrinter}` : ' — imprimante par défaut système'
      }.`;
      setPrintFeedback({
        kind: 'success',
        title: 'Impression du lot envoyée',
        detail,
      });
      showToast({
        kind: 'info',
        title: `Impression du lot envoyée (${labels.length} étiquette${
          labels.length > 1 ? 's' : ''
        })`,
        detail,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erreur inconnue.';
      setPrintFeedback({
        kind: 'error',
        title: 'Impression du lot impossible',
        detail: message,
      });
      showToast({
        kind: 'warn',
        title: 'Impression du lot impossible',
        detail: message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPreview = () => {
    if (exportSourceItems.length === 0) return;
    if (exportLabelCount > MAX_ZEBRA_BATCH_LABELS) {
      showToast({
        kind: 'warn',
        title: 'Lot trop volumineux',
        detail: `Limitez l'aperçu à ${MAX_ZEBRA_BATCH_LABELS} étiquettes maximum (${exportLabelCount} demandées).`,
      });
      return;
    }
    setIsPreviewOpen(true);
  };

  const handlePrintFromPreview = async () => {
    if (isBusy || exportSourceItems.length === 0) return;
    if (exportLabelCount > MAX_ZEBRA_BATCH_LABELS) {
      const detail = `Limitez le lot à ${MAX_ZEBRA_BATCH_LABELS} étiquettes maximum (${exportLabelCount} demandées).`;
      setPrintFeedback({
        kind: 'error',
        title: 'Impression du lot impossible',
        detail,
      });
      showToast({
        kind: 'warn',
        title: 'Lot trop volumineux',
        detail,
      });
      return;
    }
    setBusyAction('preview-print');
    setPrintFeedback(null);
    try {
      await waitForUiPaint();
      const labels = buildZebraLabelCopies(
        exportSourceItems,
        effectiveFormat,
        codeType,
        labelOptions
      );
      printZebraLabels(
        labels,
        `Impression étiquettes Zebra (${labels.length})`,
        selectedPrinter
      );
      const detail = `${labels.length} étiquette${
        labels.length > 1 ? 's' : ''
      } — ${format.label} — ${advancedSettings.dpi} DPI${
        selectedPrinter ? ` — ${selectedPrinter}` : ' — imprimante par défaut système'
      }.`;
      setPrintFeedback({
        kind: 'success',
        title: 'Impression du lot envoyée',
        detail,
      });
      showToast({
        kind: 'info',
        title: `Impression du lot envoyée (${labels.length} étiquette${
          labels.length > 1 ? 's' : ''
        })`,
        detail,
      });
      setIsPreviewOpen(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erreur inconnue.';
      setPrintFeedback({
        kind: 'error',
        title: 'Impression du lot impossible',
        detail: message,
      });
      showToast({
        kind: 'warn',
        title: 'Impression du lot impossible',
        detail: message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdvancedChange = (patch: Partial<ZebraAdvancedSettings>) => {
    setAdvancedSettings((prev) => clampZebraAdvancedSettings({ ...prev, ...patch }));
  };

  const handleFormatChange = (nextFormatId: ZebraLabelFormatId) => {
    const preset = getZebraLabelFormat(nextFormatId);
    setFormatId(nextFormatId);
    setAdvancedSettings((prev) =>
      clampZebraAdvancedSettings({
        ...prev,
        labelWidthMm: preset.widthMm,
        labelHeightMm: preset.heightMm,
      })
    );
  };

  const handleResetPreferences = () => {
    skipNextPreferenceSaveRef.current = true;
    resetZebraPrintPreferences();
    setSelectedPrinter(selectPreferredPrinter(printers, defaultPrinter, ''));
    setFormatId(DEFAULT_ZEBRA_PRINT_PREFERENCES.labelFormat);
    setCodeTypeId(DEFAULT_ZEBRA_PRINT_PREFERENCES.barcodeType);
    setAdvancedSettings({ ...DEFAULT_ZEBRA_ADVANCED_SETTINGS });
    setPreferencesResetToken((token) => token + 1);
    showToast({
      kind: 'info',
      title: 'Options Zebra réinitialisées',
      detail:
        'Format 50 x 30 mm, Code 128, contraste 22 et vitesse 2 ips restaurés par défaut.',
    });
  };

  const handleCopyZpl = async () => {
    if (!zplJobText) return;
    const copied = await copyTextToClipboard(zplJobText);
    if (copied) {
      showToast({
        kind: 'copy',
        title: 'Flux ZPL copié',
        detail: `${zplLabels.length} étiquette${zplLabels.length > 1 ? 's' : ''}`,
      });
    } else {
      showToast({
        kind: 'warn',
        title: 'Copie impossible',
        detail: 'Le presse-papiers est indisponible dans ce contexte.',
      });
    }
  };

  const handleDownloadZpl = () => {
    if (!zplJobText) return;
    const filename = `etiquettes_zebra_${zplLabels.length}_${buildZebraFileStamp()}.zpl`;
    downloadZebraZpl(zplJobText, filename);
    showToast({
      kind: 'info',
      title: 'Flux ZPL téléchargé',
      detail: `${filename} — ${advancedSettings.dpi} DPI.`,
    });
  };

  const handleDownloadPdf = async () => {
    if (isBusy || exportSourceItems.length === 0) return;
    if (exportLabelCount > MAX_ZEBRA_BATCH_LABELS) {
      showToast({
        kind: 'warn',
        title: 'Lot trop volumineux',
        detail: `Limitez l'export à ${MAX_ZEBRA_BATCH_LABELS} étiquettes maximum (${exportLabelCount} demandées).`,
      });
      return;
    }
    setBusyAction('pdf');
    try {
      await waitForUiPaint();
      const labels = buildZebraLabelCopies(
        exportSourceItems,
        effectiveFormat,
        codeType,
        labelOptions
      );
      const blob = generateZebraLabelsPdf(labels);
      const filename = `etiquettes_zebra_${labels.length}_${buildZebraFileStamp()}.pdf`;
      downloadZebraPdf(blob, filename);
      showToast({
        kind: 'info',
        title: 'PDF d’étiquettes généré',
        detail: `${filename} — ${format.label}.`,
      });
    } catch (error) {
      showToast({
        kind: 'warn',
        title: 'Génération PDF impossible',
        detail: error instanceof Error ? error.message : 'Erreur inconnue.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadExcel = async () => {
    if (isBusy || exportSourceItems.length === 0) return;
    if (exportLabelCount > MAX_ZEBRA_BATCH_LABELS) {
      showToast({
        kind: 'warn',
        title: 'Lot trop volumineux',
        detail: `Limitez l'export à ${MAX_ZEBRA_BATCH_LABELS} étiquettes maximum (${exportLabelCount} demandées).`,
      });
      return;
    }
    setBusyAction('excel');
    try {
      await waitForUiPaint();
      const filename = `etiquettes_zebra_${exportLabelCount}_${buildZebraFileStamp()}.xlsx`;
      await exportZebraLabelsXlsx(filename, exportSourceItems);
      showToast({
        kind: 'info',
        title: 'Export Excel généré',
        detail: `${filename} — ${exportSourceItems.length} article(s), ${exportLabelCount} étiquette(s).`,
      });
    } catch (error) {
      showToast({
        kind: 'warn',
        title: 'Génération Excel impossible',
        detail: error instanceof Error ? error.message : 'Erreur inconnue.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const advancedPreviewLabel = zplLabels[0] ?? activeLabel;

  return (
    <div className="zebra-print-view space-y-5">
      {/* En-tête de la vue */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 pb-4 border-b border-border-hairline">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            Impression Étiquettes Zebra
          </h1>
          <p className="text-sm text-ink mt-1">
            Impression en lot d'étiquettes articles et codes-barres par rayon ou sélection
            multiple
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3 xl:gap-5 shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0 rounded-lg border border-border-hairline bg-surface px-3 py-2">
            <Printer className="w-4 h-4 text-ink shrink-0" />
            <label
              htmlFor="zebra-printer-select"
              className="text-xs text-ink whitespace-nowrap"
            >
              Imprimante :
            </label>
            <select
              id="zebra-printer-select"
              value={selectedPrinter}
              onChange={(event) => handlePrinterChange(event.target.value)}
              disabled={isLoadingPrinters}
              aria-label="Sélectionner l'imprimante Windows"
              title={printerLoadError ?? undefined}
              className="max-w-[220px] min-w-[160px] px-2 py-1 text-xs font-medium bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {printerOptions.length === 0 ? (
                <option value="">
                  {isLoadingPrinters
                    ? 'Recherche des imprimantes…'
                    : 'Aucune imprimante détectée'}
                </option>
              ) : (
                printerOptions.map((printerName) => (
                  <option key={printerName} value={printerName}>
                    {printerName}
                    {printerName === defaultPrinter ? ' (par défaut)' : ''}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              onClick={() => void refreshPrinters(true)}
              disabled={isLoadingPrinters}
              title="Actualiser la liste des imprimantes Windows"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isLoadingPrinters ? 'animate-spin' : ''}`}
              />
              <span>Actualiser</span>
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <Info
              className={`w-4 h-4 shrink-0 ${
                isBusy ? 'text-warning-ink' : 'text-ink'
              }`}
            />
            <div>
              <div className="text-[11px] text-ink">Statut matériel :</div>
              <div
                className="text-xs font-medium text-ink"
                title="Aucune remontée d'état matérielle n'est disponible : le statut n'est pas inventé."
              >
                {isBusy ? 'Génération en cours…' : 'Non lu (non interrogé)'}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Panneau gauche : liste des produits et sélection en lot */}
        <section className="xl:col-span-8 bg-surface border border-border-hairline rounded-xl p-5 space-y-4 min-w-0">
          <h2 className="text-base font-semibold text-ink">
            1. Sélection des Produits
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="block space-y-1.5">
              <label
                htmlFor="zebra-location-filter"
                className="block text-xs font-medium text-ink"
              >
                Filtrer par Rayon / Emplacement
              </label>
              <div
                ref={locationComboboxRef}
                className="relative"
                onKeyDown={handleLocationComboboxKeyDown}
              >
                <div className="relative">
                  <Search className="w-4 h-4 text-ink absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={locationInputRef}
                    id="zebra-location-filter"
                    type="text"
                    role="combobox"
                    aria-expanded={isLocationDropdownOpen}
                    aria-controls="zebra-location-listbox"
                    aria-autocomplete="list"
                    aria-haspopup="listbox"
                    autoComplete="off"
                    value={locationQuery}
                    onFocus={() => {
                      if (skipNextLocationFocusOpenRef.current) {
                        skipNextLocationFocusOpenRef.current = false;
                        return;
                      }
                      setIsLocationDropdownOpen(true);
                    }}
                    onChange={(event) => {
                      setLocationQuery(event.target.value);
                      setIsLocationDropdownOpen(true);
                    }}
                    placeholder={
                      selectedLocations.length > 0
                        ? `${selectedLocations.length} emplacement${
                            selectedLocations.length > 1 ? 's' : ''
                          } sélectionné${
                            selectedLocations.length > 1 ? 's' : ''
                          } — rechercher…`
                        : 'Rechercher un rayon / emplacement…'
                    }
                    className="w-full pl-9 pr-9 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink focus:bg-surface focus:outline-none focus:border-primary"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const nextOpen = !isLocationDropdownOpen;
                      setIsLocationDropdownOpen(nextOpen);
                      if (nextOpen) {
                        locationInputRef.current?.focus({ preventScroll: true });
                      }
                    }}
                    aria-label={
                      isLocationDropdownOpen
                        ? 'Fermer la liste des emplacements'
                        : 'Afficher la liste des emplacements'
                    }
                    aria-expanded={isLocationDropdownOpen}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-ink hover:text-ink rounded cursor-pointer"
                  >
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${
                        isLocationDropdownOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>

                {isLocationDropdownOpen && (
                  <div className="absolute left-0 right-0 z-30 mt-1 rounded-md border border-border-hairline bg-surface shadow-lg overflow-hidden">
                    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border-hairline bg-surface-subtle/60">
                      <span className="text-[11px] font-medium text-ink tabular-nums">
                        {selectedLocations.length > 0
                          ? `${selectedLocations.length} sélectionné${
                              selectedLocations.length > 1 ? 's' : ''
                            }`
                          : `${filteredLocationOptions.length} emplacement${
                              filteredLocationOptions.length > 1 ? 's' : ''
                            }`}
                      </span>
                      <button
                        type="button"
                        onClick={clearLocationFilter}
                        disabled={
                          selectedLocations.length === 0 && locationQuery.length === 0
                        }
                        title="Revenir à tous les emplacements"
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <X className="w-3 h-3" />
                        <span>Tout effacer</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-border-hairline bg-surface-subtle/40">
                      <button
                        type="button"
                        onClick={handleSelectAllFilteredLocations}
                        disabled={filteredLocationOptions.length === 0}
                        aria-pressed={allFilteredLocationsSelected}
                        title="Cocher tous les rayons correspondant à la recherche et sélectionner leurs produits"
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <Check className="w-3 h-3" />
                        <span>
                          Tout sélectionner les rayons (filtrés :{' '}
                          {filteredLocationOptions.length})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDeselectAllFilteredLocations}
                        disabled={!someFilteredLocationsSelected}
                        title="Décocher tous les rayons correspondant à la recherche et retirer leurs produits"
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <Square className="w-3 h-3" />
                        <span>
                          Tout désélectionner les rayons (filtrés :{' '}
                          {filteredLocationOptions.length})
                        </span>
                      </button>
                    </div>

                    <div
                      id="zebra-location-listbox"
                      role="listbox"
                      aria-multiselectable="true"
                      aria-label="Rayons et emplacements"
                      className="max-h-56 overflow-y-auto py-1"
                    >
                      {filteredLocationOptions.length === 0 ? (
                        <div className="px-3 py-3 text-xs text-ink">
                          Aucun emplacement ne correspond à « {locationQuery.trim()} ».
                        </div>
                      ) : (
                        filteredLocationOptions.map((location) => {
                          const checked = selectedLocations.includes(location);
                          return (
                            <label
                              key={location}
                              role="option"
                              aria-selected={checked}
                              className={`flex items-center gap-2.5 px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                                checked
                                  ? 'bg-primary/5 text-ink'
                                  : 'text-ink hover:bg-surface-subtle/60'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleLocation(location)}
                                className="w-4 h-4 shrink-0 rounded border-border-hairline accent-[var(--app-primary)] cursor-pointer"
                              />
                              <span className="font-mono break-all">{location}</span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {selectedLocations.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {visibleSelectedLocations.map((location) => (
                      <span
                        key={location}
                        className="inline-flex items-center gap-1 max-w-full pl-2 pr-1 py-0.5 rounded border border-border-hairline bg-surface-subtle text-[11px] font-mono text-ink"
                      >
                        <span className="truncate max-w-[160px]" title={location}>
                          {location}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeLocation(location)}
                          aria-label={`Retirer l'emplacement ${location}`}
                          title={`Retirer ${location}`}
                          className="p-0.5 rounded hover:bg-surface text-ink hover:text-ink cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    {hiddenSelectedLocationsCount > 0 && (
                      <span
                        title={selectedLocations
                          .slice(MAX_VISIBLE_SELECTED_LOCATIONS)
                          .join(', ')}
                        className="inline-flex items-center px-2 py-0.5 rounded border border-border-hairline bg-surface-subtle text-[11px] font-medium text-ink tabular-nums"
                      >
                        +{hiddenSelectedLocationsCount} autre
                        {hiddenSelectedLocationsCount > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-ink">
                Recherche Code Article / Désignation
              </span>
              <div className="relative">
                <Search className="w-4 h-4 text-ink absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="Rechercher un code article ou une désignation…"
                  className="w-full pl-9 pr-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink focus:bg-surface focus:outline-none focus:border-primary"
                />
              </div>
            </label>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleSelectAllFiltered}
                  disabled={filteredRows.length === 0 || allFilteredSelected}
                  title="Agit sur le résultat filtré (toutes les pages), pas uniquement sur la page courante."
                  className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium tabular-nums rounded-md border border-primary/50 bg-surface text-ink hover:bg-primary/10 disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Tout sélectionner (filtrés : {filteredRows.length})</span>
                </button>
                <button
                  type="button"
                  onClick={handleDeselectAllFiltered}
                  disabled={!someFilteredSelected}
                  title="Agit sur le résultat filtré (toutes les pages), pas uniquement sur la page courante."
                  className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium tabular-nums rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Tout désélectionner (filtrés : {filteredRows.length})</span>
                </button>
              </div>
              <p className="text-[11px] text-ink">
                Les boutons de sélection en lot agissent sur le résultat filtré (toutes les
                pages), pas uniquement sur la page courante.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center px-3 py-1.5 rounded-md border border-border-hairline bg-surface-subtle text-xs text-ink tabular-nums whitespace-nowrap">
                Sélectionnés :
                <strong className="mx-1 text-ink">
                  {selectedCount} / {rows.length}
                </strong>
                produits
              </span>
              <span className="inline-flex items-center px-3 py-1.5 rounded-md border border-border-hairline bg-surface-subtle text-xs text-ink tabular-nums whitespace-nowrap">
                Total étiquettes :
                <strong className="mx-1 text-ink">{totalLabels}</strong>
              </span>
            </div>
          </div>

          <div className="border border-border-hairline rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-[520px] overflow-y-auto [scrollbar-gutter:stable]">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-surface-subtle">
                  <tr className="border-b border-border-hairline text-xs text-ink">
                    <th className="w-10 px-3 py-3">
                      <span className="sr-only">Sélection</span>
                    </th>
                    <th className="px-3 py-3 font-semibold">Rayon / Emplacement</th>
                    <th className="px-3 py-3 font-semibold">Code Article</th>
                    <th className="px-3 py-3 font-semibold">Désignation</th>
                    <th className="px-3 py-3 font-semibold">Code-Barres</th>
                    <th className="px-3 py-3 font-semibold text-center">Qté Étiquettes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline/70">
                  {paginatedRows.map((row) => {
                    const selected = selectedIds.has(row.id);
                    const isActive = activeRow?.id === row.id;
                    const qty = resolveQuantity(quantities, row.id);
                    return (
                      <tr
                        key={row.id}
                        onClick={() => setActiveId(row.id)}
                        className={`cursor-pointer transition-colors ${
                          isActive ? 'bg-primary/5' : 'hover:bg-surface-subtle/60'
                        }`}
                      >
                        <td className="px-3 py-2.5 align-middle">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => handleToggleRow(row.id)}
                            onClick={(event) => event.stopPropagation()}
                            aria-label={`Sélectionner ${row.codeArticle}`}
                            className="w-4 h-4 rounded border-border-hairline accent-[var(--app-primary)] cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-middle text-xs font-mono text-ink whitespace-nowrap">
                          {row.emplacement || '—'}
                        </td>
                        <td className="px-3 py-2.5 align-middle text-xs font-mono font-semibold text-ink whitespace-nowrap">
                          {row.codeArticle}
                        </td>
                        <td className="px-3 py-2.5 align-middle text-xs text-ink min-w-[180px] whitespace-normal break-words">
                          {row.designation || '—'}
                        </td>
                        <td className="px-3 py-2.5 align-middle text-xs font-mono font-medium text-ink whitespace-nowrap">
                          {row.barcode || '—'}
                        </td>
                        <td className="px-3 py-2.5 align-middle">
                          <input
                            type="number"
                            min={1}
                            max={999}
                            step={1}
                            value={qty}
                            onFocus={(event) => event.currentTarget.select()}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) =>
                              handleQuantityChange(row.id, event.target.value)
                            }
                            aria-label={`Quantité d'étiquettes pour ${row.codeArticle}`}
                            className="w-20 px-2 py-1 text-xs font-mono text-center bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {paginatedRows.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-10 text-center text-sm text-ink"
                      >
                        Aucun produit ne correspond aux filtres sélectionnés.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-border-hairline bg-surface-subtle/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-ink">
              <div className="tabular-nums">
                {filteredRows.length === 0 ? (
                  <>
                    Aucun produit affiché • {selectedCount} sélectionnés ({totalLabels}{' '}
                    étiquettes)
                  </>
                ) : (
                  <>
                    Affichage{' '}
                    <strong className="text-ink">
                      {startIndex + 1}-{endIndex}
                    </strong>{' '}
                    sur <strong className="text-ink">{filteredRows.length}</strong> produits •{' '}
                    <strong className="text-ink">{selectedCount}</strong> sélectionnés (
                    {totalLabels} étiquettes)
                  </>
                )}
              </div>

              <div className="flex items-center gap-2 self-end sm:self-auto">
                <select
                  value={pageSize}
                  onChange={(event) => setPageSize(Number(event.target.value))}
                  aria-label="Produits par page"
                  className="px-1.5 py-1 text-xs font-mono bg-surface border border-border-hairline rounded text-ink focus:outline-none focus:border-primary cursor-pointer"
                >
                  {ZEBRA_PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} / page
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setCurrentPage(1)}
                  disabled={safePage <= 1}
                  title="Première page"
                  aria-label="Aller à la première page"
                  className="p-1.5 rounded border border-border-hairline bg-surface text-ink hover:text-ink disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronsLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                  disabled={safePage <= 1}
                  title="Page précédente"
                  aria-label="Page précédente"
                  className="p-1.5 rounded border border-border-hairline bg-surface text-ink hover:text-ink disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="mx-1 tabular-nums whitespace-nowrap">
                  Page {safePage} de {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
                  disabled={safePage >= totalPages}
                  title="Page suivante"
                  aria-label="Page suivante"
                  className="p-1.5 rounded border border-border-hairline bg-surface text-ink hover:text-ink disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={safePage >= totalPages}
                  title="Dernière page"
                  aria-label="Aller à la dernière page"
                  className="p-1.5 rounded border border-border-hairline bg-surface text-ink hover:text-ink disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronsRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          <div className="pt-1 space-y-2 border-t border-border-hairline">
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={handleOpenPreview}
                disabled={exportSourceItems.length === 0 || isBusy}
                className="zebra-accent-btn inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-md bg-secondary text-secondary-fg disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Aperçu &amp; Imprimer</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadPdf()}
                disabled={exportSourceItems.length === 0 || isBusy}
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                {busyAction === 'pdf' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileText className="w-3.5 h-3.5" />
                )}
                <span>Exporter PDF</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadExcel()}
                disabled={exportSourceItems.length === 0 || isBusy}
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                {busyAction === 'excel' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                )}
                <span>Exporter Excel</span>
              </button>
              <button
                type="button"
                onClick={() => setIsAdvancedOpen(true)}
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle transition-colors cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Plus d'options</span>
              </button>
            </div>
            <p className="text-[11px] text-ink">
              L'aperçu et les exports portent sur le lot sélectionné ({exportUsesSelection
                ? `${selectedCount} article(s)`
                : 'aucune sélection : produit actif'}
              ) — {exportLabelCount} étiquette{exportLabelCount > 1 ? 's' : ''}.
            </p>
          </div>
        </section>

        {/* Panneau droit : format, aperçu et actions d'impression */}
        <aside className="xl:col-span-4 bg-surface border border-border-hairline rounded-xl p-5 space-y-4 min-w-0">
          <h2 className="text-base font-semibold text-ink">
            2. Format &amp; Aperçu
          </h2>

          <div className="space-y-1.5">
            <label
              htmlFor="zebra-label-format"
              className="block text-xs font-medium text-ink"
            >
              Format d'étiquette
            </label>
            <select
              id="zebra-label-format"
              value={formatId}
              onChange={(event) =>
                handleFormatChange(event.target.value as ZebraLabelFormatId)
              }
              className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
            >
              {ZEBRA_LABEL_FORMATS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="zebra-code-type"
              className="block text-xs font-medium text-ink"
            >
              Type de code-barres
            </label>
            <select
              id="zebra-code-type"
              value={codeTypeId}
              onChange={(event) =>
                setCodeTypeId(event.target.value as ZebraCodeTypeId)
              }
              className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
            >
              {ZEBRA_CODE_TYPES.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-lg border border-border-hairline bg-surface-subtle/60 p-4 flex items-center justify-center min-h-[200px]">
            {activeLabel ? (
              <div
                className="w-full max-w-[330px] rounded-lg overflow-hidden shadow-lg ring-1 ring-black bg-white text-center"
                style={{
                  aspectRatio: `${activeLabel.widthMm} / ${activeLabel.heightMm}`,
                  textAlign: 'center',
                }}
                title={`${activeLabel.designationText} — ${activeLabel.codeText} — ${activeLabel.footerText}`}
                dangerouslySetInnerHTML={{
                  __html: renderZebraLabelSvg(activeLabel),
                }}
              />
            ) : (
              <div className="text-center text-xs text-ink px-4 py-8">
                <Printer className="w-6 h-6 mx-auto mb-2 opacity-50" />
                Aucun article disponible pour l'aperçu.
              </div>
            )}
          </div>

          {activeRow && activeLabel && (
            <div className="rounded-lg border border-border-hairline bg-surface-subtle/50 p-3 space-y-2 text-xs">
              <div className="font-semibold text-ink break-words">
                {activeRow.designation || '—'}
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                <div className="min-w-0">
                  <dt className="text-ink">Rayon / Emplacement</dt>
                  <dd className="font-mono text-ink break-all">
                    {activeRow.emplacement || '—'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink">Code Article</dt>
                  <dd className="font-mono font-semibold text-ink break-all">
                    {activeRow.codeArticle}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink">Code-barres / EAN</dt>
                  <dd className="font-mono text-ink break-all">
                    {activeRow.barcode || '—'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink">Quantité (Qté)</dt>
                  <dd className="font-mono text-ink">x{activeQuantity}</dd>
                </div>
              </dl>
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink border-t border-border-hairline pt-2 tabular-nums">
                <span>
                  {activeLabel.widthMm} × {activeLabel.heightMm} mm
                </span>
                <span>
                  Désignation : {activeLabel.designationLines.length} ligne
                  {activeLabel.designationLines.length > 1 ? 's' : ''}
                </span>
              </div>
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={() => setIsAdvancedOpen(true)}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle transition-colors cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>
                Options avancées Zebra ({advancedSettings.dpi} DPI — ZPL / étiquette)
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handlePrintTest()}
              disabled={!activeRow || isBusy}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {busyAction === 'test' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Printer className="w-3.5 h-3.5" />
              )}
              <span>Imprimer test (1 étiquette)</span>
            </button>

            <button
              type="button"
              onClick={() => void handlePrintBatch()}
              disabled={selectedCount === 0 || isBusy}
              className="zebra-accent-btn w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-semibold rounded-md bg-secondary text-secondary-fg disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {busyAction === 'batch' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Printer className="w-4 h-4" />
              )}
              <span className="tabular-nums">
                Imprimer le lot ({totalLabels} étiquette
                {totalLabels > 1 ? 's' : ''})
              </span>
            </button>

            {printFeedback && (
              <div
                role={printFeedback.kind === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={`rounded-md border px-3 py-2 text-xs ${
                  printFeedback.kind === 'error'
                    ? 'border-danger/50 bg-danger-bg text-danger-ink'
                    : 'border-success/50 bg-success-bg text-success-ink'
                }`}
              >
                <div className="flex items-start gap-2">
                  {printFeedback.kind === 'error' ? (
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  ) : (
                    <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold">{printFeedback.title}</div>
                    {printFeedback.detail && (
                      <p className="mt-0.5 leading-snug break-words">
                        {printFeedback.detail}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Modale aperçu avant impression */}
      {isPreviewOpen && (
        <div
          className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-3 md:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="zebra-preview-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isBusy) {
              setIsPreviewOpen(false);
            }
          }}
        >
          <div className="w-full max-w-5xl bg-surface border border-border-hairline rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="px-5 py-3.5 border-b border-border-hairline bg-surface-subtle/60 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <Eye className="w-4 h-4 text-ink shrink-0" />
                <h3
                  id="zebra-preview-title"
                  className="text-sm font-semibold text-ink tabular-nums"
                >
                  Aperçu avant impression — {exportLabelCount} étiquette
                  {exportLabelCount > 1 ? 's' : ''}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsPreviewOpen(false)}
                disabled={isBusy}
                aria-label="Fermer l'aperçu avant impression"
                className="p-1 text-ink hover:text-ink rounded cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink tabular-nums">
                <span>
                  Source :{' '}
                  <strong className="text-ink">
                    {exportUsesSelection
                      ? `lot sélectionné (${selectedCount} article(s))`
                      : 'produit actif'}
                  </strong>
                </span>
                <span>
                  Format :{' '}
                  <strong className="text-ink">
                    {format.label} — {advancedSettings.labelWidthMm} ×{' '}
                    {advancedSettings.labelHeightMm} mm
                  </strong>
                </span>
                <span>
                  Code : <strong className="text-ink">{codeType.label}</strong>
                </span>
                <span>
                  Résolution : <strong className="text-ink">{advancedSettings.dpi} DPI</strong>
                </span>
              </div>

              {previewModalLabels.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {previewModalLabels.map((label, index) => (
                    <div
                      key={`${label.source.id}-${index}`}
                      className="rounded-md border border-border-hairline bg-surface-subtle/40 p-2.5 space-y-1.5"
                    >
                      <div
                        className="w-full rounded overflow-hidden ring-1 ring-black bg-white text-center"
                        style={{
                          aspectRatio: `${label.widthMm} / ${label.heightMm}`,
                          textAlign: 'center',
                        }}
                        dangerouslySetInnerHTML={{
                          __html: renderZebraLabelSvg(label),
                        }}
                      />
                      <div className="text-[11px] text-ink break-words">
                        <span className="font-mono font-semibold">{label.codeText}</span> —{' '}
                        {label.designationText}
                      </div>
                      <div className="text-[10px] font-mono text-ink break-words">
                        {label.footerText}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center text-xs text-ink px-4 py-8">
                  Aucune étiquette à prévisualiser.
                </div>
              )}

              {exportLabelCount > previewModalLabels.length && (
                <p className="text-[11px] text-ink tabular-nums">
                  Aperçu limité aux {previewModalLabels.length} premières étiquettes sur{' '}
                  {exportLabelCount}. L'impression générera la totalité du lot.
                </p>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-border-hairline bg-surface-subtle/40 flex flex-wrap items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsPreviewOpen(false)}
                disabled={isBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                Fermer
              </button>
              <button
                type="button"
                onClick={() => void handlePrintFromPreview()}
                disabled={exportSourceItems.length === 0 || isBusy}
                className="zebra-accent-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-secondary text-secondary-fg disabled:bg-surface-subtle disabled:text-ink disabled:opacity-100 disabled:cursor-not-allowed cursor-pointer"
              >
                {busyAction === 'preview-print' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Printer className="w-3.5 h-3.5" />
                )}
                <span className="tabular-nums">
                  Imprimer ({exportLabelCount} étiquette
                  {exportLabelCount > 1 ? 's' : ''})
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modale paramètres avancés Zebra */}
      {isAdvancedOpen && (
        <div
          className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-3 md:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="zebra-advanced-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setIsAdvancedOpen(false);
            }
          }}
        >
          <div className="w-full max-w-4xl bg-surface border border-border-hairline rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="px-5 py-3.5 border-b border-border-hairline bg-surface-subtle/60 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5">
                <Settings className="w-4 h-4 text-ink shrink-0" />
                <h3 id="zebra-advanced-title" className="text-sm font-semibold text-ink">
                  Options avancées Zebra — ZPL II
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAdvancedOpen(false)}
                aria-label="Fermer les paramètres avancés Zebra"
                className="p-1 text-ink hover:text-ink rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 overflow-y-auto">
              <div className="lg:col-span-5 space-y-4">
                <div className="rounded-md border border-border-hairline bg-surface-subtle/60 px-3.5 py-2.5 text-xs text-ink flex items-center gap-2.5">
                  <Printer className="w-4 h-4 text-ink shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-ink truncate">
                      {selectedPrinter || 'Aucune imprimante sélectionnée'}
                    </div>
                    <div>
                      {printerLoadError
                        ? 'Liste des imprimantes indisponible'
                        : 'Statut matériel : non lu (non interrogé)'}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Résolution
                    </span>
                    <select
                      value={advancedSettings.dpi}
                      onChange={(event) =>
                        handleAdvancedChange({
                          dpi: Number(event.target.value) === 300 ? 300 : 203,
                        })
                      }
                      className="w-full px-2.5 py-2 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
                    >
                      <option value={203}>203 DPI (8 dots/mm)</option>
                      <option value={300}>300 DPI (12 dots/mm)</option>
                    </select>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Langage
                    </span>
                    <select
                      value="ZPL"
                      disabled
                      className="w-full px-2.5 py-2 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink cursor-not-allowed"
                    >
                      <option value="ZPL">ZPL II</option>
                    </select>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Vitesse d'impression (^PR, ips)
                    </span>
                    <select
                      value={advancedSettings.speed}
                      onChange={(event) =>
                        handleAdvancedChange({ speed: Number(event.target.value) })
                      }
                      className="w-full px-2.5 py-2 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
                    >
                      <option value={2}>2 ips (contraste net)</option>
                      <option value={3}>3 ips</option>
                      <option value={4}>4 ips</option>
                    </select>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Contraste / Noirceur (~SD / ^MD, 0–30)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={30}
                      step={1}
                      value={advancedSettings.darkness}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) =>
                        handleAdvancedChange({ darkness: Number(event.target.value) })
                      }
                      className="w-full px-2.5 py-2 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Largeur (mm)
                    </span>
                    <input
                      type="number"
                      min={20}
                      max={120}
                      step={0.5}
                      value={advancedSettings.labelWidthMm}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) =>
                        handleAdvancedChange({ labelWidthMm: Number(event.target.value) })
                      }
                      className="w-full px-2.5 py-2 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Hauteur (mm)
                    </span>
                    <input
                      type="number"
                      min={10}
                      max={100}
                      step={0.5}
                      value={advancedSettings.labelHeightMm}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) =>
                        handleAdvancedChange({ labelHeightMm: Number(event.target.value) })
                      }
                      className="w-full px-2.5 py-2 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Offset X (dots)
                    </span>
                    <input
                      type="number"
                      min={-2000}
                      max={2000}
                      step={1}
                      value={advancedSettings.labelHomeX}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) =>
                        handleAdvancedChange({ labelHomeX: Number(event.target.value) })
                      }
                      className="w-full px-2.5 py-2 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="block text-xs font-medium text-ink">
                      Offset Y (dots)
                    </span>
                    <input
                      type="number"
                      min={-2000}
                      max={2000}
                      step={1}
                      value={advancedSettings.labelHomeY}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) =>
                        handleAdvancedChange({ labelHomeY: Number(event.target.value) })
                      }
                      className="w-full px-2.5 py-2 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                    />
                  </label>

                  <label className="col-span-2 flex items-start gap-2.5 rounded-md border border-border-hairline bg-surface-subtle/50 p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={advancedSettings.showQuantity}
                      onChange={(event) =>
                        handleAdvancedChange({
                          showQuantity: event.target.checked,
                        })
                      }
                      className="mt-0.5 w-4 h-4 rounded border-border-hairline accent-[var(--app-primary)] cursor-pointer"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-ink">
                        Afficher la quantité stock théorique
                      </span>
                      <span className="block text-[10px] text-ink mt-0.5">
                        Affiche ou masque la quantité de stock théorique de l'article
                        (« • Stock: xN ») sur la ligne inférieure de l'aperçu et dans le
                        flux ZPL. Désactivé, seule la ligne « Code: … » est imprimée. Cette
                        option n'affiche pas le nombre d'étiquettes à imprimer, qui reste
                        défini par la colonne « Qté Étiquettes ».
                      </span>
                    </span>
                  </label>

                  <label className="col-span-2 flex items-start gap-2.5 rounded-md border border-border-hairline bg-surface-subtle/50 p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={advancedSettings.gapDetection}
                      onChange={(event) =>
                        handleAdvancedChange({
                          gapDetection: event.target.checked,
                        })
                      }
                      className="mt-0.5 w-4 h-4 rounded border-border-hairline accent-[var(--app-primary)] cursor-pointer"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-ink">
                        Calibrer / Détection d'écart (^MNY)
                      </span>
                      <span className="block text-[10px] text-ink mt-0.5">
                        Recommandé pour les étiquettes avec gap (détection automatique du
                        haut d'étiquette).
                      </span>
                    </span>
                  </label>
                </div>

                <p className="text-[11px] text-ink leading-[1.45]">
                  Le rendu ZPL utilise <strong>~SD{advancedSettings.darkness}</strong>,{' '}
                  <strong>^PR{advancedSettings.speed}</strong>,{' '}
                  <strong>
                    {Math.round(advancedSettings.labelWidthMm * (advancedSettings.dpi === 203 ? 8 : advancedSettings.dpi / 25.4))}
                    ×
                    {Math.round(advancedSettings.labelHeightMm * (advancedSettings.dpi === 203 ? 8 : advancedSettings.dpi / 25.4))}
                  </strong>{' '}
                  dots (
                  <strong>
                    {advancedSettings.labelWidthMm} × {advancedSettings.labelHeightMm} mm
                  </strong>
                  ) et <strong>^LH{advancedSettings.labelHomeX},{advancedSettings.labelHomeY}</strong>.
                  L'impression utilise l'imprimante sélectionnée (
                  {selectedPrinter || 'non définie'}).
                </p>
              </div>

              <div className="lg:col-span-7 space-y-2 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink tabular-nums">
                    Aperçu {advancedPreviewMode === 'zpl' ? 'du flux ZPL' : 'étiquette'} (
                    {exportLabelCount} étiquette
                    {exportLabelCount > 1 ? 's' : ''})
                  </span>
                  <div className="flex items-center gap-2">
                    <div
                      className="inline-flex rounded-md border border-border-hairline overflow-hidden"
                      role="group"
                      aria-label="Mode d'aperçu avancé"
                    >
                      <button
                        type="button"
                        onClick={() => setAdvancedPreviewMode('zpl')}
                        aria-pressed={advancedPreviewMode === 'zpl'}
                        className={`px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                          advancedPreviewMode === 'zpl'
                            ? 'bg-secondary text-secondary-fg'
                            : 'bg-surface text-ink hover:text-ink'
                        }`}
                      >
                        ZPL
                      </button>
                      <button
                        type="button"
                        onClick={() => setAdvancedPreviewMode('label')}
                        aria-pressed={advancedPreviewMode === 'label'}
                        className={`px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                          advancedPreviewMode === 'label'
                            ? 'bg-secondary text-secondary-fg'
                            : 'bg-surface text-ink hover:text-ink'
                        }`}
                      >
                        Étiquette
                      </button>
                    </div>
                    <span className="text-[11px] text-ink font-mono tabular-nums">
                      {advancedSettings.labelWidthMm}×{advancedSettings.labelHeightMm} mm •{' '}
                      {advancedSettings.dpi} DPI
                    </span>
                  </div>
                </div>

                {advancedPreviewMode === 'zpl' ? (
                  <pre className="font-mono text-[10px] leading-[1.45] bg-canvas border border-border-hairline rounded-md p-3 overflow-auto max-h-[340px] text-ink whitespace-pre">
                    {zplDisplayText ||
                      'Aucune étiquette à générer (lot vide ou supérieur à 2000 étiquettes).'}
                  </pre>
                ) : advancedPreviewLabel ? (
                  <div className="bg-canvas border border-border-hairline rounded-md p-4 flex flex-col items-center gap-2.5 max-h-[340px] overflow-auto">
                    <div
                      className="w-full max-w-[330px] rounded-lg overflow-hidden shadow-lg ring-1 ring-black bg-white text-center"
                      style={{
                        aspectRatio: `${advancedPreviewLabel.widthMm} / ${advancedPreviewLabel.heightMm}`,
                        textAlign: 'center',
                      }}
                      dangerouslySetInnerHTML={{
                        __html: renderZebraLabelSvg(advancedPreviewLabel),
                      }}
                    />
                    <div className="text-[11px] text-ink text-center break-words">
                      <span className="font-mono text-ink">
                        {advancedPreviewLabel.codeText}
                      </span>{' '}
                      — {advancedPreviewLabel.designationText}
                    </div>
                    <div className="text-[10px] font-mono text-ink text-center break-words">
                      {advancedPreviewLabel.footerText}
                    </div>
                  </div>
                ) : (
                  <div className="bg-canvas border border-border-hairline rounded-md p-6 text-center text-xs text-ink">
                    Aucune étiquette à prévisualiser.
                  </div>
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-border-hairline bg-surface-subtle/40 flex flex-wrap items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={handleResetPreferences}
                title="Restaurer les options Zebra par défaut et effacer la sauvegarde locale"
                className="mr-auto inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Réinitialiser</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyZpl()}
                disabled={!zplJobText}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copier le ZPL</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadZpl}
                disabled={!zplJobText}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Télécharger .zpl</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadPdf()}
                disabled={exportSourceItems.length === 0 || isBusy}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {busyAction === 'pdf' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>Télécharger PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setIsAdvancedOpen(false)}
                className="zebra-accent-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-secondary text-secondary-fg cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      <CopyToast notice={toastNotice} onDismiss={() => setToastNotice(null)} />
    </div>
  );
};
