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

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r\n]/;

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

/**
 * Construit le contenu CSV du rapport consolidé d'écarts (Stock théorique vs Quantité comptée).
 */
export function buildConsolidatedCsv(rows: ConsolidatedStockRow[]): string {
  const headers = [
    'Emplacement Défaut',
    'Emplacements Scannés',
    'Code Article',
    'Désignation',
    'Stock Théorique',
    'Quantité Comptée',
    'Écart',
    'Codes-Barres Associés',
  ];

  const lines = [
    headers.join(';'),
    ...rows.map((r) =>
      [
        escapeCsvCell(r.reference.emplacement_defaut),
        escapeCsvCell(r.emplacements_scannes.join(' | ')),
        escapeCsvCell(r.reference.code_article),
        escapeCsvCell(r.reference.designation),
        escapeCsvCell(r.reference.stock_theorique),
        escapeCsvCell(r.quantite_comptee),
        escapeCsvCell(r.ecart),
        escapeCsvCell(r.barcodes.map((b) => b.barcode).join(' | ')),
      ].join(';')
    ),
  ];
  return '\uFEFF' + lines.join('\r\n');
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
