/**
 * @fileoverview Service de génération de documents PDF professionnels avec codes-barres vectoriels
 * Code 128 (via `jsPDF` + `jsbarcode`).
 * Implémente :
 * - La fiche d'inventaire paginée (en-têtes répétés, lignes alternées, pied de page `Page X / Y`,
 *   calcul dynamique des largeurs basé sur le 95e percentile avec zone calme et module >= 0,25 mm)
 * - La liste des emplacements uniques (dans l'ordre d'apparition de la vue filtrée/triée)
 * - La persistance locale des paramètres d'export PDF.
 */

import { jsPDF } from 'jspdf';
import JsBarcode from 'jsbarcode';
import { roundQty } from '../utils/codeUtils';

/** Orientation A4 du document PDF. */
export type PdfOrientation = 'portrait' | 'landscape';

/** Famille de police standard PDF supportée nativement par jsPDF. */
export type PdfFontFamily = 'helvetica' | 'times' | 'courier';

/** Paramètres configurables dans la modale d'export PDF. */
export interface PdfExportSettings {
  orientation: PdfOrientation;
  fontFamily: PdfFontFamily;
  fontSize: number; // 6 à 12
  storeName: string;
  includeQtyBarcode: boolean;
}

/** Ligne normalisée prête pour l'export PDF (fiche d'inventaire ou liste des emplacements). */
export interface PdfExportRow {
  emplacement: string;
  codeArticle: string;
  designation: string;
  quantite: number;
}

/** Compte rendu retourné après génération d'un PDF. */
export interface PdfExportResult {
  filename: string;
  pageCount: number;
  rowCount: number;
  totalQty: number;
  moduleWarning: boolean;
}

/** Résultat étendu incluant le Blob et l'URL mémoire pour la prévisualisation. */
export interface PdfGenerationResult extends PdfExportResult {
  blobUrl: string;
  blob: Blob;
}

const PDF_SETTINGS_STORAGE_KEY = 'inv_sqlite_ready_pdf_settings_v1';

export const DEFAULT_PDF_SETTINGS: PdfExportSettings = {
  orientation: 'landscape',
  fontFamily: 'helvetica',
  fontSize: 8,
  storeName: '',
  includeQtyBarcode: true,
};

/** Charge les derniers paramètres PDF enregistrés dans `localStorage`. */
export function getSavedPdfSettings(): PdfExportSettings {
  try {
    const raw = localStorage.getItem(PDF_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PDF_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PdfExportSettings>;
    const orientation: PdfOrientation =
      parsed.orientation === 'portrait' ? 'portrait' : 'landscape';
    const fontFamily: PdfFontFamily =
      parsed.fontFamily === 'times' || parsed.fontFamily === 'courier'
        ? parsed.fontFamily
        : 'helvetica';
    const rawSize = typeof parsed.fontSize === 'number' ? Math.round(parsed.fontSize) : 8;
    const fontSize = Math.max(6, Math.min(12, rawSize));
    const storeName = typeof parsed.storeName === 'string' ? parsed.storeName : '';
    const includeQtyBarcode =
      typeof parsed.includeQtyBarcode === 'boolean' ? parsed.includeQtyBarcode : true;
    return {
      orientation,
      fontFamily,
      fontSize,
      storeName,
      includeQtyBarcode,
    };
  } catch {
    return { ...DEFAULT_PDF_SETTINGS };
  }
}

/** Sauvegarde les paramètres PDF dans `localStorage`. */
export function savePdfSettings(settings: PdfExportSettings): void {
  try {
    localStorage.setItem(PDF_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Tolérance si localStorage est restreint
  }
}

// ==========================================================================
// CONSTANTES GÉOMÉTRIQUES & PALETTE PDF (en millimètres)
// ==========================================================================
const MIN_MODULE_MM = 0.25;
const COMFORT_MODULE_MM = 0.33;
const MAX_MODULE_MM = 0.42;
const MAX_LOC_MODULE_MM = 0.5;
const QUIET_MM = 3.53; // ~10 pt de zone calme de chaque côté
const CELL_PAD_MM = 1.06; // ~3 pt de marge horizontale interne

const SIDE_MARGIN_MM = 8;
const TOP_MARGIN_MM = 9;
const BOTTOM_MARGIN_MM = 14;
const HEADER_ROW_H_MM = 7.8;

const COLOR_NAVY: [number, number, number] = [30, 58, 138]; // #1E3A8A
const COLOR_NAVY_DARK: [number, number, number] = [23, 43, 99]; // #172B63
const COLOR_INK: [number, number, number] = [36, 50, 71]; // #243247
const COLOR_MUTED: [number, number, number] = [100, 116, 139]; // #64748B
const COLOR_GRID: [number, number, number] = [215, 222, 232]; // #D7DEE8
const COLOR_PALE: [number, number, number] = [244, 247, 251]; // #F4F7FB
const COLOR_WHITE: [number, number, number] = [255, 255, 255];

/**
 * Translittère les accents et conserve uniquement les caractères ASCII imprimables (32..126)
 * pour garantir un encodage Code 128 standard sans erreur.
 */
export function barcodeAscii(value: string): string {
  const normalized = String(value ?? '').normalize('NFKD');
  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      out += normalized[i];
    }
  }
  return out.trim();
}

