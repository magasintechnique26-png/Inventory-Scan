# Documentation & Journal des sessions — Inventaire Douchette (`/recommandation-modele-gemini`)

Ce document centralise les recommandations d'architecture de l'application **Inventory-Scan — Inventaire Douchette** ainsi que le journal structuré de chaque session d'évolution.

---

## Architecture & Règles transversales

- **Stack** : React 19, TypeScript strict (`noUnusedLocals`, `noUnusedParameters`, `strict: true`), Vite 8, Tailwind CSS v4 (`@tailwindcss/vite`).
- **Persistance isolée (`src/services/inventoryRepository.ts`)** : toutes les lectures et mutations passent exclusivement par le contrat `InventoryRepository` (`inventoryRepo`) reposant sur trois tables relationnelles (`stock_references`, `product_barcodes`, `inventory_entries`) et `SessionConfig`.
- **Thèmes & Variables CSS (`src/index.css`, `src/services/themeService.ts`)** : pilotage complet via `data-theme` sur `document.documentElement` et persistance dans `localStorage` (`inv_sqlite_ready_theme_v1`).
- **Discipline UI** : fond clair/sobre, bordures fines (`border-border-hairline`), alignement tabulaire systématique (`font-mono tabular-nums`), aucune donnée fictive.

---

## Journal des sessions

### Session 1 — Navigation & Administration

- **Objectif / Contexte**  
  Séparer les opérations d'administration et de paramétrage des écrans quotidiens de comptage afin de garder la vue douchette fluide tout en offrant des outils complets d'export, de sauvegarde et de personnalisation visuelle.

- **Changements réalisés**  
  - Ajout des entrées « Base de données » et « Configuration » dans la section *Administration* de la barre latérale (`AppSidebar.tsx`) et dans la barre de navigation rapide du header (`App.tsx`).
  - Création de `DatabaseView.tsx` : exports Excel (`.xlsx`) complets multi-onglets ou table par table (`stock_references`, `product_barcodes`, `inventory_entries`), sauvegarde JSON horodatée, restauration JSON avec validation structurelle et relationnelle (`validateBackupPayload`, `restoreFromBackup`), et purges sécurisées à double confirmation (« saisies uniquement » ou « stock / références en cascade »).
  - Création de `SettingsView.tsx` et `themeService.ts` : sélection et persistance `localStorage` du thème actif (`industrial-blue`, `emerald-warehouse`, `dark`, `high-contrast`) et des préférences du poste de scan (`soundEnabled`, `lockFocus`).

- **Fichiers / Entités touchés**  
  - `src/components/layout/AppSidebar.tsx`
  - `src/components/database/DatabaseView.tsx`
  - `src/components/settings/SettingsView.tsx`
  - `src/services/themeService.ts`
  - `src/services/exportService.ts`
  - `src/services/inventoryRepository.ts`
  - `src/index.css`
  - `src/App.tsx`

- **Décisions & Règles à préserver**  
  - Toute opération destructive dans `DatabaseView.tsx` exige une double confirmation explicite (sélection + case à cocher).
  - Aucun composant UI ne doit accéder directement aux clés `localStorage` des tables métier : toutes les opérations passent par `inventoryRepo`.
  - Les couleurs sémantiques doivent toujours passer par les variables CSS définies dans `src/index.css`.

---

### Session 2 — Import Excel & Intégrité des données

- **Objectif / Contexte**  
  Sécuriser l'importation de catalogues stock et de tables multi-codes-barres depuis Excel (`.xlsx`) ou CSV/TSV pour éviter les doublons, les écrasements non souhaités et toute rupture des clés étrangères existantes.

- **Changements réalisés**  
  - Prise en charge des classeurs `.xlsx` via `read-excel-file` dans `csvParser.ts` et `ImportModal.tsx` (en complément du CSV/TSV et du collage tabulaire).
  - **Étape A (Contrôle des doublons internes)** : détection bloquante des doublons de `code_article` ou de `barcode` au sein même du fichier importé avant toute comparaison avec la base.
  - **Étape B (Prévisualisation & Diff avant écrasement)** : `previewStockImport` et `previewBarcodeImport` comparent le fichier à la base et affichent un tableau diff champ par champ (`designation`, `emplacement_defaut`, `stock_theorique`, `barcode`) avec cases à cocher permettant de valider ou exclure chaque écrasement.
  - **Étape C (Mise à jour sur place)** : `applyStockImport` met à jour les articles existants sur place en conservant strictement leur identifiant interne `ref.id` d'origine, préservant ainsi les liens relationnels avec `product_barcodes` et `inventory_entries`.

