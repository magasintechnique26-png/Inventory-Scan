/**
 * @fileoverview Barre de pagination réutilisable avec sélecteur de densité (25 à 500 lignes/page)
 * et fenêtrage à ellipses pour naviguer sur plusieurs milliers d'articles sans latence DOM.
 */

import React, { useId, useMemo } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';

/** Tailles de page autorisées dans le sélecteur de pagination. */
export const PAGE_SIZE_OPTIONS = [25, 50, 100, 200, 500] as const;

/**
 * Propriétés du composant {@link PaginationBar}.
 */
export interface PaginationBarProps {
  /** Numéro de page actuellement affiché (base 1). */
  currentPage: number;
  /** Nombre total d'éléments filtrés disponibles. */
  totalItems: number;
  /** Nombre d'éléments affichés par page. */
  pageSize: number;
  /** Callback déclenché lors du changement de page. */
  onPageChange: (page: number) => void;
  /** Callback déclenché lors de la modification du nombre de lignes par page. */
  onPageSizeChange: (size: number) => void;
  /** Libellé pluriel affiché dans le compteur (ex. `"lignes"`, `"codes-barres"`, `"références"`). */
  itemLabel?: string;
}

/**
 * Affiche le compteur d'éléments visibles, le sélecteur de taille de page
 * et les boutons de navigation paginée.
 *
 * @param props - Propriétés de pagination et gestionnaires de changement.
 * @returns Le pied de tableau paginé.
 */
export const PaginationBar: React.FC<PaginationBarProps> = ({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  itemLabel = 'lignes',
}) => {
  const pageSizeSelectId = useId();
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIdx = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(totalItems, safePage * pageSize);

  const pageTokens = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }

    const tokens: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [1];
    const windowStart = Math.max(2, safePage - 1);
    const windowEnd = Math.min(totalPages - 1, safePage + 1);

    if (windowStart > 2) {
      tokens.push('ellipsis-left');
    }
    for (let p = windowStart; p <= windowEnd; p++) {
      tokens.push(p);
    }
    if (windowEnd < totalPages - 1) {
      tokens.push('ellipsis-right');
    }
    tokens.push(totalPages);
    return tokens;
  }, [totalPages, safePage]);

  return (
    <div className="px-4 py-3 border-t border-border-hairline bg-surface-subtle/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div className="text-xs text-ink-muted font-mono tabular-nums">
        {totalItems === 0 ? (
          <span>0 {itemLabel}</span>
        ) : (
          <span>
            Affichage{' '}
            <strong className="text-ink">
              {startIdx.toLocaleString('fr-FR')}–{endIdx.toLocaleString('fr-FR')}
            </strong>{' '}
            sur{' '}
            <strong className="text-ink">
              {totalItems.toLocaleString('fr-FR')}
            </strong>{' '}
            {itemLabel}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5 text-xs text-ink-muted">
          <label htmlFor={pageSizeSelectId} className="whitespace-nowrap">
            Lignes :
          </label>
          <select
            id={pageSizeSelectId}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="px-2 py-1 text-xs font-mono tabular-nums bg-surface border border-border-hairline rounded text-ink focus:outline-none focus:border-primary cursor-pointer"
          >
            {PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>

        <nav aria-label="Pagination" className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onPageChange(1)}
            disabled={safePage <= 1}
            title="Première page"
            aria-label="Aller à la première page"
            className="p-1.5 rounded border border-border-hairline bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onPageChange(safePage - 1)}
            disabled={safePage <= 1}
            title="Page précédente"
            aria-label="Page précédente"
            className="p-1.5 rounded border border-border-hairline bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          {pageTokens.map((token) =>
            typeof token === 'number' ? (
              <button
                key={token}
                type="button"
                onClick={() => onPageChange(token)}
                aria-current={token === safePage ? 'page' : undefined}
                className={`min-w-[2rem] px-2 py-1 text-xs font-mono tabular-nums rounded border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  token === safePage
                    ? 'bg-primary text-primary-fg border-primary font-semibold'
                    : 'bg-surface text-ink border-border-hairline hover:bg-surface-subtle'
                }`}
              >
                {token.toLocaleString('fr-FR')}
              </button>
            ) : (
              <span
                key={token}
                className="px-1 text-xs text-ink-muted select-none"
                aria-hidden="true"
              >
                …
              </span>
            )
          )}

          <button
            type="button"
            onClick={() => onPageChange(safePage + 1)}
            disabled={safePage >= totalPages}
            title="Page suivante"
            aria-label="Page suivante"
            className="p-1.5 rounded border border-border-hairline bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onPageChange(totalPages)}
            disabled={safePage >= totalPages}
            title="Dernière page"
            aria-label="Aller à la dernière page"
            className="p-1.5 rounded border border-border-hairline bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronsRight className="w-3.5 h-3.5" />
          </button>
        </nav>
      </div>
    </div>
  );
};
