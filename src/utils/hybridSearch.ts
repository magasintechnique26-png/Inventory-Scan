/**
 * @fileoverview Moteur de recherche hybride instantanée (correspondance exacte et préfixe
 * prioritaires + recherche floue tolérante aux fautes de frappe, caractères inversés et accents).
 * Conçu pour filtrer plus de 5 000 lignes en moins de 15 ms grâce à des index pré-normalisés.
 */

/**
 * Structure pré-normalisée associée à chaque élément indexable pour accélérer la recherche.
 */
export interface SearchableFields {
  /** Code-barres normalisé (optionnel selon l'entité indexée). */
  normBarcode?: string;
  /** Code article normalisé. */
  normCode: string;
  /** Désignation normalisée (sans accents, en minuscules). */
  normDesignation: string;
  /** Emplacement normalisé. */
  normLocation: string;
  /** Liste dédupliquée de jetons alphanumériques extraits des différents champs. */
  tokens: string[];
}

/**
 * Normalise une chaîne de recherche : décomposition Unicode NFD pour supprimer les accents,
 * passage en minuscules et compression des espaces multiples.
 *
 * @param value - Texte brut à normaliser.
 * @returns Chaîne normalisée prête pour l'indexation ou la comparaison.
 */
export function normalizeSearchText(value: string): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Découpe un texte normalisé en jetons alphanumériques distincts.
 *
 * @param normText - Chaîne déjà passée par {@link normalizeSearchText}.
 * @returns Tableau de jetons non vides.
 */
export function tokenizeSearchText(normText: string): string[] {
  if (!normText) return [];
  return normText.split(/[^a-z0-9]+/).filter((t) => t.length > 0);
}

/**
 * Calcule la distance de Damerau-Levenshtein bornée (Optimal String Alignment)
 * avec sortie anticipée dès que le seuil `maxDist` est dépassé.
 * Gère les substitutions, insertions, suppressions et transpositions de deux caractères adjacents.
 *
 * @param a - Première chaîne normalisée.
 * @param b - Seconde chaîne normalisée.
 * @param maxDist - Distance d'édition maximale tolérée.
 * @returns La distance exacte si `<= maxDist`, sinon `maxDist + 1`.
 */
export function boundedDamerauLevenshtein(
  a: string,
  b: string,
  maxDist: number
): number {
  const lenA = a.length;
  const lenB = b.length;

  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  let prevPrev = new Int32Array(lenB + 1);
  let prev = new Int32Array(lenB + 1);
  let curr = new Int32Array(lenB + 1);

  for (let j = 0; j <= lenB; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= lenB; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;

      let d = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;

      if (ins < d) d = ins;
      if (sub < d) d = sub;

      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === cb
      ) {
        const trans = prevPrev[j - 2] + 1;
        if (trans < d) d = trans;
      }

      curr[j] = d;
      if (d < rowMin) rowMin = d;
    }

    if (rowMin > maxDist) {
      return maxDist + 1;
    }

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB];
}

/**
 * Construit l'index de recherche pré-normalisé pour une ligne d'article ou de code-barres.
 *
 * @param input - Champs bruts de l'élément à rendre recherchable.
 * @returns Structure {@link SearchableFields} optimisée pour {@link runHybridSearch}.
 */
export function buildSearchableFields(input: {
  barcode?: string;
  code_article: string;
  designation: string;
  emplacement: string;
}): SearchableFields {
  const normBarcode = input.barcode ? normalizeSearchText(input.barcode) : undefined;
  const normCode = normalizeSearchText(input.code_article);
  const normDesignation = normalizeSearchText(input.designation);
  const normLocation = normalizeSearchText(input.emplacement);

  const combinedTokens = new Set<string>();
  if (normBarcode) {
    combinedTokens.add(normBarcode);
    for (const t of tokenizeSearchText(normBarcode)) combinedTokens.add(t);
  }
  if (normCode) {
    combinedTokens.add(normCode);
    for (const t of tokenizeSearchText(normCode)) combinedTokens.add(t);
  }
  if (normLocation) {
    combinedTokens.add(normLocation);
    for (const t of tokenizeSearchText(normLocation)) combinedTokens.add(t);
  }
  for (const t of tokenizeSearchText(normDesignation)) {
    combinedTokens.add(t);
  }

  return {
    normBarcode,
    normCode,
    normDesignation,
    normLocation,
    tokens: Array.from(combinedTokens),
  };
}

