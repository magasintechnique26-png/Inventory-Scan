/**
 * @fileoverview Vue « Tableau de bord » affichant la synthèse temps réel de l'inventaire
 * à partir des tables `stock_references`, `product_barcodes` et `inventory_entries`.
 */

import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Barcode,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import {
  BackendStatus,
  ConsolidatedStockRow,
  InventoryEntry,
  ProductBarcode,
  SessionConfig,
  StockReference,
} from '../../types/inventory';
import { roundQty } from '../../utils/codeUtils';

export interface DashboardViewProps {
  references: StockReference[];
  barcodes: ProductBarcode[];
  entries: InventoryEntry[];
  consolidated: ConsolidatedStockRow[];
  session: SessionConfig;
  backendStatus?: BackendStatus;
  onLaunchScan: () => void;
  onViewAllVariances: () => void;
}

interface StatusSlice {
  id: 'match' | 'shortage' | 'surplus' | 'uncounted';
  label: string;
  count: number;
  percent: number;
  cssColor: string;
  textClass: string;
}

interface ZoneProgress {
  zone: string;
  total: number;
  counted: number;
  variances: number;
  percent: number;
}

/**
 * Extrait un préfixe de zone lisible depuis un code d'emplacement (ex. `A-01-02` -> `A`).
 */
function extractZonePrefix(rawLocation: string): string {
  const clean = rawLocation.trim().toUpperCase();
  if (!clean || clean === 'NON DÉFINI') return 'SANS ZONE';
  const match = clean.match(/^([A-Z0-9]+?)(?:[-_/ ]|$)/);
  if (match && match[1]) {
    return match[1];
  }
  return clean;
}

/**
 * Formate un horodatage ISO 8601 de manière compacte pour le tableau de bord.
 */
