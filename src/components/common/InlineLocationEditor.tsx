/**
 * @fileoverview Composant d'édition inline d'emplacement dans les tableaux de références
 * et codes-barres, supportant la validation au clavier (`Entrée`) et l'annulation (`Échap`).
 */

import React from 'react';
import { Check, Pencil, X } from 'lucide-react';

/**
 * Propriétés du composant {@link InlineLocationEditor}.
 */
export interface InlineLocationEditorProps {
  /** Indique si cette ligne est actuellement en cours d'édition. */
  isEditing: boolean;
  /** Emplacement actuellement enregistré pour la ligne. */
  currentLocation: string;
  /** Valeur brouillon saisie dans le champ d'édition. */
  draftValue: string;
  /** Libellé identifiant la ligne pour l'accessibilité (ex. code-barres ou code article). */
  itemLabel: string;
  /** Identifiant HTML du `<datalist>` fournissant l'autocomplétion des emplacements. */
  datalistId: string;
  /** Référence vers le champ `<input>` pour le focus automatique à l'ouverture. */
  inputRef: React.RefObject<HTMLInputElement | null>;
  /** Déclenche le passage en mode édition pour cette ligne. */
  onStartEdit: () => void;
  /** Met à jour la valeur brouillon lors de la frappe. */
  onDraftChange: (value: string) => void;
  /** Valide et persiste le nouvel emplacement. */
  onSave: () => void;
  /** Annule l'édition en cours sans modifier la base. */
  onCancel: () => void;
}

/**
 * Cellule interactive permettant d'afficher ou modifier directement sur la ligne
 * l'emplacement associé à un article ou un code-barres.
 *
 * @param props - État d'édition et gestionnaires d'interaction.
 * @returns Le champ d'édition inline ou le bouton d'affichage cliquable.
 */
export const InlineLocationEditor: React.FC<InlineLocationEditorProps> = ({
  isEditing,
  currentLocation,
  draftValue,
  itemLabel,
  datalistId,
  inputRef,
  onStartEdit,
  onDraftChange,
  onSave,
  onCancel,
}) => {
  if (isEditing) {
    return (
      <div className="inline-flex items-center gap-1 whitespace-nowrap">
        <input
          ref={inputRef}
          type="text"
          value={draftValue}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSave();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            }
          }}
          list={datalistId}
          placeholder="Ex: A-01-02"
          aria-label={`Modifier l'emplacement de ${itemLabel}`}
          className="w-28 px-2 py-1 text-xs font-mono uppercase bg-surface border border-primary rounded text-ink focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        <button
          type="button"
          onClick={onSave}
          title="Valider l'emplacement (Entrée)"
          aria-label="Valider l'emplacement"
          className="p-1 rounded bg-secondary text-secondary-fg hover:bg-secondary-hover transition-colors cursor-pointer shrink-0"
        >
          <Check className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onCancel}
          title="Annuler la modification (Échap)"
          aria-label="Annuler la modification"
          className="p-1 rounded border border-border-hairline bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle transition-colors cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onStartEdit}
      title="Modifier l'emplacement sur la ligne"
      aria-label={`Modifier l'emplacement de ${itemLabel} (${currentLocation || 'non défini'})`}
      className="group inline-flex items-center gap-1.5 px-2 py-1 -ml-2 rounded hover:bg-primary/10 text-left transition-colors cursor-pointer whitespace-nowrap"
    >
      <span
        className={`font-mono text-xs ${
          currentLocation ? 'font-semibold text-ink' : 'text-ink-muted'
        }`}
      >
        {currentLocation || '—'}
      </span>
      <Pencil className="w-3 h-3 text-ink-muted/70 group-hover:text-primary shrink-0" />
    </button>
  );
};
