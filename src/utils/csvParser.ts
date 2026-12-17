/**
 * @fileoverview Analyseur syntaxique de fichiers tabulaires (Excel .xlsx, CSV, TSV, TXT)
 * et collages presse-papiers pour l'import du stock initial et des associations multi-codes-barres.
 */

import { readSheet } from 'read-excel-file/browser';
import {
  BarcodeImportRow,
  EntryImportRow,
  StockImportRow,
} from '../types/inventory';
import { parseStrictDecimal, roundQty } from './codeUtils';

/**
 * Ligne d'import de stock enrichie du numéro de ligne d'origine dans le fichier source.
 */
export interface ParsedStockImportRow extends StockImportRow {
  /** Numéro de ligne (1-indexé) dans le fichier ou collage source. */
  lineNumber: number;
}

/**
 * Ligne d'import multi-codes-barres enrichie du numéro de ligne d'origine.
 */
export interface ParsedBarcodeImportRow extends BarcodeImportRow {
  /** Numéro de ligne (1-indexé) dans le fichier ou collage source. */
  lineNumber: number;
}

/**
 * Erreur de validation détectée lors de l'analyse d'une ligne d'import de stock.
 */
export interface StockParseError {
  /** Numéro de ligne (1-indexé dans le fichier ou texte source). */
  lineNumber: number;
  /** Code article concerné. */
  code_article: string;
  /** Valeur brute de stock théorique rejetée. */
  rawStock: string;
  /** Message de validation explicite destiné à l'opérateur. */
  message: string;
}

/** Enregistrement logique extrait d'un fichier Excel ou CSV/TSV avec son numéro de ligne source. */
interface ParsedTabularRecord {
  lineNumber: number;
  cols: string[];
}

/**
 * Détecte automatiquement le délimiteur dominant (`\t`, `;` ou `,`) hors guillemets
 * sur les premières lignes logiques du texte importé.
 */
function detectDelimiter(text: string): string {
  const counts: Record<'\t' | ';' | ',', number> = {
    '\t': 0,
    ';': 0,
    ',': 0,
  };
  let inQuotes = false;
  let fieldHasContent = false;
  let recordsSeen = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes) {
        if (text[i + 1] === '"') {
          i++;
        } else {
          inQuotes = false;
        }
      } else if (!fieldHasContent) {
        inQuotes = true;
      }
      continue;
    }
    if (!inQuotes) {
      if (ch === '\t' || ch === ';' || ch === ',') {
        counts[ch]++;
        fieldHasContent = false;
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') {
          i++;
        }
        recordsSeen++;
        fieldHasContent = false;
        if (recordsSeen >= 5) break;
      } else if (!/\s/.test(ch)) {
        fieldHasContent = true;
      }
    }
  }

  const ordered: Array<['\t' | ';' | ',', number]> = [
    ['\t', counts['\t']],
    [';', counts[';']],
    [',', counts[',']],
  ];
  ordered.sort((a, b) => b[1] - a[1]);
  return ordered[0][1] > 0 ? ordered[0][0] : ';';
}

/**
 * Analyse l'intégralité d'un texte CSV/TSV en enregistrements logiques,
 * en préservant les sauts de ligne situés à l'intérieur de champs entre guillemets
 * ainsi que les guillemets doublés (`""`).
 */
function parseDelimitedRecords(text: string): ParsedTabularRecord[] {
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!cleanText.trim()) return [];

  const delimiter = detectDelimiter(cleanText);
  const records: ParsedTabularRecord[] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;
  let currentLine = 1;
  let recordStartLine = 1;

  const pushField = () => {
    row.push(current.trim());
    current = '';
  };

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];

    if (ch === '"') {
      if (inQuotes) {
        if (cleanText[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else if (current.trim().length === 0) {
        // Un guillemet n'ouvre un champ entre guillemets qu'en début de champ.
        current = '';
        inQuotes = true;
      } else {
        // Guillemet isolé dans un champ non cité (ex. « 1/2" ») : conservé tel quel.
        current += '"';
      }
    } else if (ch === delimiter && !inQuotes) {
      pushField();
    } else if ((ch === '\r' || ch === '\n') && !inQuotes) {
      if (ch === '\r' && cleanText[i + 1] === '\n') {
        i++;
      }
      pushField();
      if (row.some((c) => c.length > 0)) {
        records.push({ lineNumber: recordStartLine, cols: row });
      }
      row = [];
      current = '';
      currentLine++;
      recordStartLine = currentLine;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleanText[i + 1] === '\n') {
        i++;
      }
      current += '\n';
      currentLine++;
    } else {
      current += ch;
    }
  }

  pushField();
  if (row.some((c) => c.length > 0)) {
    records.push({ lineNumber: recordStartLine, cols: row });
  }

  return records;
}

