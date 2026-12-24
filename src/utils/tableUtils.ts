/**
 * @fileoverview Utilitaires génériques pour les tableaux ERP enrichis :
 * tri simple et multi-colonnes (jusqu'à 3 niveaux), filtres rapides par colonne
 * (texte normalisé et opérateurs numériques), et copie presse-papier sécurisée.
 */

import { normalizeSearchText } from './hybridSearch';

/** Sens de tri d'une colonne. */
export type SortDirection = 'asc' | 'desc';

/** Critère de tri sur une colonne nommée. */
export interface SortCriterion<K extends string = string> {
  column: K;
  direction: SortDirection;
}

/** Type de comparaison appliqué lors du tri d'une colonne. */
export type SortColumnKind = 'text' | 'number' | 'date';

/** Descripteur de colonne triable. */
export interface SortColumnSpec<T, K extends string = string> {
  key: K;
  label: string;
  kind: SortColumnKind;
  get: (row: T) => string | number | null | undefined;
}

/** Combinateur logique global appliqué entre les règles de filtre avancé. */
export type FilterLogic = 'AND' | 'OR';

/** Opérateurs de comparaison supportés par le filtre avancé multicritère. */
export type FilterOperator =
  | 'contains'
  | 'not_contains'
  | 'equals'
  | 'not_equals'
  | 'starts_with'
  | 'ends_with'
  | 'is_empty'
  | 'is_not_empty'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between';

/** Nature d'une colonne filtrée, utilisée pour adapter opérateurs et saisie. */
export type FilterColumnKind = 'text' | 'number' | 'boolean';

/** Règle de filtrage multicritère persistable. */
export interface FilterRule<K extends string = string> {
  /** Identifiant stable de la règle (clé React et persistance de session). */
  id: string;
  /** Colonne ciblée par la règle. */
  column: K;
  /** Opérateur de comparaison appliqué. */
  operator: FilterOperator;
  /** Valeur principale (ou borne minimale pour `between`). */
  value: string;
  /** Borne maximale pour l'opérateur `between`. */
  valueTo?: string;
  /** Nature de la colonne au moment de la saisie. */
  kind: FilterColumnKind;
}

/** Valeur brute extraite d'une colonne pour évaluer une règle de filtre. */
export type FilterColumnValue = string | number | boolean | null | undefined;

/** Descripteur de colonne filtrable avec extracteur de valeur typé. */
export interface FilterColumnSpec<T, K extends string = string> {
  key: K;
  label: string;
  kind: FilterColumnKind;
  get: (row: T) => FilterColumnValue;
}

/** Opérateurs autorisés pour chaque nature de colonne. */
export const FILTER_OPERATORS_BY_KIND: Record<FilterColumnKind, readonly FilterOperator[]> = {
  text: [
    'contains',
    'not_contains',
    'equals',
    'not_equals',
    'starts_with',
    'ends_with',
    'is_empty',
    'is_not_empty',
  ],
  number: [
    'equals',
    'not_equals',
    'gt',
    'gte',
    'lt',
    'lte',
    'between',
    'is_empty',
    'is_not_empty',
  ],
  boolean: ['equals', 'not_equals'],
};

let filterRuleIdCounter = 0;

/** Génère un identifiant unique de règle de filtrage. */
export function createFilterRuleId(): string {
  filterRuleIdCounter += 1;
  return `flt_${Date.now().toString(36)}_${filterRuleIdCounter.toString(36)}`;
}

/** Retourne l'opérateur par défaut adapté à la nature d'une colonne. */
export function getDefaultFilterOperator(kind: FilterColumnKind): FilterOperator {
  switch (kind) {
    case 'number':
      return 'equals';
    case 'boolean':
      return 'equals';
    case 'text':
    default:
      return 'contains';
  }
}

/** Vérifie qu'un opérateur est applicable à la nature de colonne fournie. */
export function isFilterOperatorAllowed(
  kind: FilterColumnKind,
  operator: FilterOperator
): boolean {
  return FILTER_OPERATORS_BY_KIND[kind].includes(operator);
}

/**
 * Nettoie des règles issues d'une persistance de session : colonnes inconnues,
 * opérateurs incompatibles et champs invalides sont écartés.
 */
