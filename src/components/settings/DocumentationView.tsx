/**
 * @fileoverview Vue de documentation technique et journal des sessions accessible via `/recommandation-modele-gemini`.
 */

import React from 'react';
import { ArrowLeft, BookOpen } from 'lucide-react';

export interface DocumentationViewProps {
  onBackToApp: () => void;
}

interface SessionLogEntry {
  id: string;
  title: string;
  objectif: string;
  changements: string[];
  fichiers: string[];
  regles: string[];
}

const SESSION_LOGS: SessionLogEntry[] = [
  {
    id: 'session-1',
    title: 'Session 1 — Navigation & Administration',
    objectif:
      'Structurer les fonctions d’administration et de paramétrage hors des vues opérationnelles quotidiennes afin d’alléger la saisie douchette et sécuriser la maintenance de la base locale.',
    changements: [
      'Ajout des entrées « Base de données » et « Configuration » dans la section Administration de AppSidebar.tsx et de la barre rapide du header.',
      'Création de DatabaseView.tsx : exports Excel (.xlsx) complets multi-onglets ou par table, sauvegarde JSON horodatée, restauration JSON avec validation structurelle et relationnelle, et purges sécurisées à double confirmation.',
      'Création de SettingsView.tsx et themeService.ts : sélection et persistance localStorage du jeu de couleurs (data-theme + classe .dark) et des préférences poste (retours sonores, verrouillage du focus douchette).',
    ],
    fichiers: [
      'src/components/layout/AppSidebar.tsx',
      'src/components/database/DatabaseView.tsx',
      'src/components/settings/SettingsView.tsx',
      'src/services/themeService.ts',
      'src/services/exportService.ts',
      'src/services/inventoryRepository.ts',
      'src/index.css',
      'src/App.tsx',
    ],
    regles: [
      'Conserver l’accès exclusif au stockage local via inventoryRepository.ts (aucun accès direct localStorage sur les tables métier dans les composants UI).',
      'Maintenir la double confirmation explicite avant toute purge destructive (saisies uniquement ou catalogue complet en cascade).',
      'Piloter tous les thèmes exclusivement via les variables CSS sémantiques de src/index.css (--app-canvas, --app-surface, --app-primary, etc.).',
    ],
  },
  {
    id: 'session-2',
    title: 'Session 2 — Import Excel & Intégrité des données',
    objectif:
      'Fiabiliser les imports Excel (.xlsx) et CSV/TSV de stock et multi-codes-barres en évitant les doublons, les écrasements aveugles et toute rupture de clés étrangères.',
    changements: [
      'Pipeline d’import en 3 étapes dans ImportModal.tsx et csvParser.ts : prise en charge native de read-excel-file (.xlsx) et collage tabulaire.',
      'Étape A : détection bloquante des doublons internes (code_article ou barcode) dans le fichier importé avant comparaison.',
      'Étape B : prévisualisation et tableau diff champ par champ (désignation, emplacement_defaut, stock_theorique, code-barres) avec sélection granulaire des lignes à écraser.',
      'Étape C : mise à jour sur place (applyStockImport) conservant strictement l’identifiant interne ref.id d’origine pour préserver les liens avec product_barcodes et inventory_entries.',
    ],
    fichiers: [
      'src/components/modals/ImportModal.tsx',
      'src/utils/csvParser.ts',
      'src/services/inventoryRepository.ts',
      'src/types/inventory.ts',
    ],
    regles: [
      'Ne jamais régénérer ref.id lors de la mise à jour d’une référence existante : ref_id et code_article restent intacts dans product_barcodes et inventory_entries.',
      'Bloquer tout import présentant des stocks théoriques négatifs ou des doublons internes non résolus.',
      'Conserver la détection des conflits lorsqu’un code-barres est déjà rattaché à une autre référence article.',
    ],
  },
  {
    id: 'session-3',
    title: 'Session 3 — Tableau de bord, Thème Dashboard & Odoo Style',
    objectif:
      'Offrir une vue de pilotage par défaut dès l’ouverture de l’application, calculée en temps réel à partir du repository local, et enrichir les jeux de couleurs dans Configuration.',
    changements: [
      'Ajout de la vue « Tableau de bord » tout en haut de AppSidebar.tsx et définition comme vue par défaut dans App.tsx.',
      'Calcul temps réel sur stock_references, product_barcodes et inventory_entries : 4 KPI (avancement avec barre de progression, taux de conformité, références en écart manquants/surplus, cadence et horodatage du dernier scan).',
      'Ajout de 2 blocs SVG légers respectant les variables CSS du thème : répartition des statuts (Conforme, Manquant, Surplus, Non compté) et progression par préfixe de zone/emplacement.',
      'Ajout des 2 panneaux inférieurs (Top 5 des écarts critiques par valeur absolue, Derniers scans issus de inventory_entries) et des actions rapides (« Lancer un scan » et « Voir tous les écarts » avec pré-filtrage Écarts).',
      'Ajout des thèmes « Dashboard » et « Odoo Style » dans src/index.css, themeService.ts et SettingsView.tsx, avec persistance localStorage.',
      'Mise à jour structurée de la documentation /recommandation-modele-gemini (fichier markdown et route dédiée).',
    ],
    fichiers: [
      'src/components/dashboard/DashboardView.tsx',
      'src/components/layout/AppSidebar.tsx',
      'src/components/report/InventoryReportView.tsx',
      'src/components/settings/SettingsView.tsx',
      'src/components/settings/DocumentationView.tsx',
      'src/services/themeService.ts',
      'src/types/inventory.ts',
      'src/index.css',
      'src/App.tsx',
      'recommandation-modele-gemini.md',
    ],
    regles: [
      'Calculer tous les indicateurs exclusivement à partir de inventoryRepository.ts (aucune donnée simulée ou figée).',
      'Respecter l’alignement tabulaire (font-mono tabular-nums) sur l’ensemble des compteurs, écarts, pourcentages et horodatages.',
      'Maintenir un design sobre (fond clair, bordures fines, variables CSS) sans surcharge graphique ni effet ludique.',
    ],
  },
];

