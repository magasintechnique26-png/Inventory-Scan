/**
 * @fileoverview Modale de paramétrage des destinataires de l'état d'inventaire
 * avec confirmation explicite avant préparation du brouillon e-mail.
 * Aucun envoi automatique n'est effectué : le classeur Excel est téléchargé
 * et un brouillon est ouvert dans la messagerie de l'utilisateur.
 */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Mail, Plus, Trash2, X } from 'lucide-react';

const RECIPIENTS_STORAGE_KEY = 'inventaire.etat.destinataires';
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;

export interface MailRecipientsModalProps {
  isOpen: boolean;
  /** Nom du classeur joint, affiché dans le récapitulatif. */
  filename: string;
  /** Nombre de lignes exportées, affiché dans le récapitulatif. */
  rowCount: number;
  /** Prépare le téléchargement et le brouillon e-mail après confirmation explicite. */
  onConfirm: (recipients: string[], subject: string, body: string) => Promise<void> | void;
  onClose: () => void;
}

function loadSavedRecipients(): string[] {
  try {
    const raw = window.localStorage.getItem(RECIPIENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim().toLowerCase())
      .filter((value) => EMAIL_RE.test(value));
  } catch {
    return [];
  }
}

function saveRecipients(recipients: readonly string[]): void {
  try {
    window.localStorage.setItem(RECIPIENTS_STORAGE_KEY, JSON.stringify(recipients));
  } catch {
    // Le stockage local peut être indisponible : la configuration reste en mémoire.
  }
}