/**
 * Convertit une valeur de cellule Excel en chaîne nettoyée.
 */
function stringifyExcelCell(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) return cell.toISOString();
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : '';
  if (typeof cell === 'boolean') return cell ? '1' : '0';
  return String(cell).trim();
}

/**
 * Lit la première feuille d'un classeur Excel (.xlsx) et la convertit en enregistrements tabulaires.
 */
async function readXlsxRecords(file: File): Promise<ParsedTabularRecord[]> {
  const sheetData = await readSheet(file);
  const records: ParsedTabularRecord[] = [];
  for (let i = 0; i < sheetData.length; i++) {
    const rawRow = sheetData[i] ?? [];
    const cols = rawRow.map(stringifyExcelCell);
    if (cols.some((c) => c.length > 0)) {
      records.push({ lineNumber: i + 1, cols });
    }
  }
  return records;
}

/**
 * Normalise un intitulé de colonne pour faciliter la détection heuristique d'en-têtes.
 */
function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Indique si un intitulé de colonne normalisé désigne un code-barres.
 */
function isBarcodeHeader(normalizedHeader: string): boolean {
  if (!normalizedHeader) return false;
  return (
    ['codebarre', 'codeabarre', 'codesbarre', 'barcode', 'ean', 'gtin'].some((k) =>
      normalizedHeader.includes(k)
    ) ||
    normalizedHeader === 'cb' ||
    normalizedHeader === 'codecb' ||
    normalizedHeader === 'codeean' ||
    normalizedHeader === 'codegtin' ||
    /^ean\d*$/.test(normalizedHeader) ||
    /^gtin\d*$/.test(normalizedHeader)
  );
}

/**
 * Indique si un intitulé de colonne normalisé désigne un code article (à l'exclusion des codes-barres).
 */
function isCodeArticleHeader(normalizedHeader: string): boolean {
  if (!normalizedHeader || isBarcodeHeader(normalizedHeader)) return false;
  const exactAliases = [
    'codearticle',
    'codearticles',
    'codeart',
    'article',
    'articles',
    'ref',
    'reference',
    'references',
    'sku',
    'code',
    'codarticle',
    'codeproduit',
    'codeproduits',
    'refarticle',
    'refproduit',
    'narticle',
    'nref',
    'nreference',
    'numeroarticle',
    'numeroref',
    'numeroreference',
  ];
  const headerPattern =
    /^(?:code|ref|reference|sku|n|no|num|numero)(?:de|d|du|del|des|la|le|l)*(?:article|articles|produit|produits|reference|references|ref)$/;
  const knownPhrases = [
    'codearticle',
    'referencearticle',
    'refarticle',
    'articlecode',
    'codeproduit',
    'refproduit',
  ];
  return (
    exactAliases.includes(normalizedHeader) ||
    headerPattern.test(normalizedHeader) ||
    knownPhrases.some((phrase) => normalizedHeader.includes(phrase))
  );
}

/**
 * Indique si un intitulé de colonne normalisé désigne un emplacement.
 */
function isEmplacementHeader(normalizedHeader: string): boolean {
  if (!normalizedHeader) return false;
  return (
    ['emplacement', 'emplacements', 'empl', 'emplace', 'localisation', 'location', 'loc', 'zone', 'rack', 'allee', 'allees'].includes(
      normalizedHeader
    ) ||
    ['emplacement', 'localisation', 'location'].some((k) =>
      normalizedHeader.includes(k)
    ) ||
    ['zonestockage', 'zonedestockage', 'alleedestockage', 'rackstockage'].includes(
      normalizedHeader
    )
  );
}

/**
 * Indique si un intitulé de colonne normalisé désigne une désignation / un libellé.
 */
function isDesignationHeader(normalizedHeader: string): boolean {
  if (!normalizedHeader) return false;
  return (
    ['designation', 'libelle', 'description', 'intitule'].some((k) =>
      normalizedHeader.includes(k)
    ) ||
    [
      'nom',
      'produit',
      'label',
      'desig',
      'des',
      'lib',
      'nomarticle',
      'nomproduit',
      'libellearticle',
      'libelleproduit',
    ].includes(normalizedHeader)
  );
}

/**
 * Indique si un intitulé de colonne normalisé désigne un stock théorique / une quantité.
 */
function isStockHeader(normalizedHeader: string): boolean {
  if (!normalizedHeader) return false;
  return (
    ['stock', 'theorique', 'quantite', 'qte', 'qty'].some((k) =>
      normalizedHeader.includes(k)
    ) ||
    ['theo', 'quant'].includes(normalizedHeader)
  );
}

