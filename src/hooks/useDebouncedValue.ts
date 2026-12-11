/**
 * @fileoverview Hook React générique de temporisation (debounce) d'une valeur réactive.
 */

import { useEffect, useState } from 'react';

/**
 * Retarde la propagation d'une valeur changeant fréquemment (ex. saisie de recherche)
 * afin d'éviter des recalculs coûteux à chaque frappe clavier.
 *
 * @typeParam T - Type de la valeur observée.
 * @param value - Valeur source immédiate.
 * @param delayMs - Délai d'attente en millisecondes avant mise à jour (défaut : `150`).
 * @returns La valeur temporisée après expiration du délai.
 */
export function useDebouncedValue<T>(value: T, delayMs = 150): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
