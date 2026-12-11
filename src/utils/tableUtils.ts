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