interface StockColumnIndices {
  barcodeIdx: number;
  codeIdx: number;
  empIdx: number;
  desigIdx: number;
  stockIdx: number;
  matchedCount: number;
}

/**
 * Mappe les colonnes d'un import de stock à partir des en-têtes normalisés,
 * en réservant les colonnes techniques (`ref_id`, `id`) et les codes-barres.
 */
function detectStockColumns(firstCols: string[]): StockColumnIndices {
  const reserved = new Set<number>();

  const barcodeIdx = firstCols.findIndex(isBarcodeHeader);
  if (barcodeIdx >= 0) reserved.add(barcodeIdx);

  const refIdIdx = firstCols.findIndex(isRefIdHeader);
  if (refIdIdx >= 0) reserved.add(refIdIdx);

  const internalIdIdx = firstCols.findIndex(isInternalIdHeader);
  if (internalIdIdx >= 0) reserved.add(internalIdIdx);

  const codeIdx = firstCols.findIndex(
    (c, idx) => !reserved.has(idx) && isCodeArticleHeader(c)
  );
  if (codeIdx >= 0) reserved.add(codeIdx);

  const empIdx = firstCols.findIndex(
    (c, idx) => !reserved.has(idx) && isEmplacementHeader(c)
  );
  if (empIdx >= 0) reserved.add(empIdx);

  const desigIdx = firstCols.findIndex(
    (c, idx) => !reserved.has(idx) && isDesignationHeader(c)
  );
  if (desigIdx >= 0) reserved.add(desigIdx);

  const stockIdx = firstCols.findIndex(
    (c, idx) => !reserved.has(idx) && isStockHeader(c)
  );

  const matchedCount = [barcodeIdx, codeIdx, empIdx, desigIdx, stockIdx].filter(
    (idx) => idx >= 0
  ).length;

  return { barcodeIdx, codeIdx, empIdx, desigIdx, stockIdx, matchedCount };
}

/**
 * Détermine si la première ligne correspond à un en-tête (au moins deux colonnes
 * reconnues, ou une unique colonne d'en-tête) afin de ne pas confondre une ligne
 * de données dont le code article commence par « REF » avec un en-tête.
 */
function isDetectedHeaderRow(cols: string[], matchedCount: number): boolean {
  if (matchedCount >= 2) return true;
  if (matchedCount === 1) {
    return cols.filter((c) => c.trim().length > 0).length <= 1;
  }
  return false;
}

/**
 * Convertit une chaîne numérique décimale (virgule ou point unique, espaces de milliers
 * ignorés) en nombre fini.
 */
function parseNumber(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  const compact = trimmed.replace(/[\s\u00A0\u202F]+/g, '');
  if (!compact) return fallback;

  if (!/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(compact)) {
    return fallback;
  }

  const normalized = compact.replace(',', '.');
  const n = Number(normalized);
  if (!Number.isFinite(n)) return fallback;
  return n === 0 ? 0 : n;
}

/**
 * Transforme une matrice d'enregistrements tabulaires en lignes normalisées d'import de stock.
 */
