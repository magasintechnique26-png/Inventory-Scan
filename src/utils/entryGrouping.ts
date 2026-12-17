/**
 * @fileoverview Regroupement côté UI du journal brut `inventory_entries`.
 *
 * Le journal reste strictement append-only : aucune fusion n'est écrite en base.
 * Ce module ne fait que dériver, à la lecture, des lignes agrégées par article
 * ou par article + emplacement, avec comparaison au stock théorique de l'article.
 */

import { InventoryEntry, StockReference } from '../types/inventory';
import { roundQty } from './codeUtils';

/** Axe de regroupement de l'interface du journal. */
export type EntryGroupMode = 'location' | 'article';

/** Filtres rapides disponibles sur les groupes. */
export type EntryGroupFilter = 'all' | 'shortage' | 'variance';

/** Statut d'écart d'un groupe, strictement aligné sur la vue « Écarts & Export ». */
export type EntryGroupStatus = StockVarianceStatus;

/**
 * Statut de variance partagé entre le journal douchette, le repository et la vue
 * « Écarts & Export ». Il distingue explicitement l'absence de stock théorique
 * (`unknown`), l'article non compté (`uncounted`) et l'article à stock nul (`zero`).
 */
export type StockVarianceStatus =
  | 'shortage'
  | 'surplus'
  | 'match'
  | 'zero'
  | 'uncounted'
  | 'unknown';

/** Résultat normalisé d'une comparaison `compté vs stock théorique`. */
export interface StockVariance {
  /** `compté - stock_théorique`, ou `null` si le stock théorique est inconnu. */
  ecart: number | null;
  /** Manque en valeur absolue, uniquement pour un statut `shortage` (sinon `0`). */
  manque: number;
  /** Surplus, uniquement pour un statut `surplus` (sinon `0`). */
  surplus: number;
  /** Statut métier unifié. */
  status: StockVarianceStatus;
  /** `true` si l'article a été compté alors que son stock théorique est `0` (hors stock prévu). */
  isUnplanned: boolean;
}

/**
 * Calcule la variance d'un article de manière unique pour toute l'application.
 *
 * Règles retenues :
 * - stock théorique `null` / invalide : statut `unknown`, aucun écart ni manque ;
 * - article non compté (`total = 0`) : `zero` si le stock vaut `0`, sinon `uncounted` ;
 *   aucun manque n'est affiché pour un article simplement non compté ;
 * - stock théorique `0` mais article compté : `surplus` marqué `isUnplanned`
 *   (stock non prévu) — jamais un faux manque ;
 * - sinon `ecart = total - stock`, `manque = |ecart|` si négatif, `surplus = ecart` si positif.
 *
 * @param totalCounted - Cumul des quantités comptées (tous emplacements pour l'article).
 * @param stockTheorique - Stock théorique de la référence, ou `null` si la référence est absente.
 * @returns Une variance normalisée et arrondie à 4 décimales.
 */
export function computeStockVariance(
  totalCounted: number,
  stockTheorique: number | null | undefined
): StockVariance {
  const total =
    typeof totalCounted === 'number' && Number.isFinite(totalCounted)
      ? roundQty(Math.max(0, totalCounted))
      : 0;
  const stock =
    typeof stockTheorique === 'number' &&
    Number.isFinite(stockTheorique) &&
    stockTheorique >= 0
      ? roundQty(stockTheorique)
      : null;

  if (stock === null) {
    return {
      ecart: null,
      manque: 0,
      surplus: 0,
      status: 'unknown',
      isUnplanned: false,
    };
  }

  const ecart = roundQty(total - stock);

  if (total === 0) {
    return stock === 0
      ? { ecart: 0, manque: 0, surplus: 0, status: 'zero', isUnplanned: false }
      : { ecart, manque: 0, surplus: 0, status: 'uncounted', isUnplanned: false };
  }

  if (stock === 0) {
    // Article compté hors stock théorique : surplus, jamais un faux manque.
    return {
      ecart,
      manque: 0,
      surplus: Math.abs(ecart),
      status: 'surplus',
      isUnplanned: true,
    };
  }

  if (ecart < 0) {
    return {
      ecart,
      manque: Math.abs(ecart),
      surplus: 0,
      status: 'shortage',
      isUnplanned: false,
    };
  }

  if (ecart > 0) {
    return {
      ecart,
      manque: 0,
      surplus: ecart,
      status: 'surplus',
      isUnplanned: false,
    };
  }

  return {
    ecart: 0,
    manque: 0,
    surplus: 0,
    status: 'match',
    isUnplanned: false,
  };
}

