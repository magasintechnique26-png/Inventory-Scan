/**
 * @fileoverview Générateur d'étiquettes Zebra (aperçu SVG, impression navigateur, PDF et flux ZPL II).
 * Toutes les dimensions sont exprimées en millimètres pour l'aperçu et le PDF, puis converties
 * en points (dots) selon la résolution de l'imprimante (203 ou 300 DPI) pour le flux ZPL.
 */

import { jsPDF } from 'jspdf';
import JsBarcode from 'jsbarcode';
import writeXlsxFile, { type Row } from 'write-excel-file/browser';

/** Formats d'étiquettes Zebra disponibles. */
export type ZebraLabelFormatId = 'article-50x30' | 'article-40x25' | 'rayon-70x40';

/** Description d'un format physique d'étiquette. */
export interface ZebraLabelFormat {
  id: ZebraLabelFormatId;
  /** Libellé affiché dans le sélecteur de format. */
  label: string;
  /** Largeur physique en millimètres. */
  widthMm: number;
  /** Hauteur physique en millimètres. */
  heightMm: number;
  /** Usage principal du format (article ou rayon). */
  kind: 'article' | 'rayon';
}

/** Catalogue des formats d'étiquettes proposés. */
export const ZEBRA_LABEL_FORMATS: readonly ZebraLabelFormat[] = [
  {
    id: 'article-50x30',
    label: 'Étiquette Article 50 x 30 mm (Standard Zebra)',
    widthMm: 50,
    heightMm: 30,
    kind: 'article',
  },
  {
    id: 'article-40x25',
    label: 'Étiquette Article 40 x 25 mm (Compacte)',
    widthMm: 40,
    heightMm: 25,
    kind: 'article',
  },
  {
    id: 'rayon-70x40',
    label: 'Étiquette Rayon 70 x 40 mm',
    widthMm: 70,
    heightMm: 40,
    kind: 'rayon',
  },
];

/** Résout un format d'étiquette par son identifiant avec repli sur le format standard. */
export function getZebraLabelFormat(id: ZebraLabelFormatId): ZebraLabelFormat {
  return ZEBRA_LABEL_FORMATS.find((format) => format.id === id) ?? ZEBRA_LABEL_FORMATS[0];
}

/** Types de contenu de code-barres Code 128. */
export type ZebraCodeTypeId =
  | 'code128-article-designation'
  | 'code128-barcode'
  | 'code128-article';

/** Stratégie de sélection de la valeur encodée dans le Code 128. */
export type ZebraCodeEncodeMode = 'barcode-or-article' | 'barcode' | 'article';

/** Description d'un type de code-barres proposé. */
export interface ZebraCodeType {
  id: ZebraCodeTypeId;
  label: string;
  encode: ZebraCodeEncodeMode;
}

/** Catalogue des types de codes proposés. */
export const ZEBRA_CODE_TYPES: readonly ZebraCodeType[] = [
  {
    id: 'code128-article-designation',
    label: 'Code 128 (Code Article + Désignation)',
    encode: 'barcode-or-article',
  },
  {
    id: 'code128-barcode',
    label: 'Code 128 (Code-Barres principal)',
    encode: 'barcode',
  },
  {
    id: 'code128-article',
    label: 'Code 128 (Code Article seul)',
    encode: 'article',
  },
];

/** Résout un type de code par son identifiant avec repli sur le type par défaut. */
export function getZebraCodeType(id: ZebraCodeTypeId): ZebraCodeType {
  return ZEBRA_CODE_TYPES.find((codeType) => codeType.id === id) ?? ZEBRA_CODE_TYPES[0];
}

/** Résolution d'impression Zebra supportée. */
export type ZebraDpi = 203 | 300;

/** Paramètres avancés Zebra appliqués au flux ZPL. */
export interface ZebraAdvancedSettings {
  /** Résolution de l'imprimante en points par pouce. */
  dpi: ZebraDpi;
  /** Largeur physique de l'étiquette en millimètres. */
  labelWidthMm: number;
  /** Hauteur physique de l'étiquette en millimètres. */
  labelHeightMm: number;
  /** Contraste / noirceur (~SD, 0 à 30). */
  darkness: number;
  /** Vitesse d'impression en pouces/seconde (`^PR`, 2 à 4). */
  speed: number;
  /** Décalage horizontal global en points (`^LH`). */
  labelHomeX: number;
  /** Décalage vertical global en points (`^LH`). */
  labelHomeY: number;
  /** Calibrage / détection d'écart (`^MNY`) pour étiquettes avec gap. */
  gapDetection: boolean;
  /**
   * Affiche la quantité de stock théorique de l'article (`• Stock: xN`) sur la
   * ligne inférieure de l'étiquette (aperçu, PDF et ZPL).
   */
  showQuantity: boolean;
}

/** Paramètres avancés par défaut (203 DPI, 50 x 30 mm, contraste 22, vitesse 2 ips). */
export const DEFAULT_ZEBRA_ADVANCED_SETTINGS: ZebraAdvancedSettings = {
  dpi: 203,
  labelWidthMm: 50,
  labelHeightMm: 30,
  darkness: 22,
  speed: 2,
  labelHomeX: 0,
  labelHomeY: 0,
  gapDetection: true,
  showQuantity: true,
};

/** Marge interne de sécurité du flux ZPL en dots. */
export const ZEBRA_ZPL_SAFE_MARGIN_DOTS = 14;
/** Marge de sécurité Code 128 exprimée en modules de chaque côté (quiet zone). */
export const ZEBRA_CODE128_QUIET_ZONE_MODULES = 10;

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const numeric = Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, numeric));
}

function clampDecimal(
  value: number,
  min: number,
  max: number,
  fallback: number,
  precision = 1
): number {
  const numeric = Number.isFinite(value) ? value : fallback;
  const bounded = Math.min(max, Math.max(min, numeric));
  const factor = 10 ** precision;
  return Math.round(bounded * factor) / factor;
}