function parseStockRecords(records: ParsedTabularRecord[]): {
  rows: ParsedStockImportRow[];
  hasHeader: boolean;
  errors: StockParseError[];
} {
  if (records.length === 0) return { rows: [], hasHeader: false, errors: [] };

  const firstCols = records[0].cols.map(normalizeHeader);
  const {
    barcodeIdx: barcodeIdxHeader,
    codeIdx: codeIdxHeader,
    empIdx: empIdxHeader,
    desigIdx: desigIdxHeader,
    stockIdx: stockIdxHeader,
    matchedCount,
  } = detectStockColumns(firstCols);

  const hasHeader = isDetectedHeaderRow(records[0].cols, matchedCount);

  const dataStartIndex = hasHeader ? 1 : 0;
  const rows: ParsedStockImportRow[] = [];
  const errors: StockParseError[] = [];

  for (let i = dataStartIndex; i < records.length; i++) {
    const { lineNumber, cols } = records[i];
    if (cols.every((c) => c === '')) continue;

    if (hasHeader) {
      const code = (codeIdxHeader >= 0 ? cols[codeIdxHeader] ?? '' : '').trim();
      if (!code) continue;
      const rawStock = stockIdxHeader >= 0 ? cols[stockIdxHeader] ?? '' : '';
      const parsedStock = stockIdxHeader >= 0 ? parseNumber(rawStock, 0) : 0;
      if (parsedStock < 0) {
        errors.push({
          lineNumber,
          code_article: code.toUpperCase(),
          rawStock: rawStock.trim(),
          message: `Ligne ${lineNumber} (${code.toUpperCase()}) : stock théorique négatif interdit (${rawStock.trim()}).`,
        });
        continue;
      }
      const rawBarcode =
        barcodeIdxHeader >= 0 ? (cols[barcodeIdxHeader] ?? '').trim() : '';
      rows.push({
        lineNumber,
        emplacement:
          empIdxHeader >= 0 ? (cols[empIdxHeader] ?? '').trim() : '',
        code_article: code,
        designation:
          desigIdxHeader >= 0 ? (cols[desigIdxHeader] ?? '').trim() : '',
        stock_theorique: roundQty(parsedStock),
        barcode: rawBarcode ? rawBarcode : undefined,
      });
    } else {
      // Ordre standard sans en-tête : Emplacement ; Code Article ; Désignation ; Stock Théorique ; [Code-Barre]
      if (cols.length >= 4) {
        const code = (cols[1] ?? '').trim();
        const rawStock = cols[3] ?? '';
        const parsedStock = parseNumber(rawStock, 0);
        if (parsedStock < 0) {
          errors.push({
            lineNumber,
            code_article: code.toUpperCase() || '(inconnu)',
            rawStock: rawStock.trim(),
            message: `Ligne ${lineNumber} (${code.toUpperCase() || 'inconnu'}) : stock théorique négatif interdit (${rawStock.trim()}).`,
          });
          continue;
        }
        const rawBarcode = (cols[4] ?? '').trim();
        rows.push({
          lineNumber,
          emplacement: (cols[0] ?? '').trim(),
          code_article: code,
          designation: (cols[2] ?? '').trim(),
          stock_theorique: roundQty(parsedStock),
          barcode: rawBarcode ? rawBarcode : undefined,
        });
      } else if (cols.length === 3) {
        const code = (cols[0] ?? '').trim();
        const rawStock = cols[2] ?? '';
        const parsedStock = parseNumber(rawStock, 0);
        if (parsedStock < 0) {
          errors.push({
            lineNumber,
            code_article: code.toUpperCase() || '(inconnu)',
            rawStock: rawStock.trim(),
            message: `Ligne ${lineNumber} (${code.toUpperCase() || 'inconnu'}) : stock théorique négatif interdit (${rawStock.trim()}).`,
          });
          continue;
        }
        rows.push({
          lineNumber,
          emplacement: '',
          code_article: code,
          designation: (cols[1] ?? '').trim(),
          stock_theorique: roundQty(parsedStock),
        });
      } else if (cols.length === 2) {
        rows.push({
          lineNumber,
          emplacement: '',
          code_article: (cols[0] ?? '').trim(),
          designation: (cols[1] ?? '').trim(),
          stock_theorique: 0,
        });
      } else if (cols.length === 1) {
        rows.push({
          lineNumber,
          emplacement: '',
          code_article: (cols[0] ?? '').trim(),
          designation: '',
          stock_theorique: 0,
        });
      }
    }
  }

  return { rows, hasHeader, errors };
}

/**
 * Transforme une matrice d'enregistrements tabulaires en lignes normalisées multi-codes-barres.
 */
function parseBarcodeRecords(records: ParsedTabularRecord[]): {
  rows: ParsedBarcodeImportRow[];
  hasHeader: boolean;
} {
  if (records.length === 0) return { rows: [], hasHeader: false };

  const firstCols = records[0].cols.map(normalizeHeader);

  const barcodeIdxHeader = firstCols.findIndex(isBarcodeHeader);
  const codeIdxHeader = firstCols.findIndex(
    (c, idx) => idx !== barcodeIdxHeader && isCodeArticleHeader(c)
  );
  const qtyIdxHeader = firstCols.findIndex(
    (c, idx) =>
      idx !== barcodeIdxHeader &&
      idx !== codeIdxHeader &&
      ['quantite', 'qte', 'colis', 'qty', 'multiplicateur', 'increment'].some((k) =>
        c.includes(k)
      )
  );

  const hasHeader = codeIdxHeader !== -1 || barcodeIdxHeader !== -1;
  const dataStartIndex = hasHeader ? 1 : 0;
  const rows: ParsedBarcodeImportRow[] = [];

  for (let i = dataStartIndex; i < records.length; i++) {
    const { lineNumber, cols } = records[i];
    if (cols.every((c) => c === '')) continue;

    if (hasHeader) {
      const code = codeIdxHeader >= 0 ? cols[codeIdxHeader] ?? '' : '';
      const bc = barcodeIdxHeader >= 0 ? cols[barcodeIdxHeader] ?? '' : '';
      if (!code.trim() || !bc.trim()) continue;
      const q = qtyIdxHeader >= 0 ? parseNumber(cols[qtyIdxHeader], 1) : 1;
      const roundedQ = q > 0 ? roundQty(q) : 1;
      rows.push({
        lineNumber,
        code_article: code,
        barcode: bc,
        quantite_colis: roundedQ > 0 ? roundedQ : 1,
      });
    } else if (cols.length >= 2) {
      const q = cols[2] ? parseNumber(cols[2], 1) : 1;
      const roundedQ = q > 0 ? roundQty(q) : 1;
      rows.push({
        lineNumber,
        code_article: cols[0] ?? '',
        barcode: cols[1] ?? '',
        quantite_colis: roundedQ > 0 ? roundedQ : 1,
      });
    }
  }

  return { rows, hasHeader };
}