export function sanitizeFilterRules<K extends string>(
  rawRules: unknown,
  allowedColumns: Readonly<Record<K, FilterColumnKind>>
): FilterRule<K>[] {
  if (!Array.isArray(rawRules)) return [];
  const result: FilterRule<K>[] = [];
  for (const entry of rawRules) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as Record<string, unknown>;
    const column = candidate.column;
    if (
      typeof column !== 'string' ||
      !Object.prototype.hasOwnProperty.call(allowedColumns, column)
    ) {
      continue;
    }
    const typedColumn = column as K;
    const kind = allowedColumns[typedColumn];
    const operator = candidate.operator;
    if (
      typeof operator !== 'string' ||
      !isFilterOperatorAllowed(kind, operator as FilterOperator)
    ) {
      continue;
    }
    result.push({
      id:
        typeof candidate.id === 'string' && candidate.id.trim().length > 0
          ? candidate.id
          : createFilterRuleId(),
      column: typedColumn,
      operator: operator as FilterOperator,
      value: typeof candidate.value === 'string' ? candidate.value : '',
      valueTo: typeof candidate.valueTo === 'string' ? candidate.valueTo : undefined,
      kind,
    });
  }
  return result;
}

function parseFilterNumber(raw: string | undefined): number | null {
  const normalized = (raw ?? '').trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function isFilterValueEmpty(value: FilterColumnValue): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  return false;
}

function normalizeFilterTextValue(value: FilterColumnValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'oui' : 'non';
  return normalizeSearchText(String(value));
}

function normalizeBooleanFilterQuery(raw: string): string {
  const normalized = normalizeSearchText(raw);
  if (
    normalized === 'true' ||
    normalized === 'vrai' ||
    normalized === '1' ||
    normalized === 'oui'
  ) {
    return 'oui';
  }
  if (
    normalized === 'false' ||
    normalized === 'faux' ||
    normalized === '0' ||
    normalized === 'non'
  ) {
    return 'non';
  }
  return normalized;
}

/**
 * Indique si une règle est exploitable : colonne renseignée et valeur requise présente.
 * Les règles incomplètes sont ignorées, comme les niveaux de tri vides.
 */
export function isFilterRuleActive<K extends string>(rule: FilterRule<K>): boolean {
  if (!rule.column) return false;
  if (!isFilterOperatorAllowed(rule.kind, rule.operator)) return false;
  if (rule.operator === 'is_empty' || rule.operator === 'is_not_empty') return true;
  if (rule.kind === 'number') {
    if (parseFilterNumber(rule.value) === null) return false;
    if (rule.operator === 'between') return parseFilterNumber(rule.valueTo) !== null;
    return true;
  }
  return rule.value.trim().length > 0;
}

function matchesFilterRule(value: FilterColumnValue, rule: FilterRule): boolean {
  if (rule.operator === 'is_empty') return isFilterValueEmpty(value);
  if (rule.operator === 'is_not_empty') return !isFilterValueEmpty(value);

  if (rule.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    const target = parseFilterNumber(rule.value);
    if (target === null) return false;
    switch (rule.operator) {
      case 'equals':
        return value === target;
      case 'not_equals':
        return value !== target;
      case 'gt':
        return value > target;
      case 'gte':
        return value >= target;
      case 'lt':
        return value < target;
      case 'lte':
        return value <= target;
      case 'between': {
        const targetTo = parseFilterNumber(rule.valueTo);
        if (targetTo === null) return false;
        const min = Math.min(target, targetTo);
        const max = Math.max(target, targetTo);
        return value >= min && value <= max;
      }
      default:
        return false;
    }
  }

  if (rule.kind === 'boolean') {
    const target = normalizeFilterTextValue(value);
    const query = normalizeBooleanFilterQuery(rule.value);
    return rule.operator === 'not_equals' ? target !== query : target === query;
  }

  const target = normalizeFilterTextValue(value);
  const query = normalizeSearchText(rule.value);
  switch (rule.operator) {
    case 'contains':
      return target.includes(query);
    case 'not_contains':
      return !target.includes(query);
    case 'equals':
      return target === query;
    case 'not_equals':
      return target !== query;
    case 'starts_with':
      return target.startsWith(query);
    case 'ends_with':
      return target.endsWith(query);
    default:
      return false;
  }
}

function defaultFilterValueGetter<T, K extends string>(
  row: T,
  column: K
): FilterColumnValue {
  if (row !== null && typeof row === 'object') {
    return (row as Record<string, unknown>)[column] as FilterColumnValue;
  }
  return undefined;
}

/**
 * Filtre une collection selon des règles multicritères combinées en ET (`AND`)
 * ou en OU (`OR`). Le texte est comparé sans tenir compte de la casse ni des accents ;
 * les colonnes numériques utilisent une comparaison numérique stricte.
 *
 * @param rows - Lignes source à filtrer.
 * @param rules - Règles de filtrage (les règles incomplètes sont ignorées).
 * @param logic - Combinateur logique global entre les règles actives (`AND` par défaut).
 * @param getColumnValue - Extracteur optionnel de la valeur d'une colonne ; par défaut
 * la propriété portant le nom de la colonne est lue directement sur la ligne.
 * @returns Un nouveau tableau contenant les lignes correspondantes.
 */