/** Borne et normalise les paramètres avancés Zebra. */
export function clampZebraAdvancedSettings(
  settings: ZebraAdvancedSettings
): ZebraAdvancedSettings {
  return {
    dpi: settings.dpi === 300 ? 300 : 203,
    labelWidthMm: clampDecimal(
      settings.labelWidthMm,
      20,
      120,
      DEFAULT_ZEBRA_ADVANCED_SETTINGS.labelWidthMm,
      1
    ),
    labelHeightMm: clampDecimal(
      settings.labelHeightMm,
      10,
      100,
      DEFAULT_ZEBRA_ADVANCED_SETTINGS.labelHeightMm,
      1
    ),
    darkness: clampInt(settings.darkness, 0, 30, DEFAULT_ZEBRA_ADVANCED_SETTINGS.darkness),
    speed: clampInt(settings.speed, 2, 4, DEFAULT_ZEBRA_ADVANCED_SETTINGS.speed),
    labelHomeX: clampInt(settings.labelHomeX, -2000, 2000, 0),
    labelHomeY: clampInt(settings.labelHomeY, -2000, 2000, 0),
    gapDetection: settings.gapDetection !== false,
    showQuantity: settings.showQuantity !== false,
  };
}

/**
 * Applique une seule fois les dimensions physiques personnalisées (mm) issues
 * des options avancées au format de base. L'aperçu, le PDF, l'impression
 * navigateur et le ZPL partagent ainsi exactement le même repère millimétrique.
 */
export function resolveZebraLabelFormat(
  format: ZebraLabelFormat,
  dimensions: Pick<ZebraAdvancedSettings, 'labelWidthMm' | 'labelHeightMm'>
): ZebraLabelFormat {
  return {
    ...format,
    widthMm: clampDecimal(dimensions.labelWidthMm, 20, 120, format.widthMm, 1),
    heightMm: clampDecimal(dimensions.labelHeightMm, 10, 100, format.heightMm, 1),
  };
}

/** Données sources d'une ligne article à imprimer. */
export interface ZebraLabelSourceItem {
  /** Identifiant technique de la référence. */
  id: string;
  /** Emplacement / rayon associé. */
  emplacement: string;
  /** Code article. */
  codeArticle: string;
  /** Désignation article. */
  designation: string;
  /** Code-barres principal (éventuellement vide). */
  barcode: string;
  /** Nombre de copies physiques à imprimer pour cet article (colonne « Qté Étiquettes »). */
  copies: number;
  /** Quantité de stock théorique de la référence (`stock_references.stock_theorique`). */
  stockTheorique: number;
}

/** Options de composition d'une étiquette (quantité et résolution cible). */
export interface ZebraLabelBuildOptions {
  /**
   * Affiche la quantité de stock théorique de l'article (`• Stock: xN`) sur la ligne
   * inférieure (activé par défaut). N'influence pas le nombre d'étiquettes imprimées.
   */
  showQuantity?: boolean;
  /** Résolution cible utilisée pour dimensionner le code-barres comme le flux ZPL. */
  dpi?: ZebraDpi;
}

/**
 * Ordre canonique des étiquettes : rayon / emplacement (naturel alphanumérique),
 * puis code article, puis identifiant technique pour départager les doublons.
 */
export function compareZebraLabelItems(
  a: Pick<ZebraLabelSourceItem, 'emplacement' | 'codeArticle' | 'id'>,
  b: Pick<ZebraLabelSourceItem, 'emplacement' | 'codeArticle' | 'id'>
): number {
  const locationCompare = String(a.emplacement ?? '').localeCompare(
    String(b.emplacement ?? ''),
    'fr',
    { numeric: true, sensitivity: 'base' }
  );
  if (locationCompare !== 0) return locationCompare;
  const codeCompare = String(a.codeArticle ?? '').localeCompare(
    String(b.codeArticle ?? ''),
    'fr',
    { numeric: true, sensitivity: 'base' }
  );
  if (codeCompare !== 0) return codeCompare;
  return String(a.id ?? '').localeCompare(String(b.id ?? ''), 'fr', {
    numeric: true,
    sensitivity: 'base',
  });
}

/** Barre verticale Noire d'un code-barres, exprimée en modules depuis l'origine. */
export interface ZebraBarcodeBar {
  start: number;
  width: number;
}

/** Étiquette entièrement calculée, prête pour le SVG, le PDF ou le ZPL. */
export interface ZebraRenderedLabel {
  format: ZebraLabelFormat;
  codeType: ZebraCodeType;
  source: ZebraLabelSourceItem;
  widthMm: number;
  heightMm: number;
  copies: number;
  headerText: string;
  headerLines: readonly string[];
  headerTopMm: number;
  headerFontMm: number;
  headerLineHeightMm: number;
  designationText: string;
  designationLines: readonly string[];
  designationTopMm: number;
  designationFontMm: number;
  designationLineHeightMm: number;
  codeText: string;
  codeTopMm: number;
  codeFontMm: number;
  footerText: string;
  footerLines: readonly string[];
  footerTopMm: number;
  footerFontMm: number;
  footerLineHeightMm: number;
  encodedValue: string;
  encodedAscii: string;
  binary: string;
  bars: readonly ZebraBarcodeBar[];
  paddingXMm: number;
  barcodeTopMm: number;
  barcodeHeightMm: number;
  barcodeX: number;
  moduleMm: number;
}

/**
 * Translittère une chaîne en ASCII imprimable pour garantir un encodage Code 128
 * et une sortie ZPL fiables (les accents et caractères de contrôle sont retirés).
 */