/**
 * Analyse un texte brut (CSV, TSV ou collage Excel/Odoo) en lignes d'import de stock.
 */
export function parseStockImportText(text: string): {
  rows: ParsedStockImportRow[];
  hasHeader: boolean;
  errors: StockParseError[];
} {
  return parseStockRecords(parseDelimitedRecords(text));
}

/**
 * Analyse un fichier Excel (.xlsx) en lignes d'import de stock.
 */
export async function parseStockXlsxFile(file: File): Promise<{
  rows: ParsedStockImportRow[];
  hasHeader: boolean;
  errors: StockParseError[];
}> {
  const records = await readXlsxRecords(file);
  return parseStockRecords(records);
}

/**
 * Analyse un texte brut (CSV, TSV ou collage tabulaire) en lignes d'import multi-codes-barres.
 */
export function parseBarcodeImportText(text: string): {
  rows: ParsedBarcodeImportRow[];
  hasHeader: boolean;
} {
  return parseBarcodeRecords(parseDelimitedRecords(text));
}

/**
 * Analyse un fichier Excel (.xlsx) en lignes d'import multi-codes-barres.
 */
export async function parseBarcodeXlsxFile(file: File): Promise<{
  rows: ParsedBarcodeImportRow[];
  hasHeader: boolean;
}> {
  const records = await readXlsxRecords(file);
  return parseBarcodeRecords(records);
}

/** Ligne brute analysée pour l'assistant d'importation avec erreurs syntaxiques éventuelles. */
export interface WizardParsedRow<T> {
  lineNumber: number;
  data: T;
  parseErrors: string[];
}

function parseFlexibleTimestamp(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Format français DD/MM/YYYY [HH:mm[:ss]] (issu notamment des exports CSV)
  const frMatch =
    /^(\d{2})\/(\d{2})\/(\d{4})(?:[,\s]+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (frMatch) {
    const [, dd, mm, yyyy, hh = '00', min = '00', ss = '00'] = frMatch;
    const d = new Date(
      Number(yyyy),
      Number(mm) - 1,
      Number(dd),
      Number(hh),
      Number(min),
      Number(ss)
    );
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
    return null;
  }

  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString();
  }
  return null;
}

function parseDecimalCell(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, value: null };
  const compact = trimmed.replace(/[\s\u00A0\u202F]+/g, '');
  const parsed = parseStrictDecimal(compact);
  if (parsed === null) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed };
}

function isRefIdHeader(normalizedHeader: string): boolean {
  return ['refid', 'idref', 'referenceid'].includes(normalizedHeader);
}

function isInternalIdHeader(normalizedHeader: string): boolean {
  return normalizedHeader === 'id' || normalizedHeader === 'idinterne';
}

