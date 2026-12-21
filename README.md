# Inventory-Scan — Inventaire Douchette

Application web de gestion d'inventaire par **douchette code-barres** conçue pour les opérations de magasinage, d'entrepôt et de maintenance industrielle : saisie rapide au scanner HID, gestion multi-codes-barres par référence (`1:N`), emplacement actif de session, calcul instantané des écarts et exports CSV / Excel. Les imports de stock et de codes-barres sont centralisés dans la vue **Base de données**, tandis que les exports des barres d'outils sont regroupés en boutons d'icônes avec info-bulles.

---

## 1. Présentation & Cas d'usage

- **Saisie rapide par douchette (mode clavier HID)** : verrouillage automatique du focus clavier sur le champ de scan, prise en charge des trames quantifiées (`CODE@QTE`, ex. `3760123450011@12`), incréments automatiques par conditionnement/colis (`x10`, `x50`), et retours sonores distincts (validation, erreur, changement d'emplacement) via Web Audio API.
- **Emplacement actif de session** : définition ou réinitialisation en un clic d'un emplacement appliqué automatiquement à tous les scans suivants, avec raccourcis rapides vers les emplacements connus.
- **Résolution immédiate des codes inconnus** : lors du scan d'un code non répertorié, rattachement immédiat à une référence existante (enrichissement multi-codes-barres) ou création d'article à la volée.
- **Navigation directe Référence → Saisie Douchette** : un clic sur le code article dans la base `stock_references` ouvre la vue **Saisie Douchette** en préremplissant le code et la quantité (colisage ou `1` selon `resolveCode`), puis applique la logique de scan avec l'emplacement actif de session, le retour sonore et le verrouillage du focus.
- **Référentiel Articles & Multi-Codes-Barres** : recherche hybride instantanée (correspondance exacte/préfixe + tolérance aux fautes de frappe via Damerau-Levenshtein bornée), score minimal de pertinence et mise en avant des meilleurs résultats par un badge **Pertinent**, pagination performante sur plus de 5 000 lignes (25 à 500 lignes/page), édition inline des emplacements et exports CSV & `.xlsx` accessibles via des boutons d'icônes avec info-bulles (`title` + `aria-label`). Les imports sont désormais centralisés dans la vue **Base de données**.
- **Console Base de données** : point d'entrée unique pour les imports de stock, de codes-barres, de saisies `/ mouvements` et de sauvegardes JSON, avec assistant en 3 étapes (source, prévisualisation, rapport) et imports rapides historiques conservant les contrôles de doublons et de diff.
- **Rapprochement & Export des écarts** : tableau consolidé croisant stock théorique, quantités comptées et écarts (`Surplus`, `Manquant`, `Conforme`, `Non compté`, `À zéro`), avec exports CSV et PDF actionnables par icônes compactes et info-bulles explicites.

---

## 2. Stack technique

| Catégorie | Technologie / Bibliothèque | Rôle dans l'application |
|---|---|---|
| **Langage** | TypeScript (`strict: true`) | Typage strict des entités métier, hooks, services et composants |
| **Framework UI** | React 19 | Interface réactive découpée en composants fonctionnels modulaires |
| **Bundler & Dev Server** | Vite 8 | Compilation rapide, serveur de développement sur le port `3000` |
| **Styles** | Tailwind CSS v4 (`@tailwindcss/vite`) | Design system utilitaire, thèmes et mise en page responsive |
| **Icônes** | `lucide-react` | Iconographie vectorielle homogène |
| **Export Excel** | `write-excel-file` (`4.1.8`) | Génération côté client de classeurs `.xlsx` protégés contre l'injection de formules |
| **Export PDF** | `jspdf` + `jsbarcode` | Fiches d'inventaire et listes d'emplacements PDF avec codes-barres Code 128 |
| **Audio** | Web Audio API (native) | Synthèse de bips de confirmation/alerte sans fichiers audio externes |
| **Backend optionnel** | FastAPI + SQLite (`backend/`) | Persistance multi-poste des saisies (`/api/health`, `/api/summary`, `/api/scans`) |
| **Persistance UI** | Repository Pattern (`localStorage` + cache mémoire) | Repli local automatique lorsque l'API FastAPI est indisponible |

---

## 3. Architecture générale

### Flux de données unidirectionnel

1. **Couche de persistance (`src/services/inventoryRepository.ts`)** : l'interface `InventoryRepository` isole le stockage local derrière un contrat synchrone structuré en 3 tables (`stock_references`, `product_barcodes`, `inventory_entries`) plus la configuration `SessionConfig`. L'implémentation `LocalStorageInventoryRepository` maintient un cache mémoire par table, valide chaque enregistrement à la lecture (`sanitize*`), gère les erreurs de quota (`QuotaExceededError`) et invalide son cache lors des événements `storage` multi-onglets.
2. **Synchronisation réactive (`src/hooks/useInventoryData.ts`)** : `App.tsx` consomme `useInventoryData()`, qui expose les collections mémorisées (`references`, `barcodes`, `entries`, `consolidated`, `distinctLocations`, `session`) et trois déclencheurs de révision (`refreshData`, `refreshSession`, `notifyImported`).
3. **Pont API & repli local (`src/services/apiClient.ts`)** : `useInventoryData` interroge `/api/health`, `/api/summary` et `/api/scans`. En cas d'API joignable, les saisies sont écrites dans SQLite puis recopiées dans le cache local ; en cas d'échec réseau, timeout ou exécution `file://`, l'application bascule automatiquement en mode local sans perte de scan.
4. **Mutations depuis l'UI (`src/components/*`)** : chaque action utilisateur appelle directement le singleton `inventoryRepo`, vérifie le résultat typé (`{ ok: true } | { ok: false; error/reason }`), puis invoque le callback de rafraîchissement (`onDataChanged`, `onSessionChanged` ou `onImported`). Les imports sont déclenchés depuis la vue **Base de données** (`DatabaseView` → `ImportWizard` / `ImportModal`) et réutilisent le même repository, donc la persistance SQLite/API et le repli local restent identiques.

### Règle de résolution et priorité des quantités au scan

- **Résolution du code (`inventoryRepo.resolveCode`)** : recherche prioritaire dans `product_barcodes` (relation `1:N`), sinon repli par `code_article` direct dans `stock_references`.
- **Priorité des quantités (`ScannerWorkspace`)** : quantité explicite de la trame `CODE@QTE` > quantité forcée dans le champ dédié > `quantite_colis` du code-barres reconnu (ou `1` par défaut).
- **Priorité d'emplacement (`inventoryRepo.recordEntry`)** : `emplacementOverride` éventuel > `session.activeEmplacement` > `reference.emplacement_defaut` > `'NON DÉFINI'`.

---

## 4. Structure des dossiers & Rôle des fichiers

```text
src/
├── main.tsx                                    # Montage de l'arbre React dans #root
├── index.css                                   # Point d'entrée Tailwind CSS v4
├── App.tsx                                     # Shell applicatif, navigation et orchestration des vues
├── types/
│   └── inventory.ts                            # Modèles de données et DTOs métier
├── hooks/
│   ├── useDebouncedValue.ts                    # Temporisation de valeurs réactives
│   ├── useInventoryData.ts                     # Synchronisation React <-> repository / API FastAPI
│   └── useSidebarState.ts                      # État persistant de la barre latérale + raccourcis
├── services/
│   ├── apiClient.ts                            # Client HTTP typé FastAPI et gestion du repli local
│   ├── inventoryRepository.ts                  # Contrat Repository & persistance localStorage
│   ├── importWizardEngine.ts                   # Moteur d'import : doublons, diff, intégrité ref_id
│   ├── exportService.ts                        # Génération et téléchargement CSV / XLSX / JSON
│   ├── pdfExportService.ts                     # Exports PDF Code 128 (fiches et emplacements)
│   ├── seedData.ts                             # Jeux d'essai standard et charge (5 400 codes)
│   └── themeService.ts                         # Thèmes visuels et persistance des préférences
├── utils/
│   ├── codeUtils.ts                            # Normalisation, arrondi, UUID et parsing CODE@QTE
│   ├── csvParser.ts                            # Parseur CSV/TSV/XLSX tolérant pour imports
│   ├── entryGrouping.ts                        # Regroupement UI du journal brut + écart / manque vs stock_th
│   ├── hybridSearch.ts                         # Moteur de recherche exacte/préfixe + floue
│   ├── sound.ts                                # Synthèse audio Web Audio API
│   └── tableUtils.ts                           # Tri multi-colonnes, filtres et presse-papier
└── components/
    ├── common/
    │   ├── CopyToast.tsx                       # Toast de confirmation de copie
    │   ├── InlineLocationEditor.tsx            # Édition inline d'emplacement en tableau
    │   └── PaginationBar.tsx                   # Barre de pagination fenêtrée (25 à 500 lignes)
    ├── dashboard/
    │   └── DashboardView.tsx                   # Tableau de bord et indicateurs clés
    ├── database/
    │   ├── DatabaseView.tsx                    # Console Base de données (imports, exports, purge)
    │   ├── ImportWizard.tsx                    # Assistant d'importation unifié en 3 étapes
    │   ├── ImportStepSource.tsx                # Étape 1 : table cible et source
    │   ├── ImportStepPreview.tsx               # Étape 2 : prévisualisation et contrôles
    │   └── ImportStepReport.tsx                # Étape 3 : exécution et rapport
    ├── layout/
    │   └── AppSidebar.tsx                      # Barre latérale de navigation et compteurs
    ├── modals/
    │   ├── AdvancedSortModal.tsx               # Tri avancé multi-colonnes
    │   ├── ImportModal.tsx                     # Import rapide stock / multi-codes-barres
    │   └── PdfExportModal.tsx                  # Réglages d'export PDF
    ├── references/
    │   ├── ManualBarcodeForm.tsx               # Ajout manuel de code-barres avec autocomplétion
    │   ├── NewReferenceForm.tsx                # Création rapide d'une référence article
    │   └── ReferencesView.tsx                  # Vue Articles & Multi-Codes-Barres
    ├── report/
    │   └── InventoryReportView.tsx             # Vue Écarts et exports CSV / PDF
    ├── scanner/
    │   ├── RecentEntriesTable.tsx              # Journal paginé des saisies douchette
    │   ├── ScannerWorkspace.tsx                # Poste principal de saisie douchette
    │   ├── SessionLocationBar.tsx              # Bandeau de gestion de l'emplacement actif
    │   └── UnknownCodePanel.tsx                # Résolution immédiate d'un code inconnu
    └── settings/
        ├── DocumentationView.tsx               # Journal de bord et documentation intégrée
        └── SettingsView.tsx                    # Thèmes, session et préférences
```

### Détail par dossier et fichier

#### Racine UI (`src/`)
- **`src/App.tsx`** : Composant racine orchestrant la navigation entre les six vues (`dashboard`, `scanner`, `references`, `report`, `database`, `settings`), l'état de la barre latérale, le thème et l'ouverture de `ImportModal` depuis la vue **Base de données**. Il passe aux vues les données issues de `useInventoryData`.

#### Types et modèles (`src/types/`)
- **`src/types/inventory.ts`** : Définitions TypeScript des tables métier (`StockReference`, `ProductBarcode`, `InventoryEntry`), de la configuration de session (`SessionConfig`), des résultats de résolution (`ResolvedScanTarget`), des vues agrégées (`ConsolidatedStockRow`) et des DTOs d'import/export (`StockImportRow`, `BarcodeImportRow`, `StockImportSummary`, `BarcodeImportSummary`, `BarcodeExportRow`, `AppView`).

#### Hooks personnalisés (`src/hooks/`)
- **`src/hooks/useDebouncedValue.ts`** : Retarde la propagation d'une valeur réactive (`delayMs = 150` par défaut) pour éviter les recalculs de filtrage à chaque frappe clavier.
- **`src/hooks/useInventoryData.ts`** : Centralise la lecture mémorisée des collections (`references`, `barcodes`, `entries`, `session`, `distinctLocations`, `consolidated`) depuis `inventoryRepo`, synchronise l'API FastAPI avec repli local (`syncWithBackend`, `recordScanEntry`, `clearAllScans`) et fournit `refreshData`, `refreshSession`, `notifyImported` ainsi que `importRevision`.
- **`src/hooks/useSidebarState.ts`** : Gère l'ouverture/fermeture de la barre latérale (`isSidebarOpen`, `toggleSidebar`), sa persistance dans `localStorage` et les raccourcis clavier globaux `Ctrl+B` / `Alt+S`.

#### Services et persistance (`src/services/`)
- **`src/services/inventoryRepository.ts`** : Définit le contrat `InventoryRepository`, les helpers de validation/assainissement (`sanitize*`), la gestion explicite des erreurs de quota (`StorageWriteResult`), le cache mémoire invalidé sur écriture ou événement `storage`, et le singleton `inventoryRepo`. Toutes les importations passent par ce repository.
- **`src/services/apiClient.ts`** : Client HTTP typé des endpoints FastAPI (`/api/health`, `/api/summary`, `/api/scans`) avec délais d'expiration, distinction `ApiUnreachableError` / `ApiHttpError` et normalisation des données SQLite.
- **`src/services/importWizardEngine.ts`** : Moteur unifié de l'assistant d'import : contrôle des doublons internes, validation des clés `ref_id`, calcul des diffs champ par champ et exécution non destructive (création / mise à jour sur place).
- **`src/services/exportService.ts`** : Génère et déclenche le téléchargement côté client des exports CSV UTF-8 avec BOM et séparateur `;` (`buildConsolidatedCsv`, `buildEntriesCsv`, `buildBarcodesCsv`, `downloadTextFile`) ainsi que des classeurs Excel et des sauvegardes JSON, avec neutralisation anti-injection de formules tableur (`sanitizeSpreadsheetText`).
- **`src/services/pdfExportService.ts`** : Génère les fiches d'inventaire et listes d'emplacements PDF avec codes-barres Code 128 (`jspdf` + `jsbarcode`) et contrôle la largeur du module imprimé.
- **`src/services/seedData.ts`** : Fournit `createDemoSeed()` (catalogue initial illustrant le `1:N` et les colisages) et `createStressSeed(targetBarcodes)` (jeu volumétrique de 5 400 codes-barres par défaut pour tester la pagination et la recherche).
- **`src/services/themeService.ts`** : Applique et persiste les thèmes visuels de l'application.

#### Utilitaires (`src/utils/`)
- **`src/utils/codeUtils.ts`** : Normalise les codes (`normalizeCode`), arrondit les quantités à 4 décimales (`roundQty`), valide les décimaux saisis (`parseStrictDecimal`), génère des identifiants préfixés (`generateId`) et analyse les trames douchette `CODE@QTE` (`parseScanTrame`).
- **`src/utils/csvParser.ts`** : Détecte automatiquement le délimiteur (`\t`, `;`, `,`), gère les guillemets et en-têtes heuristiques, parse les imports de stock (`parseStockImportText`, avec rejet des stocks théoriques négatifs) et de multi-codes-barres (`parseBarcodeImportText`).
- **`src/utils/entryGrouping.ts`** : Dérive côté UI les lignes agrégées du journal brut append-only `inventory_entries` (par article + emplacement ou article consolidé), calcule `total_entree`, `total_article`, `ecart = total_article - stock_theorique`, `manque = max(0, -ecart)` et expose les filtres « Manques » / « Écarts » sans aucune écriture en base.
- **`src/utils/hybridSearch.ts`** : Pré-indexe les champs (`buildSearchableFields`), normalise sans accents (`normalizeSearchText`) et exécute une recherche classée par score (`runHybridSearchScored`, exposé aussi via `runHybridSearch`) combinant correspondance exacte, préfixe, sous-chaîne et distance de Damerau-Levenshtein bornée (`boundedDamerauLevenshtein`). Un score minimal (`MIN_HYBRID_SEARCH_SCORE`) écarte les correspondances trop faibles, et `isTopMatch` signale les identifiants exacts ainsi que les 3 meilleurs candidats pour l'affichage du badge **Pertinent**.
- **`src/utils/sound.ts`** : Synthétise des signaux audio non bloquants via `AudioContext` (`playSuccessBeep`, `playErrorBuzz`, `playLocationTone`) selon l'état sonore de session.
- **`src/utils/tableUtils.ts`** : Tri multi-colonnes, filtres texte/numériques, détection des cibles interactives et copie presse-papier.

#### Composants React (`src/components/`)
- **`src/components/common/CopyToast.tsx`** : Toast de confirmation « Copié : » utilisé par les tableaux.
- **`src/components/common/InlineLocationEditor.tsx`** : Cellule interactive permettant d'afficher ou modifier directement sur la ligne l'emplacement d'un article ou code-barres (`Entrée` pour valider, `Échap` pour annuler, avec `<datalist>`).
- **`src/components/common/PaginationBar.tsx`** : Barre de pagination réutilisable avec compteur formaté, sélecteur de densité (`25`, `50`, `100`, `200`, `500`) et fenêtrage à ellipses.
- **`src/components/dashboard/DashboardView.tsx`** : Tableau de bord avec indicateurs clés, accès rapide au scan et synthèse des écarts.
- **`src/components/database/DatabaseView.tsx`** : Console **Base de données** centralisant les imports rapides Stock / Codes-Barres, l'assistant d'importation en 3 étapes, les exports Excel/JSON et la purge sécurisée.
- **`src/components/database/ImportWizard.tsx`** : Assistant d'importation unifié (cible `stock_references`, `product_barcodes`, `inventory_entries` ou sauvegarde JSON) avec prévisualisation, diff, exclusion des lignes invalides et rapport d'exécution.
- **`src/components/database/ImportStepSource.tsx`**, **`ImportStepPreview.tsx`**, **`ImportStepReport.tsx`** : Étapes 1 à 3 de l'assistant (source, contrôles, rapport).
- **`src/components/layout/AppSidebar.tsx`** : Barre latérale affichant les six vues et les compteurs de synthèse (`Références`, `Codes-barres`, `Emplacement actif`).
- **`src/components/modals/AdvancedSortModal.tsx`** : Configuration du tri multi-colonnes des tableaux.
- **`src/components/modals/ImportModal.tsx`** : Import rapide historique Stock / multi-codes-barres par fichier (`.xlsx`, `.csv`, `.tsv`, `.txt`, max 10 Mo) ou collage tabulaire, avec contrôle des doublons, diff avant écrasement et résumé. Il est ouvert uniquement depuis **Base de données**.
- **`src/components/modals/PdfExportModal.tsx`** : Réglages des exports PDF (orientation, code-barres quantité, etc.).
- **`src/components/references/ManualBarcodeForm.tsx`** : Formulaire contrôlé rattachant manuellement un code-barres unique et sa quantité par colis à une référence sélectionnée via autocomplétion hybride.
- **`src/components/references/NewReferenceForm.tsx`** : Formulaire compact créant une nouvelle référence article en empêchant l'écrasement d'un code existant et les stocks négatifs.
- **`src/components/references/ReferencesView.tsx`** : Vue principale du référentiel à deux onglets (`Liste des codes-barres` et `Références articles`) intégrant recherche hybride, filtre déroulant par emplacement, édition inline, ajustement de colisage et chargement des jeux de test. Dans **Base Articles**, la cellule Référence (`code_article`) est cliquable (`title` + `aria-label` explicites) pour ouvrir la **Saisie Douchette** sur cet article, sans perturber le double-clic `REF@QTE` ni le tri de colonne. Les imports n'y figurent plus : les exports CSV/XLSX/PDF sont des boutons d'icônes compactes avec `title` et `aria-label`.
- **`src/components/report/InventoryReportView.tsx`** : Vue de synthèse affichant les 4 indicateurs clés, les filtres par statut (`all`, `variance`, `match`, `uncounted`), le tableau paginé des écarts, les exports CSV/PDF en icônes avec info-bulles et les actions confirmées de maintenance de la base locale.
- **`src/components/scanner/RecentEntriesTable.tsx`** : Journal paginé des saisies douchette regroupées (par article + emplacement ou article consolidé), avec cumul, comparaison au stock théorique, badge manque / surplus / conforme, filtre « Manques uniquement », dépliage `×N` vers l'historique brut append-only, ajustement rapide (`+/-`), suppression d'un scan ou vidage du journal avec confirmation inline.
- **`src/components/scanner/ScannerWorkspace.tsx`** : Poste de travail de scan orchestrant la barre d'emplacement, le champ de douchette à focus verrouillable (`lockFocus`), la bascule sonore, la résolution de trames, le retour visuel du dernier scan et le journal récent. Il consomme une seule fois la cible `pendingScanTarget` transmise par `App.tsx` (clic sur un code article) en alimentant le champ de scan et la quantité (colisage ou `1` via `resolveCode`), puis applique la logique de scan dans le respect de `session.activeEmplacement`, `soundEnabled` et `lockFocus`. Lorsque la base est vide, un lien renvoie vers **Base de données** pour importer le stock.
- **`src/components/scanner/SessionLocationBar.tsx`** : Bandeau de session affichant l'emplacement actif forcé, les actions `Modifier Emplacement` / `Annuler Emplacement` et les raccourcis vers les emplacements existants.
- **`src/components/scanner/UnknownCodePanel.tsx`** : Interface de résolution immédiate d'un code inconnu permettant soit de le rattacher à un article filtré (avec quantité scannée et colisage distincts), soit de créer la référence associée à la volée.
- **`src/components/settings/SettingsView.tsx`** et **`DocumentationView.tsx`** : Préférences (thème, session, documentation intégrée).

---

## 5. Imports centralisés & exports en icônes

### Emplacement des imports

- **Point d'entrée unique : vue « Base de données »** (menu latéral ou navigation rapide).
- **Onglet « Assistant d'importation (3 étapes) »** : import unifié vers `stock_references`, `product_barcodes`, `inventory_entries` ou une sauvegarde JSON, avec prévisualisation, diff et rapport.
- **Bloc « Imports rapides Stock & Codes-Barres »** : ouvre les assistants historiques `ImportModal` (import Stock et import Codes-Barres) avec contrôle des doublons internes, comparaison avant écrasement et conservation des identifiants existants.
- **Aucun bouton d'import ne subsiste** dans l'en-tête global ni dans la barre d'outils **Articles & Codes-Barres**. Le message d'aide du scanner renvoie vers **Base de données** lorsque la base est vide.
- Ces imports utilisent tous `inventoryRepo` : persistance locale, synchronisation SQLite/API lorsque disponible et **repli local automatique** en cas d'indisponibilité.

### Exports en icônes avec info-bulles

Les exports des barres d'outils sont regroupés en boutons compacts à **icône seule**. Chaque bouton porte un attribut `title` (info-bulle) et un `aria-label` explicite indiquant le format et le volume exporté.

| Vue | Action | Icône | Format / portée |
|---|---|---|---|
| Articles & Codes-Barres | Exporter les codes-barres filtrés | `Download` | CSV (UTF-8 BOM, séparateur `;`) |
| Articles & Codes-Barres | Exporter les codes-barres filtrés | `FileSpreadsheet` | Excel `.xlsx` |
| Articles & Codes-Barres | Exporter la fiche d'inventaire | `FileText` | PDF Code 128 |
| Articles & Codes-Barres | Exporter les emplacements | `MapPin` | PDF Code 128 |
| Écarts & Export | Exporter les écarts consolidés | `FileSpreadsheet` | CSV |
| Écarts & Export | Exporter le journal des scans | `Download` | CSV |
| Écarts & Export | Exporter la fiche d'inventaire | `FileText` | PDF Code 128 |
| Écarts & Export | Exporter les emplacements | `MapPin` | PDF Code 128 |

Les boutons désactivés conservent leur info-bulle et sont alignés dans un groupe `role="group"` avec `aria-label`, sans débordement horizontal grâce au retour à la ligne (`flex-wrap`).

---

## 6. Modèles de données (`src/types/inventory.ts`)

Le modèle relationnel cible repose sur trois tables principales reliées par `ref_id` et `code_article` :

```text
stock_references (1) ──< (N) product_barcodes
        │
        └──────────────< (N) inventory_entries
```

### Entités persistées

| Modèle / Table | Clé primaire & Unicité | Champs principaux | Rôle |
|---|---|---|---|
| `StockReference` (`stock_references`) | `id` (`ref_*`), `code_article` unique | `code_article`, `designation`, `emplacement_defaut`, `stock_theorique`, `updated_at` | Fiche article du catalogue de stock |
| `ProductBarcode` (`product_barcodes`) | `id` (`bc_*`), `barcode` unique | `ref_id`, `code_article`, `barcode`, `quantite_colis`, `emplacement?`, `updated_at` | Codes-barres multiples (`1:N`) et incrément par colis |
| `InventoryEntry` (`inventory_entries`) | `id` (`ent_*`) | `emplacement`, `ref_id`, `code_article`, `designation`, `barcode_scanned`, `quantite`, `timestamp` | Ligne horodatée de comptage à la douchette |
| `SessionConfig` | Objet unique en `localStorage` | `activeEmplacement`, `soundEnabled`, `lockFocus` | Préférences actives du poste de scan |

### Vues agrégées et DTOs
- **`ConsolidatedStockRow`** : croise une `StockReference`, ses `ProductBarcode[]`, le total `quantite_comptee`, l'écart algébrique `ecart` (`quantite_comptee - stock_theorique`), `last_scan_at` et `emplacements_scannes`.
- **`ResolvedScanTarget`** : résultat de `resolveCode()`, exposant `reference`, `matchedBarcode` (`null` si scan direct par `code_article`) et `defaultQty`.
- **Import / Export** : `StockImportRow`, `BarcodeImportRow`, `StockImportSummary`, `BarcodeImportSummary`, `BarcodeExportRow`.

---

## 7. Scripts et vérification

```bash
# Installation des dépendances
npm install

# Serveur de développement (http://localhost:3000)
npm run dev

# Vérification TypeScript strict (tsc --noEmit)
npm run lint

# Build de production Vite
npm run build

# Tests backend FastAPI / SQLite (Windows, environnement virtuel fourni)
.venv\Scripts\pytest.exe -v

# Vérification automatisée de bout en bout (recommandé avant livraison)
npm run test:e2e
```

### Vérification automatisée de bout en bout (`npm run test:e2e`)

Le script `scripts/verify-e2e.mjs` enchaîne une vérification complète de l'application, sans framework de test externe (il pilote directement Edge/Chrome headless via le protocole CDP et l'application Electron empaquetée).