function formatQtyText(q: number): string {
  const clean = roundQty(Number.isFinite(q) ? q : 0);
  return String(clean);
}

function formatFrenchDateTime(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} à ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function formatFileStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
}

interface JsBarcodeObjectTarget {
  encodings?: Array<{ data?: string }>;
}

/**
 * Encode une valeur ASCII en séquence binaire Code 128 via `JsBarcode` (`ObjectRenderer`),
 * avec cache mémoire local à l'export.
 */
function createCode128Encoder(): (asciiValue: string) => string {
  const cache = new Map<string, string>();
  return (asciiValue: string): string => {
    if (!asciiValue) return '';
    const hit = cache.get(asciiValue);
    if (hit !== undefined) return hit;

    try {
      const target: JsBarcodeObjectTarget = {};
      JsBarcode(target, asciiValue, {
        format: 'CODE128',
        displayValue: false,
        margin: 0,
      });
      const binary = (target.encodings ?? []).map((enc) => enc.data ?? '').join('');
      cache.set(asciiValue, binary);
      return binary;
    } catch {
      cache.set(asciiValue, '');
      return '';
    }
  };
}

/**
 * Dessine un code-barres Code 128 vectoriel centré dans une cellule avec zones calmes
 * et libellé centré en dessous.
 */
function drawCode128Cell(
  doc: jsPDF,
  encodeBinary: (v: string) => string,
  asciiValue: string,
  label: string,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  barH: number,
  labelFontPt: number,
  minLabelFontPt: number,
  fontFamily: PdfFontFamily,
  labelBold: boolean,
  maxModuleMm: number
): boolean {
  if (!asciiValue) return true;
  const binary = encodeBinary(asciiValue);
  if (!binary) return true;

  const totalModules = binary.length;
  const usableW = Math.max(2.8, cellW - 2 * QUIET_MM);
  const moduleMm = Math.min(maxModuleMm, usableW / totalModules);
  const barcodeW = totalModules * moduleMm;
  const startX = cellX + (cellW - barcodeW) / 2;

  const labelReserve = 2.8;
  const topPad = Math.max(0.8, (cellH - (barH + labelReserve)) / 2);
  const barY = cellY + topPad;
  const labelBaselineY = barY + barH + 2.35;

  // Barres vectorielles noires regroupées par séquences contiguës de '1'
  doc.setFillColor(0, 0, 0);
  let runStart = -1;
  for (let i = 0; i <= totalModules; i++) {
    const bit = i < totalModules ? binary[i] : '0';
    if (bit === '1' && runStart === -1) {
      runStart = i;
    } else if (bit !== '1' && runStart !== -1) {
      const runLen = i - runStart;
      doc.rect(startX + runStart * moduleMm, barY, runLen * moduleMm, barH, 'F');
      runStart = -1;
    }
  }

  // Libellé centré sous les barres avec réduction automatique si très long
  if (label) {
    doc.setFont(fontFamily, labelBold ? 'bold' : 'normal');
    doc.setTextColor(...COLOR_INK);
    let size = labelFontPt;
    doc.setFontSize(size);
    const maxTextW = Math.max(4, cellW - 1.5);
    while (size > minLabelFontPt && doc.getTextWidth(label) > maxTextW) {
      size = Number((size - 0.25).toFixed(2));
      doc.setFontSize(size);
    }
    doc.text(label, cellX + cellW / 2, labelBaselineY, { align: 'center' });
  }

  return moduleMm >= MIN_MODULE_MM;
}