function parseStockRecordsForWizard(records: ParsedTabularRecord[]): {
  rows: WizardParsedRow<StockImportRow>[];
  hasHeader: boolean;
} {
  if (records.length === 0) return { rows: [], hasHeader: false };

  const firstCols = records[0].cols.map(normalizeHeader);
  const {
    barcodeIdx,
    codeIdx,
    empIdx,
    desigIdx,
    stockIdx,
    matchedCount,
  } = detectStockColumns(firstCols);

  const hasHeader = isDetectedHeaderRow(records[0].cols, matchedCount);

  const dataStartIndex = hasHeader ? 1 : 0;
  const rows: WizardParsedRow<StockImportRow>[] = [];

  for (let i = dataStartIndex; i < records.length; i++) {
    const { lineNumber, cols } = records[i];
    if (cols.every((c) => c === '')) continue;

    const parseErrors: string[] = [];
    let emplacement = '';
    let code_article = '';
    let designation = '';
    let rawStock = '';
    let barcode: string | undefined;

    if (hasHeader) {
      code_article = codeIdx >= 0 ? cols[codeIdx] ?? '' : '';
      emplacement = empIdx >= 0 ? cols[empIdx] ?? '' : '';
      designation = desigIdx >= 0 ? cols[desigIdx] ?? '' : '';
      rawStock = stockIdx >= 0 ? cols[stockIdx] ?? '' : '';
      const rawBc = barcodeIdx >= 0 ? cols[barcodeIdx] ?? '' : '';
      barcode = rawBc.trim() ? rawBc.trim() : undefined;
    } else if (cols.length >= 4) {
      emplacement = cols[0] ?? '';
      code_article = cols[1] ?? '';
      designation = cols[2] ?? '';
      rawStock = cols[3] ?? '';
      barcode = cols[4]?.trim() ? cols[4].trim() : undefined;
    } else if (cols.length === 3) {
      code_article = cols[0] ?? '';
      designation = cols[1] ?? '';
      rawStock = cols[2] ?? '';
    } else if (cols.length === 2) {
      code_article = cols[0] ?? '';
      designation = cols[1] ?? '';
    } else {
      code_article = cols[0] ?? '';
    }

    code_article = code_article.trim();
    emplacement = emplacement.trim();
    designation = designation.trim();

    if (!code_article.trim()) {
      parseErrors.push('Code article obligatoire manquant.');
    }

    const parsedStock = parseDecimalCell(rawStock);
    let stock_theorique = 0;
    if (!parsedStock.valid) {
      parseErrors.push(`Stock théorique invalide (« ${rawStock.trim()} »).`);
    } else if (parsedStock.value !== null) {
      if (parsedStock.value < 0) {
        parseErrors.push(`Stock théorique négatif interdit (${parsedStock.value}).`);
      }
      stock_theorique = roundQty(parsedStock.value);
    }

    rows.push({
      lineNumber,
      data: {
        emplacement,
        code_article,
        designation,
        stock_theorique,
        barcode,
      },
      parseErrors,
    });
  }

  return { rows, hasHeader };
}

function parseBarcodeRecordsForWizard(records: ParsedTabularRecord[]): {
  rows: WizardParsedRow<BarcodeImportRow>[];
  hasHeader: boolean;
} {
  if (records.length === 0) return { rows: [], hasHeader: false };

  const firstCols = records[0].cols.map(normalizeHeader);
  const barcodeIdx = firstCols.findIndex(isBarcodeHeader);
  const refIdIdx = firstCols.findIndex(isRefIdHeader);
  const codeIdx = firstCols.findIndex(
    (c, idx) =>
      idx !== barcodeIdx &&
      idx !== refIdIdx &&
      !isInternalIdHeader(c) &&
      isCodeArticleHeader(c)
  );
  const qtyIdx = firstCols.findIndex(
    (c, idx) =>
      idx !== barcodeIdx &&
      idx !== codeIdx &&
      idx !== refIdIdx &&
      ['quantite', 'qte', 'colis', 'qty', 'multiplicateur', 'increment'].some((k) =>
        c.includes(k)
      )
  );
  const empIdx = firstCols.findIndex((c) =>
    ['emplacement', 'loc', 'location', 'zone', 'rack', 'allee'].some((k) => c.includes(k))
  );

  const hasHeader =
    codeIdx !== -1 || barcodeIdx !== -1 || refIdIdx !== -1;
  const dataStartIndex = hasHeader ? 1 : 0;
  const rows: WizardParsedRow<BarcodeImportRow>[] = [];

  for (let i = dataStartIndex; i < records.length; i++) {
    const { lineNumber, cols } = records[i];
    if (cols.every((c) => c === '')) continue;

    const parseErrors: string[] = [];
    let code_article = '';
    let barcode = '';
    let rawQty = '';
    let ref_id: string | undefined;
    let emplacement: string | undefined;

    if (hasHeader) {
      code_article = codeIdx >= 0 ? cols[codeIdx] ?? '' : '';
      barcode = barcodeIdx >= 0 ? cols[barcodeIdx] ?? '' : '';
      rawQty = qtyIdx >= 0 ? cols[qtyIdx] ?? '' : '';
      const rawRefId = refIdIdx >= 0 ? cols[refIdIdx] ?? '' : '';
      ref_id = rawRefId.trim() ? rawRefId.trim() : undefined;
      const rawEmp = empIdx >= 0 ? cols[empIdx] ?? '' : '';
      emplacement = rawEmp.trim() ? rawEmp.trim() : undefined;
    } else if (cols.length >= 2) {
      code_article = cols[0] ?? '';
      barcode = cols[1] ?? '';
      rawQty = cols[2] ?? '';
      emplacement = cols[3]?.trim() ? cols[3].trim() : undefined;
    } else {
      code_article = cols[0] ?? '';
    }

    if (!barcode.trim()) {
      parseErrors.push('Code-barre obligatoire manquant.');
    }
    if (!code_article.trim() && !ref_id) {
      parseErrors.push('Code article ou ref_id cible manquant.');
    }

    const parsedQty = parseDecimalCell(rawQty);
    let quantite_colis = 1;
    if (!parsedQty.valid) {
      parseErrors.push(`Quantité colis invalide (« ${rawQty.trim()} »).`);
    } else if (parsedQty.value !== null) {
      if (parsedQty.value <= 0) {
        parseErrors.push(`Quantité colis doit être > 0 (reçu ${parsedQty.value}).`);
      } else {
        quantite_colis = roundQty(parsedQty.value);
      }
    }

    rows.push({
      lineNumber,
      data: {
        ...(ref_id ? { ref_id } : {}),
        code_article,
        barcode,
        quantite_colis,
        ...(emplacement ? { emplacement } : {}),
      },
      parseErrors,
    });
  }

  return { rows, hasHeader };
}

