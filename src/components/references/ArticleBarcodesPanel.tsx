/**
 * @fileoverview Sous-formulaire de gestion des codes-barres d'une référence article.
 * Affiche la liste complète des codes-barres liés et permet l'ajout immédiat d'un
 * nouveau code-barres (majuscules, quantité à 4 décimales, contrôle strict des doublons).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Plus, X } from 'lucide-react';
import { inventoryRepo } from '../../services/inventoryRepository';
import { ProductBarcode, StockReference } from '../../types/inventory';
import { normalizeCode, parseStrictDecimal } from '../../utils/codeUtils';

/**
 * Propriétés du composant {@link ArticleBarcodesPanel}.
 */
export interface ArticleBarcodesPanelProps {
  /** Référence article dont on gère les codes-barres. */
  reference: StockReference;
  /** Liste complète des codes-barres connus (pour le contrôle des doublons). */
  barcodes: ProductBarcode[];
  /** Callback notifiant toute modification (rafraîchissement global + synchronisation SQLite). */
  onDataChanged: () => void;
  /** Ferme le sous-formulaire. */
  onClose: () => void;
}

/**
 * Modale listant tous les codes-barres rattachés à un article et permettant
 * d'en ajouter un nouveau en temps réel.
 */
export const ArticleBarcodesPanel: React.FC<ArticleBarcodesPanelProps> = ({
  reference,
  barcodes,
  onDataChanged,
  onClose,
}) => {
  const [barcodeInput, setBarcodeInput] = useState('');
  const [colisQty, setColisQty] = useState('1');
  const [status, setStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setStatus(null);
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }, [reference.id]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const linkedBarcodes = useMemo(() => {
    const seen = new Set<string>();
    return barcodes.filter((bc) => {
      const isLinked =
        bc.ref_id === reference.id || bc.code_article === reference.code_article;
      if (!isLinked || seen.has(bc.id)) return false;
      seen.add(bc.id);
      return true;
    });
  }, [barcodes, reference.id, reference.code_article]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanBarcode = normalizeCode(barcodeInput);

    if (!cleanBarcode) {
      setStatus({ type: 'err', text: 'Le code-barres est vide.' });
      return;
    }

    const existing = barcodes.find(
      (bc) => normalizeCode(bc.barcode) === cleanBarcode
    );
    if (existing) {
      if (existing.ref_id === reference.id) {
        setStatus({
          type: 'err',
          text: `Doublon : le code-barres ${cleanBarcode} est déjà rattaché à cet article.`,
        });
      } else {
        setStatus({
          type: 'err',
          text: `Doublon : le code-barres ${cleanBarcode} est déjà attribué à l'article ${existing.code_article}.`,
        });
      }
      return;
    }

    const qty = parseStrictDecimal(colisQty);
    if (qty === null || qty <= 0) {
      setStatus({
        type: 'err',
        text: 'La quantité par colis doit être un nombre strictement supérieur à 0 (4 décimales max).',
      });
      return;
    }

    const result = inventoryRepo.addBarcode({
      ref_id: reference.id,
      barcode: cleanBarcode,
      quantite_colis: qty,
    });

    if (!result.ok) {
      setStatus({ type: 'err', text: result.reason });
      return;
    }

    setBarcodeInput('');
    setColisQty('1');
    setStatus({
      type: 'ok',
      text: `Code-barres ${result.barcode.barcode} ajouté sur ${reference.code_article} (x${result.barcode.quantite_colis}).`,
    });
    onDataChanged();
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Codes-barres de l'article ${reference.code_article}`}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div className="absolute inset-0 bg-canvas/80 backdrop-blur-xs" onClick={onClose} />

      <div className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-surface border border-border-hairline rounded-lg shadow-xl">
        <header className="px-5 py-3 border-b border-border-hairline flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">
              Codes-barres de{' '}
              <span className="font-mono text-primary">{reference.code_article}</span>
            </h2>
            <p className="text-xs text-ink-muted truncate">
              {reference.designation} · {linkedBarcodes.length.toLocaleString('fr-FR')} code
              {linkedBarcodes.length > 1 ? 's-barres' : '-barre'} lié
              {linkedBarcodes.length > 1 ? 's' : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la liste des codes-barres"
            className="p-1.5 text-ink-muted hover:text-ink hover:bg-surface-subtle rounded transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="px-5 py-4 space-y-4">
          <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-7">
              <label className="block text-xs font-medium text-ink-muted mb-1">
                Code-barres *
              </label>
              <div className="relative">
                <Barcode className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={inputRef}
                  type="text"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value.toUpperCase())}
                  placeholder="Scanner ou saisir un code-barres..."
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full pl-9 pr-3 py-2 text-sm font-mono uppercase bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
                />
              </div>
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-ink-muted mb-1">
                Qté / Colis
              </label>
              <input
                type="number"
                min="0.0001"
                step="any"
                value={colisQty}
                onChange={(e) => setColisQty(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums text-center bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
              />
            </div>

            <div className="sm:col-span-2">
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Ajouter</span>
              </button>
            </div>
          </form>

          {status && (
            <p
              role={status.type === 'err' ? 'alert' : 'status'}
              className={`text-xs font-medium ${
                status.type === 'ok' ? 'text-success' : 'text-danger'
              }`}
            >
              {status.text}
            </p>
          )}

          <div className="border border-border-hairline rounded-md overflow-hidden">
            {linkedBarcodes.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-ink-muted">
                Aucun code-barres lié à cet article. Ajoutez-en un ci-dessus.
              </p>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-surface-subtle/70 border-b border-border-hairline text-xs font-medium text-ink-muted">
                    <th scope="col" className="py-2 px-3">Code-barres</th>
                    <th scope="col" className="py-2 px-3 text-right">Qté / Colis</th>
                    <th scope="col" className="py-2 px-3 text-right">Mise à jour</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline/70 text-xs">
                  {linkedBarcodes.map((bc) => (
                    <tr key={bc.id} className="hover:bg-surface-subtle/70">
                      <td className="py-2 px-3 font-mono text-xs font-semibold text-ink">
                        {bc.barcode}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-xs tabular-nums text-secondary font-semibold">
                        x{bc.quantite_colis}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-xs tabular-nums text-ink-muted whitespace-nowrap">
                        {new Date(bc.updated_at).toLocaleDateString('fr-FR')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
