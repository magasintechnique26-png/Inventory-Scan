/**
 * @fileoverview Formulaire dépliable de création rapide d'une référence article.
 */

import React, { useState } from 'react';
import { inventoryRepo } from '../../services/inventoryRepository';
import { StockReference } from '../../types/inventory';
import { normalizeCode, parseStrictDecimal } from '../../utils/codeUtils';

/**
 * Propriétés du composant {@link NewReferenceForm}.
 */
export interface NewReferenceFormProps {
  /** Callback appelé après création réussie de la référence. */
  onCreated: (reference: StockReference) => void;
}

/**
 * Formulaire compact permettant de saisir manuellement un nouvel article
 * (Code Article, Désignation, Emplacement défaut et Stock Théorique).
 * Empêche l'écrasement d'un article existant et interdit les stocks négatifs.
 *
 * @param props - Gestionnaire de création réussie.
 * @returns Le formulaire HTML de création d'article.
 */
export const NewReferenceForm: React.FC<NewReferenceFormProps> = ({ onCreated }) => {
  const [newCode, setNewCode] = useState('');
  const [newDesig, setNewDesig] = useState('');
  const [newLoc, setNewLoc] = useState('');
  const [newStock, setNewStock] = useState('0');
  const [newRefError, setNewRefError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = normalizeCode(newCode);
    const cleanDesig = newDesig.trim();
    if (!cleanCode || !cleanDesig) {
      setNewRefError('Code Article et Désignation sont obligatoires.');
      return;
    }

    const existing = inventoryRepo
      .getReferences()
      .find((r) => r.code_article === cleanCode);
    if (existing) {
      setNewRefError(
        `La référence ${cleanCode} existe déjà (« ${existing.designation} »). Choisissez un autre code article pour éviter d’écraser sa fiche.`
      );
      return;
    }

    const parsedStock = newStock.trim() === '' ? 0 : parseStrictDecimal(newStock);
    if (parsedStock === null) {
      setNewRefError('Le stock théorique doit être un nombre décimal valide.');
      return;
    }
    if (parsedStock < 0) {
      setNewRefError('Le stock théorique ne peut pas être négatif.');
      return;
    }

    const result = inventoryRepo.upsertReference({
      code_article: cleanCode,
      designation: cleanDesig,
      emplacement_defaut: newLoc,
      stock_theorique: parsedStock,
      preventOverwrite: true,
    });

    if (!result.ok) {
      setNewRefError(result.error);
      return;
    }

    setNewCode('');
    setNewDesig('');
    setNewLoc('');
    setNewStock('0');
    setNewRefError(null);
    onCreated(result.reference);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="pt-4 border-t border-border-hairline grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
    >
      <div className="md:col-span-2">
        <label className="block text-xs font-medium text-ink-muted mb-1">
          Code Article *
        </label>
        <input
          type="text"
          value={newCode}
          onChange={(e) => setNewCode(e.target.value)}
          placeholder="ART-300"
          className="w-full px-3 py-2 text-sm font-mono uppercase bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
        />
      </div>
      <div className="md:col-span-4">
        <label className="block text-xs font-medium text-ink-muted mb-1">
          Désignation *
        </label>
        <input
          type="text"
          value={newDesig}
          onChange={(e) => setNewDesig(e.target.value)}
          placeholder="Nom de l'article..."
          className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
        />
      </div>
      <div className="md:col-span-2">
        <label className="block text-xs font-medium text-ink-muted mb-1">
          Emplacement défaut
        </label>
        <input
          type="text"
          value={newLoc}
          onChange={(e) => setNewLoc(e.target.value)}
          placeholder="A-01-01"
          className="w-full px-3 py-2 text-sm font-mono uppercase bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
        />
      </div>
      <div className="md:col-span-2">
        <label className="block text-xs font-medium text-ink-muted mb-1">
          Stock Théorique
        </label>
        <input
          type="number"
          min="0"
          step="any"
          value={newStock}
          onChange={(e) => setNewStock(e.target.value)}
          className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
        />
      </div>
      <div className="md:col-span-2 flex gap-2">
        <button
          type="submit"
          className="flex-1 px-3 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md cursor-pointer whitespace-nowrap"
        >
          Enregistrer
        </button>
      </div>
      {newRefError && (
        <div role="alert" className="md:col-span-12 text-xs font-medium text-danger">
          {newRefError}
        </div>
      )}
    </form>
  );
};