/** Tronque une chaîne sur une seule ligne avec « … » si elle dépasse `maxWidthMm`. */
function truncateOneLine(
  doc: jsPDF,
  text: string,
  maxWidthMm: number,
  fontFamily: PdfFontFamily,
  fontSizePt: number
): string {
  const clean = text.replace(/[\r\n]+/g, ' ').trim();
  if (!clean) return '';
  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(fontSizePt);
  if (doc.getTextWidth(clean) <= maxWidthMm) return clean;
  const ellipsis = '…';
  let cut = clean;
  while (cut.length > 0 && doc.getTextWidth(cut + ellipsis) > maxWidthMm) {
    cut = cut.slice(0, -1);
  }
  return cut ? cut.trimEnd() + ellipsis : ellipsis;
}

/** Découpe une désignation aux espaces sur 2 lignes maximum avec troncature propre. */
function wrapDesignationTwoLines(
  doc: jsPDF,
  value: string,
  maxWidthMm: number,
  fontFamily: PdfFontFamily,
  fontSizePt: number
): string[] {
  const txt = String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!txt) return [];

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(fontSizePt);
  if (doc.getTextWidth(txt) <= maxWidthMm) return [txt];

  const words = txt.split(' ');
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (doc.getTextWidth(candidate) <= maxWidthMm || !current) {
      current = candidate;
      continue;
    }
    lines.push(current);
    current = word;
    if (lines.length === 1) {
      current = words.slice(i).join(' ');
      break;
    }
  }
  lines.push(current);

  const bounded = lines.slice(0, 2);
  for (let i = 0; i < bounded.length; i++) {
    bounded[i] = truncateOneLine(doc, bounded[i], maxWidthMm, fontFamily, fontSizePt);
  }
  return bounded;
}

/** Dessine la ligne d'en-tête bleu marine du tableau à la coordonnée `y` donnée. */
function drawTableHeaderRow(
  doc: jsPDF,
  xStart: number,
  y: number,
  colWidths: number[],
  labels: string[],
  fontFamily: PdfFontFamily,
  headerFontPt: number
): number {
  const totalW = colWidths.reduce((s, w) => s + w, 0);

  doc.setFillColor(...COLOR_NAVY);
  doc.rect(xStart, y, totalW, HEADER_ROW_H_MM, 'F');

  doc.setDrawColor(...COLOR_GRID);
  doc.setLineWidth(0.12);
  let cx = xStart;
  for (let i = 0; i < colWidths.length; i++) {
    doc.rect(cx, y, colWidths[i], HEADER_ROW_H_MM, 'S');
    cx += colWidths[i];
  }

  doc.setDrawColor(...COLOR_NAVY_DARK);
  doc.setLineWidth(0.28);
  doc.line(xStart, y + HEADER_ROW_H_MM, xStart + totalW, y + HEADER_ROW_H_MM);

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(headerFontPt);
  doc.setTextColor(...COLOR_WHITE);

  cx = xStart;
  const centerY = y + HEADER_ROW_H_MM / 2;
  for (let i = 0; i < colWidths.length; i++) {
    doc.text(labels[i], cx + colWidths[i] / 2, centerY, {
      align: 'center',
      baseline: 'middle',
    });
    cx += colWidths[i];
  }

  return y + HEADER_ROW_H_MM;
}