export function applyAdvancedFilters<T, K extends string = string>(
  rows: readonly T[],
  rules: readonly FilterRule<K>[],
  logic: FilterLogic = 'AND',
  getColumnValue?: (row: T, column: K) => FilterColumnValue
): T[] {
  const activeRules = rules.filter((rule) => isFilterRuleActive(rule));
  if (activeRules.length === 0) return [...rows];

  const resolveValue = getColumnValue ?? defaultFilterValueGetter<T, K>;
  return rows.filter((row) => {
    if (logic === 'OR') {
      return activeRules.some((rule) =>
        matchesFilterRule(resolveValue(row, rule.column), rule)
      );
    }
    return activeRules.every((rule) =>
      matchesFilterRule(resolveValue(row, rule.column), rule)
    );
  });
}

/**
 * Vérifie si une valeur textuelle correspond à un filtre rapide par colonne
 * (insensible à la casse et aux accents).
 */
export function matchesTextFilter(value: string | null | undefined, filterQuery: string): boolean {
  const q = normalizeSearchText(filterQuery);
  if (!q) return true;
  const target = normalizeSearchText(value ?? '');
  return target.includes(q);
}

const NUMERIC_OP_RE = /^(<=|>=|!=|<|>|=)\s*([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))$/;

/**
 * Vérifie si une valeur numérique correspond à un filtre rapide par colonne.
 * Supporte les opérateurs (`>10`, `>=5`, `<3`, `<=0`, `=12`, `!=0`) ou la recherche par sous-chaîne.
 */
export function matchesNumericFilter(
  value: number | null | undefined,
  filterQuery: string
): boolean {
  const raw = filterQuery.trim();
  if (!raw) return true;
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return raw === '—' || raw === '-';
  }

  const opMatch = NUMERIC_OP_RE.exec(raw);
  if (opMatch) {
    const op = opMatch[1];
    const target = Number(opMatch[2].replace(',', '.'));
    if (!Number.isFinite(target)) return true;
    switch (op) {
      case '>':
        return value > target;
      case '>=':
        return value >= target;
      case '<':
        return value < target;
      case '<=':
        return value <= target;
      case '=':
        return value === target;
      case '!=':
        return value !== target;
    }
  }

  const normalizedQuery = raw.replace(',', '.');
  return String(value).includes(normalizedQuery);
}

/**
 * Compare deux valeurs typées selon le mode (`text`, `number`, `date`) et le sens de tri.
 */
export function compareSortValues(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
  kind: SortColumnKind,
  direction: SortDirection
): number {
  const mult = direction === 'asc' ? 1 : -1;

  if (kind === 'number') {
    const na = typeof a === 'number' && Number.isFinite(a) ? a : -Infinity;
    const nb = typeof b === 'number' && Number.isFinite(b) ? b : -Infinity;
    if (na === nb) return 0;
    return na < nb ? -1 * mult : 1 * mult;
  }

  if (kind === 'date') {
    const da = a ? Date.parse(String(a)) : 0;
    const db = b ? Date.parse(String(b)) : 0;
    const va = Number.isFinite(da) ? da : 0;
    const vb = Number.isFinite(db) ? db : 0;
    if (va === vb) return 0;
    return va < vb ? -1 * mult : 1 * mult;
  }

  const sa = normalizeSearchText(String(a ?? ''));
  const sb = normalizeSearchText(String(b ?? ''));
  if (sa === sb) return 0;
  return sa.localeCompare(sb, 'fr', { numeric: true, sensitivity: 'base' }) * mult;
}

/**
 * Trie de façon stable une liste d'éléments selon 1 à 3 niveaux de critères.
 */
export function applyMultiColumnSort<T, K extends string>(
  rows: readonly T[],
  criteria: readonly SortCriterion<K>[],
  specsMap: Record<K, SortColumnSpec<T, K>>
): T[] {
  if (criteria.length === 0) return [...rows];

  const decorated = rows.map((row, index) => ({ row, index }));
  decorated.sort((a, b) => {
    for (let i = 0; i < criteria.length; i++) {
      const { column, direction } = criteria[i];
      const spec = specsMap[column];
      if (!spec) continue;
      const cmp = compareSortValues(spec.get(a.row), spec.get(b.row), spec.kind, direction);
      if (cmp !== 0) return cmp;
    }
    return a.index - b.index;
  });

  return decorated.map((item) => item.row);
}

/**
 * Copie une chaîne dans le presse-papier du navigateur avec repli compatibilité iframe.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Repli ci-dessous si l'API Clipboard est bloquée dans le contexte iframe
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Détermine si un événement double-clic provient d'un contrôle interactif
 * afin de ne pas déclencher la copie rapide lors d'une édition inline ou d'un clic bouton.
 */
export function isInteractiveRowTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('button, input, select, textarea, a, label'));
}