function parseEntryRecordsForWizard(records: ParsedTabularRecord[]): {
  rows: WizardParsedRow<EntryImportRow>[];
  hasHeader: boolean;
} {
  if (records.length === 0) return { rows: [], hasHeader: false };

  const firstCols = records[0].cols.map(normalizeHeader);
  const timestampIdx = firstCols.findIndex((c) =>
    ['horodatage', 'timestamp', 'date'].some((k) => c.includes(k))
  );
  const empIdx = firstCols.findIndex((c) =>
    ['emplacement', 'loc', 'location', 'zone', 'rack', 'allee'].some((k) => c.includes(k))
  );
  const refIdIdx = firstCols.findIndex(isRefIdHeader);
  const idIdx = firstCols.findIndex(isInternalIdHeader);
  const barcodeIdx = firstCols.findIndex(
    (c) =>
      isBarcodeHeader(c) ||
      ['codescanne', 'scanned', 'scan'].some((k) => c.includes(k))
  );
  const codeIdx = firstCols.findIndex(
    (c, idx) =>
      idx !== barcodeIdx &&
      idx !== refIdIdx &&
      idx !== idIdx &&
      isCodeArticleHeader(c)
  );
  const desigIdx = firstCols.findIndex((c) =>
    ['designation', 'libelle', 'nom', 'description', 'produit', 'label'].some((k) =>
      c.includes(k)
    )
  );
  const qtyIdx = firstCols.findIndex((c) =>
    ['quantite', 'qte', 'qty', 'compte'].some((k) => c.includes(k))
  );

  const hasHeader =
    codeIdx !== -1 ||
    qtyIdx !== -1 ||
    timestampIdx !== -1 ||
    refIdIdx !== -1 ||
    barcodeIdx !== -1;

  const dataStartIndex = hasHeader ? 1 : 0;
  const rows: WizardParsedRow<EntryImportRow>[] = [];

  for (let i = dataStartIndex; i < records.length; i++) {
    const { lineNumber, cols } = records[i];
    if (cols.every((c) => c === '')) continue;

    const parseErrors: string[] = [];
    let rawTimestamp = '';
    let emplacement = '';
    let code_article = '';
    let designation: string | undefined;
    let barcode_scanned: string | undefined;
    let rawQty = '';
    let ref_id: string | undefined;
    let id: string | undefined;

    if (hasHeader) {
      rawTimestamp = timestampIdx >= 0 ? cols[timestampIdx] ?? '' : '';
      emplacement = empIdx >= 0 ? cols[empIdx] ?? '' : '';
      code_article = codeIdx >= 0 ? cols[codeIdx] ?? '' : '';
      const rawDesig = desigIdx >= 0 ? cols[desigIdx] ?? '' : '';
      designation = rawDesig.trim() ? rawDesig.trim() : undefined;
      const rawBc = barcodeIdx >= 0 ? cols[barcodeIdx] ?? '' : '';
      barcode_scanned = rawBc.trim() ? rawBc.trim() : undefined;
      rawQty = qtyIdx >= 0 ? cols[qtyIdx] ?? '' : '';
      const rawRefId = refIdIdx >= 0 ? cols[refIdIdx] ?? '' : '';
      ref_id = rawRefId.trim() ? rawRefId.trim() : undefined;
      const rawId = idIdx >= 0 ? cols[idIdx] ?? '' : '';
      id = rawId.trim() ? rawId.trim() : undefined;
    } else if (cols.length >= 6) {
      // Format aligné sur l'export inventory_entries : Horodatage;Emplacement;Code Article;Désignation;Code Scanné;Quantité;[Ref ID];[ID Interne]
      rawTimestamp = cols[0] ?? '';
      emplacement = cols[1] ?? '';
      code_article = cols[2] ?? '';
      designation = cols[3]?.trim() ? cols[3].trim() : undefined;
      barcode_scanned = cols[4]?.trim() ? cols[4].trim() : undefined;
      rawQty = cols[5] ?? '';
      ref_id = cols[6]?.trim() ? cols[6].trim() : undefined;
      id = cols[7]?.trim() ? cols[7].trim() : undefined;
    } else if (cols.length === 5) {
      emplacement = cols[0] ?? '';
      code_article = cols[1] ?? '';
      designation = cols[2]?.trim() ? cols[2].trim() : undefined;
      barcode_scanned = cols[3]?.trim() ? cols[3].trim() : undefined;
      rawQty = cols[4] ?? '';
    } else if (cols.length === 4) {
      emplacement = cols[0] ?? '';
      code_article = cols[1] ?? '';
      barcode_scanned = cols[2]?.trim() ? cols[2].trim() : undefined;
      rawQty = cols[3] ?? '';
    } else if (cols.length === 3) {
      emplacement = cols[0] ?? '';
      code_article = cols[1] ?? '';
      rawQty = cols[2] ?? '';
    } else if (cols.length === 2) {
      code_article = cols[0] ?? '';
      rawQty = cols[1] ?? '';
    } else {
      code_article = cols[0] ?? '';
    }

    if (!code_article.trim() && !ref_id) {
      parseErrors.push('Code article ou ref_id obligatoire manquant.');
    }

    let quantite = 0;
    if (!rawQty.trim()) {
      parseErrors.push('Quantité obligatoire manquante.');
    } else {
      const parsedQty = parseDecimalCell(rawQty);
      if (!parsedQty.valid || parsedQty.value === null) {
        parseErrors.push(`Quantité invalide (« ${rawQty.trim()} »).`);
      } else if (parsedQty.value <= 0) {
        parseErrors.push(`La quantité doit être strictement > 0 (reçu ${parsedQty.value}).`);
      } else {
        quantite = roundQty(parsedQty.value);
      }
    }

    let timestamp: string | undefined;
    if (rawTimestamp.trim()) {
      const parsedTs = parseFlexibleTimestamp(rawTimestamp);
      if (!parsedTs) {
        parseErrors.push(`Horodatage invalide (« ${rawTimestamp.trim()} »).`);
      } else {
        timestamp = parsedTs;
      }
    }

    rows.push({
      lineNumber,
      data: {
        ...(id ? { id } : {}),
        ...(timestamp ? { timestamp } : {}),
        emplacement,
        ...(ref_id ? { ref_id } : {}),
        code_article,
        ...(designation ? { designation } : {}),
        ...(barcode_scanned ? { barcode_scanned } : {}),
        quantite,
      },
      parseErrors,
    });
  }

  return { rows, hasHeader };
}