- **Fichiers / Entités touchés**  
  - `src/components/modals/ImportModal.tsx`
  - `src/utils/csvParser.ts`
  - `src/services/inventoryRepository.ts`
  - `src/types/inventory.ts` (`StockImportPreview`, `StockImportDiffRow`, `StockFieldDiff`, `ImportInternalDuplicate`, `BarcodeImportPreview`)

- **Décisions & Règles à préserver**  
  - Ne jamais régénérer `ref.id` lors de la mise à jour d'un article existant par `code_article`.
  - Maintenir le blocage strict sur les stocks théoriques négatifs et sur les doublons internes (Étape A).
  - Signaler sans écraser tout conflit de code-barres déjà attribué à une autre référence.

---

### Session 3 — Tableau de bord, Thème Dashboard & Odoo Style

- **Objectif / Contexte**  
  Ajouter une vue « Tableau de bord » par défaut au démarrage de l'application pour suivre l'avancement de l'inventaire en temps réel dans un design sobre et professionnel, enrichir les jeux de couleurs avec les thèmes « Dashboard » et « Odoo Style », et documenter l'historique complet des sessions.

- **Changements réalisés**  
  - Ajout de l'entrée « Tableau de bord » tout en haut de `AppSidebar.tsx` et configuration comme vue par défaut (`activeView = 'dashboard'`) dans `App.tsx`.
  - Création de `DashboardView.tsx` avec calcul temps réel exclusivement issu de `stock_references`, `product_barcodes` et `inventory_entries` :
    1. **4 cartes KPI** : Avancement de l'inventaire (`%`, ratio `comptées / total`, barre de progression fine), Taux de conformité (`%` des articles comptés avec `ecart === 0`), Références en écart (total + distinction manquants / surplus), Cadence de scan (volume, cadence calculée et horodatage du dernier scan).
    2. **2 blocs de synthèse visuelle SVG** : Répartition des statuts (`Conforme`, `Manquant`, `Surplus`, `Non compté`) et Progression par zone / préfixe d'emplacement.
    3. **2 panneaux inférieurs & actions rapides** : Top 5 des écarts critiques triés par `|ecart|`, Derniers scans enregistrés issus de `inventory_entries`, et actions « Lancer un scan » (vers *Saisie Douchette*) et « Voir tous les écarts » (vers *Écarts & Export* pré-filtré sur `Écarts`).
  - Ajout des jeux de couleurs **« Dashboard »** (`[data-theme="dashboard"]`) et **« Odoo Style »** (`[data-theme="odoo-style"]`) dans `src/index.css`, `themeService.ts` et `SettingsView.tsx`, persistés dans `localStorage`.
  - Mise à jour de la documentation `/recommandation-modele-gemini` (`recommandation-modele-gemini.md` et `DocumentationView.tsx` accessible à l'URL `/recommandation-modele-gemini`).

- **Fichiers / Entités touchés**  
  - `src/components/dashboard/DashboardView.tsx`
  - `src/components/layout/AppSidebar.tsx`
  - `src/components/report/InventoryReportView.tsx`
  - `src/components/settings/SettingsView.tsx`
  - `src/components/settings/DocumentationView.tsx`
  - `src/services/themeService.ts`
  - `src/types/inventory.ts`
  - `src/index.css`
  - `src/App.tsx`
  - `recommandation-modele-gemini.md`

- **Décisions & Règles à préserver**  
  - Toute statistique du tableau de bord doit provenir exclusivement de `inventoryRepository.ts` (`stock_references`, `product_barcodes`, `inventory_entries` et `getConsolidatedReport()`).
  - La navigation depuis « Voir tous les écarts » doit systématiquement activer le filtre `variance` (« Écarts ») dans `InventoryReportView.tsx`.
  - Tous les thèmes restent pilotés par `src/index.css` et `themeService.ts` sans couleurs en dur incompatibles avec le changement de thème à chaud.
