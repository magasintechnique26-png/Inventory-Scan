/**
 * @fileoverview Notification discrète en bas à droite pour confirmer la copie rapide
 * d'une ligne au format `REFERENCE@QUANTITE` ou signaler un avertissement d'export PDF.
 */

import React from 'react';
import { AlertTriangle, Check, Copy, X } from 'lucide-react';

export interface ToastNotice {
  id: number;
  kind: 'copy' | 'info' | 'warn';
  title: string;
  detail?: string;
  /** Action optionnelle affichée dans la notification (ex. ouvrir un écran de repli). */
  action?: {
    label: string;
    onClick: () => void;
  };
}

export interface CopyToastProps {
  notice: ToastNotice | null;
  onDismiss: () => void;
}

export const CopyToast: React.FC<CopyToastProps> = ({ notice, onDismiss }) => {
  if (!notice) return null;

  const isWarn = notice.kind === 'warn';
  const Icon = isWarn ? AlertTriangle : notice.kind === 'copy' ? Copy : Check;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-4 right-4 z-50 max-w-sm rounded-md border shadow-lg px-3.5 py-2.5 flex items-start gap-2.5 ${
        isWarn
          ? 'bg-warning-bg border-warning/40 text-warning-ink'
          : 'bg-surface border-border-hairline text-ink'
      }`}
    >
      <Icon
        className={`w-4 h-4 shrink-0 mt-0.5 ${
          isWarn ? 'text-warning' : 'text-secondary'
        }`}
      />
      <div className="min-w-0 flex-1 text-xs">
        <div className="font-semibold flex items-center gap-1.5 flex-wrap">
          <span>{notice.title}</span>
          {notice.kind === 'copy' && notice.detail && (
            <code className="font-mono font-semibold text-primary bg-surface-subtle border border-border-hairline px-1.5 py-0.5 rounded">
              {notice.detail}
            </code>
          )}
        </div>
        {notice.kind !== 'copy' && notice.detail && (
          <p className="mt-0.5 text-ink-muted leading-snug">{notice.detail}</p>
        )}
        {notice.action && (
          <button
            type="button"
            onClick={() => {
              notice.action?.onClick();
              onDismiss();
            }}
            className="mt-1.5 inline-flex items-center px-2 py-1 text-[11px] font-semibold rounded border border-border-hairline bg-surface/70 hover:bg-surface transition-colors cursor-pointer"
          >
            {notice.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fermer la notification"
        className="p-0.5 text-ink-muted hover:text-ink shrink-0 cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