/** Ajoute les pieds de page `Page X / Y` sur toutes les pages générées. */
function applyNumberedFooters(
  doc: jsPDF,
  pageW: number,
  pageH: number,
  leftText: string
): number {
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...COLOR_GRID);
    doc.setLineWidth(0.16);
    doc.line(SIDE_MARGIN_MM, pageH - 10, pageW - SIDE_MARGIN_MM, pageH - 10);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(leftText, SIDE_MARGIN_MM, pageH - 6.2);
    doc.text(`Page ${p} / ${totalPages}`, pageW - SIDE_MARGIN_MM, pageH - 6.2, {
      align: 'right',
    });
  }
  return totalPages;
}

/**
 * Calcule la largeur nécessaire d'une colonne Code 128 sur le 95e percentile
 * des longueurs afin d'éviter qu'un code exceptionnellement long n'écrase tout le tableau.
 */
function neededBarcodeColumnWidthMm(
  values: string[],
  moduleMm: number,
  encodeBinary: (v: string) => string,
  percentile = 0.95
): number {
  const nonEmpty = values.filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return 0;

  const byLen = [...nonEmpty].sort((a, b) => a.length - b.length);
  const idx = Math.min(byLen.length - 1, Math.floor(byLen.length * percentile));
  const refLen = byLen[idx].length;

  const uniqueCandidates = Array.from(new Set(nonEmpty)).filter((v) => v.length <= refLen);
  const sample = uniqueCandidates.sort((a, b) => b.length - a.length).slice(0, 15);
  let maxModules = 0;
  for (const code of sample) {
    const bin = encodeBinary(code);
    if (bin.length > maxModules) maxModules = bin.length;
  }
  if (maxModules === 0) return 0;
  return maxModules * moduleMm + 2 * QUIET_MM + 2 * CELL_PAD_MM + 0.4;
}

/**
 * Génère et télécharge la **Fiche d'inventaire PDF** basée sur la vue filtrée et triée active.
 */