/** Analyse détaillée d'un texte tabulaire pour l'assistant d'importation (Références). */
export function parseStockForWizardText(text: string): {
  rows: WizardParsedRow<StockImportRow>[];
  hasHeader: boolean;
} {
  return parseStockRecordsForWizard(parseDelimitedRecords(text));
}

/** Analyse détaillée d'un fichier Excel (.xlsx) pour l'assistant d'importation (Références). */
export async function parseStockForWizardXlsx(file: File): Promise<{
  rows: WizardParsedRow<StockImportRow>[];
  hasHeader: boolean;
}> {
  return parseStockRecordsForWizard(await readXlsxRecords(file));
}

/** Analyse détaillée d'un texte tabulaire pour l'assistant d'importation (Codes-barres). */
export function parseBarcodesForWizardText(text: string): {
  rows: WizardParsedRow<BarcodeImportRow>[];
  hasHeader: boolean;
} {
  return parseBarcodeRecordsForWizard(parseDelimitedRecords(text));
}

/** Analyse détaillée d'un fichier Excel (.xlsx) pour l'assistant d'importation (Codes-barres). */
export async function parseBarcodesForWizardXlsx(file: File): Promise<{
  rows: WizardParsedRow<BarcodeImportRow>[];
  hasHeader: boolean;
}> {
  return parseBarcodeRecordsForWizard(await readXlsxRecords(file));
}

/** Analyse détaillée d'un texte tabulaire pour l'assistant d'importation (Saisies/Mouvements). */
export function parseEntriesForWizardText(text: string): {
  rows: WizardParsedRow<EntryImportRow>[];
  hasHeader: boolean;
} {
  return parseEntryRecordsForWizard(parseDelimitedRecords(text));
}

/** Analyse détaillée d'un fichier Excel (.xlsx) pour l'assistant d'importation (Saisies/Mouvements). */
export async function parseEntriesForWizardXlsx(file: File): Promise<{
  rows: WizardParsedRow<EntryImportRow>[];
  hasHeader: boolean;
}> {
  return parseEntryRecordsForWizard(await readXlsxRecords(file));
}