export function zebraToAscii(value: string): string {
  const normalized = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    const code = normalized.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      out += char;
    } else if (char === '•' || char === '–' || char === '—') {
      out += '-';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

interface JsBarcodeObjectTarget {
  encodings?: Array<{ data?: string }>;
}

const code128Cache = new Map<string, string>();

/** Encode une valeur ASCII en séquence binaire Code 128 via `JsBarcode`. */
export function encodeCode128Binary(value: string): string {
  const ascii = zebraToAscii(value);
  if (!ascii) return '';
  const cached = code128Cache.get(ascii);
  if (cached !== undefined) return cached;

  try {
    const target: JsBarcodeObjectTarget = {};
    JsBarcode(target, ascii, {
      format: 'CODE128',
      displayValue: false,
      margin: 0,
    });
    const binary = (target.encodings ?? []).map((encoding) => encoding.data ?? '').join('');
    code128Cache.set(ascii, binary);
    return binary;
  } catch {
    code128Cache.set(ascii, '');
    return '';
  }
}

/** Regroupe les bits contigus à `1` en barres vectorielles. */
export function binaryToBars(binary: string): ZebraBarcodeBar[] {
  const bars: ZebraBarcodeBar[] = [];
  let runStart = -1;
  for (let i = 0; i <= binary.length; i++) {
    const bit = i < binary.length ? binary[i] : '0';
    if (bit === '1' && runStart === -1) {
      runStart = i;
    } else if (bit !== '1' && runStart !== -1) {
      bars.push({ start: runStart, width: i - runStart });
      runStart = -1;
    }
  }
  return bars;
}

function fitFontSizeMm(
  text: string,
  maxWidthMm: number,
  baseFontMm: number,
  factorPerChar: number,
  minFontMm: number
): number {
  const length = Math.max(1, text.length);
  const fitted = maxWidthMm / (length * factorPerChar);
  return Math.max(minFontMm, Math.min(baseFontMm, fitted));
}

function cleanDisplayText(value: string): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Découpe un texte en lignes complètes (jamais tronquées) selon une largeur estimée.
 * Les mots trop longs sont coupés en blocs pour garantir l'affichage intégral.
 */
function wrapTextLines(
  text: string,
  maxWidthMm: number,
  fontMm: number,
  factorPerChar: number
): string[] {
  const content = cleanDisplayText(text);
  if (!content) return [];
  const maxChars = Math.max(
    1,
    Math.floor(maxWidthMm / Math.max(0.0001, fontMm * factorPerChar))
  );
  const lines: string[] = [];
  let current = '';

  const appendWord = (word: string) => {
    let rest = word;
    while (rest.length > maxChars) {
      if (current) {
        lines.push(current);
        current = '';
      }
      lines.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    if (!rest) return;
    if (!current) {
      current = rest;
    } else if (current.length + 1 + rest.length <= maxChars) {
      current = `${current} ${rest}`;
    } else {
      lines.push(current);
      current = rest;
    }
  };

  for (const word of content.split(' ')) {
    if (word) appendWord(word);
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Recherche la taille de police la plus grande permettant de tenir en un nombre
 * maximal de lignes, en réduisant progressivement jusqu'à `minFontMm`.
 */
function fitTextLines(
  text: string,
  maxWidthMm: number,
  baseFontMm: number,
  factorPerChar: number,
  minFontMm: number,
  maxLines: number
): { fontMm: number; lines: string[] } {
  const steps = 32;
  const start = Math.max(baseFontMm, minFontMm);
  for (let i = 0; i <= steps; i++) {
    const fontMm = Math.max(minFontMm, start - ((start - minFontMm) * i) / steps);
    const lines = wrapTextLines(text, maxWidthMm, fontMm, factorPerChar);
    if (lines.length <= maxLines) {
      return { fontMm, lines };
    }
  }
  const minLines = wrapTextLines(text, maxWidthMm, minFontMm, factorPerChar);
  if (minLines.length <= maxLines) {
    return { fontMm: minFontMm, lines: minLines };
  }
  const clipped = minLines.slice(0, maxLines);
  const lastIndex = clipped.length - 1;
  const maxChars = Math.max(
    1,
    Math.floor(maxWidthMm / Math.max(0.0001, minFontMm * factorPerChar))
  );
  const lastLine = clipped[lastIndex] ?? '';
  clipped[lastIndex] =
    maxChars <= 3
      ? lastLine.slice(0, maxChars)
      : `${lastLine.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
  return { fontMm: minFontMm, lines: clipped };
}

/** Construit le modèle d'une étiquette (textes, mise en page et code-barres). */
export function buildZebraLabel(
  item: ZebraLabelSourceItem,
  format: ZebraLabelFormat,
  codeType: ZebraCodeType,
  options: ZebraLabelBuildOptions = {}
): ZebraRenderedLabel {
  const showQuantity = options.showQuantity !== false;
  const dpi: ZebraDpi = options.dpi === 300 ? 300 : 203;
  const dotsPerMm = dpi === 203 ? 8 : dpi / 25.4;

  const codeText = cleanDisplayText(String(item.codeArticle ?? '')) || 'ARTICLE';
  const designationText = cleanDisplayText(String(item.designation ?? ''));
  const location = cleanDisplayText(String(item.emplacement ?? ''));
  const headerText =
    location && location !== '—' ? `RAYON: ${location.toUpperCase()}` : '';

  const rawBarcode = cleanDisplayText(String(item.barcode ?? '')).replace(/^code\s*:\s*/i, '');
  const encodedValue =
    codeType.encode === 'article' ? codeText : rawBarcode || codeText;
  const encodedAscii = zebraToAscii(encodedValue) || zebraToAscii(codeText) || 'ARTICLE';
  const widthMm = format.widthMm;
  const heightMm = format.heightMm;
  const copies = Math.max(
    1,
    Math.min(999, Math.round(Number.isFinite(item.copies) ? item.copies : 1))
  );
  const stockTheorique = Number.isFinite(item.stockTheorique)
    ? Math.max(0, item.stockTheorique)
    : 0;
  const stockTheoriqueText = Number(stockTheorique.toFixed(2))
    .toString()
    .replace('.', ',');
  const footerParts = [`Code: ${codeText}`];
  if (showQuantity) footerParts.push(`Stock: x${stockTheoriqueText}`);
  const footerText = footerParts.join(' • ');

  const binary = encodeCode128Binary(encodedAscii);
  const bars = binary ? binaryToBars(binary) : [];

  // Marge interne calée sur le flux ZPL (12 à 16 dots selon la largeur).
  const widthDots = Math.max(8, Math.round(widthMm * dotsPerMm));
  const marginDots = Math.min(16, Math.max(12, Math.round(widthDots * 0.035)));
  const paddingXMm = marginDots / dotsPerMm;
  const paddingTopMm = paddingXMm;
  const paddingBottomMm = paddingXMm;
  const maxTextWidth = Math.max(1, widthMm - paddingXMm * 2);
  const verticalGapMm = Math.max(0.35, heightMm * 0.015);

  const headerBase = Math.max(1.5, Math.min(heightMm * 0.085, widthMm * 0.055));
  const headerFit = fitTextLines(
    headerText,
    maxTextWidth,
    headerBase,
    0.65,
    10 / dotsPerMm,
    1
  );
  const headerFontMm = headerFit.fontMm;
  const headerLines = headerFit.lines;
  const headerLineHeightMm = headerFontMm * 1.15;
  const headerTopMm = paddingTopMm;

  let cursorY = headerTopMm;
  if (headerLines.length > 0) {
    cursorY += headerLines.length * headerLineHeightMm + verticalGapMm;
  }

  const designationBase = Math.max(1.4, Math.min(heightMm * 0.075, widthMm * 0.052));
  const designationMaxLines = 2;
  const designationFit = fitTextLines(
    designationText,
    maxTextWidth,
    designationBase,
    0.62,
    10 / dotsPerMm,
    designationMaxLines
  );
  const designationFontMm = designationFit.fontMm;
  const designationLines = designationFit.lines;
  const designationLineHeightMm = designationFontMm * 1.15;
  const designationTopMm = cursorY;
  if (designationLines.length > 0) {
    cursorY += designationLines.length * designationLineHeightMm + verticalGapMm;
  }

  const codeBase = Math.max(2.3, Math.min(heightMm * 0.17, widthMm * 0.12));
  const codeFontMm = fitFontSizeMm(codeText, maxTextWidth, codeBase, 0.7, 12 / dotsPerMm);
  const codeTopMm = cursorY;
  cursorY += codeFontMm * 1.08 + verticalGapMm;

  const footerBase = Math.max(1.15, Math.min(heightMm * 0.06, widthMm * 0.042));
  const footerFit = fitTextLines(
    footerText,
    maxTextWidth,
    footerBase,
    0.55,
    9 / dotsPerMm,
    1
  );
  const footerFontMm = footerFit.fontMm;
  const footerLines = footerFit.lines.length > 0 ? footerFit.lines : [footerText];
  const footerLineHeightMm = footerFontMm * 1.15;
  const footerTopMm =
    heightMm - paddingBottomMm - footerLines.length * footerLineHeightMm;

  const barcodeTopMm = cursorY;
  const barcodeBottomLimitMm = footerTopMm - verticalGapMm;
  const barcodeHeightMm = Math.max(6, barcodeBottomLimitMm - barcodeTopMm);

  // ^BY2,2 est conservé tant que le symbole tient dans la largeur utile ;
  // sinon on repasse à 1 dot pour éviter tout débordement horizontal.
  const maxModuleDots = 2;
  const totalModules = binary.length + ZEBRA_CODE128_QUIET_ZONE_MODULES * 2;
  const innerWidthDots = Math.max(16, widthDots - marginDots * 2);
  const moduleDots =
    binary.length > 0
      ? totalModules * maxModuleDots <= innerWidthDots
        ? maxModuleDots
        : 1
      : 0;
  const moduleMm = moduleDots / dotsPerMm;
  const barcodeX =
    binary.length > 0 ? (widthMm - binary.length * moduleMm) / 2 : paddingXMm;

  return {
    format,
    codeType,
    source: { ...item, copies },
    widthMm,
    heightMm,
    copies,
    headerText,
    headerLines,
    headerTopMm,
    headerFontMm,
    headerLineHeightMm,
    designationText,
    designationLines,
    designationTopMm,
    designationFontMm,
    designationLineHeightMm,
    codeText,
    codeTopMm,
    codeFontMm,
    footerText,
    footerLines,
    footerTopMm,
    footerFontMm,
    footerLineHeightMm,
    encodedValue,
    encodedAscii,
    binary,
    bars,
    paddingXMm,
    barcodeTopMm,
    barcodeHeightMm,
    barcodeX,
    moduleMm,
  };
}

/**
 * Construit une entrée par étiquette physique en répliquant chaque article
 * selon son nombre de copies (`copies` forcé à 1 pour éviter toute double multiplication).
 */
export function buildZebraLabelCopies(
  items: readonly ZebraLabelSourceItem[],
  format: ZebraLabelFormat,
  codeType: ZebraCodeType,
  options: ZebraLabelBuildOptions = {}
): ZebraRenderedLabel[] {
  const labels: ZebraRenderedLabel[] = [];
  const orderedItems = [...items].sort(compareZebraLabelItems);
  for (const item of orderedItems) {
    const rendered = buildZebraLabel(item, format, codeType, options);
    for (let i = 0; i < rendered.copies; i++) {
      labels.push({ ...rendered, copies: 1 });
    }
  }
  return labels;
}

function formatMm(value: number): string {
  return Number(value.toFixed(3)).toString();
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function textLengthAttr(
  text: string,
  fontSizeMm: number,
  maxWidthMm: number,
  factorPerChar: number
): string {
  const estimatedWidth = text.length * fontSizeMm * factorPerChar;
  if (estimatedWidth <= maxWidthMm) return '';
  return ` textLength="${formatMm(maxWidthMm)}" lengthAdjust="spacingAndGlyphs"`;
}

/** Sérialise une étiquette en SVG autonome (aperçu écran et impression navigateur). */
export function renderZebraLabelSvg(label: ZebraRenderedLabel): string {
  const maxTextWidth = label.widthMm - label.paddingXMm * 2;
  const centerX = formatMm(label.widthMm / 2);
  const barsMarkup = label.bars
    .map(
      (bar) =>
        `<rect class="zebra-bar" x="${formatMm(
          label.barcodeX + bar.start * label.moduleMm
        )}" y="${formatMm(label.barcodeTopMm)}" width="${formatMm(
          Math.max(bar.width * label.moduleMm, 0.04)
        )}" height="${formatMm(
          label.barcodeHeightMm
        )}" fill="#000000" shape-rendering="crispEdges"/>`
    )
    .join('');
  const headerMarkup = label.headerLines
    .map(
      (line, index) =>
        `<text x="${centerX}" y="${formatMm(
          label.headerTopMm + index * label.headerLineHeightMm
        )}" text-anchor="middle" dominant-baseline="hanging" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${formatMm(
          label.headerFontMm
        )}" fill="#000000" fill-opacity="1" opacity="1" stroke="none" style="fill:#000000;fill-opacity:1;opacity:1;stroke:none;font-weight:700;text-anchor:middle;-webkit-font-smoothing:none;font-smooth:never;text-rendering:optimizeSpeed"${textLengthAttr(
          line,
          label.headerFontMm,
          maxTextWidth,
          0.65
        )}>${escapeXml(line)}</text>`
    )
    .join('');
  const designationMarkup = label.designationLines
    .map(
      (line, index) =>
        `<text x="${centerX}" y="${formatMm(
          label.designationTopMm + index * label.designationLineHeightMm
        )}" text-anchor="middle" dominant-baseline="hanging" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${formatMm(
          label.designationFontMm
        )}" fill="#000000" fill-opacity="1" opacity="1" stroke="none" style="fill:#000000;fill-opacity:1;opacity:1;stroke:none;font-weight:700;text-anchor:middle;-webkit-font-smoothing:none;font-smooth:never;text-rendering:optimizeSpeed"${textLengthAttr(
          line,
          label.designationFontMm,
          maxTextWidth,
          0.62
        )}>${escapeXml(line)}</text>`
    )
    .join('');
  const footerMarkup = label.footerLines
    .map(
      (line, index) =>
        `<text x="${centerX}" y="${formatMm(
          label.footerTopMm + index * label.footerLineHeightMm
        )}" text-anchor="middle" dominant-baseline="hanging" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${formatMm(
          label.footerFontMm
        )}" fill="#000000" fill-opacity="1" opacity="1" stroke="none" style="fill:#000000;fill-opacity:1;opacity:1;stroke:none;font-weight:700;text-anchor:middle;-webkit-font-smoothing:none;font-smooth:never;text-rendering:optimizeSpeed"${textLengthAttr(
          line,
          label.footerFontMm,
          maxTextWidth,
          0.55
        )}>${escapeXml(line)}</text>`
    )
    .join('');
  const ariaLabel = escapeXml(
    `${label.designationText} — ${label.codeText} — ${label.headerText} — ${label.footerText}`
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${formatMm(label.widthMm)} ${formatMm(
      label.heightMm
    )}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" overflow="hidden" role="img" aria-label="${ariaLabel}" style="display:block;width:100%;height:100%;max-width:100%;max-height:100%;overflow:hidden;text-align:center;-webkit-font-smoothing:none;text-rendering:optimizeSpeed;shape-rendering:crispEdges">`,
    `<rect x="0" y="0" width="${formatMm(label.widthMm)}" height="${formatMm(
      label.heightMm
    )}" fill="#ffffff" stroke="none"/>`,
    `<rect class="zebra-frame" x="0.2" y="0.2" width="${formatMm(
      Math.max(0.2, label.widthMm - 0.4)
    )}" height="${formatMm(
      Math.max(0.2, label.heightMm - 0.4)
    )}" fill="none" stroke="#000000" stroke-width="0.25" shape-rendering="crispEdges"/>`,
    headerMarkup,
    designationMarkup,
    `<text x="${centerX}" y="${formatMm(
      label.codeTopMm
    )}" text-anchor="middle" dominant-baseline="hanging" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="${formatMm(
      label.codeFontMm
    )}" fill="#000000" fill-opacity="1" opacity="1" stroke="none" style="fill:#000000;fill-opacity:1;opacity:1;stroke:none;font-weight:800;text-anchor:middle;-webkit-font-smoothing:none;font-smooth:never;text-rendering:optimizeSpeed"${textLengthAttr(
      label.codeText,
      label.codeFontMm,
      maxTextWidth,
      0.7
    )}>${escapeXml(label.codeText)}</text>`,
    barsMarkup,
    footerMarkup,
    `</svg>`,
  ].join('');
}

function zplText(value: string): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\^/g, ' ')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/** Construit le bloc ZPL II d'une étiquette (UTF-8, 203 DPI = 8 dots/mm, marge de sécurité). */
export function buildZplForLabel(
  label: ZebraRenderedLabel,
  rawSettings: ZebraAdvancedSettings = DEFAULT_ZEBRA_ADVANCED_SETTINGS
): string {
  const settings = clampZebraAdvancedSettings(rawSettings);
  const { dpi } = settings;
  const dotsPerMm = dpi === 203 ? 8 : dpi / 25.4;
  const widthDots = Math.max(8, Math.round(settings.labelWidthMm * dotsPerMm));
  const heightDots = Math.max(8, Math.round(settings.labelHeightMm * dotsPerMm));
  const margin = Math.min(16, Math.max(12, Math.round(widthDots * 0.035)));
  const innerWidthDots = Math.max(16, widthDots - margin * 2);

  // Les positions mm calculées pour l'aperçu sont projetées dans le repère dots
  // de l'étiquette cible : tout reste synchronisé avec ^PW / ^LL. Lorsque
  // l'étiquette a déjà été composée aux dimensions des options avancées
  // (cas normal de l'aperçu/PDF), le facteur vaut exactement 1 : aucune
  // seconde mise à l'échelle n'est appliquée.
  const sameWidth = Math.abs(label.widthMm - settings.labelWidthMm) < 0.05;
  const sameHeight = Math.abs(label.heightMm - settings.labelHeightMm) < 0.05;
  const scaleX = sameWidth
    ? 1
    : widthDots / Math.max(1, label.widthMm * dotsPerMm);
  const scaleY = sameHeight
    ? 1
    : heightDots / Math.max(1, label.heightMm * dotsPerMm);
  const fontScale = Math.min(scaleX, scaleY);
  const yDots = (mm: number): number => Math.round(mm * dotsPerMm * scaleY);
  const hDots = (mm: number): number =>
    Math.max(1, Math.round(mm * dotsPerMm * fontScale));

  const headerH = Math.max(10, hDots(label.headerFontMm));
  const headerW = Math.max(8, Math.round(headerH * 0.65));
  const designationH = Math.max(10, hDots(label.designationFontMm));
  const designationW = Math.max(8, Math.round(designationH * 0.62));
  const codeH = Math.max(12, hDots(label.codeFontMm));
  const codeW = Math.max(10, Math.round(codeH * 0.7));
  const footerH = Math.max(9, hDots(label.footerFontMm));
  const footerW = Math.max(7, Math.round(footerH * 0.55));
  const footerLines = label.footerLines.length > 0 ? label.footerLines : [label.footerText];
  const footerLineHeight = Math.max(footerH + 1, yDots(label.footerLineHeightMm));

  const headerY = yDots(label.headerTopMm);
  const designationY = yDots(label.designationTopMm);
  const designationLineSpacing = Math.max(0, Math.round(designationH * 0.15));
  const codeY = yDots(label.codeTopMm);
  const footerY = yDots(label.footerTopMm);
  const barcodeY = yDots(label.barcodeTopMm);
  const barcodeHeight = Math.max(
    10,
    Math.min(yDots(label.barcodeHeightMm), footerY - barcodeY)
  );

  const lines: string[] = ['^XA'];
  if (settings.gapDetection) {
    lines.push('^MNY');
  }
  lines.push(
    `^PW${widthDots}`,
    `^LL${heightDots}`,
    `^LH${settings.labelHomeX},${settings.labelHomeY}`,
    `^PR${settings.speed}`,
    `~SD${settings.darkness}`,
    '^MD0',
    '^CI28'
  );

  const headerText = label.headerLines.join(' ') || label.headerText;
  if (headerText) {
    lines.push(
      `^FO${margin},${headerY}^A0N,${headerH},${headerW}^FB${innerWidthDots},1,0,C,0^FD${zplText(
        headerText
      )}^FS`
    );
  }

  const designationText = label.designationLines.join(' ') || label.designationText;
  if (designationText) {
    lines.push(
      `^FO${margin},${designationY}^A0N,${designationH},${designationW}^FB${innerWidthDots},2,${designationLineSpacing},C,0^FD${zplText(
        designationText
      )}^FS`
    );
  }

  lines.push(
    `^FO${margin},${codeY}^A0N,${codeH},${codeW}^FB${innerWidthDots},1,0,C,0^FD${zplText(
      label.codeText
    )}^FS`
  );

  if (label.binary.length > 0) {
    const quietZoneDots = ZEBRA_CODE128_QUIET_ZONE_MODULES;
    const totalModules = label.binary.length + quietZoneDots * 2;
    const moduleDots = totalModules * 2 <= innerWidthDots ? 2 : 1;
    const symbolWidthDots = label.binary.length * moduleDots;
    const barcodeX = Math.max(
      margin + quietZoneDots * moduleDots,
      Math.round((widthDots - symbolWidthDots) / 2)
    );
    lines.push(
      `^FO${barcodeX},${barcodeY}^BY${moduleDots},2,${barcodeHeight}^BCN,${barcodeHeight},N,N,N,A^FD${zplText(
        label.encodedAscii
      )}^FS`
    );
  } else {
    lines.push(
      `^FO${margin},${barcodeY}^A0N,${headerH},${headerW}^FB${innerWidthDots},1,0,C,0^FD${zplText(
        label.encodedValue
      )}^FS`
    );
  }

  footerLines.forEach((line, index) => {
    const y = footerY + index * footerLineHeight;
    lines.push(
      `^FO${margin},${y}^A0N,${footerH},${footerW}^FB${innerWidthDots},1,0,C,0^FD${zplText(
        line
      )}^FS`
    );
  });

  lines.push(`^PQ${label.copies}`, '^XZ');

  return lines.join('\r\n');
}