**Prérequis**

- Node.js 20+ et les dépendances npm installées.
- Environnement Python du projet (`.venv`) avec FastAPI, uvicorn et pytest.
- Build frontend disponible (`npm run build` ; le script le génère sauf avec `--skip-build`).
- Application Electron construite (`dist-electron\win-unpacked\Inventaire-Douchette.exe`) ou Electron de développement ; Edge ou Chrome installé pour les tests UI.

**Isolation & sécurité des données**

- Le backend de test utilise une base SQLite temporaire (`%TEMP%\inventory-e2e-*`), jamais le dossier `data/` réel.
- L'application Electron est lancée avec `INVENTORY_DATA_DIR` pointant vers un dossier temporaire isolé.
- Les empreintes SHA-256 de `src/` et `data/` sont comparées avant/après : le script échoue si l'un d'eux a été modifié.

**Contrôles effectués**

| Étape | Vérifications |
|---|---|
| Frontend | Compilation TypeScript stricte (`tsc --noEmit`), build Vite de production, présence de `dist/index.html` et des assets |
| Backend | Suite `pytest` (29 tests FastAPI/SQLite) |
| Architecture | 6 vues métier, imports centralisés dans **Base de données**, exports en icônes avec info-bulles, repli local, utilitaires `CODE@QTE` / majuscules / arrondi 4 décimales, recherche hybride (exact, préfixe, faute de frappe, score minimal, badge **Pertinent**) |
| API live | `/api/health`, `/api/summary`, `POST`/`PATCH`/`DELETE /api/scans`, normalisation des majuscules, arrondi à 4 décimales, clés étrangères, suppression en cascade, persistance après redémarrage du backend |
| Interface réelle | Navigation dans les 6 vues, absence d'import dans **Articles & Codes-Barres**, exports en icônes, bascule « Mode local » lorsque l'API est coupée |
| Application Electron | Lancement de l'exécutable empaqueté, contrôle du backend interne, arrêt propre (`WM_CLOSE`) et absence de processus orphelin |
| Intégrité | `src/` et `data/` inchangés |