function formatTimestampCompact(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || date.getTime() === 0) return '—';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }
  return date.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  references,
  barcodes,
  entries,
  consolidated,
  session,
  backendStatus,
  onLaunchScan,
  onViewAllVariances,
}) => {
  const analytics = useMemo(() => {
    const totalRefs = references.length;
    const totalBarcodes = barcodes.length;

    let countedRefs = 0;
    let conformingRefs = 0;
    let shortageRefs = 0;
    let surplusRefs = 0;
    let uncountedRefs = 0;

    const zoneMap = new Map<string, { total: number; counted: number; variances: number }>();

    for (const row of consolidated) {
      const isCounted = row.quantite_comptee > 0;
      if (isCounted) {
        countedRefs++;
        if (row.ecart === 0) {
          conformingRefs++;
        } else if (row.ecart < 0) {
          shortageRefs++;
        } else {
          surplusRefs++;
        }
      } else {
        uncountedRefs++;
      }

      const locSource =
        row.reference.emplacement_defaut || row.emplacements_scannes[0] || '';
      const zone = extractZonePrefix(locSource);
      const currentZone = zoneMap.get(zone) ?? { total: 0, counted: 0, variances: 0 };
      currentZone.total += 1;
      if (isCounted) {
        currentZone.counted += 1;
        if (row.ecart !== 0) {
          currentZone.variances += 1;
        }
      }
      zoneMap.set(zone, currentZone);
    }

    const progressPct =
      totalRefs > 0 ? Math.round((countedRefs / totalRefs) * 1000) / 10 : 0;
    const compliancePct =
      countedRefs > 0 ? Math.round((conformingRefs / countedRefs) * 1000) / 10 : null;
    const varianceRefs = shortageRefs + surplusRefs;

    // Cadence et volume des scans issus de inventory_entries
    const sortedEntries = entries
      .slice()
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));

    const totalScans = sortedEntries.length;
    const totalUnits = roundQty(sortedEntries.reduce((sum, e) => sum + e.quantite, 0));
    const latestEntry = sortedEntries[0] ?? null;
    const oldestEntry = sortedEntries[sortedEntries.length - 1] ?? null;

    let cadenceDisplay = '—';
    if (totalScans === 1) {
      cadenceDisplay = '1 scan';
    } else if (totalScans >= 2 && latestEntry && oldestEntry) {
      const newestMs = new Date(latestEntry.timestamp).getTime();
      const oldestMs = new Date(oldestEntry.timestamp).getTime();
      const spanMinutes = Math.max(1, (newestMs - oldestMs) / 60000);
      if (spanMinutes <= 120) {
        const perMin = Math.round((totalScans / spanMinutes) * 10) / 10;
        cadenceDisplay = `${perMin.toLocaleString('fr-FR')} / min`;
      } else {
        const perHour = Math.round((totalScans / (spanMinutes / 60)) * 10) / 10;
        cadenceDisplay = `${perHour.toLocaleString('fr-FR')} / h`;
      }
    }

    // Répartition des statuts pour le graphique SVG
    const statusSlices: StatusSlice[] = [
      {
        id: 'match',
        label: 'Conforme',
        count: conformingRefs,
        percent: totalRefs > 0 ? Math.round((conformingRefs / totalRefs) * 1000) / 10 : 0,
        cssColor: 'var(--app-success)',
        textClass: 'text-success',
      },
      {
        id: 'shortage',
        label: 'Manquant',
        count: shortageRefs,
        percent: totalRefs > 0 ? Math.round((shortageRefs / totalRefs) * 1000) / 10 : 0,
        cssColor: 'var(--app-danger)',
        textClass: 'text-danger',
      },
      {
        id: 'surplus',
        label: 'Surplus',
        count: surplusRefs,
        percent: totalRefs > 0 ? Math.round((surplusRefs / totalRefs) * 1000) / 10 : 0,
        cssColor: 'var(--app-secondary)',
        textClass: 'text-secondary',
      },
      {
        id: 'uncounted',
        label: 'Non compté',
        count: uncountedRefs,
        percent: totalRefs > 0 ? Math.round((uncountedRefs / totalRefs) * 1000) / 10 : 0,
        cssColor: 'var(--app-warning)',
        textClass: 'text-warning',
      },
    ];

    // Progression par zone / emplacement
    const zoneProgress: ZoneProgress[] = Array.from(zoneMap.entries())
      .map(([zone, z]) => ({
        zone,
        total: z.total,
        counted: z.counted,
        variances: z.variances,
        percent: z.total > 0 ? Math.round((z.counted / z.total) * 100) : 0,
      }))
      .sort((a, b) => {
        if (a.zone === 'SANS ZONE') return 1;
        if (b.zone === 'SANS ZONE') return -1;
        return a.zone.localeCompare(b.zone, 'fr');
      });

    // Top 5 des écarts critiques par valeur absolue
    const topCriticalVariances = consolidated
      .filter((row) => row.quantite_comptee > 0 && row.ecart !== 0)
      .sort((a, b) => {
        const diff = Math.abs(b.ecart) - Math.abs(a.ecart);
        if (diff !== 0) return diff;
        return a.reference.code_article.localeCompare(b.reference.code_article, 'fr');
      })
      .slice(0, 5);

    const recentScans = sortedEntries.slice(0, 6);

    return {
      totalRefs,
      totalBarcodes,
      countedRefs,
      conformingRefs,
      shortageRefs,
      surplusRefs,
      uncountedRefs,
      varianceRefs,
      progressPct,
      compliancePct,
      totalScans,
      totalUnits,
      latestEntry,
      cadenceDisplay,
      statusSlices,
      zoneProgress,
      topCriticalVariances,
      recentScans,
    };
  }, [references, barcodes, entries, consolidated]);

  // Géométrie du graphique anneau SVG (rayon 46, circonférence 2 * PI * 46)
  const donutRadius = 46;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const donutSegments = useMemo(() => {
    if (analytics.totalRefs === 0) return [];
    let accumulatedLength = 0;
    return analytics.statusSlices
      .filter((s) => s.count > 0)
      .map((slice) => {
        const segmentLength = (slice.count / analytics.totalRefs) * donutCircumference;
        const dashOffset = -accumulatedLength;
        accumulatedLength += segmentLength;
        return {
          ...slice,
          segmentLength,
          dashOffset,
        };
      });
  }, [analytics.statusSlices, analytics.totalRefs, donutCircumference]);

  return (
    <div className="space-y-6">
      {/* En-tête synthétique & actions rapides */}
      <section className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink">Tableau de bord</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span className="font-mono tabular-nums">
              {analytics.totalRefs.toLocaleString('fr-FR')} référence
              {analytics.totalRefs > 1 ? 's' : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {analytics.totalBarcodes.toLocaleString('fr-FR')} code
              {analytics.totalBarcodes > 1 ? 's' : ''}-barres
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {analytics.totalScans.toLocaleString('fr-FR')} saisie
              {analytics.totalScans > 1 ? 's' : ''}
            </span>
            {session.activeEmplacement && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Emplacement actif :{' '}
                  <span className="font-mono font-semibold text-primary">
                    {session.activeEmplacement}
                  </span>
                </span>
              </>
            )}
            {backendStatus && backendStatus.mode !== 'checking' && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    backendStatus.mode === 'api'
                      ? 'font-medium text-success tabular-nums'
                      : 'font-medium text-warning'
                  }
                >
                  {backendStatus.mode === 'api' && backendStatus.summary
                    ? `SQLite : ${backendStatus.summary.inventory_entries_count.toLocaleString('fr-FR')} saisie(s) · ${backendStatus.summary.total_quantite_comptee.toLocaleString('fr-FR')} u.`
                    : backendStatus.mode === 'api'
                    ? 'Connecté API'
                    : 'Mode local'}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onViewAllVariances}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BarChart3 className="w-4 h-4 text-primary shrink-0" />
            <span>Voir tous les écarts</span>
          </button>
          <button
            type="button"
            onClick={onLaunchScan}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Barcode className="w-4 h-4 shrink-0" />
            <span>Lancer un scan</span>
          </button>
        </div>
      </section>

      {/* 1. 4 cartes KPI */}
      <section
        aria-label="Indicateurs clés de l'inventaire"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        {/* KPI 1 : Avancement de l'inventaire */}
        <article className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-ink-muted">
              Avancement de l’inventaire
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="text-2xl font-bold font-mono tabular-nums text-ink">
                {analytics.progressPct.toLocaleString('fr-FR')} %
              </span>
              <span className="text-xs font-mono tabular-nums text-ink-muted">
                {analytics.countedRefs.toLocaleString('fr-FR')} /{' '}
                {analytics.totalRefs.toLocaleString('fr-FR')} réf.
              </span>
            </div>
          </div>

          <div
            className="h-1.5 w-full bg-surface-subtle rounded-full overflow-hidden"
            role="progressbar"
            aria-valuenow={Math.round(analytics.progressPct)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Progression du comptage"
          >
            <div
              className="h-full bg-primary transition-[width] duration-200"
              style={{ width: `${Math.min(100, Math.max(0, analytics.progressPct))}%` }}
            />
          </div>
        </article>

        {/* KPI 2 : Taux de conformité */}
        <article className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-ink-muted">Taux de conformité</div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span
                className={`text-2xl font-bold font-mono tabular-nums ${
                  analytics.compliancePct === null
                    ? 'text-ink-muted'
                    : analytics.compliancePct >= 90
                    ? 'text-success'
                    : analytics.compliancePct >= 70
                    ? 'text-warning'
                    : 'text-danger'
                }`}
              >
                {analytics.compliancePct === null
                  ? '—'
                  : `${analytics.compliancePct.toLocaleString('fr-FR')} %`}
              </span>
              <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            </div>
          </div>
          <div className="text-xs text-ink-muted font-mono tabular-nums">
            {analytics.countedRefs > 0
              ? `${analytics.conformingRefs.toLocaleString('fr-FR')} / ${analytics.countedRefs.toLocaleString('fr-FR')} compté(s) à écart = 0`
              : 'Aucun article compté'}
          </div>
        </article>

        {/* KPI 3 : Références en écart */}
        <article className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-ink-muted">Références en écart</div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span
                className={`text-2xl font-bold font-mono tabular-nums ${
                  analytics.varianceRefs > 0 ? 'text-warning' : 'text-ink'
                }`}
              >
                {analytics.varianceRefs.toLocaleString('fr-FR')}
              </span>
              <AlertTriangle
                className={`w-4 h-4 shrink-0 ${
                  analytics.varianceRefs > 0 ? 'text-warning' : 'text-ink-muted'
                }`}
              />
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
            <span className="text-danger font-semibold">
              {analytics.shortageRefs.toLocaleString('fr-FR')} manquant
              {analytics.shortageRefs > 1 ? 's' : ''}
            </span>
            <span className="text-ink-muted" aria-hidden="true">
              ·
            </span>
            <span className="text-secondary font-semibold">
              {analytics.surplusRefs.toLocaleString('fr-FR')} surplus
            </span>
          </div>
        </article>

        {/* KPI 4 : Cadence de scan */}
        <article className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-ink-muted">Cadence de scan</div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="text-2xl font-bold font-mono tabular-nums text-primary">
                {analytics.cadenceDisplay}
              </span>
              <span className="text-xs font-mono tabular-nums text-ink-muted">
                {analytics.totalScans.toLocaleString('fr-FR')} scan
                {analytics.totalScans > 1 ? 's' : ''} ·{' '}
                {analytics.totalUnits.toLocaleString('fr-FR')} u.
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-ink-muted">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate font-mono tabular-nums">
              {analytics.latestEntry
                ? `Dernier : ${formatTimestampCompact(analytics.latestEntry.timestamp)}`
                : 'Aucun scan enregistré'}
            </span>
          </div>
        </article>
      </section>

      {/* 2. 2 blocs de synthèse visuelle */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Bloc gauche : Répartition des statuts */}
        <div className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-hairline">
            <h2 className="text-sm font-semibold text-ink">Répartition des statuts</h2>
            <span className="text-xs font-mono tabular-nums text-ink-muted">
              {analytics.totalRefs.toLocaleString('fr-FR')} référence
              {analytics.totalRefs > 1 ? 's' : ''}
            </span>
          </div>

          {analytics.totalRefs === 0 ? (
            <div className="py-8 text-center text-xs text-ink-muted">
              Aucune référence en base. Depuis « Base de données », importez un fichier stock pour visualiser la répartition.
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-center gap-6 py-1">
              <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
                <svg
                  viewBox="0 0 120 120"
                  className="w-32 h-32 -rotate-90"
                  role="img"
                  aria-label="Graphique de répartition des statuts d'inventaire"
                >
                  <circle
                    cx="60"
                    cy="60"
                    r={donutRadius}
                    fill="none"
                    stroke="var(--app-surface-subtle)"
                    strokeWidth="12"
                  />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.id}
                      cx="60"
                      cy="60"
                      r={donutRadius}
                      fill="none"
                      stroke={seg.cssColor}
                      strokeWidth="12"
                      strokeDasharray={`${seg.segmentLength} ${donutCircumference}`}
                      strokeDashoffset={seg.dashOffset}
                    />
                  ))}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
                  <span className="text-lg font-bold font-mono tabular-nums text-ink leading-none">
                    {analytics.progressPct.toLocaleString('fr-FR')}%
                  </span>
                  <span className="text-[11px] text-ink-muted mt-1">compté</span>
                </div>
              </div>

              <div className="flex-1 w-full divide-y divide-border-hairline/70">
                {analytics.statusSlices.map((slice) => (
                  <div
                    key={slice.id}
                    className="py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: slice.cssColor }}
                        aria-hidden="true"
                      />
                      <span className="font-medium text-ink">{slice.label}</span>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums shrink-0">
                      <span className={`font-semibold ${slice.textClass}`}>
                        {slice.count.toLocaleString('fr-FR')}
                      </span>
                      <span className="text-ink-muted w-12 text-right">
                        {slice.percent.toLocaleString('fr-FR')} %
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Bloc droit : Progression par zone / emplacement */}
        <div className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-hairline">
            <h2 className="text-sm font-semibold text-ink">
              Progression par zone / emplacement
            </h2>
            <span className="text-xs font-mono tabular-nums text-ink-muted">
              {analytics.zoneProgress.length} zone
              {analytics.zoneProgress.length > 1 ? 's' : ''}
            </span>
          </div>

          {analytics.zoneProgress.length === 0 ? (
            <div className="py-8 text-center text-xs text-ink-muted">
              Aucune zone définie dans le référentiel.
            </div>
          ) : (
            <div className="space-y-3 max-h-52 overflow-y-auto pr-1 [scrollbar-gutter:stable]">
              {analytics.zoneProgress.map((item) => (
                <div key={item.zone} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-semibold text-ink">
                        {item.zone === 'SANS ZONE' ? 'Sans zone' : `Zone ${item.zone}`}
                      </span>
                      {item.variances > 0 && (
                        <span className="text-warning font-mono tabular-nums">
                          · {item.variances} écart{item.variances > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                    <div className="font-mono tabular-nums text-ink-muted shrink-0">
                      <span className="text-ink font-semibold">
                        {item.counted.toLocaleString('fr-FR')}
                      </span>
                      /{item.total.toLocaleString('fr-FR')} ({item.percent}%)
                    </div>
                  </div>
                  <svg
                    width="100%"
                    height="7"
                    className="block rounded-xs overflow-hidden"
                    role="img"
                    aria-label={`Progression zone ${item.zone} : ${item.percent}%`}
                  >
                    <rect
                      x="0"
                      y="0"
                      width="100%"
                      height="7"
                      rx="2"
                      fill="var(--app-surface-subtle)"
                    />
                    {item.percent > 0 && (
                      <rect
                        x="0"
                        y="0"
                        width={`${item.percent}%`}
                        height="7"
                        rx="2"
                        fill="var(--app-primary)"
                      />
                    )}
                  </svg>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 3. 2 panneaux inférieurs */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Panneau inférieur gauche : Top 5 des écarts critiques */}
        <div className="bg-surface border border-border-hairline rounded-lg overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-border-hairline flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-ink">
              Top 5 des écarts critiques
            </h2>
            <button
              type="button"
              onClick={onViewAllVariances}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Voir tout</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {analytics.topCriticalVariances.length === 0 ? (
            <div className="px-5 py-10 text-center space-y-2">
              <p className="text-xs font-medium text-ink">
                Aucun écart critique enregistré
              </p>
              <p className="text-xs text-ink-muted">
                Les écarts détectés après comptage apparaîtront ici par ordre de gravité.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border-hairline bg-surface-subtle/60 text-ink-muted">
                    <th scope="col" className="py-2 px-4 whitespace-nowrap">
                      Article
                    </th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">
                      Zone
                    </th>
                    <th scope="col" className="py-2 px-3 text-right whitespace-nowrap">
                      Théo. / Compté
                    </th>
                    <th scope="col" className="py-2 px-4 text-right whitespace-nowrap">
                      Écart
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline/70">
                  {analytics.topCriticalVariances.map((row) => {
                    const isShortage = row.ecart < 0;
                    const loc =
                      row.emplacements_scannes[0] ||
                      row.reference.emplacement_defaut ||
                      '—';
                    return (
                      <tr
                        key={row.reference.id}
                        className="hover:bg-surface-subtle/50 transition-colors"
                      >
                        <td className="py-2.5 px-4 max-w-[210px]">
                          <div className="font-mono font-semibold text-primary whitespace-nowrap">
                            {row.reference.code_article}
                          </div>
                          <div
                            className="text-ink-muted truncate"
                            title={row.reference.designation}
                          >
                            {row.reference.designation}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-ink-muted whitespace-nowrap">
                          {loc}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-ink">
                          {row.reference.stock_theorique} /{' '}
                          <span className="font-semibold">{row.quantite_comptee}</span>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <span
                            className={`font-mono tabular-nums font-semibold ${
                              isShortage ? 'text-danger' : 'text-secondary'
                            }`}
                          >
                            {row.ecart > 0 ? `+${row.ecart}` : row.ecart}
                          </span>
                          <div
                            className={`text-[11px] ${
                              isShortage ? 'text-danger' : 'text-secondary'
                            }`}
                          >
                            {isShortage ? 'Manquant' : 'Surplus'}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Panneau inférieur droit : Derniers scans enregistrés */}
        <div className="bg-surface border border-border-hairline rounded-lg overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-border-hairline flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-ink">
              Derniers scans enregistrés
            </h2>
            <button
              type="button"
              onClick={onLaunchScan}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Ouvrir Saisie Douchette</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {analytics.recentScans.length === 0 ? (
            <div className="px-5 py-10 text-center space-y-2">
              <p className="text-xs font-medium text-ink">
                Aucun scan enregistré dans cette session
              </p>
              <p className="text-xs text-ink-muted">
                Passez en Saisie Douchette pour scanner des articles ou des codes-barres.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border-hairline bg-surface-subtle/60 text-ink-muted">
                    <th scope="col" className="py-2 px-4 whitespace-nowrap">
                      Heure
                    </th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">
                      Emplacement
                    </th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">
                      Article / Code scanné
                    </th>
                    <th scope="col" className="py-2 px-4 text-right whitespace-nowrap">
                      Qté
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline/70">
                  {analytics.recentScans.map((entry) => (
                    <tr
                      key={entry.id}
                      className="hover:bg-surface-subtle/50 transition-colors"
                    >
                      <td className="py-2.5 px-4 font-mono tabular-nums text-ink-muted whitespace-nowrap">
                        {formatTimestampCompact(entry.timestamp)}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-ink whitespace-nowrap">
                        {entry.emplacement}
                      </td>
                      <td className="py-2.5 px-3 max-w-[210px]">
                        <div className="font-mono font-semibold text-primary whitespace-nowrap">
                          {entry.code_article}
                        </div>
                        <div
                          className="text-ink-muted truncate"
                          title={`${entry.designation} (${entry.barcode_scanned})`}
                        >
                          {entry.barcode_scanned !== entry.code_article ? (
                            <>
                              <span className="font-mono">{entry.barcode_scanned}</span> ·{' '}
                              {entry.designation}
                            </>
                          ) : (
                            entry.designation
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-ink whitespace-nowrap">
                        +{entry.quantite}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