/** Construit un flux ZPL complet pour une liste d'étiquettes (une entrée = une étiquette physique). */
export function buildZplJob(
  labels: readonly ZebraRenderedLabel[],
  settings: ZebraAdvancedSettings = DEFAULT_ZEBRA_ADVANCED_SETTINGS
): string {
  return labels.map((label) => buildZplForLabel(label, settings)).join('\r\n');
}

function pointsFromMm(mm: number): number {
  return (mm * 72) / 25.4;
}

function fitPdfText(
  doc: jsPDF,
  text: string,
  maxWidthMm: number,
  style: 'normal' | 'bold',
  baseFontMm: number,
  minFontMm: number
): { text: string; fontMm: number } {
  let fontMm = baseFontMm;
  doc.setFont('helvetica', style);
  doc.setFontSize(pointsFromMm(fontMm));
  while (fontMm > minFontMm && doc.getTextWidth(text) > maxWidthMm) {
    fontMm = Math.max(minFontMm, Number((fontMm - 0.08).toFixed(3)));
    doc.setFontSize(pointsFromMm(fontMm));
  }

  let fitted = text;
  if (doc.getTextWidth(fitted) > maxWidthMm) {
    const ellipsis = '...';
    let cut = fitted;
    while (cut.length > 1 && doc.getTextWidth(cut + ellipsis) > maxWidthMm) {
      cut = cut.slice(0, -1);
    }
    fitted = `${cut.trimEnd()}${ellipsis}`;
  }
  return { text: fitted, fontMm };
}

