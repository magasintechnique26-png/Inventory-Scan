/**
 * @fileoverview Moteur métier unifié de l'Assistant d'importation (Wizard en 3 étapes).
 * Centralise la détection des doublons, la validation d'unicité et d'intégrité des clés étrangères (`ref_id`),
 * le calcul des différences champ par champ (diff) et l'exécution non destructive sur place.
 */

import {
  BarcodeImportRow,
  EntryImportRow,
  ImportPreviewFieldDiff,
  ImportTableName,
  InventoryEntry,
  ProductBarcode,
  StockImportRow,
  StockReference,
  UnifiedImportExecutionReport,
  UnifiedImportPreviewRow,
  UnifiedImportTarget,
} from '../types/inventory';
import { normalizeCode, roundQty } from '../utils/codeUtils';
import { WizardParsedRow } from '../utils/csvParser';
import { inventoryRepo } from './inventoryRepository';

export interface PreviewBuildResult {
  rows: UnifiedImportPreviewRow[];
  fatalErrors: string[];
  hasHeader: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Construit le tableau complet de prévisualisation pour les références (`stock_references`).
 */
export function buildStockPreviewRows(
  parsedRows: WizardParsedRow<StockImportRow>[],
  existingRefs: StockReference[],
  existingBarcodes: ProductBarcode[],
  hasHeader: boolean
): PreviewBuildResult {
  const refByCode = new Map<string, StockReference>(
    existingRefs.map((r) => [r.code_article, r])
  );
  const barcodeByVal = new Map<string, ProductBarcode>(
    existingBarcodes.map((b) => [b.barcode, b])
  );

  // Détection des doublons internes (code_article et barcode)
  const codeOccurrences = new Map<string, number[]>();
  const barcodeOccurrences = new Map<string, number[]>();

  for (const item of parsedRows) {
    const code = normalizeCode(item.data.code_article);
    if (code) {
      const list = codeOccurrences.get(code) ?? [];
      list.push(item.lineNumber);
      codeOccurrences.set(code, list);
    }
    if (item.data.barcode) {
      const bc = normalizeCode(item.data.barcode);
      if (bc) {
        const list = barcodeOccurrences.get(bc) ?? [];
        list.push(item.lineNumber);
        barcodeOccurrences.set(bc, list);
      }
    }
  }

  const rows: UnifiedImportPreviewRow[] = parsedRows.map((item, idx) => {
    const code = normalizeCode(item.data.code_article);
    const emp = normalizeCode(item.data.emplacement ?? '');
    const desig = (item.data.designation ?? '').trim() || code || '—';
    const stock = roundQty(item.data.stock_theorique);
    const bc = item.data.barcode ? normalizeCode(item.data.barcode) : '';

    const errors = [...item.parseErrors];
    const warnings: string[] = [];

    if (code) {
      const dupLines = codeOccurrences.get(code) ?? [];
      if (dupLines.length > 1) {
        errors.push(
          `Doublon interne sur le code article « ${code} » (lignes ${dupLines.join(', ')}).`
        );
      }
    }

    if (bc) {
      const dupBcLines = barcodeOccurrences.get(bc) ?? [];
      if (dupBcLines.length > 1) {
        errors.push(
          `Doublon interne sur le code-barre « ${bc} » (lignes ${dupBcLines.join(', ')}).`
        );
      }
      const existingBc = barcodeByVal.get(bc);
      if (existingBc && existingBc.code_article !== code) {
        errors.push(
          `Conflit d'unicité : le code-barre « ${bc} » est déjà attribué à l'article ${existingBc.code_article}.`
        );
      }
    }

    const existingRef = code ? refByCode.get(code) : undefined;
    const diffs: ImportPreviewFieldDiff[] = [];

    if (existingRef && errors.length === 0) {
      if (desig !== existingRef.designation) {
        diffs.push({
          field: 'designation',
          label: 'Désignation',
          oldValue: existingRef.designation || '—',
          newValue: desig,
        });
      }
      if (emp && emp !== existingRef.emplacement_defaut) {
        diffs.push({
          field: 'emplacement_defaut',
          label: 'Emplacement',
          oldValue: existingRef.emplacement_defaut || '—',
          newValue: emp,
        });
      }
      if (stock !== roundQty(existingRef.stock_theorique)) {
        diffs.push({
          field: 'stock_theorique',
          label: 'Stock théorique',
          oldValue: String(existingRef.stock_theorique),
          newValue: String(stock),
        });
      }
      if (bc && !barcodeByVal.has(bc)) {
        diffs.push({
          field: 'barcode',
          label: 'Code-barre lié',
          oldValue: '—',
          newValue: bc,
        });
      }
    }

    const status =
      errors.length > 0
        ? 'error'
        : !existingRef
        ? 'create'
        : diffs.length > 0
        ? 'update'
        : 'unchanged';

    return {
      rowKey: `ref:${item.lineNumber}:${idx}`,
      lineNumber: item.lineNumber,
      table: 'stock_references',
      primaryCode: code || `(ligne ${item.lineNumber})`,
      secondaryLabel: `${desig}${emp ? ` · ${emp}` : ''}`,
      refIdLabel: existingRef ? existingRef.id : 'Nouveau',
      valueSummary: `Stock ${stock}${bc ? ` · CB ${bc}` : ''}`,
      status,
      diffs,
      errors,
      warnings,
      payload: {
        ...item.data,
        code_article: code,
        designation: desig,
        emplacement: emp,
        stock_theorique: stock,
        ...(bc ? { barcode: bc } : {}),
      } satisfies StockImportRow,
    };
  });

  return { rows, fatalErrors: [], hasHeader };
}

/**
 * Construit le tableau complet de prévisualisation pour les codes-barres (`product_barcodes`).
 */
export function buildBarcodePreviewRows(
  parsedRows: WizardParsedRow<BarcodeImportRow>[],
  existingRefs: StockReference[],
  existingBarcodes: ProductBarcode[],
  hasHeader: boolean
): PreviewBuildResult {
  const refById = new Map<string, StockReference>(existingRefs.map((r) => [r.id, r]));
  const refByCode = new Map<string, StockReference>(
    existingRefs.map((r) => [r.code_article, r])
  );
  const barcodeByVal = new Map<string, ProductBarcode>(
    existingBarcodes.map((b) => [b.barcode, b])
  );

  const bcOccurrences = new Map<string, number[]>();
  for (const item of parsedRows) {
    const bc = normalizeCode(item.data.barcode);
    if (bc) {
      const list = bcOccurrences.get(bc) ?? [];
      list.push(item.lineNumber);
      bcOccurrences.set(bc, list);
    }
  }

  const rows: UnifiedImportPreviewRow[] = parsedRows.map((item, idx) => {
    const bc = normalizeCode(item.data.barcode);
    const codeArt = normalizeCode(item.data.code_article);
    const providedRefId = item.data.ref_id?.trim() ?? '';
    const emp = item.data.emplacement ? normalizeCode(item.data.emplacement) : undefined;
    const qty = roundQty(item.data.quantite_colis);

    const errors = [...item.parseErrors];
    const warnings: string[] = [];

    if (bc) {
      const dupLines = bcOccurrences.get(bc) ?? [];
      if (dupLines.length > 1) {
        errors.push(
          `Doublon interne sur le code-barre « ${bc} » (lignes ${dupLines.join(', ')}).`
        );
      }
    }

    // Contrôle strict d'intégrité de la clé étrangère (ref_id -> stock_references.id)
    let targetRef: StockReference | undefined;
    if (providedRefId) {
      targetRef = refById.get(providedRefId);
      if (!targetRef) {
        errors.push(
          `Intégrité clé étrangère : ref_id « ${providedRefId} » introuvable dans stock_references.`
        );
      } else if (codeArt && targetRef.code_article !== codeArt) {
        errors.push(
          `Incohérence ref_id : « ${providedRefId} » pointe vers ${targetRef.code_article} et non ${codeArt}.`
        );
      }
    } else if (codeArt) {
      targetRef = refByCode.get(codeArt);
      if (!targetRef) {
        errors.push(
          `Référence parente introuvable : code article « ${codeArt} » absent de stock_references.`
        );
      }
    }

    const existingBc = bc ? barcodeByVal.get(bc) : undefined;
    const diffs: ImportPreviewFieldDiff[] = [];

    if (existingBc && targetRef) {
      if (existingBc.ref_id !== targetRef.id && existingBc.code_article !== targetRef.code_article) {
        errors.push(
          `Conflit d'unicité : le code-barre « ${bc} » appartient déjà à l'article ${existingBc.code_article} (${existingBc.ref_id}).`
        );
      } else if (errors.length === 0) {
        if (roundQty(existingBc.quantite_colis) !== qty) {
          diffs.push({
            field: 'quantite_colis',
            label: 'Qté / Colis',
            oldValue: String(existingBc.quantite_colis),
            newValue: String(qty),
          });
        }
        const nextEmp = emp !== undefined ? emp : existingBc.emplacement;
        if ((nextEmp ?? '') !== (existingBc.emplacement ?? '')) {
          diffs.push({
            field: 'emplacement',
            label: 'Emplacement',
            oldValue: existingBc.emplacement || '—',
            newValue: nextEmp || '—',
          });
        }
      }
    }

    const status =
      errors.length > 0
        ? 'error'
        : !existingBc
        ? 'create'
        : diffs.length > 0
        ? 'update'
        : 'unchanged';

    return {
      rowKey: `bc:${item.lineNumber}:${idx}`,
      lineNumber: item.lineNumber,
      table: 'product_barcodes',
      primaryCode: bc || `(ligne ${item.lineNumber})`,
      secondaryLabel: targetRef
        ? `${targetRef.code_article} · ${targetRef.designation}`
        : codeArt || 'Référence inconnue',
      refIdLabel: targetRef ? targetRef.id : providedRefId || 'Introuvable',
      valueSummary: `x${qty}${emp ? ` · ${emp}` : ''}`,
      status,
      diffs,
      errors,
      warnings,
      payload: {
        ...(targetRef ? { ref_id: targetRef.id } : providedRefId ? { ref_id: providedRefId } : {}),
        code_article: targetRef ? targetRef.code_article : codeArt,
        barcode: bc,
        quantite_colis: qty,
        ...(emp ? { emplacement: emp } : {}),
      } satisfies BarcodeImportRow,
    };
  });

  return { rows, fatalErrors: [], hasHeader };
}

/**
 * Construit le tableau complet de prévisualisation pour les saisies/mouvements (`inventory_entries`).
 */
export function buildEntryPreviewRows(
  parsedRows: WizardParsedRow<EntryImportRow>[],
  existingRefs: StockReference[],
  existingEntries: InventoryEntry[],
  hasHeader: boolean
): PreviewBuildResult {
  const refById = new Map<string, StockReference>(existingRefs.map((r) => [r.id, r]));
  const refByCode = new Map<string, StockReference>(
    existingRefs.map((r) => [r.code_article, r])
  );
  const entryById = new Map<string, InventoryEntry>(
    existingEntries.map((e) => [e.id, e])
  );

  const idOccurrences = new Map<string, number[]>();
  for (const item of parsedRows) {
    const id = item.data.id?.trim();
    if (id) {
      const list = idOccurrences.get(id) ?? [];
      list.push(item.lineNumber);
      idOccurrences.set(id, list);
    }
  }

  const rows: UnifiedImportPreviewRow[] = parsedRows.map((item, idx) => {
    const providedId = item.data.id?.trim() ?? '';
    const providedRefId = item.data.ref_id?.trim() ?? '';
    const codeArt = normalizeCode(item.data.code_article);
    const qty = roundQty(item.data.quantite);
    const rawEmp = normalizeCode(item.data.emplacement ?? '');

    const errors = [...item.parseErrors];
    const warnings: string[] = [];

    if (providedId) {
      const dupLines = idOccurrences.get(providedId) ?? [];
      if (dupLines.length > 1) {
        errors.push(
          `Doublon interne sur l'identifiant saisie « ${providedId} » (lignes ${dupLines.join(', ')}).`
        );
      }
    }

    let targetRef: StockReference | undefined;
    if (providedRefId) {
      targetRef = refById.get(providedRefId);
      if (!targetRef) {
        errors.push(
          `Intégrité clé étrangère : ref_id « ${providedRefId} » introuvable dans stock_references.`
        );
      } else if (codeArt && targetRef.code_article !== codeArt) {
        errors.push(
          `Incohérence ref_id : « ${providedRefId} » appartient à ${targetRef.code_article} et non ${codeArt}.`
        );
      }
    } else if (codeArt) {
      targetRef = refByCode.get(codeArt);
      if (!targetRef) {
        errors.push(
          `Référence parente introuvable : code article « ${codeArt} » absent de stock_references.`
        );
      }
    }

    const emplacement =
      rawEmp || targetRef?.emplacement_defaut || 'NON DÉFINI';
    const designation =
      (item.data.designation ?? '').trim() || targetRef?.designation || codeArt || '—';
    const barcodeScanned =
      normalizeCode(item.data.barcode_scanned ?? '') || targetRef?.code_article || codeArt;
    const timestamp = item.data.timestamp || new Date().toISOString();

    const existingEntry = providedId ? entryById.get(providedId) : undefined;
    const diffs: ImportPreviewFieldDiff[] = [];

    if (existingEntry && targetRef && errors.length === 0) {
      if (roundQty(existingEntry.quantite) !== qty) {
        diffs.push({
          field: 'quantite',
          label: 'Quantité',
          oldValue: String(existingEntry.quantite),
          newValue: String(qty),
        });
      }
      if (existingEntry.emplacement !== emplacement) {
        diffs.push({
          field: 'emplacement',
          label: 'Emplacement',
          oldValue: existingEntry.emplacement,
          newValue: emplacement,
        });
      }
      if (existingEntry.barcode_scanned !== barcodeScanned) {
        diffs.push({
          field: 'barcode_scanned',
          label: 'Code scanné',
          oldValue: existingEntry.barcode_scanned,
          newValue: barcodeScanned,
        });
      }
    }

    const status =
      errors.length > 0
        ? 'error'
        : !existingEntry
        ? 'create'
        : diffs.length > 0
        ? 'update'
        : 'unchanged';

    return {
      rowKey: `ent:${item.lineNumber}:${idx}`,
      lineNumber: item.lineNumber,
      table: 'inventory_entries',
      primaryCode: targetRef ? targetRef.code_article : codeArt || `(ligne ${item.lineNumber})`,
      secondaryLabel: `${designation} · Empl. ${emplacement}`,
      refIdLabel: targetRef ? targetRef.id : providedRefId || 'Introuvable',
      valueSummary: `Qté ${qty}${barcodeScanned ? ` · ${barcodeScanned}` : ''}`,
      status,
      diffs,
      errors,
      warnings,
      payload: {
        ...(providedId ? { id: providedId } : {}),
        timestamp,
        emplacement,
        ...(targetRef ? { ref_id: targetRef.id } : providedRefId ? { ref_id: providedRefId } : {}),
        code_article: targetRef ? targetRef.code_article : codeArt,
        designation,
        barcode_scanned: barcodeScanned,
        quantite: qty,
      } satisfies EntryImportRow,
    };
  });

  return { rows, fatalErrors: [], hasHeader };
}

/**
 * Analyse complète d'une sauvegarde JSON pour l'assistant d'importation (contrôle structurel,
 * unicité des clés, intégrité référentielle `ref_id` et diff non destructif vs base actuelle).
 */
export function buildJsonBackupPreviewRows(
  rawJsonText: string,
  existingRefs: StockReference[],
  existingBarcodes: ProductBarcode[],
  existingEntries: InventoryEntry[]
): PreviewBuildResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return {
      rows: [],
      fatalErrors: ['Le contenu fourni n’est pas un JSON syntaxiquement valide.'],
      hasHeader: false,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      rows: [],
      fatalErrors: ['Le JSON doit contenir un objet racine valide.'],
      hasHeader: false,
    };
  }

  const fatalErrors: string[] = [];
  if (parsed.app !== 'inventaire-douchette') {
    fatalErrors.push(
      'Identifiant applicatif invalide ou absent (`app: "inventaire-douchette"` attendu).'
    );
  }
  if (parsed.schemaVersion !== 1) {
    fatalErrors.push('Version de schéma non prise en charge (`schemaVersion: 1` attendu).');
  }
  if (!isPlainObject(parsed.tables)) {
    fatalErrors.push('Section `tables` manquante ou invalide.');
    return { rows: [], fatalErrors, hasHeader: false };
  }

  const tables = parsed.tables;
  if (!Array.isArray(tables.stock_references)) {
    fatalErrors.push('La table `tables.stock_references` doit être un tableau.');
  }
  if (!Array.isArray(tables.product_barcodes)) {
    fatalErrors.push('La table `tables.product_barcodes` doit être un tableau.');
  }
  if (!Array.isArray(tables.inventory_entries)) {
    fatalErrors.push('La table `tables.inventory_entries` doit être un tableau.');
  }

  if (fatalErrors.length > 0) {
    return { rows: [], fatalErrors, hasHeader: false };
  }

  const rawRefs = tables.stock_references as unknown[];
  const rawBarcodes = tables.product_barcodes as unknown[];
  const rawEntries = tables.inventory_entries as unknown[];

  const dbRefById = new Map<string, StockReference>(existingRefs.map((r) => [r.id, r]));
  const dbRefByCode = new Map<string, StockReference>(
    existingRefs.map((r) => [r.code_article, r])
  );
  const dbBcByVal = new Map<string, ProductBarcode>(
    existingBarcodes.map((b) => [b.barcode, b])
  );
  const dbEntryById = new Map<string, InventoryEntry>(
    existingEntries.map((e) => [e.id, e])
  );

  // Dictionnaire des références valides présentes dans le JSON + mappage vers ID réel en base
  const jsonRefById = new Map<string, StockReference>();
  const jsonRefIdCounts = new Map<string, number>();
  const jsonRefCodeCounts = new Map<string, number>();

  for (const item of rawRefs) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const code = typeof item.code_article === 'string' ? normalizeCode(item.code_article) : '';
    if (id) jsonRefIdCounts.set(id, (jsonRefIdCounts.get(id) ?? 0) + 1);
    if (code) jsonRefCodeCounts.set(code, (jsonRefCodeCounts.get(code) ?? 0) + 1);
  }

  const previewRows: UnifiedImportPreviewRow[] = [];
  const incomingRefIdToResolvedId = new Map<string, string>();
  let lineCursor = 1;

  // 1. stock_references
  for (let i = 0; i < rawRefs.length; i++) {
    const rawItem = rawRefs[i];
    const errors: string[] = [];

    if (!isPlainObject(rawItem)) {
      previewRows.push({
        rowKey: `json-ref:${i}`,
        lineNumber: lineCursor++,
        table: 'stock_references',
        primaryCode: `stock_references[${i}]`,
        secondaryLabel: 'Objet invalide',
        refIdLabel: '—',
        valueSummary: '—',
        status: 'error',
        diffs: [],
        errors: ['Enregistrement non conforme (objet attendu).'],
        warnings: [],
        payload: null,
      });
      continue;
    }

    const id = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
    const code = typeof rawItem.code_article === 'string' ? normalizeCode(rawItem.code_article) : '';
    const desig =
      typeof rawItem.designation === 'string' && rawItem.designation.trim()
        ? rawItem.designation.trim()
        : code;
    const emp =
      typeof rawItem.emplacement_defaut === 'string'
        ? normalizeCode(rawItem.emplacement_defaut)
        : '';
    const stockRaw = rawItem.stock_theorique;
    const stock =
      typeof stockRaw === 'number' && Number.isFinite(stockRaw) ? roundQty(stockRaw) : NaN;

    if (!id) errors.push('Identifiant `id` manquant.');
    if (!code) errors.push('Code article obligatoire manquant.');
    if (!Number.isFinite(stock) || stock < 0) {
      errors.push('Stock théorique invalide ou négatif.');
    }
    if (id && (jsonRefIdCounts.get(id) ?? 0) > 1) {
      errors.push(`Identifiant dupliqué dans le JSON (« ${id} »).`);
    }
    if (code && (jsonRefCodeCounts.get(code) ?? 0) > 1) {
      errors.push(`Code article dupliqué dans le JSON (« ${code} »).`);
    }

    const cleanRef: StockReference = {
      id: id || `ref_tmp_${i}`,
      code_article: code,
      designation: desig || code,
      emplacement_defaut: emp,
      stock_theorique: Number.isFinite(stock) && stock >= 0 ? stock : 0,
      updated_at:
        typeof rawItem.updated_at === 'string' ? rawItem.updated_at : new Date().toISOString(),
    };

    if (errors.length === 0) {
      jsonRefById.set(cleanRef.id, cleanRef);
    }

    const existing = code ? dbRefByCode.get(code) : undefined;
    if (existing) {
      incomingRefIdToResolvedId.set(cleanRef.id, existing.id);
    } else if (id) {
      incomingRefIdToResolvedId.set(cleanRef.id, cleanRef.id);
    }

    const diffs: ImportPreviewFieldDiff[] = [];
    if (existing && errors.length === 0) {
      if (cleanRef.designation !== existing.designation) {
        diffs.push({
          field: 'designation',
          label: 'Désignation',
          oldValue: existing.designation,
          newValue: cleanRef.designation,
        });
      }
      if (cleanRef.emplacement_defaut && cleanRef.emplacement_defaut !== existing.emplacement_defaut) {
        diffs.push({
          field: 'emplacement_defaut',
          label: 'Emplacement',
          oldValue: existing.emplacement_defaut || '—',
          newValue: cleanRef.emplacement_defaut,
        });
      }
      if (cleanRef.stock_theorique !== roundQty(existing.stock_theorique)) {
        diffs.push({
          field: 'stock_theorique',
          label: 'Stock théorique',
          oldValue: String(existing.stock_theorique),
          newValue: String(cleanRef.stock_theorique),
        });
      }
    }

    const status =
      errors.length > 0
        ? 'error'
        : !existing
        ? 'create'
        : diffs.length > 0
        ? 'update'
        : 'unchanged';

    previewRows.push({
      rowKey: `json-ref:${i}`,
      lineNumber: lineCursor++,
      table: 'stock_references',
      primaryCode: code || id || `[${i}]`,
      secondaryLabel: `${cleanRef.designation}${emp ? ` · ${emp}` : ''}`,
      refIdLabel: existing ? existing.id : cleanRef.id,
      valueSummary: `Stock ${cleanRef.stock_theorique}`,
      status,
      diffs,
      errors,
      warnings: [],
      payload: cleanRef,
    });
  }

  // 2. product_barcodes
  const jsonBcValCounts = new Map<string, number>();
  const jsonBcIdCounts = new Map<string, number>();
  for (const item of rawBarcodes) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const bc = typeof item.barcode === 'string' ? normalizeCode(item.barcode) : '';
    if (id) jsonBcIdCounts.set(id, (jsonBcIdCounts.get(id) ?? 0) + 1);
    if (bc) jsonBcValCounts.set(bc, (jsonBcValCounts.get(bc) ?? 0) + 1);
  }

  for (let i = 0; i < rawBarcodes.length; i++) {
    const rawItem = rawBarcodes[i];
    const errors: string[] = [];

    if (!isPlainObject(rawItem)) {
      previewRows.push({
        rowKey: `json-bc:${i}`,
        lineNumber: lineCursor++,
        table: 'product_barcodes',
        primaryCode: `product_barcodes[${i}]`,
        secondaryLabel: 'Objet invalide',
        refIdLabel: '—',
        valueSummary: '—',
        status: 'error',
        diffs: [],
        errors: ['Enregistrement non conforme (objet attendu).'],
        warnings: [],
        payload: null,
      });
      continue;
    }

    const id = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
    const refId = typeof rawItem.ref_id === 'string' ? rawItem.ref_id.trim() : '';
    const bc = typeof rawItem.barcode === 'string' ? normalizeCode(rawItem.barcode) : '';
    const codeArt =
      typeof rawItem.code_article === 'string' ? normalizeCode(rawItem.code_article) : '';
    const qtyRaw = rawItem.quantite_colis;
    const qty = typeof qtyRaw === 'number' && Number.isFinite(qtyRaw) ? roundQty(qtyRaw) : NaN;
    const emp =
      typeof rawItem.emplacement === 'string' && rawItem.emplacement.trim()
        ? normalizeCode(rawItem.emplacement)
        : undefined;

    if (!id) errors.push('Identifiant `id` manquant.');
    if (!bc) errors.push('Code-barre obligatoire manquant.');
    if (!refId) errors.push('Clé étrangère `ref_id` manquante.');
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push('Quantité par colis invalide (doit être > 0).');
    }
    if (id && (jsonBcIdCounts.get(id) ?? 0) > 1) {
      errors.push(`Identifiant dupliqué dans le JSON (« ${id} »).`);
    }
    if (bc && (jsonBcValCounts.get(bc) ?? 0) > 1) {
      errors.push(`Code-barre dupliqué dans le JSON (« ${bc} »).`);
    }

    // Validation stricte FK ref_id : doit exister dans le JSON ou dans la base existante
    const parentRef =
      (refId ? jsonRefById.get(refId) ?? dbRefById.get(refId) : undefined) ??
      (codeArt ? dbRefByCode.get(codeArt) : undefined);

    if (refId && !jsonRefById.has(refId) && !dbRefById.has(refId)) {
      errors.push(
        `Clé étrangère ref_id « ${refId} » introuvable dans stock_references.`
      );
    }

    const resolvedDbRefId =
      (refId ? incomingRefIdToResolvedId.get(refId) : undefined) ?? parentRef?.id ?? refId;

    const existingBc = bc ? dbBcByVal.get(bc) : undefined;
    const diffs: ImportPreviewFieldDiff[] = [];

    if (existingBc && errors.length === 0) {
      const sameOwner =
        existingBc.ref_id === resolvedDbRefId ||
        (parentRef && existingBc.code_article === parentRef.code_article);
      if (!sameOwner) {
        errors.push(
          `Conflit d'unicité : le code-barre « ${bc} » appartient déjà à ${existingBc.code_article} en base.`
        );
      } else {
        if (roundQty(existingBc.quantite_colis) !== qty) {
          diffs.push({
            field: 'quantite_colis',
            label: 'Qté / Colis',
            oldValue: String(existingBc.quantite_colis),
            newValue: String(qty),
          });
        }
        const nextEmp = emp !== undefined ? emp : existingBc.emplacement;
        if ((nextEmp ?? '') !== (existingBc.emplacement ?? '')) {
          diffs.push({
            field: 'emplacement',
            label: 'Emplacement',
            oldValue: existingBc.emplacement || '—',
            newValue: nextEmp || '—',
          });
        }
      }
    }

    const cleanBc: ProductBarcode = {
      id: id || `bc_tmp_${i}`,
      ref_id: refId,
      code_article: parentRef?.code_article ?? codeArt,
      barcode: bc,
      quantite_colis: Number.isFinite(qty) && qty > 0 ? qty : 1,
      ...(emp ? { emplacement: emp } : {}),
      updated_at:
        typeof rawItem.updated_at === 'string' ? rawItem.updated_at : new Date().toISOString(),
    };

    const status =
      errors.length > 0
        ? 'error'
        : !existingBc
        ? 'create'
        : diffs.length > 0
        ? 'update'
        : 'unchanged';

    previewRows.push({
      rowKey: `json-bc:${i}`,
      lineNumber: lineCursor++,
      table: 'product_barcodes',
      primaryCode: bc || id || `[${i}]`,
      secondaryLabel: `${cleanBc.code_article || '—'}${parentRef ? ` · ${parentRef.designation}` : ''}`,
      refIdLabel: refId || 'Manquant',
      valueSummary: `x${cleanBc.quantite_colis}${emp ? ` · ${emp}` : ''}`,
      status,
      diffs,
      errors,
      warnings: [],
      payload: cleanBc,
    });
  }

  // 3. inventory_entries
  const jsonEntryIdCounts = new Map<string, number>();
  for (const item of rawEntries) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (id) jsonEntryIdCounts.set(id, (jsonEntryIdCounts.get(id) ?? 0) + 1);
  }

  for (let i = 0; i < rawEntries.length; i++) {
    const rawItem = rawEntries[i];
    const errors: string[] = [];

    if (!isPlainObject(rawItem)) {
      previewRows.push({
        rowKey: `json-ent:${i}`,
        lineNumber: lineCursor++,
        table: 'inventory_entries',
        primaryCode: `inventory_entries[${i}]`,
        secondaryLabel: 'Objet invalide',
        refIdLabel: '—',
        valueSummary: '—',
        status: 'error',
        diffs: [],
        errors: ['Enregistrement non conforme (objet attendu).'],
        warnings: [],
        payload: null,
      });
      continue;
    }

    const id = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
    const refId = typeof rawItem.ref_id === 'string' ? rawItem.ref_id.trim() : '';
    const codeArt =
      typeof rawItem.code_article === 'string' ? normalizeCode(rawItem.code_article) : '';
    const qtyRaw = rawItem.quantite;
    const qty = typeof qtyRaw === 'number' && Number.isFinite(qtyRaw) ? roundQty(qtyRaw) : NaN;
    const emp =
      typeof rawItem.emplacement === 'string' && rawItem.emplacement.trim()
        ? normalizeCode(rawItem.emplacement)
        : 'NON DÉFINI';
    const desig =
      typeof rawItem.designation === 'string' && rawItem.designation.trim()
        ? rawItem.designation.trim()
        : codeArt;
    const scanned =
      typeof rawItem.barcode_scanned === 'string' && rawItem.barcode_scanned.trim()
        ? normalizeCode(rawItem.barcode_scanned)
        : codeArt;
    const ts =
      typeof rawItem.timestamp === 'string' && rawItem.timestamp
        ? rawItem.timestamp
        : new Date().toISOString();

    if (!id) errors.push('Identifiant `id` manquant.');
    if (!codeArt && !refId) errors.push('Code article ou `ref_id` manquant.');
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push('Quantité invalide (doit être > 0).');
    }
    if (id && (jsonEntryIdCounts.get(id) ?? 0) > 1) {
      errors.push(`Identifiant dupliqué dans le JSON (« ${id} »).`);
    }

    const parentRef =
      (refId ? jsonRefById.get(refId) ?? dbRefById.get(refId) : undefined) ??
      (codeArt ? dbRefByCode.get(codeArt) : undefined);

    if (refId && !jsonRefById.has(refId) && !dbRefById.has(refId)) {
      errors.push(
        `Clé étrangère ref_id « ${refId} » introuvable dans stock_references.`
      );
    } else if (!refId && !parentRef) {
      errors.push(
        `Référence article « ${codeArt} » introuvable dans stock_references.`
      );
    }

    const existingEntry = id ? dbEntryById.get(id) : undefined;
    const diffs: ImportPreviewFieldDiff[] = [];

    if (existingEntry && errors.length === 0) {
      if (roundQty(existingEntry.quantite) !== qty) {
        diffs.push({
          field: 'quantite',
          label: 'Quantité',
          oldValue: String(existingEntry.quantite),
          newValue: String(qty),
        });
      }
      if (existingEntry.emplacement !== emp) {
        diffs.push({
          field: 'emplacement',
          label: 'Emplacement',
          oldValue: existingEntry.emplacement,
          newValue: emp,
        });
      }
      if (existingEntry.barcode_scanned !== scanned) {
        diffs.push({
          field: 'barcode_scanned',
          label: 'Code scanné',
          oldValue: existingEntry.barcode_scanned,
          newValue: scanned,
        });
      }
    }

    const cleanEntry: InventoryEntry = {
      id: id || `ent_tmp_${i}`,
      emplacement: emp,
      ref_id: refId || parentRef?.id || '',
      code_article: parentRef?.code_article ?? codeArt,
      designation: desig || parentRef?.designation || codeArt,
      barcode_scanned: scanned || codeArt,
      quantite: Number.isFinite(qty) && qty > 0 ? qty : 1,
      timestamp: ts,
    };

    const status =
      errors.length > 0
        ? 'error'
        : !existingEntry
        ? 'create'
        : diffs.length > 0
        ? 'update'
        : 'unchanged';

    previewRows.push({
      rowKey: `json-ent:${i}`,
      lineNumber: lineCursor++,
      table: 'inventory_entries',
      primaryCode: cleanEntry.code_article || id || `[${i}]`,
      secondaryLabel: `${cleanEntry.designation} · Empl. ${cleanEntry.emplacement}`,
      refIdLabel: cleanEntry.ref_id || 'Manquant',
      valueSummary: `Qté ${cleanEntry.quantite} · ${cleanEntry.barcode_scanned}`,
      status,
      diffs,
      errors,
      warnings: [],
      payload: cleanEntry,
    });
  }

  return { rows: previewRows, fatalErrors: [], hasHeader: false };
}