export function exportInventorySheetPdf(
  rows: readonly PdfExportRow[],
  settings: PdfExportSettings,
  customFilename?: string,
  save = true
): PdfGenerationResult {
  if (rows.length === 0) {
    throw new Error('Aucune ligne à exporter en PDF.');
  }

  const orientation = settings.orientation === 'portrait' ? 'portrait' : 'landscape';
  const fontFamily: PdfFontFamily =
    settings.fontFamily === 'times' || settings.fontFamily === 'courier'
      ? settings.fontFamily
      : 'helvetica';
  const fontSize = Math.max(6, Math.min(12, Math.round(settings.fontSize)));
  const bodySize = Math.min(8.2, Math.max(6.5, fontSize - 0.3));
  const qtySize = bodySize + 1.1;
  const storeName = settings.storeName.trim();
  const includeQtyBc = settings.includeQtyBarcode;

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const availableW = pageW - 2 * SIDE_MARGIN_MM;

  doc.setProperties({
    title: "Fiche d'inventaire",
    author: 'Inventaire Douchette',
    subject: `${rows.length} ligne(s)`,
  });

  const encodeBinary = createCode128Encoder();

  // Préparation des chaînes normalisées pour le dimensionnement 95e percentile
  const empVals = rows.map((r) => barcodeAscii(r.emplacement));
  const artVals = rows.map((r) => barcodeAscii(r.codeArticle));
  const qtyStrs = rows.map((r) => formatQtyText(r.quantite));
  const comboVals = rows.map((r, idx) => {
    const art = barcodeAscii(r.codeArticle);
    return art ? barcodeAscii(`${art}@${qtyStrs[idx]}`) : '';
  });

  const proportions =
    orientation === 'landscape'
      ? includeQtyBc
        ? [0.17, 0.22, 0.2, 0.05, 0.36]
        : [0.2, 0.3, 0.35, 0.06, 0.09]
      : includeQtyBc
      ? [0.15, 0.24, 0.14, 0.07, 0.4]
      : [0.2, 0.34, 0.26, 0.08, 0.12];

  const [pEmp, pArt, , pQty, pLast] = proportions.map((p) => availableW * p);

  // Calcul largeur colonne Qté
  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(qtySize);
  let maxQtyTextW = 0;
  for (const q of qtyStrs) {
    const w = doc.getTextWidth(q);
    if (w > maxQtyTextW) maxQtyTextW = w;
  }
  doc.setFontSize(7.2);
  const qtyHeadNeed = doc.getTextWidth('Qté') + 2 * CELL_PAD_MM + 1.4;
  const qtyNeed = Math.max(maxQtyTextW + 2 * CELL_PAD_MM + 2.1, qtyHeadNeed);
  const wQty = Math.min(Math.max(qtyNeed, 0.6 * pQty), Math.max(pQty, qtyNeed));

  // Colonnes code-barres : module mini garanti >= 0,25 mm, confort jusqu'à 0,33 mm
  const bcWidth = (values: string[], preset: number): [number, number] => {
    const lo = neededBarcodeColumnWidthMm(values, MIN_MODULE_MM, encodeBinary);
    const comfort = neededBarcodeColumnWidthMm(values, COMFORT_MODULE_MM, encodeBinary);
    return [Math.max(lo, Math.min(preset, comfort)), lo];
  };

  let [wEmp, loEmp] = bcWidth(empVals, pEmp);
  let [wArt, loArt] = bcWidth(artVals, pArt);
  let wLast = pLast;
  let loLast = 0;
  if (includeQtyBc) {
    [wLast, loLast] = bcWidth(comboVals, pLast);
  }

  const desMin = Math.max(0.1 * availableW, orientation === 'landscape' ? 30 : 22);
  const desHard = orientation === 'landscape' ? 18 : 14;
  let wDes = availableW - (wEmp + wArt + wQty + wLast);

  if (wDes < desMin - 0.01 && !includeQtyBc) {
    wLast = Math.max(0.06 * availableW, wLast - (desMin - wDes));
    wDes = availableW - (wEmp + wArt + wQty + wLast);
  }

  let moduleWarning = false;
  if (wDes < desMin - 0.01) {
    const bcs = [wEmp, wArt, includeQtyBc ? wLast : 0];
    const los = [loEmp, loArt, loLast];
    let deficit = Math.max(0, desHard - wDes);
    if (deficit > 0) {
      for (let i = 0; i < 3; i++) {
        const give = Math.min(Math.max(0, bcs[i] - los[i]), deficit);
        bcs[i] -= give;
        deficit -= give;
      }
      wEmp = bcs[0];
      wArt = bcs[1];
      if (includeQtyBc) wLast = bcs[2];
      wDes = availableW - (wEmp + wArt + wQty + wLast);
    }
    if (deficit > 0) {
      wDes = desHard;
      const room = availableW - wDes - wQty - (includeQtyBc ? 0 : wLast);
      const tot = wEmp + wArt + (includeQtyBc ? wLast : 0);
      if (tot > 0) {
        const kScale = room / tot;
        wEmp *= kScale;
        wArt *= kScale;
        if (includeQtyBc) wLast *= kScale;
      }
      moduleWarning = true;
    }
  }

  const rawWidths = [wEmp, wArt, wDes, wQty, wLast];
  const sumWidths = rawWidths.reduce((s, w) => s + w, 0);
  const normK = sumWidths > 0 ? availableW / sumWidths : 1;
  const colWidths = rawWidths.map((w) => w * normK);

  // En-tête document (Page 1)
  const totalQty = roundQty(rows.reduce((sum, r) => sum + (Number.isFinite(r.quantite) ? r.quantite : 0), 0));
  const titleText = storeName ? `FICHE D'INVENTAIRE  —  ${storeName}` : "FICHE D'INVENTAIRE";
  const createdAt = formatFrenchDateTime();
  const summaryText = `${rows.length.toLocaleString('fr-FR')} ligne(s)  ·  Quantité totale : ${formatQtyText(
    totalQty
  )}  ·  Édité le ${createdAt}`;

  let y = TOP_MARGIN_MM;
  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(15);
  doc.setTextColor(...COLOR_NAVY_DARK);
  doc.text(titleText, SIDE_MARGIN_MM, y + 4.5);
  y += 6.8;

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_MUTED);
  doc.text(summaryText, SIDE_MARGIN_MM, y + 2);
  y += 5.5;

  const headers = [
    'Emplacement',
    'Code Article',
    'Désignation',
    'Qté',
    includeQtyBc ? 'Code Article @ Quantité' : 'Observation',
  ];

  y = drawTableHeaderRow(doc, SIDE_MARGIN_MM, y, colWidths, headers, fontFamily, 7.2);

  let rowH = orientation === 'landscape' ? 12.0 : 12.7;
  if (fontSize >= 10) {
    rowH += Math.min(4, fontSize - 9) * 0.35;
  }
  const barcodeH = orientation === 'landscape' ? 5.3 : 4.9;
  const barcodeLabelPt = orientation === 'landscape' ? 5.8 : 5.4;
  const lineLeadingMm = (bodySize + 1.5) * 0.3528;

  for (let i = 0; i < rows.length; i++) {
    if (y + rowH > pageH - BOTTOM_MARGIN_MM) {
      doc.addPage();
      y = TOP_MARGIN_MM;
      y = drawTableHeaderRow(doc, SIDE_MARGIN_MM, y, colWidths, headers, fontFamily, 7.2);
    }

    const row = rows[i];
    const empRaw = String(row.emplacement ?? '').trim();
    const artRaw = String(row.codeArticle ?? '').trim();
    const qtyText = qtyStrs[i];
    const comboRaw = artRaw ? `${artRaw}@${qtyText}` : '';

    // Fond alterné + grille fine
    const bg = i % 2 === 1 ? COLOR_PALE : COLOR_WHITE;
    doc.setFillColor(...bg);
    doc.rect(SIDE_MARGIN_MM, y, availableW, rowH, 'F');

    doc.setDrawColor(...COLOR_GRID);
    doc.setLineWidth(0.12);
    let cx = SIDE_MARGIN_MM;
    for (let c = 0; c < colWidths.length; c++) {
      doc.rect(cx, y, colWidths[c], rowH, 'S');
      cx += colWidths[c];
    }

    // Colonne 0 : Emplacement (Code 128)
    const empOk = drawCode128Cell(
      doc,
      encodeBinary,
      barcodeAscii(empRaw),
      empRaw,
      SIDE_MARGIN_MM,
      y,
      colWidths[0],
      rowH,
      barcodeH,
      barcodeLabelPt,
      4.5,
      fontFamily,
      false,
      MAX_MODULE_MM
    );
    if (!empOk) moduleWarning = true;

    // Colonne 1 : Code Article (Code 128)
    const col1X = SIDE_MARGIN_MM + colWidths[0];
    const artOk = drawCode128Cell(
      doc,
      encodeBinary,
      barcodeAscii(artRaw),
      artRaw,
      col1X,
      y,
      colWidths[1],
      rowH,
      barcodeH,
      barcodeLabelPt,
      4.5,
      fontFamily,
      false,
      MAX_MODULE_MM
    );
    if (!artOk) moduleWarning = true;

    // Colonne 2 : Désignation (2 lignes max, centrée)
    const col2X = col1X + colWidths[1];
    const desLines = wrapDesignationTwoLines(
      doc,
      row.designation,
      Math.max(4, colWidths[2] - 2 * CELL_PAD_MM - 0.7),
      fontFamily,
      bodySize
    );
    if (desLines.length > 0) {
      doc.setFont(fontFamily, 'normal');
      doc.setFontSize(bodySize);
      doc.setTextColor(...COLOR_INK);
      const totalBlockH = desLines.length * lineLeadingMm;
      const firstBaselineY =
        y + (rowH - totalBlockH) / 2 + lineLeadingMm * 0.72;
      for (let li = 0; li < desLines.length; li++) {
        doc.text(desLines[li], col2X + colWidths[2] / 2, firstBaselineY + li * lineLeadingMm, {
          align: 'center',
        });
      }
    }

    // Colonne 3 : Quantité
    const col3X = col2X + colWidths[2];
    doc.setFont(fontFamily, 'bold');
    doc.setFontSize(qtySize);
    doc.setTextColor(...COLOR_NAVY_DARK);
    doc.text(qtyText, col3X + colWidths[3] / 2, y + rowH / 2, {
      align: 'center',
      baseline: 'middle',
    });

    // Colonne 4 : Code-barre combiné CODE@QTE ou Observation
    if (includeQtyBc && comboRaw) {
      const col4X = col3X + colWidths[3];
      const comboOk = drawCode128Cell(
        doc,
        encodeBinary,
        barcodeAscii(comboRaw),
        comboRaw,
        col4X,
        y,
        colWidths[4],
        rowH,
        barcodeH,
        barcodeLabelPt,
        4.5,
        fontFamily,
        false,
        MAX_MODULE_MM
      );
      if (!comboOk) moduleWarning = true;
    }

    y += rowH;
  }

  const pageCount = applyNumberedFooters(
    doc,
    pageW,
    pageH,
    "Généré via l'application Inventaire Douchette"
  );

  const filename = customFilename ?? `inventaire_${formatFileStamp()}.pdf`;
  if (save) {
    doc.save(filename);
  }
  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);

  return {
    filename,
    pageCount,
    rowCount: rows.length,
    totalQty,
    moduleWarning,
    blobUrl,
    blob,
  };
}