function drawCenteredPdfText(
  doc: jsPDF,
  text: string,
  widthMm: number,
  paddingXMm: number,
  topMm: number,
  fontMm: number,
  style: 'normal' | 'bold',
  color: readonly [number, number, number],
  minFontMm = 0.65
): void {
  const maxWidthMm = widthMm - paddingXMm * 2;
  const fitted = fitPdfText(doc, text, maxWidthMm, style, fontMm, Math.min(fontMm, minFontMm));
  doc.setFont('helvetica', style);
  doc.setFontSize(pointsFromMm(fitted.fontMm));
  doc.setTextColor(color[0], color[1], color[2]);
  doc.text(fitted.text, widthMm / 2, topMm, { align: 'center', baseline: 'top' });
}

function drawLabelOnPdf(doc: jsPDF, label: ZebraRenderedLabel): void {
  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, label.widthMm, label.heightMm, 'F');
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.25);
  doc.rect(
    0.2,
    0.2,
    Math.max(0.2, label.widthMm - 0.4),
    Math.max(0.2, label.heightMm - 0.4),
    'S'
  );

  label.headerLines.forEach((line, index) => {
    drawCenteredPdfText(
      doc,
      line,
      label.widthMm,
      label.paddingXMm,
      label.headerTopMm + index * label.headerLineHeightMm,
      label.headerFontMm,
      'bold',
      [0, 0, 0]
    );
  });

  label.designationLines.forEach((line, index) => {
    drawCenteredPdfText(
      doc,
      line,
      label.widthMm,
      label.paddingXMm,
      label.designationTopMm + index * label.designationLineHeightMm,
      label.designationFontMm,
      'bold',
      [0, 0, 0],
      0.6
    );
  });

  drawCenteredPdfText(
    doc,
    label.codeText,
    label.widthMm,
    label.paddingXMm,
    label.codeTopMm,
    label.codeFontMm,
    'bold',
    [0, 0, 0]
  );

  if (label.bars.length > 0) {
    doc.setFillColor(0, 0, 0);
    for (const bar of label.bars) {
      doc.rect(
        label.barcodeX + bar.start * label.moduleMm,
        label.barcodeTopMm,
        Math.max(bar.width * label.moduleMm, 0.04),
        label.barcodeHeightMm,
        'F'
      );
    }
  }

  label.footerLines.forEach((line, index) => {
    drawCenteredPdfText(
      doc,
      line,
      label.widthMm,
      label.paddingXMm,
      label.footerTopMm + index * label.footerLineHeightMm,
      label.footerFontMm,
      'bold',
      [0, 0, 0],
      0.55
    );
  });
}

