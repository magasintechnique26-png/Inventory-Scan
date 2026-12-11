/**
 * @fileoverview Utilitaires de normalisation de codes, génération d'identifiants,
 * arrondi décimal et analyse syntaxique des trames issues d'une douchette code-barres.
 */

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;

/**
 * Arrondit une quantité à 4 décimales pour éliminer les dérives flottantes IEEE-754
 * (ex. `0.1 + 0.2 -> 0.3`, `1.2 - 1 -> 0.2`) et normalise `-0` en `0`.
 *
 * @param n - Nombre brut issu d'un calcul ou d'une saisie.
 * @returns Le nombre arrondi à `1e-4` près, ou `0` si non fini.
 */
export function roundQty(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 1e4) / 1e4;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Analyse une chaîne numérique décimale stricte (virgule ou point unique, sans notation
 * scientifique `1e2` ni hexadécimale `0x10`).
 *
 * @param raw - Chaîne brute saisie par l'utilisateur.
 * @returns Le nombre fini arrondi via {@link roundQty}, ou `null` si vide ou invalide.
 */
export function parseStrictDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!STRICT_DECIMAL_RE.test(trimmed)) return null;

  const parsed = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(parsed)) return null;
  return roundQty(parsed);
}

/**
 * Normalise un code métier (code article, code-barres ou emplacement)
 * en supprimant les espaces périphériques et en passant en majuscules.
 *
 * @param value - Chaîne brute saisie par l'utilisateur ou transmise par la douchette.
 * @returns Le code normalisé prêt pour la comparaison et le stockage.
 */
export function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * Génère un identifiant unique préfixé pour les entités stockées localement.
 * Utilise `crypto.randomUUID()` lorsque disponible, avec repli horodaté.
 *
 * @param prefix - Préfixe sémantique de l'entité (`ref`, `bc`, `ent`, etc.).
 * @returns Un identifiant unique sous la forme `<prefix>_<uuid>`.
 */
export function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Résultat de l'analyse syntaxique d'une trame scannée par douchette.
 */
export interface ParsedScanTrame {
  /** Code article ou code-barres normalisé extrait de la trame. */
  code: string;
  /** Quantité explicite (> 0) extraite après `@`, ou `null` si absente. */
  explicitQty: number | null;
  /** Message d'erreur explicite si une quantité après `@` est nulle, négative ou invalide. */
  invalidQtyError: string | null;
}

/**
 * Analyse une trame scannée par douchette pouvant contenir une quantité explicite.
 * Rejette proprement les quantités nulles, négatives ou non numériques (dont `0x10` et `1e2`)
 * sans dégrader la trame en code article inconnu.
 *
 * Exemples :
 * - `"ART-101"` -> `{ code: "ART-101", explicitQty: null, invalidQtyError: null }`
 * - `"3760123450011@12"` -> `{ code: "3760123450011", explicitQty: 12, invalidQtyError: null }`
 * - `"ART-101@0"` -> `{ code: "ART-101", explicitQty: null, invalidQtyError: "..." }`
 *
 * @param rawInput - Trame brute lue dans le champ de scan.
 * @returns Le code normalisé, l'éventuelle quantité explicite (> 0) et l'erreur éventuelle.
 */
export function parseScanTrame(rawInput: string): ParsedScanTrame {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { code: '', explicitQty: null, invalidQtyError: null };
  }

  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex === -1) {
    return {
      code: normalizeCode(trimmed),
      explicitQty: null,
      invalidQtyError: null,
    };
  }

  const codePart = normalizeCode(trimmed.slice(0, atIndex));
  const qtyRaw = trimmed.slice(atIndex + 1).trim();

  if (!codePart) {
    return {
      code: '',
      explicitQty: null,
      invalidQtyError: `Code article ou code-barres manquant avant « @ » dans la trame « ${trimmed} ».`,
    };
  }

  if (!qtyRaw) {
    return {
      code: codePart,
      explicitQty: null,
      invalidQtyError: `Quantité manquante après « @ » dans la trame « ${trimmed} ». Format attendu : CODE@QTE (ex. ${codePart}@5).`,
    };
  }

  if (!STRICT_DECIMAL_RE.test(qtyRaw)) {
    return {
      code: codePart,
      explicitQty: null,
      invalidQtyError: `Quantité invalide « ${qtyRaw} » dans la trame « ${trimmed} ». Utilisez un nombre décimal positif (ex. ${codePart}@5).`,
    };
  }

  const parsed = Number(qtyRaw.replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0) {
    return {
      code: codePart,
      explicitQty: null,
      invalidQtyError: `Quantité négative interdite (${qtyRaw}) dans la trame « ${trimmed} ». Saisissez une quantité strictement supérieure à 0.`,
    };
  }

  if (parsed === 0) {
    return {
      code: codePart,
      explicitQty: null,
      invalidQtyError: `Quantité nulle interdite dans la trame « ${trimmed} ». Saisissez une quantité strictement supérieure à 0.`,
    };
  }

  const rounded = roundQty(parsed);
  if (rounded <= 0) {
    return {
      code: codePart,
      explicitQty: null,
      invalidQtyError: `Quantité trop faible dans la trame « ${trimmed} » (arrondie à 0). Saisissez au moins 0.0001.`,
    };
  }

  return {
    code: codePart,
    explicitQty: rounded,
    invalidQtyError: null,
  };
}