**Options**

```bash
npm run test:e2e -- --skip-build      # réutilise dist/ sans relancer tsc/build
npm run test:e2e -- --skip-browser    # ignore les tests navigateur headless
npm run test:e2e -- --skip-electron   # ignore le lancement Electron
npm run test:e2e -- --keep-temp       # conserve le dossier temporaire (diagnostic)
npm run test:e2e -- --report <chemin> # chemin du rapport JSON (défaut : build/e2e-report.json)
```

Le script affiche un bilan `PASS` / `WARN` / `FAIL` / `SKIP` par contrôle et écrit le détail dans `build/e2e-report.json` (durée, environnement, avertissements des outils, empreintes d'intégrité). Il se termine avec le code de sortie `1` si au moins un contrôle échoue.

> Avertissements attendus et non bloquants : Vite signale l'usage de `__dirname` dans `vite.config.ts` (chargeur de configuration natif) et la taille d'un chunk ; pytest remonte deux `StarletteDeprecationWarning` (`httpx`/`TestClient` et `HTTP_422_UNPROCESSABLE_ENTITY`).

---

## 8. Limites actuelles & Pistes d'évolution

- **Double persistance** : le frontend fonctionne en `localStorage` avec cache mémoire (quota navigateur ~5 à 10 Mo) et bascule automatiquement vers l'API FastAPI + SQLite lorsqu'elle est joignable. Un déploiement multi-poste complet nécessite de généraliser les endpoints d'écriture des références et codes-barres, aujourd'hui gérés localement par le repository.
- **PWA / Offline-First** : l'ajout d'un Service Worker et d'une file de synchronisation IndexedDB permettrait le travail hors ligne continu sur terminaux d'entrepôt.

---

## 9. Packaging portable (sans installeur)

Pour générer la version portable prête à l'emploi sans droits administrateur dans `../Inventaire-Douchette-Portable` :

```bash
npm run build:desktop:portable
```

- **Exécutable portable** : `../Inventaire-Douchette-Portable/Inventaire-Douchette.exe`
- **Base SQLite persistante** : `../Inventaire-Douchette-Portable/data/inventory.db` (préservée lors des synchronisations suivantes ; chemin complet affiché en permanence dans l'en-tête, le pied de barre latérale et **Base de données** avec bouton de copie rapide).
- **Synchronisation & arrêt propre** : le catalogue (`stock_references`, `product_barcodes`) et les saisies (`inventory_entries`) sont synchronisés vers SQLite (`/api/catalog`, `/api/catalog/sync`, `/api/scans`), avec reconnexion automatique si l'API démarre après le frontend, notifications visuelles de sauvegarde/mode local et validation WAL (`POST /api/shutdown` + `PRAGMA wal_checkpoint(TRUNCATE)`) avant la fermeture de l'exécutable.
- **Backend local** : démarré automatiquement sur `127.0.0.1` avec `/api/health` disponible.
