/**
 * @fileoverview Client HTTP typé pour les endpoints FastAPI (`/api/health`, `/api/summary`, `/api/scans`).
 * Gère les délais d'expiration, la détection d'indisponibilité réseau (pour repli local)
 * et la normalisation des données retournées par SQLite.
 */

import {
  ApiCatalogResponse,
  ApiCatalogSyncPayload,
  ApiHealthResponse,
  ApiScanCreatePayload,
  ApiScanUpdatePayload,
  ApiSummaryResponse,
  DatabaseBackupPayload,
  InventoryEntry,
  ProductBarcode,
  StockReference,
} from '../types/inventory';
import { normalizeCode, roundQty } from '../utils/codeUtils';

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_SCAN_PAGE_LIMIT = 1000;

/**
 * Erreur levée lorsque le serveur FastAPI est injoignable (réseau, timeout, 5xx ou mode `file://`).
 */
export class ApiUnreachableError extends Error {
  readonly status?: number;

  constructor(message = 'API FastAPI injoignable.', status?: number) {
    super(message);
    this.name = 'ApiUnreachableError';
    this.status = status;
  }
}

/**
 * Erreur HTTP applicative retournée par FastAPI (ex. 404, 422).
 */
export class ApiHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

/** Réponse de `POST /api/database/reset` après vidage transactionnel des tables SQLite. */
export interface ApiResetDatabaseResponse {
  ok: boolean;
  deleted: {
    inventory_entries: number;
    product_barcodes: number;
    stock_references: number;
  };
}

/** Compteurs d'une restauration/import SQLite par table (`/api/database/import`). */
export interface ApiDatabaseImportTableCounts {
  created: number;
  updated: number;
  ignored: number;
}

/** Réponse de `POST /api/database/import` après fusion ou remplacement transactionnel. */
export interface ApiDatabaseImportResponse {
  ok: boolean;
  mode: 'merge' | 'replace';
  counts: {
    stock_references: ApiDatabaseImportTableCounts;
    product_barcodes: ApiDatabaseImportTableCounts;
    inventory_entries: ApiDatabaseImportTableCounts;
  };
  warnings: string[];
  deleted?: {
    inventory_entries: number;
    product_barcodes: number;
    stock_references: number;
  };
}

/** Réponse de `GET /api/printers` listant les imprimantes Windows disponibles. */
export interface ApiPrintersResponse {
  printers: string[];
  default_printer: string | null;
}

/** Charge utile de `POST /api/labels/print` pour une impression directe RAW/ZPL. */
export interface ApiLabelPrintRequest {
  reference: string;
  designation: string;
  emplacement: string;
  stock_theo: number;
  barcodes: string[];
  active_emplacement: string | null;
  session?: {
    active_emplacement: string;
    sound_enabled: boolean;
    lock_focus: boolean;
  } | null;
  printer: string;
  label_format: string;
  barcode_type: string;
  transport?: 'auto' | 'spooler' | 'raw' | 'tcp' | 'usb';
  tcp_host?: string | null;
  tcp_port?: number | null;
  usb_device?: string | null;
  timeout?: number | null;
  zpl: string;
}

/** Réponse de `POST /api/labels/print` après envoi direct à l'imprimante. */
export interface ApiLabelPrintResponse {
  ok: boolean;
  transport: string;
  printer: string;
  bytes_sent: number;
  reference?: string;
  message?: string;
}

function getApiBaseUrl(): string {
  const configured =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_API_BASE_URL === 'string'
      ? import.meta.env.VITE_API_BASE_URL.trim()
      : '';
  return configured.replace(/\/+$/, '');
}

function isFileProtocolWithoutBase(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.location.protocol === 'file:' &&
    getApiBaseUrl() === ''
  );
}