/** Ligne agrégée affichée dans le journal de la douchette. */
export interface GroupedEntryRow {
  /** Clé stable du groupe (`CODE\u0000EMPLACEMENT` ou `CODE`). */
  key: string;
  /** Code article regroupé. */
  code_article: string;
  /** Désignation de la référence, ou dernier libellé scanné si la référence est absente. */
  designation: string;
  /** Emplacement principal : emplacement exact en vue localisée, dernier scan en vue consolidée. */
  primaryLocation: string;
  /** Emplacements distincts couverts par le groupe (un seul en vue localisée). */
  locations: string[];
  /** Emplacements distincts couverts par l'article, tous groupes confondus. */
  articleLocations: string[];
  /** `true` si l'article a été scanné sur plusieurs emplacements. */
  isMultiLocationArticle: boolean;
  /** Cumul des quantités du groupe (local en vue emplacement, article en vue consolidée). */
  total_entree: number;
  /** Cumul article tous emplacements confondus (base fiable de comparaison au stock_th). */
  total_article: number;
  /** Stock théorique de l'article, `null` si la référence est absente. */
  stock_theorique: number | null;
  /**
   * Écart article : `total_article - stock_theorique`.
   * Négatif = manque, positif = surplus, `null` = stock inconnu.
   */
  ecart: number | null;
  /**
   * Écart local du groupe : `total_entree - stock_theorique`.
   * Informatif uniquement en vue multi-emplacements, car le stock_th est porté par l'article.
   */
  ecart_local: number | null;
  /** Manque article en valeur absolue (`max(0, -ecart)`), sinon `0`. */
  manque: number;
  /** Surplus article (`max(0, ecart)`), sinon `0`. */
  surplus: number;
  /** `true` si l'article est compté alors que son stock théorique vaut `0` (hors stock prévu). */
  isUnplanned: boolean;
  /** Statut visuel du groupe. */
  status: EntryGroupStatus;
  /** Nombre de scans bruts composant le groupe. */
  scanCount: number;
  /** Scans bruts, du plus récent au plus ancien (historique dépliable). */
  entries: InventoryEntry[];
  /** Horodatage ISO 8601 du scan le plus récent du groupe. */
  last_scan_at: string;
}

/** Les deux vues dérivées du même journal brut. */
export interface EntryGroups {
  /** Lignes article + emplacement. */
  location: GroupedEntryRow[];
  /** Lignes article consolidé. */
  article: GroupedEntryRow[];
}

/** Agrégat interne par article, partagé par les deux vues. */
interface ArticleAggregate {
  total: number;
  locations: Set<string>;
}

/** Groupe mutable pendant la construction. */
interface MutableGroup {
  key: string;
  code_article: string;
  designation: string;
  primaryLocation: string;
  locations: Set<string>;
  total_entree: number;
  entries: InventoryEntry[];
  last_scan_at: string;
}

/**
 * Trie une copie du journal du plus récent au plus ancien en conservant
 * l'ordre d'origine pour les horodatages identiques.
 */
function sortEntriesNewestFirst(entries: readonly InventoryEntry[]): InventoryEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const byTimestamp = b.entry.timestamp.localeCompare(a.entry.timestamp);
      return byTimestamp !== 0 ? byTimestamp : a.index - b.index;
    })
    .map(({ entry }) => entry);
}

/**
 * Construit les lignes agrégées pour un axe de regroupement donné.
 */
