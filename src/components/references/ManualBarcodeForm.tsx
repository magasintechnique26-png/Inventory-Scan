/**
 * @fileoverview Formulaire d'association manuelle d'un code-barres à une référence existante,
 * doté d'une autocomplétion instantanée basée sur le moteur de recherche hybride.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Plus } from 'lucide-react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { inventoryRepo } from '../../services/inventoryRepository';
import { StockReference } from '../../types/inventory';
import { normalizeCode, parseStrictDecimal } from '../../utils/codeUtils';
import { runHybridSearchScored, SearchableFields } from '../../utils/hybridSearch';

/**
 * Élément de référence pré-indexé utilisé pour alimenter l'autocomplétion rapide.
 */
export interface IndexedReferenceOption {
  /** Référence article cible. */
  reference: StockReference;
  /** Champs pré-normalisés pour la recherche hybride. */
  searchFields: SearchableFields;
}

/**
 * Propriétés du composant {@link ManualBarcodeForm}.
 */
export interface ManualBarcodeFormProps {
  /** Nombre total de références disponibles en base. */
  referencesCount: number;
  /** Liste des références pré-indexées pour l'autocomplétion. */
  indexedReferences: IndexedReferenceOption[];
  /** Index direct des références par identifiant technique. */
  refByIdMap: Map<string, StockReference>;
  /** Index direct des références par `code_article` normalisé. */
  refByCodeMap: Map<string, StockReference>;
  /** Identifiant de la référence sélectionnée dans le formulaire. */
  selectedRefId: string;
  /** Texte courant du champ de recherche de référence. */
  refQuery: string;
  /** Contrôle l'affichage de la liste déroulante de suggestions. */
  showSuggestions: boolean;
  /** Message de confirmation ou d'erreur affiché sous le formulaire. */
  statusMessage: { type: 'ok' | 'err'; text: string } | null;
  /** Référence vers le champ de saisie du code-barres pour le focus automatique. */
  barcodeInputRef: React.RefObject<HTMLInputElement | null>;
  /** Met à jour l'identifiant de référence sélectionné. */
  onSelectedRefIdChange: (refId: string) => void;
  /** Met à jour le texte saisi dans le champ de référence. */
  onRefQueryChange: (query: string) => void;
  /** Met à jour l'état d'ouverture des suggestions. */
  onShowSuggestionsChange: (show: boolean) => void;
  /** Met à jour le message de retour utilisateur. */
  onStatusMessageChange: (msg: { type: 'ok' | 'err'; text: string } | null) => void;
  /** Callback déclenché après ajout réussi d'un code-barres. */
  onBarcodeAdded: () => void;
}

/**
 * Formulaire permettant de rattacher manuellement un nouveau code-barres unique
 * et son conditionnement (`Qté / Colis`) à n'importe quelle référence du catalogue.
 *
 * @param props - État contrôlé de sélection de référence et callbacks de validation.
 * @returns La section de formulaire d'ajout de code-barres.
 */