function normalizeEntryFromApi(raw: InventoryEntry): InventoryEntry {
  return {
    id: String(raw.id),
    emplacement: normalizeCode(raw.emplacement || '') || 'NON DÉFINI',
    ref_id: String(raw.ref_id),
    code_article: normalizeCode(raw.code_article || ''),
    designation: String(raw.designation || ''),
    barcode_scanned: normalizeCode(raw.barcode_scanned || ''),
    quantite: roundQty(Number(raw.quantite)),
    timestamp: String(raw.timestamp),
  };
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  if (isFileProtocolWithoutBase()) {
    throw new ApiUnreachableError('Mode fichier local sans serveur API.');
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const url = `${getApiBaseUrl()}${path}`;

  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });

    if (response.status >= 500) {
      let detail = `Erreur serveur FastAPI (${response.status}).`;
      const errorContentType = response.headers.get('content-type') ?? '';
      if (errorContentType.includes('application/json')) {
        try {
          const body = (await response.json()) as { detail?: unknown };
          if (typeof body.detail === 'string' && body.detail.trim()) {
            detail = body.detail;
          }
        } catch {
          // Ignore le corps non JSON et conserve le message générique.
        }
      }
      throw new ApiUnreachableError(detail, response.status);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');

    if (!response.ok) {
      let detail = `Erreur HTTP ${response.status}`;
      if (isJson) {
        try {
          const body = (await response.json()) as { detail?: unknown };
          if (typeof body.detail === 'string' && body.detail.trim()) {
            detail = body.detail;
          }
        } catch {
          // Ignore JSON parse error on error response
        }
      }
      throw new ApiHttpError(response.status, detail);
    }

    if (!isJson) {
      throw new ApiUnreachableError('Réponse non-JSON reçue pour un endpoint /api.');
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiUnreachableError || error instanceof ApiHttpError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiUnreachableError('Délai de connexion à l’API FastAPI dépassé.');
    }
    throw new ApiUnreachableError(
      error instanceof Error && error.message
        ? error.message
        : 'Impossible de joindre l’API FastAPI.'
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export const apiClient = {
  /** Vérifie la disponibilité de l'API FastAPI et de SQLite (`GET /api/health`). */
  async checkHealth(): Promise<ApiHealthResponse> {
    const data = await requestJson<ApiHealthResponse>('/api/health', { method: 'GET' });
    if (!data || data.status !== 'ok') {
      throw new ApiUnreachableError('État de santé FastAPI invalide.');
    }
    return data;
  },

  /** Liste les imprimantes Windows et l'imprimante par défaut (`GET /api/printers`). */
  async getPrinters(): Promise<ApiPrintersResponse> {
    const raw = await requestJson<ApiPrintersResponse>(
      '/api/printers',
      { method: 'GET' },
      15000
    );
    const seen = new Set<string>();
    const printers: string[] = [];
    for (const candidate of Array.isArray(raw?.printers) ? raw.printers : []) {
      if (typeof candidate !== 'string') continue;
      const name = candidate.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      printers.push(name);
    }
    const defaultCandidate =
      typeof raw?.default_printer === 'string' ? raw.default_printer.trim() : '';
    return {
      printers,
      default_printer: defaultCandidate || null,
    };
  },

  /**
   * Imprime directement une étiquette ZPL sans boîte de dialogue navigateur
   * (`POST /api/labels/print` — RAW/TCP/USB ou spooler Windows/Zebra).
   */
  async printLabel(payload: ApiLabelPrintRequest): Promise<ApiLabelPrintResponse> {
    const raw = await requestJson<ApiLabelPrintResponse>(
      '/api/labels/print',
      { method: 'POST', body: JSON.stringify(payload) },
      20000
    );
    return {
      ok: raw?.ok !== false,
      transport: typeof raw?.transport === 'string' ? raw.transport : '',
      printer: typeof raw?.printer === 'string' ? raw.printer : '',
      bytes_sent: Number.isFinite(Number(raw?.bytes_sent)) ? Number(raw.bytes_sent) : 0,
      reference: typeof raw?.reference === 'string' ? raw.reference : undefined,
      message: typeof raw?.message === 'string' ? raw.message : undefined,
    };
  },

  /** Lit les statistiques agrégées SQLite (`GET /api/summary`). */
  async getSummary(): Promise<ApiSummaryResponse> {
    return requestJson<ApiSummaryResponse>('/api/summary', { method: 'GET' });
  },

  /** Charge les références et codes-barres stockés dans SQLite (`GET /api/catalog`). */
  async getCatalog(): Promise<ApiCatalogResponse> {
    const raw = await requestJson<ApiCatalogResponse>('/api/catalog', { method: 'GET' });
    return {
      references: (raw.references ?? []).map((r: StockReference) => ({
        ...r,
        code_article: normalizeCode(r.code_article || ''),
        emplacement_defaut: normalizeCode(r.emplacement_defaut || ''),
        stock_theorique: roundQty(Number(r.stock_theorique ?? 0)),
      })),
      barcodes: (raw.barcodes ?? []).map((b: ProductBarcode) => ({
        ...b,
        code_article: normalizeCode(b.code_article || ''),
        barcode: normalizeCode(b.barcode || ''),
        quantite_colis: roundQty(Number(b.quantite_colis ?? 1)),
        ...(b.emplacement ? { emplacement: normalizeCode(b.emplacement) } : {}),
      })),
    };
  },

  /** Synchronise le catalogue articles et codes-barres vers SQLite (`POST /api/catalog/sync`). */
  async syncCatalog(payload: ApiCatalogSyncPayload): Promise<ApiCatalogResponse> {
    return requestJson<ApiCatalogResponse>('/api/catalog/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, 10000);
  },

  /**
   * Supprime une référence article et ses codes-barres/saisies associés en cascade
   * (`DELETE /api/references/{id}`).
   */
  async deleteReference(referenceId: string): Promise<{ ok: boolean; deleted_id: string }> {
    return requestJson<{ ok: boolean; deleted_id: string }>(
      `/api/references/${encodeURIComponent(referenceId)}`,
      { method: 'DELETE' }
    );
  },

  /** Liste une page de saisies depuis SQLite (`GET /api/scans`). */
  async listScans(params?: {
    limit?: number;
    offset?: number;
    code_article?: string;
    emplacement?: string;
  }): Promise<InventoryEntry[]> {
    const search = new URLSearchParams();
    if (params?.limit !== undefined) search.set('limit', String(params.limit));
    if (params?.offset !== undefined) search.set('offset', String(params.offset));
    if (params?.code_article) search.set('code_article', normalizeCode(params.code_article));
    if (params?.emplacement) search.set('emplacement', normalizeCode(params.emplacement));

    const query = search.toString();
    const path = query ? `/api/scans?${query}` : '/api/scans';
    const rows = await requestJson<InventoryEntry[]>(path, { method: 'GET' });
    return rows.map(normalizeEntryFromApi);
  },

  /** Charge l'intégralité des saisies persistées dans SQLite par pages de 1000. */
  async listAllScans(): Promise<InventoryEntry[]> {
    const all: InventoryEntry[] = [];
    let offset = 0;

    while (true) {
      const batch = await this.listScans({
        limit: MAX_SCAN_PAGE_LIMIT,
        offset,
      });
      all.push(...batch);
      if (batch.length < MAX_SCAN_PAGE_LIMIT) {
        break;
      }
      offset += MAX_SCAN_PAGE_LIMIT;
    }

    return all;
  },

  /** Enregistre ou met à jour sur place une saisie dans SQLite (`POST /api/scans`). */
  async createScan(payload: ApiScanCreatePayload): Promise<InventoryEntry> {
    const entry = await requestJson<InventoryEntry>('/api/scans', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return normalizeEntryFromApi(entry);
  },

  /** Met à jour sur place la quantité et/ou l'emplacement d'une saisie (`PATCH /api/scans/{id}`). */
  async updateScan(entryId: string, payload: ApiScanUpdatePayload): Promise<InventoryEntry> {
    const entry = await requestJson<InventoryEntry>(
      `/api/scans/${encodeURIComponent(entryId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
    return normalizeEntryFromApi(entry);
  },

  /** Supprime une saisie dans SQLite (`DELETE /api/scans/{id}`). */
  async deleteScan(entryId: string): Promise<{ ok: boolean; deleted_id: string }> {
    return requestJson<{ ok: boolean; deleted_id: string }>(
      `/api/scans/${encodeURIComponent(entryId)}`,
      { method: 'DELETE' }
    );
  },

  /**
   * Vide intégralement `inventory_entries`, `product_barcodes` et `stock_references`
   * dans une transaction SQLite unique (`POST /api/database/reset`).
   */
  async resetDatabase(): Promise<ApiResetDatabaseResponse> {
    return requestJson<ApiResetDatabaseResponse>(
      '/api/database/reset',
      { method: 'POST' },
      10000
    );
  },

  /** Exporte l'intégralité des trois tables SQLite (`GET /api/database/export`). */
  async exportDatabase(): Promise<DatabaseBackupPayload> {
    return requestJson<DatabaseBackupPayload>(
      '/api/database/export',
      { method: 'GET' },
      15000
    );
  },

  /**
   * Restaure une sauvegarde JSON complète dans SQLite (`POST /api/database/import`).
   * `merge` conserve l'existant, `replace` remplace atomiquement les trois tables.
   */
  async importDatabase(
    payload: DatabaseBackupPayload,
    mode: 'merge' | 'replace' = 'merge'
  ): Promise<ApiDatabaseImportResponse> {
    return requestJson<ApiDatabaseImportResponse>(
      '/api/database/import',
      {
        method: 'POST',
        body: JSON.stringify({ mode, payload }),
      },
      30000
    );
  },
};
