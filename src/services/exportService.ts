/**
 * @fileoverview Service de génération et de téléchargement des exports CSV (UTF-8 avec BOM),
 * Excel (.xlsx) mono/multi-onglets et sauvegardes JSON horodatées,
 * incluant une protection contre l'injection de formules tableur.
 */

import writeXlsxFile, { type Row } from 'write-excel-file/browser';
import {
  BarcodeExportRow,
  ConsolidatedStockRow,
  DatabaseBackupPayload,
  InventoryEntry,
  ProductBarcode,
  StockReference,
} from '../types/inventory';
import { normalizeCode, roundQty } from '../utils/codeUtils';

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r\n]/;

/** Nom du fichier Excel de l'état d'inventaire. */
export const ETAT_INVENTAIRE_FILENAME = 'Etat_invantaire.xlsx';
/** Nom de la feuille Excel de l'état d'inventaire. */
export const ETAT_INVENTAIRE_SHEET = 'Etat_invantaire';

/**
 * Neutralise les chaînes susceptibles d'être interprétées comme des formules par Excel/LibreOffice.
 * Les valeurs numériques pures (ex. un écart négatif `-5`) ne sont pas altérées.
 */
function sanitizeSpreadsheetText(value: string): string {
  if (FORMULA_TRIGGER_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Échappe une cellule pour le format CSV français (séparateur `;`), en appliquant
 * la protection anti-injection de formules sur les chaînes de caractères.
 */
function escapeCsvCell(value: string | number): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  const safe = sanitizeSpreadsheetText(String(value ?? ''));
  if (safe.includes(';') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** Ligne d'état d'inventaire consolidée par référence article. */
export interface EtatInventaireRow {
  /** Emplacements distincts regroupés (ex. `A-01-01, A-01-02`). */
  emplacements: string;
  /** Code article de la référence. */
  code_article: string;
  /** Désignation de la référence. */
  designation: string;
  /** Stock théorique de la référence. */
  stock_theorique: number;
  /** Cumul strict des quantités comptées pour la référence. */
  quantite_comptee: number;
  /** Écart cohérent `quantite_comptee - stock_theorique`. */
  ecart: number;
  /** Date `JJ/MM/AAAA` du dernier scan, ou `—` si la référence n'a jamais été scannée. */
  date: string;
}

/** Formate un horodatage ISO en date française `JJ/MM/AAAA`. */
function formatDateFr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${parsed.getFullYear()}`;
}

/** Cellule de date la plus récente entre deux horodatages ISO. */
function maxIsoDate(current: string | null, candidate: string | null): string | null {
  if (!candidate) return current;
  if (!current) return candidate;
  return candidate > current ? candidate : current;
}

/**
 * Consolide strictement les lignes par référence article : les fragmentations
 * éventuelles sont fusionnées, les quantités cumulées et arrondies à 4 décimales,
 * les emplacements dédoublonnés et la date retenue est le dernier scan.
 */
export function consolidateEtatInventaireRows(
  rows: readonly ConsolidatedStockRow[]
): EtatInventaireRow[] {
  const groups = new Map<
    string,
    {
      code_article: string;
      designation: string;
      stock_theorique: number;
      quantite_comptee: number;
      scannedLocations: Set<string>;
      defaultLocation: string;
      last_scan_at: string | null;
    }
  >();

  for (const row of rows) {
    const code = normalizeCode(row.reference.code_article);
    const key = code || row.reference.id;
    let group = groups.get(key);
    if (!group) {
      group = {
        code_article: row.reference.code_article,
        designation: row.reference.designation,
        stock_theorique: Number.isFinite(row.reference.stock_theorique)
          ? roundQty(row.reference.stock_theorique)
          : 0,
        quantite_comptee: 0,
        scannedLocations: new Set<string>(),
        defaultLocation: row.reference.emplacement_defaut || '',
        last_scan_at: null,
      };
      groups.set(key, group);
    } else if (!group.defaultLocation && row.reference.emplacement_defaut) {
      group.defaultLocation = row.reference.emplacement_defaut;
    }

    if (!group.designation && row.reference.designation) {
      group.designation = row.reference.designation;
    }

    const quantity = Number.isFinite(row.quantite_comptee) ? row.quantite_comptee : 0;
    group.quantite_comptee = roundQty(group.quantite_comptee + quantity);
    group.last_scan_at = maxIsoDate(group.last_scan_at, row.last_scan_at);

    for (const emplacement of row.emplacements_scannes) {
      if (emplacement) group.scannedLocations.add(emplacement);
    }
  }

  return Array.from(groups.values()).map((group) => {
    const locations =
      group.scannedLocations.size > 0
        ? Array.from(group.scannedLocations)
        : group.defaultLocation
        ? [group.defaultLocation]
        : [];
    return {
      emplacements: locations.sort((a, b) => a.localeCompare(b, 'fr')).join(', '),
      code_article: group.code_article,
      designation: group.designation,
      stock_theorique: group.stock_theorique,
      quantite_comptee: group.quantite_comptee,
      ecart: roundQty(group.quantite_comptee - group.stock_theorique),
      date: formatDateFr(group.last_scan_at),
    };
  });
}

const ETAT_TITLE =
  'INVENTAIRE DES ÉCARTS — RAPPORT DE RAPPROCHEMENT (STOCK THÉORIQUE VS COMPTÉ)';
const ETAT_HEADER_BG = '#1F2937';
const ETAT_HEADER_TEXT = '#FFFFFF';
const ETAT_BORDER = '#D1D5DB';
const ETAT_ALT_BG = '#F3F4F6';
const ETAT_TOTAL_BG = '#E5E7EB';

/** Construit une cellule stylée de l'état d'inventaire. */
function buildEtatCell(
  value: string | number,
  options: {
    numeric?: boolean;
    bold?: boolean;
    background?: string;
    header?: boolean;
    wrap?: boolean;
    center?: boolean;
    columnSpan?: number;
    height?: number;
  } = {}
): Row[number] {
  const style = {
    borderColor: ETAT_BORDER,
    borderStyle: 'thin' as const,
    backgroundColor: options.header ? ETAT_HEADER_BG : options.background,
    fontWeight: options.bold || options.header ? ('bold' as const) : undefined,
    textColor: options.header ? ETAT_HEADER_TEXT : undefined,
    wrap: options.wrap,
    columnSpan: options.columnSpan,
    height: options.height,
  };
  if (typeof value === 'number') {
    const normalized = roundQty(value);
    return {
      value: normalized,
      type: Number,
      format: Number.isInteger(normalized) ? '#,##0' : '#,##0.####',
      align: 'right',
      ...style,
    };
  }
  return {
    value,
    type: String,
    align: options.center ? 'center' : options.numeric ? 'right' : 'left',
    ...style,
  };
}

/** Calcule une largeur de colonne adaptée au contenu, sans dépasser un plafond raisonnable. */
function computeColumnWidth(values: readonly string[], minimum: number, maximum: number): number {
  const longest = values.reduce((max, value) => Math.max(max, value.length), 0);
  return Math.min(maximum, Math.max(minimum, longest + 2));
}

/**
 * Génère et déclenche le téléchargement de l'état d'inventaire Excel (`.xlsx`) :
 * feuille unique `Etat_invantaire`, sans bandeau d'information, consolidé par article.
 */
export async function downloadEtatInventaireXlsx(
  filename: string,
  rows: readonly ConsolidatedStockRow[]
): Promise<void> {
  const data = consolidateEtatInventaireRows(rows);

  const headers = [
    'Emplacements',
    'Code Article',
    'Désignation',
    'Stock Théorique',
    'Quantité Comptée',
    'Écart',
    'Date',
  ] as const;

  const titleRow: Row = [
    buildEtatCell(ETAT_TITLE, {
      header: true,
      center: true,
      columnSpan: headers.length,
      height: 28,
    }),
  ];

  const headerRow: Row = headers.map((label, index) =>
    buildEtatCell(label, { header: true, numeric: index >= 3 && index <= 5 })
  );

  const dataRows: Row[] = data.map((row, index) => {
    const background = index % 2 === 1 ? ETAT_ALT_BG : undefined;
    return [
      buildEtatCell(row.emplacements, { background, wrap: true }),
      buildEtatCell(row.code_article, { background }),
      buildEtatCell(row.designation, { background, wrap: true }),
      buildEtatCell(row.stock_theorique, { numeric: true, background }),
      buildEtatCell(row.quantite_comptee, { numeric: true, background }),
      buildEtatCell(row.ecart, { numeric: true, background }),
      buildEtatCell(row.date, { background }),
    ];
  });

  const totalQty = roundQty(data.reduce((sum, row) => sum + row.quantite_comptee, 0));
  const totalStock = roundQty(data.reduce((sum, row) => sum + row.stock_theorique, 0));
  const lastScanAt = rows.reduce<string | null>(
    (latest, row) => maxIsoDate(latest, row.last_scan_at),
    null
  );
  const lastDate = formatDateFr(lastScanAt);

  const totalRow: Row = [
    buildEtatCell('TOTAL', { bold: true, background: ETAT_TOTAL_BG }),
    buildEtatCell('', { background: ETAT_TOTAL_BG }),
    buildEtatCell(`${data.length.toLocaleString('fr-FR')} article(s)`, {
      bold: true,
      background: ETAT_TOTAL_BG,
    }),
    buildEtatCell(totalStock, { numeric: true, bold: true, background: ETAT_TOTAL_BG }),
    buildEtatCell(totalQty, { numeric: true, bold: true, background: ETAT_TOTAL_BG }),
    buildEtatCell(roundQty(totalQty - totalStock), {
      numeric: true,
      bold: true,
      background: ETAT_TOTAL_BG,
    }),
    buildEtatCell(lastDate, { bold: true, background: ETAT_TOTAL_BG }),
  ];

  const rowsForSheet: Row[] = [titleRow, headerRow, ...dataRows];
  if (data.length > 0) {
    rowsForSheet.push(totalRow);
  }

  const columns = [
    { width: computeColumnWidth([headers[0], ...data.map((r) => r.emplacements)], 20, 55) },
    { width: computeColumnWidth([headers[1], ...data.map((r) => r.code_article)], 18, 36) },
    { width: computeColumnWidth([headers[2], ...data.map((r) => r.designation)], 32, 75) },
    { width: computeColumnWidth([headers[3]], 18, 22) },
    { width: computeColumnWidth([headers[4]], 19, 24) },
    { width: computeColumnWidth([headers[5], 'TOTAL'], 12, 16) },
    { width: computeColumnWidth([headers[6], lastDate], 15, 18) },
  ];

  const blob = await writeXlsxFile(rowsForSheet, {
    sheet: ETAT_INVENTAIRE_SHEET,
    columns,
    stickyRowsCount: 2,
    showGridLines: false,
  }).toBlob();

  triggerBlobDownload(filename, blob);
}

/**
 * Construit le contenu CSV du journal chronologique des saisies de douchette.
 */
export function buildEntriesCsv(entries: InventoryEntry[]): string {
  const headers = [
    'Horodatage',
    'Emplacement',
    'Code Article',
    'Désignation',
    'Code Scanné',
    'Quantité',
  ];

  const lines = [
    headers.join(';'),
    ...entries.map((e) =>
      [
        escapeCsvCell(new Date(e.timestamp).toLocaleString('fr-FR')),
        escapeCsvCell(e.emplacement),
        escapeCsvCell(e.code_article),
        escapeCsvCell(e.designation),
        escapeCsvCell(e.barcode_scanned),
        escapeCsvCell(e.quantite),
      ].join(';')
    ),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Construit le contenu CSV du référentiel des codes-barres.
 */
export function buildBarcodesCsv(rows: BarcodeExportRow[]): string {
  const headers = [
    'Code-Barre',
    'Code Article',
    'Désignation',
    'Emplacement',
    'Quantité / Incrément',
  ];

  const lines = [
    headers.join(';'),
    ...rows.map((r) =>
      [
        escapeCsvCell(r.barcode),
        escapeCsvCell(r.code_article),
        escapeCsvCell(r.designation),
        escapeCsvCell(r.emplacement),
        escapeCsvCell(r.quantite_colis),
      ].join(';')
    ),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Génère et déclenche le téléchargement d'un classeur Excel (`.xlsx`) contenant les codes-barres filtrés.
 */
export async function downloadBarcodesXlsx(
  filename: string,
  rows: BarcodeExportRow[]
): Promise<void> {
  const headerRow: Row = [
    { value: 'Code-Barre', type: String, fontWeight: 'bold' },
    { value: 'Code Article', type: String, fontWeight: 'bold' },
    { value: 'Désignation', type: String, fontWeight: 'bold' },
    { value: 'Emplacement', type: String, fontWeight: 'bold' },
    { value: 'Quantité / Incrément', type: String, fontWeight: 'bold' },
  ];

  const dataRows: Row[] = rows.map((r) => [
    { value: sanitizeSpreadsheetText(String(r.barcode ?? '')), type: String },
    { value: sanitizeSpreadsheetText(String(r.code_article ?? '')), type: String },
    { value: sanitizeSpreadsheetText(String(r.designation ?? '')), type: String },
    { value: sanitizeSpreadsheetText(String(r.emplacement ?? '')), type: String },
    {
      value:
        typeof r.quantite_colis === 'number' && Number.isFinite(r.quantite_colis)
          ? r.quantite_colis
          : 0,
      type: Number,
    },
  ]);

  const blob = await writeXlsxFile([headerRow, ...dataRows], {
    sheet: 'Codes-Barres',
    columns: [
      { width: 24 },
      { width: 18 },
      { width: 46 },
      { width: 18 },
      { width: 22 },
    ],
  }).toBlob();

  triggerBlobDownload(filename, blob);
}

function buildReferencesSheetRows(references: StockReference[]): Row[] {
  const header: Row = [
    { value: 'Emplacement', type: String, fontWeight: 'bold' },
    { value: 'Code Article', type: String, fontWeight: 'bold' },
    { value: 'Désignation', type: String, fontWeight: 'bold' },
    { value: 'Stock Théorique', type: String, fontWeight: 'bold' },
    { value: 'ID Interne', type: String, fontWeight: 'bold' },
    { value: 'Mise à jour', type: String, fontWeight: 'bold' },
  ];
  const data: Row[] = references.map((r) => [
    { value: sanitizeSpreadsheetText(r.emplacement_defaut || ''), type: String },
    { value: sanitizeSpreadsheetText(r.code_article), type: String },
    { value: sanitizeSpreadsheetText(r.designation), type: String },
    {
      value: Number.isFinite(r.stock_theorique) ? r.stock_theorique : 0,
      type: Number,
    },
    { value: sanitizeSpreadsheetText(r.id), type: String },
    { value: sanitizeSpreadsheetText(r.updated_at || ''), type: String },
  ]);
  return [header, ...data];
}

function buildProductBarcodesSheetRows(
  barcodes: ProductBarcode[],
  references: StockReference[]
): Row[] {
  const refById = new Map(references.map((r) => [r.id, r]));
  const header: Row = [
    { value: 'Code Article', type: String, fontWeight: 'bold' },
    { value: 'Code-Barre', type: String, fontWeight: 'bold' },
    { value: 'Quantité Colis', type: String, fontWeight: 'bold' },
    { value: 'Désignation', type: String, fontWeight: 'bold' },
    { value: 'Emplacement', type: String, fontWeight: 'bold' },
    { value: 'Ref ID', type: String, fontWeight: 'bold' },
    { value: 'ID Interne', type: String, fontWeight: 'bold' },
  ];
  const data: Row[] = barcodes.map((b) => {
    const parent = refById.get(b.ref_id);
    return [
      { value: sanitizeSpreadsheetText(parent?.code_article ?? b.code_article), type: String },
      { value: sanitizeSpreadsheetText(b.barcode), type: String },
      {
        value: Number.isFinite(b.quantite_colis) ? b.quantite_colis : 1,
        type: Number,
      },
      { value: sanitizeSpreadsheetText(parent?.designation ?? ''), type: String },
      {
        value: sanitizeSpreadsheetText(parent?.emplacement_defaut || b.emplacement || ''),
        type: String,
      },
      { value: sanitizeSpreadsheetText(b.ref_id), type: String },
      { value: sanitizeSpreadsheetText(b.id), type: String },
    ];
  });
  return [header, ...data];
}

function buildEntriesSheetRows(entries: InventoryEntry[]): Row[] {
  const header: Row = [
    { value: 'Horodatage', type: String, fontWeight: 'bold' },
    { value: 'Emplacement', type: String, fontWeight: 'bold' },
    { value: 'Code Article', type: String, fontWeight: 'bold' },
    { value: 'Désignation', type: String, fontWeight: 'bold' },
    { value: 'Code Scanné', type: String, fontWeight: 'bold' },
    { value: 'Quantité', type: String, fontWeight: 'bold' },
    { value: 'Ref ID', type: String, fontWeight: 'bold' },
    { value: 'ID Interne', type: String, fontWeight: 'bold' },
  ];
  const data: Row[] = entries.map((e) => [
    { value: sanitizeSpreadsheetText(e.timestamp), type: String },
    { value: sanitizeSpreadsheetText(e.emplacement), type: String },
    { value: sanitizeSpreadsheetText(e.code_article), type: String },
    { value: sanitizeSpreadsheetText(e.designation), type: String },
    { value: sanitizeSpreadsheetText(e.barcode_scanned), type: String },
    {
      value: Number.isFinite(e.quantite) ? e.quantite : 0,
      type: Number,
    },
    { value: sanitizeSpreadsheetText(e.ref_id), type: String },
    { value: sanitizeSpreadsheetText(e.id), type: String },
  ]);
  return [header, ...data];
}

/**
 * Exporte toutes les tables de la base dans un classeur Excel multi-onglets (`.xlsx`) :
 * `stock_references`, `product_barcodes` et `inventory_entries`.
 */
export async function downloadFullDatabaseXlsx(
  filename: string,
  tables: {
    references: StockReference[];
    barcodes: ProductBarcode[];
    entries: InventoryEntry[];
  }
): Promise<void> {
  const blob = await writeXlsxFile([
    {
      sheet: 'stock_references',
      data: buildReferencesSheetRows(tables.references),
      columns: [
        { width: 16 },
        { width: 20 },
        { width: 44 },
        { width: 18 },
        { width: 28 },
        { width: 26 },
      ],
    },
    {
      sheet: 'product_barcodes',
      data: buildProductBarcodesSheetRows(tables.barcodes, tables.references),
      columns: [
        { width: 20 },
        { width: 24 },
        { width: 16 },
        { width: 40 },
        { width: 16 },
        { width: 28 },
        { width: 28 },
      ],
    },
    {
      sheet: 'inventory_entries',
      data: buildEntriesSheetRows(tables.entries),
      columns: [
        { width: 26 },
        { width: 16 },
        { width: 20 },
        { width: 40 },
        { width: 24 },
        { width: 14 },
        { width: 28 },
        { width: 28 },
      ],
    },
  ]).toBlob();

  triggerBlobDownload(filename, blob);
}

/**
 * Exporte uniquement la table `stock_references` en fichier Excel (`.xlsx`).
 */
export async function downloadReferencesXlsx(
  filename: string,
  references: StockReference[]
): Promise<void> {
  const blob = await writeXlsxFile(buildReferencesSheetRows(references), {
    sheet: 'stock_references',
    columns: [
      { width: 16 },
      { width: 20 },
      { width: 44 },
      { width: 18 },
      { width: 28 },
      { width: 26 },
    ],
  }).toBlob();

  triggerBlobDownload(filename, blob);
}

/**
 * Exporte uniquement la table `inventory_entries` en fichier Excel (`.xlsx`).
 */
export async function downloadEntriesXlsx(
  filename: string,
  entries: InventoryEntry[]
): Promise<void> {
  const blob = await writeXlsxFile(buildEntriesSheetRows(entries), {
    sheet: 'inventory_entries',
    columns: [
      { width: 26 },
      { width: 16 },
      { width: 20 },
      { width: 40 },
      { width: 24 },
      { width: 14 },
      { width: 28 },
      { width: 28 },
    ],
  }).toBlob();

  triggerBlobDownload(filename, blob);
}

/**
 * Déclenche le téléchargement côté client d'une sauvegarde JSON horodatée.
 */
export function downloadJsonBackup(filename: string, payload: DatabaseBackupPayload): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
  triggerBlobDownload(filename, blob);
}

/**
 * Déclenche le téléchargement côté client d'un fichier texte CSV UTF-8.
 */
export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(filename, blob);
}

/**
 * Crée une URL objet temporaire et simule un clic sur un lien de téléchargement.
 */
function triggerBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