function pdfPageSetup(label: ZebraRenderedLabel): {
  orientation: 'landscape' | 'portrait';
  format: [number, number];
} {
  return {
    orientation: label.widthMm >= label.heightMm ? 'landscape' : 'portrait',
    format: [
      Math.min(label.widthMm, label.heightMm),
      Math.max(label.widthMm, label.heightMm),
    ],
  };
}

/** Génère un PDF multipage au format exact des étiquettes (une page par étiquette). */
export function generateZebraLabelsPdf(labels: readonly ZebraRenderedLabel[]): Blob {
  const first = labels[0];
  if (!first) {
    throw new Error('Aucune étiquette à générer.');
  }
  const { orientation, format } = pdfPageSetup(first);
  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format,
    compress: true,
  });

  labels.forEach((label, index) => {
    if (index > 0) {
      const page = pdfPageSetup(label);
      doc.addPage(page.format, page.orientation);
    }
    drawLabelOnPdf(doc, label);
  });

  return doc.output('blob');
}

/** Document HTML autonome prêt à être imprimé (une page par étiquette physique). */
export function buildZebraPrintHtml(
  labels: readonly ZebraRenderedLabel[],
  title = 'Impression étiquettes Zebra',
  printerName = ''
): string {
  const first = labels[0];
  if (!first) {
    throw new Error('Aucune étiquette à imprimer.');
  }
  const cleanPrinter = String(printerName ?? '').trim();
  const pageWidth = `${formatMm(first.widthMm)}mm`;
  const pageHeight = `${formatMm(first.heightMm)}mm`;
  const pages = labels
    .map((label) => `<div class="zebra-label-page">${renderZebraLabelSvg(label)}</div>`)
    .join('');
  const documentTitle = cleanPrinter ? `${title} — ${cleanPrinter}` : title;
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="zebra-printer" content="${escapeXml(cleanPrinter)}">
<title>${escapeXml(documentTitle)}</title>
<style>
  @page { size: ${pageWidth} ${pageHeight}; margin: 0; }
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: ${pageWidth};
    max-width: 100%;
    height: auto;
    background: #ffffff;
    color: #000000;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .zebra-label-page {
    box-sizing: border-box;
    width: ${pageWidth};
    height: ${pageHeight};
    max-width: 100%;
    max-height: 100%;
    margin: 0;
    padding: 0;
    overflow: hidden;
    text-align: center;
    background: #ffffff;
    page-break-inside: avoid;
    break-inside: avoid;
    page-break-after: always;
    break-after: page;
  }
  .zebra-label-page:last-child { page-break-after: auto; break-after: auto; }
  .zebra-label-page svg {
    display: block;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    max-width: 100%;
    max-height: 100%;
    overflow: hidden;
    text-align: center;
    -webkit-font-smoothing: none;
    font-smooth: never;
    text-rendering: optimizeSpeed;
    shape-rendering: crispEdges;
  }
  @media print {
    html, body {
      margin: 0;
      padding: 0;
      width: ${pageWidth};
      max-width: 100%;
      height: auto;
    }
    .zebra-label-page {
      box-sizing: border-box;
      width: ${pageWidth};
      height: ${pageHeight};
      max-width: 100%;
      max-height: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      page-break-inside: avoid;
      break-inside: avoid;
      page-break-after: always;
      break-after: page;
    }
    .zebra-label-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .zebra-label-page svg {
      display: block;
      width: 100%;
      height: 100%;
      max-width: 100%;
      max-height: 100%;
      overflow: hidden;
    }
  }
  .zebra-label-page svg text {
    fill: #000000;
    fill-opacity: 1;
    stroke: none;
    opacity: 1;
    font-weight: 700;
    text-anchor: middle;
    text-align: center;
    -webkit-font-smoothing: none;
    font-smooth: never;
    text-rendering: optimizeSpeed;
  }
  .zebra-label-page svg .zebra-bar {
    fill: #000000;
    fill-opacity: 1;
    stroke: none;
    opacity: 1;
    shape-rendering: crispEdges;
  }
  .zebra-label-page svg .zebra-frame {
    fill: none;
    stroke: #000000;
    stroke-opacity: 1;
    stroke-width: 0.25;
    opacity: 1;
    shape-rendering: crispEdges;
  }