/**
 * Exécute l'importation validée sans suppression destructive et produit le rapport d'étape 3.
 */
export function executeUnifiedImport(params: {
  target: UnifiedImportTarget;
  previewRows: UnifiedImportPreviewRow[];
  selectedRowKeys: Set<string>;
  excludeInvalidRows: boolean;
}):
  | { ok: true; report: UnifiedImportExecutionReport }
  | { ok: false; error: string } {
  const { target, previewRows, selectedRowKeys, excludeInvalidRows } = params;

  const invalidRows = previewRows.filter((r) => r.status === 'error');
  if (invalidRows.length > 0 && !excludeInvalidRows) {
    return {
      ok: false,
      error: `${invalidRows.length} ligne(s) en erreur détectée(s). Cochez « Exclure les lignes invalides » ou corrigez votre source.`,
    };
  }

  const byTable: Record<
    ImportTableName,
    { created: number; updated: number; ignored: number }
  > = {
    stock_references: { created: 0, updated: 0, ignored: 0 },
    product_barcodes: { created: 0, updated: 0, ignored: 0 },
    inventory_entries: { created: 0, updated: 0, ignored: 0 },
  };

  const details: UnifiedImportExecutionReport['details'] = [];
  let unchangedCount = 0;
  let errorsExcludedCount = 0;

  const selectedCreateOrUpdate = previewRows.filter(
    (r) =>
      (r.status === 'create' || r.status === 'update') &&
      selectedRowKeys.has(r.rowKey)
  );

  for (const row of previewRows) {
    if (row.status === 'error') {
      errorsExcludedCount++;
      byTable[row.table].ignored++;
      details.push({
        lineNumber: row.lineNumber,
        table: row.table,
        primaryCode: row.primaryCode,
        action: 'ignored',
        reason: row.errors[0] || 'Ligne invalide exclue',
      });
    } else if (row.status === 'unchanged') {
      unchangedCount++;
      byTable[row.table].ignored++;
      details.push({
        lineNumber: row.lineNumber,
        table: row.table,
        primaryCode: row.primaryCode,
        action: 'ignored',
        reason: 'Déjà identique en base',
      });
    } else if (!selectedRowKeys.has(row.rowKey)) {
      byTable[row.table].ignored++;
      details.push({
        lineNumber: row.lineNumber,
        table: row.table,
        primaryCode: row.primaryCode,
        action: 'ignored',
        reason: 'Désélectionnée par l’opérateur',
      });
    }
  }

  const notes: string[] = [];

  if (target === 'references') {
    const stockRows = selectedCreateOrUpdate.map(
      (r) => r.payload as StockImportRow
    );
    const overwriteCodes = new Set(
      selectedCreateOrUpdate
        .filter((r) => r.status === 'update')
        .map((r) => (r.payload as StockImportRow).code_article)
    );
    const res = inventoryRepo.applyStockImport(stockRows, overwriteCodes);
    if (!res.ok) return res;

    byTable.stock_references.created += res.summary.createdRefs;
    byTable.stock_references.updated += res.summary.updatedRefs;
    byTable.product_barcodes.created += res.summary.addedBarcodes;

    for (const row of selectedCreateOrUpdate) {
      details.push({
        lineNumber: row.lineNumber,
        table: 'stock_references',
        primaryCode: row.primaryCode,
        action: row.status === 'create' ? 'created' : 'updated',
      });
    }

    if (res.summary.addedBarcodes > 0) {
      notes.push(
        `${res.summary.addedBarcodes} code(s)-barre(s) associé(s) créé(s) dans product_barcodes.`
      );
    }
    if (res.conflicts.length > 0) {
      notes.push(
        `${res.conflicts.length} conflit(s) code-barre ignoré(s) : ${res.conflicts.slice(0, 5).join(', ')}`
      );
    }
    notes.push(
      'Les identifiants internes (id) existants ont été conservés sur place : les liens product_barcodes et l’historique inventory_entries restent intacts.'
    );
  } else if (target === 'barcodes') {
    const bcRows = selectedCreateOrUpdate.map(
      (r) => r.payload as BarcodeImportRow
    );
    const res = inventoryRepo.applyUnifiedBarcodes(bcRows);
    if (!res.ok) return res;

    byTable.product_barcodes.created += res.created;
    byTable.product_barcodes.updated += res.updated;
    byTable.product_barcodes.ignored += res.ignored;

    for (const row of selectedCreateOrUpdate) {
      details.push({
        lineNumber: row.lineNumber,
        table: 'product_barcodes',
        primaryCode: row.primaryCode,
        action: row.status === 'create' ? 'created' : 'updated',
      });
    }

    notes.push(
      'Contrôle strict ref_id et unicité globale des codes-barres validés sans altérer les références ni l’historique.'
    );
  } else if (target === 'entries') {
    const entryRows = selectedCreateOrUpdate.map(
      (r) => r.payload as EntryImportRow
    );
    const res = inventoryRepo.applyUnifiedEntries(entryRows);
    if (!res.ok) return res;

    byTable.inventory_entries.created += res.created;
    byTable.inventory_entries.updated += res.updated;
    byTable.inventory_entries.ignored += res.ignored;

    for (const row of selectedCreateOrUpdate) {
      details.push({
        lineNumber: row.lineNumber,
        table: 'inventory_entries',
        primaryCode: row.primaryCode,
        action: row.status === 'create' ? 'created' : 'updated',
      });
    }

    notes.push(
      'Importation additive / sur place : toutes les saisies historiques antérieures de inventory_entries ont été préservées.'
    );
  } else if (target === 'json_backup') {
    const refsToMerge = selectedCreateOrUpdate
      .filter((r) => r.table === 'stock_references')
      .map((r) => r.payload as StockReference);
    const barcodesToMerge = selectedCreateOrUpdate
      .filter((r) => r.table === 'product_barcodes')
      .map((r) => r.payload as ProductBarcode);
    const entriesToMerge = selectedCreateOrUpdate
      .filter((r) => r.table === 'inventory_entries')
      .map((r) => r.payload as InventoryEntry);

    const res = inventoryRepo.applyNonDestructiveBackupMerge({
      references: refsToMerge,
      barcodes: barcodesToMerge,
      entries: entriesToMerge,
    });
    if (!res.ok) return res;

    byTable.stock_references.created += res.counts.references.created;
    byTable.stock_references.updated += res.counts.references.updated;
    byTable.stock_references.ignored += res.counts.references.ignored;

    byTable.product_barcodes.created += res.counts.barcodes.created;
    byTable.product_barcodes.updated += res.counts.barcodes.updated;
    byTable.product_barcodes.ignored += res.counts.barcodes.ignored;

    byTable.inventory_entries.created += res.counts.entries.created;
    byTable.inventory_entries.updated += res.counts.entries.updated;
    byTable.inventory_entries.ignored += res.counts.entries.ignored;

    for (const row of selectedCreateOrUpdate) {
      details.push({
        lineNumber: row.lineNumber,
        table: row.table,
        primaryCode: row.primaryCode,
        action: row.status === 'create' ? 'created' : 'updated',
      });
    }

    notes.push(
      'Fusion JSON non destructive exécutée sur place : les enregistrements existants non modifiés et l’historique des saisies ont été préservés.'
    );
  }

  details.sort((a, b) => a.lineNumber - b.lineNumber);

  const created =
    byTable.stock_references.created +
    byTable.product_barcodes.created +
    byTable.inventory_entries.created;
  const updated =
    byTable.stock_references.updated +
    byTable.product_barcodes.updated +
    byTable.inventory_entries.updated;
  const ignored =
    byTable.stock_references.ignored +
    byTable.product_barcodes.ignored +
    byTable.inventory_entries.ignored;

  return {
    ok: true,
    report: {
      target,
      executedAt: new Date().toISOString(),
      created,
      updated,
      ignored,
      errorsExcluded: errorsExcludedCount,
      unchanged: unchangedCount,
      totalProcessed: previewRows.length,
      byTable,
      notes,
      details,
    },
  };
}