/**
 * Extrait les emplacements uniques non vides dans leur ordre d'apparition exact.
 */
export function extractUniqueLocationsStats(rows: readonly PdfExportRow[]): Array<{
  emplacement: string;
  nbArticles: number;
  qteTotale: number;
}> {
  const order: string[] = [];
  const statsMap = new Map<string, { nbArticles: number; qteTotale: number }>();

  for (const row of rows) {
    const loc = String(row.emplacement ?? '').trim();
    if (!loc || loc === 'NON DÉFINI' || loc === '—') continue;
    const existing = statsMap.get(loc);
    const qty = Number.isFinite(row.quantite) ? row.quantite : 0;
    if (existing) {
      existing.nbArticles += 1;
      existing.qteTotale = roundQty(existing.qteTotale + qty);
    } else {
      order.push(loc);
      statsMap.set(loc, { nbArticles: 1, qteTotale: roundQty(qty) });
    }
  }

  return order.map((loc) => {
    const entry = statsMap.get(loc)!;
    return {
      emplacement: loc,
      nbArticles: entry.nbArticles,
      qteTotale: entry.qteTotale,
    };
  });
}

/**
 * Génère et télécharge la **Liste des emplacements PDF** avec codes-barres Code 128
 * dans l'ordre d'apparition de la vue filtrée et triée active.
 */