function buildGroupsForMode(
  sortedEntries: readonly InventoryEntry[],
  refByCode: ReadonlyMap<string, StockReference>,
  articleAggregates: ReadonlyMap<string, ArticleAggregate>,
  mode: EntryGroupMode
): GroupedEntryRow[] {
  const groups = new Map<string, MutableGroup>();

  for (const entry of sortedEntries) {
    const key =
      mode === 'location'
        ? `${entry.code_article}\u0000${entry.emplacement}`
        : entry.code_article;

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        code_article: entry.code_article,
        designation: entry.designation,
        primaryLocation: entry.emplacement,
        locations: new Set<string>(),
        total_entree: 0,
        entries: [],
        last_scan_at: entry.timestamp,
      };
      groups.set(key, group);
    }

    group.total_entree = roundQty(group.total_entree + entry.quantite);
    group.entries.push(entry);
    if (entry.emplacement) {
      group.locations.add(entry.emplacement);
    }
  }

  const rows: GroupedEntryRow[] = [];

  for (const group of groups.values()) {
    const reference = refByCode.get(group.code_article) ?? null;
    const stockTheorique =
      reference &&
      Number.isFinite(reference.stock_theorique) &&
      reference.stock_theorique >= 0
        ? roundQty(reference.stock_theorique)
        : null;

    const aggregate = articleAggregates.get(group.code_article);
    const totalArticle = aggregate ? aggregate.total : group.total_entree;
    const articleLocationsSet = aggregate?.locations ?? group.locations;
    const articleLocations = Array.from(articleLocationsSet).sort((a, b) =>
      a.localeCompare(b, 'fr')
    );

    // Source unique de vérité : mêmes règles que le repository et « Écarts & Export ».
    const variance = computeStockVariance(totalArticle, stockTheorique);
    const ecartLocal =
      stockTheorique !== null ? roundQty(group.total_entree - stockTheorique) : null;
    const latestEntry = group.entries[0];

    rows.push({
      key: group.key,
      code_article: group.code_article,
      designation: reference?.designation ?? group.designation,
      primaryLocation:
        mode === 'location'
          ? group.primaryLocation
          : latestEntry?.emplacement ?? group.primaryLocation,
      locations: Array.from(group.locations).sort((a, b) => a.localeCompare(b, 'fr')),
      articleLocations,
      isMultiLocationArticle: articleLocations.length > 1,
      total_entree: group.total_entree,
      total_article: totalArticle,
      stock_theorique: stockTheorique,
      ecart: variance.ecart,
      ecart_local: ecartLocal,
      manque: variance.manque,
      surplus: variance.surplus,
      isUnplanned: variance.isUnplanned,
      status: variance.status,
      scanCount: group.entries.length,
      entries: group.entries,
      last_scan_at: group.last_scan_at,
    });
  }

  return rows.sort(
    (a, b) =>
      b.last_scan_at.localeCompare(a.last_scan_at) ||
      a.code_article.localeCompare(b.code_article, 'fr') ||
      a.primaryLocation.localeCompare(b.primaryLocation, 'fr')
  );
}

/**
 * Dérive les deux vues agrégées (par emplacement et consolidée par article)
 * à partir du journal brut et du référentiel. Aucune écriture n'est effectuée.
 *
 * Les statuts et écarts sont dérivés de {@link computeStockVariance}, utilisé aussi
 * par le repository et la vue « Écarts & Export » :
 * `ecart = total_article - stock_theorique`, `manque = max(0, -ecart)`.
 *
 * @param entries - Journal brut `inventory_entries`.
 * @param references - Référentiel `stock_references` fournissant `stock_theorique`.
 * @returns Les lignes regroupées prêtes à l'affichage.
 */
export function buildEntryGroups(
  entries: readonly InventoryEntry[],
  references: readonly StockReference[]
): EntryGroups {
  const sortedEntries = sortEntriesNewestFirst(entries);

  const refByCode = new Map<string, StockReference>();
  for (const reference of references) {
    refByCode.set(reference.code_article, reference);
  }

  const articleAggregates = new Map<string, ArticleAggregate>();
  for (const entry of sortedEntries) {
    const current = articleAggregates.get(entry.code_article) ?? {
      total: 0,
      locations: new Set<string>(),
    };
    current.total = roundQty(current.total + entry.quantite);
    if (entry.emplacement) {
      current.locations.add(entry.emplacement);
    }
    articleAggregates.set(entry.code_article, current);
  }

  return {
    location: buildGroupsForMode(sortedEntries, refByCode, articleAggregates, 'location'),
    article: buildGroupsForMode(sortedEntries, refByCode, articleAggregates, 'article'),
  };
}

/**
 * Applique un filtre rapide sur les groupes sans recalculer les cumuls.
 */
export function filterEntryGroups(
  groups: readonly GroupedEntryRow[],
  filter: EntryGroupFilter
): GroupedEntryRow[] {
  if (filter === 'shortage') {
    return groups.filter((group) => group.status === 'shortage');
  }
  if (filter === 'variance') {
    return groups.filter(
      (group) => group.status === 'shortage' || group.status === 'surplus'
    );
  }
  return [...groups];
}

/** Libellé français d'un statut de groupe. */
export function getEntryGroupStatusLabel(status: EntryGroupStatus): string {
  switch (status) {
    case 'shortage':
      return 'Manquant';
    case 'surplus':
      return 'Surplus';
    case 'match':
      return 'Conforme';
    case 'zero':
      return 'Stock nul';
    case 'uncounted':
      return 'Non compté';
    case 'unknown':
      return 'Référence absente';
  }
}