export const ManualBarcodeForm: React.FC<ManualBarcodeFormProps> = ({
  referencesCount,
  indexedReferences,
  refByIdMap,
  refByCodeMap,
  selectedRefId,
  refQuery,
  showSuggestions,
  statusMessage,
  barcodeInputRef,
  onSelectedRefIdChange,
  onRefQueryChange,
  onShowSuggestionsChange,
  onStatusMessageChange,
  onBarcodeAdded,
}) => {
  const [manualBarcodeValue, setManualBarcodeValue] = useState('');
  const [manualColisQty, setManualColisQty] = useState('1');
  const blurTimerRef = useRef<number | null>(null);
  const debouncedRefQuery = useDebouncedValue(refQuery, 150);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };
  }, []);

  const suggestions = useMemo(() => {
    if (!showSuggestions) {
      return [];
    }
    if (!debouncedRefQuery.trim()) {
      return indexedReferences.slice(0, 10).map((item) => ({
        item,
        score: 1,
        isTopMatch: false,
      }));
    }
    return runHybridSearchScored(indexedReferences, debouncedRefQuery).slice(0, 10);
  }, [indexedReferences, debouncedRefQuery, showSuggestions]);

  const resolvedTargetRef = useMemo(() => {
    if (selectedRefId) {
      const byId = refByIdMap.get(selectedRefId);
      if (byId) return byId;
    }
    const norm = normalizeCode(refQuery);
    if (norm) {
      return refByCodeMap.get(norm) ?? null;
    }
    return null;
  }, [selectedRefId, refQuery, refByIdMap, refByCodeMap]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedTargetRef) {
      onStatusMessageChange({
        type: 'err',
        text: 'Sélectionnez ou saisissez un Code Article valide existant.',
      });
      return;
    }

    const qty = parseStrictDecimal(manualColisQty);
    if (qty === null || qty <= 0) {
      onStatusMessageChange({
        type: 'err',
        text: 'La quantité par colis doit être un nombre strictement supérieur à 0.',
      });
      return;
    }

    const result = inventoryRepo.addBarcode({
      ref_id: resolvedTargetRef.id,
      barcode: manualBarcodeValue,
      quantite_colis: qty,
    });

    if (!result.ok) {
      onStatusMessageChange({
        type: 'err',
        text: 'reason' in result ? result.reason : 'Erreur lors de l’ajout.',
      });
      return;
    }

    setManualBarcodeValue('');
    setManualColisQty('1');
    onStatusMessageChange({
      type: 'ok',
      text: `Code-barre ${result.barcode.barcode} ajouté sur ${resolvedTargetRef.code_article} (x${result.barcode.quantite_colis}).`,
    });
    onBarcodeAdded();
    window.requestAnimationFrame(() => {
      barcodeInputRef.current?.focus({ preventScroll: true });
    });
  };

  return (
    <section className="bg-surface border border-border-hairline rounded-lg p-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">
            Ajout manuel d’un code-barre
          </h2>
          <p className="text-xs text-ink-muted">
            Rattachez un nouveau code-barre unique à une référence existante (plusieurs codes-barres possibles par article).
          </p>
        </div>
        {resolvedTargetRef && (
          <div className="text-xs text-ink-muted truncate max-w-md">
            Cible :{' '}
            <span className="font-mono font-semibold text-primary">
              {resolvedTargetRef.code_article}
            </span>{' '}
            · <span>{resolvedTargetRef.designation}</span>
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-4 relative">
          <label className="block text-xs font-medium text-ink-muted mb-1">
            Référence (Code Article) *
          </label>
          <input
            type="text"
            value={refQuery}
            onFocus={() => {
              if (blurTimerRef.current !== null) {
                window.clearTimeout(blurTimerRef.current);
                blurTimerRef.current = null;
              }
              onShowSuggestionsChange(true);
            }}
            onBlur={() => {
              if (blurTimerRef.current !== null) {
                window.clearTimeout(blurTimerRef.current);
              }
              blurTimerRef.current = window.setTimeout(() => {
                blurTimerRef.current = null;
                onShowSuggestionsChange(false);
              }, 160);
            }}
            onChange={(e) => {
              const val = e.target.value;
              onRefQueryChange(val);
              onShowSuggestionsChange(true);
              const exact = refByCodeMap.get(normalizeCode(val));
              onSelectedRefIdChange(exact ? exact.id : '');
            }}
            placeholder="Saisir code article ou désignation..."
            className="w-full px-3 py-2 text-sm font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
          />
          {showSuggestions && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-surface border border-border-hairline rounded-md shadow-md max-h-56 overflow-y-auto divide-y divide-border-hairline/60">
              {suggestions.map(({ item: { reference }, isTopMatch }) => (
                <button
                  key={reference.id}
                  type="button"
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    onSelectedRefIdChange(reference.id);
                    onRefQueryChange(reference.code_article);
                    onShowSuggestionsChange(false);
                    barcodeInputRef.current?.focus({ preventScroll: true });
                  }}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                    isTopMatch
                      ? 'bg-primary/5 hover:bg-primary/10 border-l-2 border-l-primary'
                      : 'hover:bg-surface-subtle'
                  }`}
                >
                  <span className="truncate flex items-center gap-1.5">
                    <strong className="font-mono text-primary">
                      {reference.code_article}
                    </strong>
                    {isTopMatch && (
                      <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium bg-primary/10 text-primary border border-primary/25 shrink-0">
                        Pertinent
                      </span>
                    )}
                    <span className="text-ink truncate">{reference.designation}</span>
                  </span>
                  <span className="font-mono text-[11px] text-ink-muted shrink-0">
                    {reference.emplacement_defaut || '—'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="md:col-span-4">
          <label className="block text-xs font-medium text-ink-muted mb-1">
            Code-Barre *
          </label>
          <div className="relative">
            <Barcode className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={barcodeInputRef}
              type="text"
              value={manualBarcodeValue}
              onChange={(e) => setManualBarcodeValue(e.target.value)}
              placeholder="Scanner ou saisir code-barre..."
              className="w-full pl-9 pr-3 py-2 text-sm font-mono uppercase bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
            />
          </div>
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-medium text-ink-muted mb-1 truncate">
            Qté / Colis
          </label>
          <input
            type="number"
            min="1"
            step="any"
            value={manualColisQty}
            onChange={(e) => setManualColisQty(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono tabular-nums text-center bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
          />
        </div>

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={referencesCount === 0}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Ajouter</span>
          </button>
        </div>
      </form>

      {statusMessage && (
        <p
          className={`mt-2.5 text-xs font-medium ${
            statusMessage.type === 'ok' ? 'text-success' : 'text-danger'
          }`}
        >
          {statusMessage.text}
        </p>
      )}
    </section>
  );
};