export function exportLocationsPdf(
  rows: readonly PdfExportRow[],
  settings: PdfExportSettings,
  customFilename?: string,
  save = true
): PdfGenerationResult {
  const stats = extractUniqueLocationsStats(rows);
  if (stats.length === 0) {
    throw new Error('Aucun emplacement renseigné dans les lignes filtrées.');
  }

  const orientation = settings.orientation === 'portrait' ? 'portrait' : 'landscape';
  const fontFamily: PdfFontFamily =
    settings.fontFamily === 'times' || settings.fontFamily === 'courier'
      ? settings.fontFamily
      : 'helvetica';
  const fontSize = Math.max(6, Math.min(12, Math.round(settings.fontSize)));
  const bodySize = Math.min(8.5, Math.max(6.5, fontSize - 0.3));
  const countSize = bodySize + 1.5;
  const storeName = settings.storeName.trim();

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const availableW = pageW - 2 * SIDE_MARGIN_MM;

  doc.setProperties({
    title: 'Liste des emplacements',
    author: 'Inventaire Douchette',
    subject: `${stats.length} emplacement(s)`,
  });

  const encodeBinary = createCode128Encoder();

  // En-tête document
  const titleText = storeName
    ? `LISTE DES EMPLACEMENTS  —  ${storeName}`
    : 'LISTE DES EMPLACEMENTS';
  const createdAt = formatFrenchDateTime();
  const summaryText = `${stats.length} emplacement(s)  ·  ${rows.length.toLocaleString(
    'fr-FR'
  )} ligne(s) source  ·  Édité le ${createdAt}`;

  let y = TOP_MARGIN_MM;
  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(15);
  doc.setTextColor(...COLOR_NAVY_DARK);
  doc.text(titleText, SIDE_MARGIN_MM, y + 4.5);
  y += 6.8;

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_MUTED);
  doc.text(summaryText, SIDE_MARGIN_MM, y + 2);
  y += 5.5;

  const proportions = orientation === 'landscape' ? [0.6, 0.2, 0.2] : [0.55, 0.225, 0.225];
  const colWidths = proportions.map((p) => availableW * p);
  const headers = ['Emplacement (code-barres)', 'Nb Articles', 'Qté Totale'];

  y = drawTableHeaderRow(doc, SIDE_MARGIN_MM, y, colWidths, headers, fontFamily, 7.5);

  const rowH = orientation === 'landscape' ? 19.0 : 18.3;
  const barcodeH = orientation === 'landscape' ? 9.9 : 9.2;
  const labelFontPt = 8.5;

  let moduleWarning = false;
  let totalQty = 0;

  for (let i = 0; i < stats.length; i++) {
    if (y + rowH > pageH - BOTTOM_MARGIN_MM) {
      doc.addPage();
      y = TOP_MARGIN_MM;
      y = drawTableHeaderRow(doc, SIDE_MARGIN_MM, y, colWidths, headers, fontFamily, 7.5);
    }

    const item = stats[i];
    totalQty = roundQty(totalQty + item.qteTotale);

    const bg = i % 2 === 1 ? COLOR_PALE : COLOR_WHITE;
    doc.setFillColor(...bg);
    doc.rect(SIDE_MARGIN_MM, y, availableW, rowH, 'F');

    doc.setDrawColor(...COLOR_GRID);
    doc.setLineWidth(0.12);
    let cx = SIDE_MARGIN_MM;
    for (let c = 0; c < colWidths.length; c++) {
      doc.rect(cx, y, colWidths[c], rowH, 'S');
      cx += colWidths[c];
    }

    const ok = drawCode128Cell(
      doc,
      encodeBinary,
      barcodeAscii(item.emplacement),
      item.emplacement,
      SIDE_MARGIN_MM,
      y,
      colWidths[0],
      rowH,
      barcodeH,
      labelFontPt,
      5.5,
      fontFamily,
      true,
      MAX_LOC_MODULE_MM
    );
    if (!ok) moduleWarning = true;

    doc.setFont(fontFamily, 'bold');
    doc.setFontSize(countSize);
    doc.setTextColor(...COLOR_NAVY_DARK);

    doc.text(String(item.nbArticles), SIDE_MARGIN_MM + colWidths[0] + colWidths[1] / 2, y + rowH / 2, {
      align: 'center',
      baseline: 'middle',
    });

    doc.text(
      formatQtyText(item.qteTotale),
      SIDE_MARGIN_MM + colWidths[0] + colWidths[1] + colWidths[2] / 2,
      y + rowH / 2,
      {
        align: 'center',
        baseline: 'middle',
      }
    );

    y += rowH;
  }

  const pageCount = applyNumberedFooters(
    doc,
    pageW,
    pageH,
    'Liste des emplacements — Application Inventaire Douchette'
  );

  const filename = customFilename ?? `emplacements_${formatFileStamp()}.pdf`;
  if (save) {
    doc.save(filename);
  }
  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);

  return {
    filename,
    pageCount,
    rowCount: stats.length,
    totalQty,
    moduleWarning,
    blobUrl,
    blob,
  };
}