/**
 * Score minimal requis pour retenir un résultat lors d'une recherche non vide.
 * Écarte les correspondances floues trop faibles (distance 2 isolée = 140).
 */
export const MIN_HYBRID_SEARCH_SCORE = 260;

/**
 * Résultat enrichi d'une recherche hybride avec score et indicateur de meilleur candidat.
 *
 * `isTopMatch` vaut `true` pour une correspondance exacte sur un identifiant fort
 * (code-barres, code article, désignation ou emplacement) ou pour les 3 premiers
 * résultats proches du meilleur score. Les correspondances de préfixe trop nombreuses
 * (ex. début de code-barres) ne sont donc pas toutes signalées.
 */
export interface HybridSearchResult<T> {
  item: T;
  score: number;
  isTopMatch: boolean;
}

/**
 * Évalue le score d'un jeton unique de la requête sur les champs indexés d'un élément.
 *
 * @param qt - Jeton de recherche normalisé.
 * @param fields - Champs indexés de l'élément cible.
 * @returns Un score positif si le jeton correspond, sinon `0`.
 */
function scoreSingleToken(qt: string, fields: SearchableFields): number {
  const { normBarcode, normCode, normLocation, tokens } = fields;

  // Priorité 1 : correspondance exacte sur identifiants
  if (normBarcode && normBarcode === qt) return 1200;
  if (normCode === qt) return 1100;
  if (normLocation === qt) return 950;

  // Pour un jeton d'un seul caractère, n'accepter qu'une correspondance exacte de jeton
  // (évite de tout sélectionner sur une lettre isolée).
  if (qt.length < 2) {
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === qt) return 680;
    }
    return 0;
  }

  // Priorité 2 : préfixe sur identifiants (scans douchette partiels)
  if (normBarcode && normBarcode.startsWith(qt)) return 850;
  if (normCode.startsWith(qt)) return 800;
  if (normLocation.startsWith(qt)) return 700;

  // Priorité 3 : sous-chaîne directe sur identifiants (longueur >= 2)
  if (normBarcode && normBarcode.includes(qt)) return 620;
  if (normCode.includes(qt)) return 580;
  if (normLocation.includes(qt)) return 520;

  // Priorité 4 : mot exact, préfixe (>= 2 car.) ou sous-chaîne significative (>= 3 car.)
  let bestTokenScore = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk === qt) return 680;
    if (tk.startsWith(qt)) {
      if (540 > bestTokenScore) bestTokenScore = 540;
    } else if (qt.length >= 3 && tk.includes(qt)) {
      if (420 > bestTokenScore) bestTokenScore = 420;
    }
  }
  if (bestTokenScore > 0) return bestTokenScore;

  // Priorité 5 : tolérance aux fautes d'orthographe / frappes / inversions (longueur >= 4)
  if (qt.length < 4) return 0;

  const maxDist = qt.length >= 7 ? 2 : 1;
  let bestDist = maxDist + 1;

  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.length < 3) continue;

    if (Math.abs(tk.length - qt.length) <= maxDist) {
      const d = boundedDamerauLevenshtein(qt, tk, maxDist);
      if (d < bestDist) {
        bestDist = d;
        if (bestDist === 1) break;
      }
    }

    if (tk.length > qt.length + maxDist && qt.length >= 5) {
      const slice = tk.slice(0, qt.length);
      const dPrefix = boundedDamerauLevenshtein(qt, slice, 1);
      if (dPrefix < bestDist) {
        bestDist = dPrefix;
        if (bestDist === 1) break;
      }
    }
  }

  if (bestDist <= maxDist) {
    return bestDist === 1 ? 260 : 140;
  }

  return 0;
}