</style>
</head>
<body>${pages}</body>
</html>`;
}

/**
 * Déclenche l'impression navigateur via un iframe masqué, sans bloquer le rendu React.
 * L'iframe est nettoyée après la fermeture de la boîte de dialogue ou expiration.
 */
export function printZebraLabels(
  labels: readonly ZebraRenderedLabel[],
  title = 'Impression étiquettes Zebra',
  printerName = ''
): void {
  if (labels.length === 0) {
    throw new Error('Aucune étiquette à imprimer.');
  }
  const html = buildZebraPrintHtml(labels, title, printerName);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  const frameDoc = iframe.contentDocument;
  if (!frameDoc) {
    iframe.remove();
    throw new Error("Impossible de préparer la fenêtre d'impression.");
  }
  frameDoc.open();
  frameDoc.write(html);
  frameDoc.close();

  const frameWindow = iframe.contentWindow;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.setTimeout(() => {
      iframe.remove();
    }, 500);
  };

  if (!frameWindow) {
    cleanup();
    return;
  }

  frameWindow.onafterprint = cleanup;
  window.setTimeout(() => {
    try {
      frameWindow.focus();
      frameWindow.print();
    } catch (error) {
      console.error('Erreur lors du lancement de l’impression Zebra :', error);
      cleanup();
    }
  }, 150);
  window.setTimeout(cleanup, 60000);
}

function triggerZebraDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}

/** Télécharge un flux ZPL II au format `.zpl`. */
export function downloadZebraZpl(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/octet-stream' });
  triggerZebraDownload(filename, blob);
}

/** Télécharge un PDF d'étiquettes. */
export function downloadZebraPdf(blob: Blob, filename: string): void {
  triggerZebraDownload(filename, blob);
}

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r\n]/;

function sanitizeSpreadsheetText(value: string): string {
  const text = String(value ?? '');
  return FORMULA_TRIGGER_RE.test(text) ? `'${text}` : text;
}