export const DocumentationView: React.FC<DocumentationViewProps> = ({ onBackToApp }) => {
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="bg-surface border-b border-border-hairline px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <BookOpen className="w-5 h-5 text-primary shrink-0" />
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-ink truncate">
              Documentation &amp; Journal des sessions — /recommandation-modele-gemini
            </h1>
          </div>
        </div>
        <button
          type="button"
          onClick={onBackToApp}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Retour à l’application</span>
        </button>
      </header>

      <main className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
        <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-3">
          <h2 className="text-base font-semibold text-ink">
            Socle technique &amp; Recommandations de développement
          </h2>
          <p className="text-sm text-ink-muted leading-relaxed">
            L’application <strong className="font-semibold text-ink">Inventaire Douchette</strong>{' '}
            repose sur une architecture React 19 + TypeScript strict + Vite 8 + Tailwind CSS v4
            isolant la persistance derrière le contrat synchrone{' '}
            <span className="font-mono text-ink">InventoryRepository</span> sur trois tables
            relationnelles (<span className="font-mono text-ink">stock_references</span>,{' '}
            <span className="font-mono text-ink">product_barcodes</span>,{' '}
            <span className="font-mono text-ink">inventory_entries</span>) et{' '}
            <span className="font-mono text-ink">SessionConfig</span>.
          </p>
        </section>

        <section className="space-y-4">
          {SESSION_LOGS.map((session) => (
            <article
              key={session.id}
              className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-ink pb-3 border-b border-border-hairline">
                {session.title}
              </h2>

              <div className="space-y-1">
                <h3 className="text-xs font-semibold text-ink-muted">Objectif / Contexte</h3>
                <p className="text-sm text-ink leading-relaxed">{session.objectif}</p>
              </div>

              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-ink-muted">Changements réalisés</h3>
                <ul className="list-disc pl-5 space-y-1 text-sm text-ink">
                  {session.changements.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-ink-muted">
                    Fichiers / Entités touchés
                  </h3>
                  <ul className="space-y-1 text-xs font-mono text-ink-muted">
                    {session.fichiers.map((file) => (
                      <li key={file}>{file}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-ink-muted">
                    Décisions &amp; Règles à préserver
                  </h3>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-ink-muted leading-relaxed">
                    {session.regles.map((rule, idx) => (
                      <li key={idx}>{rule}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </article>
          ))}
        </section>
      </main>
    </div>
  );
};