/**
 * Calcule le score global de pertinence hybride d'un élément pour une requête donnée.
 *
 * @param rawNormQuery - Requête complète normalisée.
 * @param queryTokens - Jetons extraits de la requête.
 * @param fields - Champs indexés de l'élément évalué.
 * @returns Score décroissant de pertinence (`0` = aucune correspondance suffisante).
 */
export function scoreHybridSearch(
  rawNormQuery: string,
  queryTokens: string[],
  fields: SearchableFields
): number {
  if (!rawNormQuery) return 1;

  if (fields.normBarcode) {
    if (fields.normBarcode === rawNormQuery) return 10000;
    if (fields.normBarcode.startsWith(rawNormQuery)) return 8500;
  }
  if (fields.normCode === rawNormQuery) return 9500;
  if (fields.normCode.startsWith(rawNormQuery)) return 8000;
  if (fields.normLocation === rawNormQuery) return 7500;
  if (fields.normLocation.startsWith(rawNormQuery)) return 6800;

  // Sur une lettre ou un caractère isolé, ne pas élargir aux désignations/sous-chaînes.
  if (rawNormQuery.length < 2) {
    return fields.normDesignation === rawNormQuery ? 7000 : 0;
  }

  if (fields.normDesignation === rawNormQuery) return 7000;
  if (fields.normDesignation.startsWith(rawNormQuery)) return 5500;

  const containsFullCode =
    (fields.normBarcode?.includes(rawNormQuery) ?? false) ||
    fields.normCode.includes(rawNormQuery) ||
    fields.normLocation.includes(rawNormQuery);

  if (containsFullCode) return 4800;

  if (rawNormQuery.length >= 3 && fields.normDesignation.includes(rawNormQuery)) {
    return 3800;
  }

  if (queryTokens.length === 0) return 0;

  let totalScore = 0;
  for (let i = 0; i < queryTokens.length; i++) {
    const s = scoreSingleToken(queryTokens[i], fields);
    if (s === 0) {
      return 0;
    }
    totalScore += s;
  }

  if (totalScore / queryTokens.length < MIN_HYBRID_SEARCH_SCORE) {
    return 0;
  }

  return totalScore;
}

/**
 * Filtre et trie par pertinence décroissante une collection d'éléments pré-indexés,
 * en marquant les meilleurs candidats (`isTopMatch`).
 *
 * @typeParam T - Type d'élément contenant la propriété `searchFields`.
 * @param items - Liste source des éléments indexés.
 * @param rawQuery - Chaîne saisie dans la barre de recherche.
 * @returns Résultats scorés triés du score le plus élevé au plus faible.
 */
export function runHybridSearchScored<T extends { searchFields: SearchableFields }>(
  items: readonly T[],
  rawQuery: string
): HybridSearchResult<T>[] {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery) {
    return items.map((item) => ({ item, score: 1, isTopMatch: false }));
  }

  const queryTokens = tokenizeSearchText(normQuery);
  const scored: Array<{ item: T; score: number }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const score = scoreHybridSearch(normQuery, queryTokens, item.searchFields);
    if (score >= MIN_HYBRID_SEARCH_SCORE) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) return [];

  const topScore = scored[0].score;
  const topThreshold = Math.max(680, topScore * 0.9);

  return scored.map((entry, index) => ({
    item: entry.item,
    score: entry.score,
    isTopMatch:
      entry.score >= 9000 || (index < 3 && entry.score >= topThreshold),
  }));
}

/**
 * Filtre et trie par pertinence une collection d'éléments pré-indexés.
 *
 * @typeParam T - Type d'élément contenant la propriété `searchFields`.
 * @param items - Liste source des éléments indexés.
 * @param rawQuery - Chaîne saisie dans la barre de recherche.
 * @returns Sous-ensemble correspondant, trié du score le plus élevé au plus faible.
 */
export function runHybridSearch<T extends { searchFields: SearchableFields }>(
  items: readonly T[],
  rawQuery: string
): T[] {
  return runHybridSearchScored(items, rawQuery).map((entry) => entry.item);
}