function todayFr(): string {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${now.getFullYear()}`;
}

export const MailRecipientsModal: React.FC<MailRecipientsModalProps> = ({
  isOpen,
  filename,
  rowCount,
  onConfirm,
  onClose,
}) => {
  const [recipients, setRecipients] = useState<string[]>([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [step, setStep] = useState<'config' | 'confirm'>('config');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setRecipients(loadSavedRecipients());
    setRecipientInput('');
    setSubject(`État d'inventaire — ${todayFr()}`);
    setBody(
      `Bonjour,\n\nVeuillez trouver ci-joint l'état d'inventaire (${rowCount.toLocaleString(
        'fr-FR'
      )} ligne(s)) au format Excel.\n\nCordialement,`
    );
    setStep('config');
    setConfirmed(false);
    setError(null);
    setIsSubmitting(false);
  }, [isOpen, rowCount]);

  if (!isOpen) return null;

  const updateRecipients = (next: string[]) => {
    setRecipients(next);
    saveRecipients(next);
  };

  const addRecipient = () => {
    const candidates = recipientInput
      .split(/[\s,;]+/)
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    if (candidates.length === 0) return;

    const invalid = candidates.filter((value) => !EMAIL_RE.test(value));
    if (invalid.length > 0) {
      setError(`Adresse(s) invalide(s) : ${invalid.join(', ')}`);
      return;
    }

    const next = [...recipients];
    for (const value of candidates) {
      if (!next.includes(value)) next.push(value);
    }
    updateRecipients(next);
    setRecipientInput('');
    setError(null);
  };

  const removeRecipient = (value: string) => {
    updateRecipients(recipients.filter((recipient) => recipient !== value));
  };

  const goToConfirm = () => {
    if (recipients.length === 0) {
      setError('Ajoutez au moins un destinataire avant de préparer l’envoi.');
      return;
    }
    const invalid = recipients.filter((value) => !EMAIL_RE.test(value));
    if (invalid.length > 0) {
      setError(`Adresse(s) invalide(s) : ${invalid.join(', ')}`);
      return;
    }
    setError(null);
    setConfirmed(false);
    setStep('confirm');
  };

  const handleConfirm = async () => {
    if (!confirmed || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await onConfirm(recipients, subject.trim(), body);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible de préparer le téléchargement ou le brouillon e-mail.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-3 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mail-recipients-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-surface border border-border-hairline rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-5 py-3.5 border-b border-border-hairline bg-surface-subtle/60 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <Mail className="w-4 h-4 text-primary shrink-0" />
            <h2 id="mail-recipients-modal-title" className="text-sm font-semibold text-ink">
              Envoi de l’état d’inventaire par e-mail
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre d'envoi par e-mail"
            className="p-1 text-ink-muted hover:text-ink rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="px-3.5 py-2.5 bg-surface-subtle/70 border border-border-hairline rounded-md text-xs text-ink-muted flex flex-wrap items-center justify-between gap-2">
            <span>Pièce jointe préparée :</span>
            <strong className="font-mono text-ink">{filename}</strong>
            <span className="font-mono tabular-nums text-ink">
              {rowCount.toLocaleString('fr-FR')} ligne(s)
            </span>
          </div>

          {step === 'config' ? (
            <>
              <div className="space-y-2">
                <label
                  htmlFor="mail-recipient-input"
                  className="block text-xs font-semibold text-ink"
                >
                  Destinataires (À)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {recipients.map((recipient) => (
                    <span
                      key={recipient}
                      className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 text-xs font-mono bg-primary/10 text-primary border border-primary/25 rounded-md"
                    >
                      {recipient}
                      <button
                        type="button"
                        onClick={() => removeRecipient(recipient)}
                        aria-label={`Retirer ${recipient}`}
                        className="p-0.5 rounded hover:bg-primary/15 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {recipients.length === 0 && (
                    <span className="text-xs text-ink-muted">Aucun destinataire configuré.</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id="mail-recipient-input"
                    type="email"
                    value={recipientInput}
                    onChange={(e) => setRecipientInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
                        e.preventDefault();
                        addRecipient();
                      }
                    }}
                    placeholder="prenom.nom@exemple.fr"
                    className="flex-1 px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
                  />
                  <button
                    type="button"
                    onClick={addRecipient}
                    disabled={recipientInput.trim().length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Ajouter</span>
                  </button>
                </div>
                <p className="text-[11px] text-ink-muted">
                  Séparez plusieurs adresses par une virgule, un point-virgule ou Entrée. La liste
                  est mémorisée sur ce poste.
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="mail-subject" className="block text-xs font-semibold text-ink">
                  Objet
                </label>
                <input
                  id="mail-subject"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="mail-body" className="block text-xs font-semibold text-ink">
                  Message
                </label>
                <textarea
                  id="mail-body"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={5}
                  className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary resize-y"
                />
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="px-4 py-3 bg-warning-bg border border-warning/40 rounded-md flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                <div className="text-xs text-warning-ink space-y-1">
                  <p className="font-semibold">Confirmation explicite requise</p>
                  <p>
                    Aucun message ne sera envoyé automatiquement. Le classeur{' '}
                    <span className="font-mono">{filename}</span> sera téléchargé et un brouillon
                    sera ouvert dans votre logiciel de messagerie pour ajout manuel de la pièce
                    jointe.
                  </p>
                </div>
              </div>

              <dl className="text-xs bg-surface-subtle/70 border border-border-hairline rounded-md divide-y divide-border-hairline">
                <div className="px-3.5 py-2 flex items-start justify-between gap-3">
                  <dt className="text-ink-muted shrink-0">Destinataires</dt>
                  <dd className="font-mono text-ink text-right break-all">
                    {recipients.join(', ')}
                  </dd>
                </div>
                <div className="px-3.5 py-2 flex items-start justify-between gap-3">
                  <dt className="text-ink-muted shrink-0">Objet</dt>
                  <dd className="text-ink text-right">
                    {subject.trim() || `État d'inventaire — ${todayFr()}`}
                  </dd>
                </div>
                <div className="px-3.5 py-2 flex items-start justify-between gap-3">
                  <dt className="text-ink-muted shrink-0">Pièce jointe</dt>
                  <dd className="font-mono text-ink text-right">
                    {filename} · {rowCount.toLocaleString('fr-FR')} ligne(s)
                  </dd>
                </div>
              </dl>

              <label className="flex items-start gap-2.5 text-xs text-ink cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
                />
                <span>
                  Je confirme vouloir préparer ce brouillon d’e-mail pour les destinataires
                  ci-dessus, sans envoi automatique.
                </span>
              </label>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3 bg-danger-bg border border-danger/40 rounded-md flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
              <span className="text-xs font-medium text-danger-ink">{error}</span>
            </div>
          )}

          {step === 'confirm' && (
            <p className="text-[11px] text-ink-muted inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-secondary shrink-0" />
              La configuration des destinataires reste modifiable en revenant à l’étape précédente.
            </p>
          )}
        </div>

        <div className="px-5 py-3 border-t border-border-hairline bg-surface-subtle/40 flex flex-wrap items-center justify-end gap-2.5 shrink-0">
          {step === 'config' ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={goToConfirm}
                disabled={recipients.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Préparer l’envoi</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setStep('config');
                  setConfirmed(false);
                  setError(null);
                }}
                disabled={isSubmitting}
                className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
              >
                Retour
              </button>
              <button
                type="button"
                onClick={() => void handleConfirm()}
                disabled={!confirmed || isSubmitting}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>{isSubmitting ? 'Préparation…' : 'Confirmer et préparer'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
