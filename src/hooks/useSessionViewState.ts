/**
 * @fileoverview Persistance typée d'état de vue dans `sessionStorage`.
 * Permet de conserver recherches, filtres, tris et pagination lors des
 * changements de vue sans réinitialiser les contrôles au remontage.
 */

import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

/** Préfixe des clés `sessionStorage` dédiées à l'état des vues. */
const VIEW_STATE_STORAGE_PREFIX = 'inv_view_state_v1:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Fusionne un état stocké avec les valeurs par défaut typées.
 * Les champs absents ou de type incompatible retombent sur leur défaut.
 */
function mergeWithDefaults<T extends object>(fallback: T, stored: unknown): T {
  if (!isRecord(stored)) {
    return fallback;
  }

  const base = fallback as Record<string, unknown>;
  const merged: Record<string, unknown> = {};

  for (const key of Object.keys(base)) {
    const fallbackValue = base[key];
    const storedValue = stored[key];

    if (storedValue === undefined) {
      merged[key] = fallbackValue;
    } else if (Array.isArray(fallbackValue)) {
      merged[key] = Array.isArray(storedValue) ? storedValue : fallbackValue;
    } else if (isRecord(fallbackValue)) {
      merged[key] = mergeWithDefaults(fallbackValue, storedValue);
    } else if (typeof storedValue === typeof fallbackValue) {
      merged[key] = storedValue;
    } else {
      merged[key] = fallbackValue;
    }
  }

  return merged as T;
}

/**
 * Gère un état de vue persistant dans `sessionStorage` (isolé par fenêtre/session).
 *
 * @typeParam T - Forme de l'état persisté (objet).
 * @param viewKey - Identifiant de la vue servant de clé de stockage.
 * @param fallback - État par défaut appliqué si aucune valeur valide n'est stockée.
 * @param sanitize - Validation/normalisation optionnelle après fusion avec les défauts.
 * @returns Le couple `[state, setState]` compatible avec `useState`.
 */
export function useSessionViewState<T extends object>(
  viewKey: string,
  fallback: T,
  sanitize?: (state: T) => T
): [T, Dispatch<SetStateAction<T>>] {
  const storageKey = `${VIEW_STATE_STORAGE_PREFIX}${viewKey}`;
  const [state, setState] = useState<T>(() => {
    const normalize = (candidate: T): T => (sanitize ? sanitize(candidate) : candidate);
    if (typeof window === 'undefined') {
      return normalize(fallback);
    }
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (!raw) {
        return normalize(fallback);
      }
      return normalize(mergeWithDefaults(fallback, JSON.parse(raw) as unknown));
    } catch {
      return normalize(fallback);
    }
  });

  useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      // Ignore les erreurs d'accès ou de quota du stockage de session
    }
  }, [storageKey, state]);

  return [state, setState];
}

/**
 * Crée un setter typé pour un champ d'un état de vue global, compatible avec
 * les mises à jour directes et les fonctions `(prev) => next`.
 *
 * @typeParam T - Forme de l'état global de la vue.
 * @typeParam K - Clé du champ modifié.
 * @param setState - Setter d'état retourné par {@link useSessionViewState}.
 * @param key - Nom du champ à mettre à jour.
 * @returns Un setter de type `Dispatch<SetStateAction<T[K]>>`.
 */
export function createViewFieldSetter<T extends object, K extends keyof T>(
  setState: Dispatch<SetStateAction<T>>,
  key: K
): Dispatch<SetStateAction<T[K]>> {
  return (action) => {
    setState((prev) => {
      const nextValue =
        typeof action === 'function'
          ? (action as (previous: T[K]) => T[K])(prev[key])
          : action;
      if (Object.is(nextValue, prev[key])) {
        return prev;
      }
      return { ...prev, [key]: nextValue } as T;
    });
  };
}