/**
 * Génère et déclenche le téléchargement d'un classeur Excel (`.xlsx`) décrivant
 * le lot d'étiquettes Zebra : une ligne par article avec sa quantité d'étiquettes.
 */
export async function exportZebraLabelsXlsx(
  filename: string,
  items: readonly ZebraLabelSourceItem[]
): Promise<void> {
  if (items.length === 0) {
    throw new Error('Aucune étiquette à exporter.');
  }
  const headerRow: Row = [
    { value: 'Rayon / Emplacement', type: String, fontWeight: 'bold' },
    { value: 'Code Article', type: String, fontWeight: 'bold' },
    { value: 'Désignation', type: String, fontWeight: 'bold' },
    { value: 'Code-barres / EAN', type: String, fontWeight: 'bold' },
    { value: 'Qté Étiquettes', type: String, fontWeight: 'bold' },
    { value: 'ID Référence', type: String, fontWeight: 'bold' },
  ];
  const dataRows: Row[] = [...items].sort(compareZebraLabelItems).map((item) => {
    const copies = Math.max(
      1,
      Math.min(999, Math.round(Number.isFinite(item.copies) ? item.copies : 1))
    );
    return [
      { value: sanitizeSpreadsheetText(item.emplacement || ''), type: String },
      { value: sanitizeSpreadsheetText(item.codeArticle), type: String },
      { value: sanitizeSpreadsheetText(item.designation), type: String },
      { value: sanitizeSpreadsheetText(item.barcode || ''), type: String },
      { value: copies, type: Number },
      { value: sanitizeSpreadsheetText(item.id), type: String },
    ];
  });

  const blob = await writeXlsxFile([headerRow, ...dataRows], {
    sheet: 'Étiquettes Zebra',
    columns: [
      { width: 18 },
      { width: 20 },
      { width: 46 },
      { width: 24 },
      { width: 16 },
      { width: 28 },
    ],
  }).toBlob();

  triggerZebraDownload(filename, blob);
}

/** Horodatage compact pour nommer les fichiers d'étiquettes. */
export function buildZebraFileStamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
}
