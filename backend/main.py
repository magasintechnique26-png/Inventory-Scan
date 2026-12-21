"""Point d'entrée FastAPI pour Inventory-Scan (API REST + service statique frontend)."""

from __future__ import annotations

from contextlib import asynccontextmanager
import os
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import uvicorn

from backend.db import (
    checkpoint_db,
    delete_scan_entry,
    export_database,
    get_connection,
    get_data_dir,
    get_db_path,
    get_frontend_dir,
    get_summary,
    import_database,
    init_db,
    list_product_barcodes,
    list_scans,
    list_stock_references,
    record_scan,
    reset_all_tables,
    sync_catalog,
    update_scan_entry,
    utc_now_iso,
)


class ScanCreateRequest(BaseModel):
    """Charge utile pour l'enregistrement ou la mise à jour sur place d'un scan."""

    code: str | None = Field(default=None, description="Trame scannée (CODE ou CODE@QTE).")
    ref_id: str | None = Field(default=None, description="Identifiant de référence cible.")
    code_article: str | None = Field(default=None, description="Code article cible.")
    barcode_scanned: str | None = Field(default=None, description="Code brut scanné.")
    quantite: float | None = Field(default=None, gt=0, description="Quantité comptée (> 0).")
    emplacement: str | None = Field(default=None, description="Emplacement effectif.")
    id: str | None = Field(default=None, description="ID existant pour mise à jour sur place.")
    timestamp: str | None = Field(default=None, description="Horodatage ISO 8601 optionnel.")


class ScanUpdateRequest(BaseModel):
    """Charge utile pour la mise à jour partielle sur place d'une saisie existante."""

    quantite: float | None = Field(default=None, gt=0, description="Nouvelle quantité (> 0).")
    emplacement: str | None = Field(default=None, min_length=1, description="Nouvel emplacement.")


class CatalogReferenceItem(BaseModel):
    """Référence article synchronisée vers SQLite."""

    id: str | None = Field(default=None)
    code_article: str = Field(..., min_length=1)
    designation: str = Field(default="")
    emplacement_defaut: str = Field(default="")
    stock_theorique: float = Field(default=0.0, ge=0)
    updated_at: str | None = Field(default=None)


class CatalogBarcodeItem(BaseModel):
    """Code-barres produit synchronisé vers SQLite."""

    id: str | None = Field(default=None)
    ref_id: str | None = Field(default=None)
    code_article: str = Field(default="")
    barcode: str = Field(..., min_length=1)
    quantite_colis: float = Field(default=1.0, gt=0)
    emplacement: str | None = Field(default=None)
    updated_at: str | None = Field(default=None)


class CatalogSyncRequest(BaseModel):
    """Charge utile pour synchroniser les tables `stock_references` et `product_barcodes`."""

    references: list[CatalogReferenceItem] = Field(default_factory=list)
    barcodes: list[CatalogBarcodeItem] = Field(default_factory=list)
    replace: bool = Field(default=False)


class DatabaseImportRequest(BaseModel):
    """Sauvegarde JSON complète et mode de restauration SQLite."""

    mode: Literal["merge", "replace"] = Field(
        default="merge",
        description="`merge` conserve l'existant, `replace` remplace les trois tables.",
    )
    payload: dict[str, Any] = Field(
        ...,
        description="Objet JSON `schemaVersion: 1` contenant les trois tables relationnelles.",
    )


def _format_printer_response(
    raw_printers: Any,
    raw_default: Any = None,
) -> dict[str, Any]:
    """Normalise la liste d'imprimantes et l'imprimante par défaut."""
    candidates: list[Any]
    if isinstance(raw_printers, str):
        candidates = [raw_printers]
    elif isinstance(raw_printers, (list, tuple)):
        candidates = list(raw_printers)
    else:
        candidates = []

    printers: list[str] = []
    seen: set[str] = set()
    for entry in candidates:
        name = ""
        if isinstance(entry, str):
            name = entry.strip()
        elif isinstance(entry, dict):
            for key in ("Name", "name", "pPrinterName"):
                value = entry.get(key)
                if isinstance(value, str) and value.strip():
                    name = value.strip()
                    break
        if name and name not in seen:
            seen.add(name)
            printers.append(name)

    default_printer: str | None = None
    if isinstance(raw_default, str) and raw_default.strip():
        default_name = raw_default.strip()
        canonical = {name.lower(): name for name in printers}
        default_printer = canonical.get(default_name.lower())
    return {"printers": printers, "default_printer": default_printer}


def _list_printers_with_powershell() -> dict[str, Any] | None:
    """Interroge les imprimantes Windows via PowerShell (`Get-Printer`)."""
    import json
    import platform
    import shutil
    import subprocess

    if platform.system() != "Windows":
        return None

    powershell = (
        shutil.which("powershell.exe")
        or shutil.which("powershell")
        or shutil.which("pwsh")
    )
    if not powershell:
        return None

    script = (
        "$ErrorActionPreference = 'Stop'; "
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$names = @(Get-Printer | ForEach-Object { $_.Name }); "
        "$defaultName = $null; "
        "try { "
        "$def = Get-CimInstance Win32_Printer -ErrorAction Stop | "
        "Where-Object { $_.Default -eq $true } | Select-Object -First 1; "
        "if ($null -ne $def) { $defaultName = [string]$def.Name } "
        "} catch { "
        "try { "
        "$def = Get-WmiObject Win32_Printer -ErrorAction SilentlyContinue | "
        "Where-Object { $_.Default -eq $true } | Select-Object -First 1; "
        "if ($null -ne $def) { $defaultName = [string]$def.Name } "
        "} catch {} "
        "}; "
        "[pscustomobject]@{ printers = $names; default_printer = $defaultName } | "
        "ConvertTo-Json -Compress -Depth 3"
    )
    run_kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "timeout": 8,
        "check": False,
    }
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        run_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    try:
        completed = subprocess.run(
            [
                powershell,
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                script,
            ],
            **run_kwargs,
        )
    except Exception:
        return None

    if completed.returncode != 0 or not completed.stdout.strip():
        return None
    payload_text = completed.stdout.lstrip("\ufeff").strip()
    try:
        parsed = json.loads(payload_text)
    except Exception:
        return None
    if isinstance(parsed, list):
        return _format_printer_response(parsed)
    if isinstance(parsed, dict):
        return _format_printer_response(
            parsed.get("printers"),
            parsed.get("default_printer"),
        )
    return None


def _list_printers_with_win32print() -> dict[str, Any] | None:
    """Repli de liste d'imprimantes via `win32print` si PowerShell échoue."""
    try:
        import win32print  # type: ignore[import-not-found]
    except Exception:
        return None

    printers: list[str] = []
    default_printer: str | None = None
    try:
        flags = getattr(win32print, "PRINTER_ENUM_LOCAL", 0) | getattr(
            win32print, "PRINTER_ENUM_CONNECTIONS", 0
        )
        entries = win32print.EnumPrinters(flags, None, 2)
        for entry in entries or []:
            name = None
            if isinstance(entry, dict):
                name = entry.get("pPrinterName") or entry.get("Name")
            elif hasattr(entry, "pPrinterName"):
                name = getattr(entry, "pPrinterName")
            elif isinstance(entry, (list, tuple)):
                if len(entry) > 1 and isinstance(entry[1], str):
                    name = entry[1]
                elif len(entry) > 2 and isinstance(entry[2], str):
                    name = entry[2]
            if isinstance(name, str) and name.strip():
                printers.append(name.strip())
        try:
            default_printer = win32print.GetDefaultPrinter()
        except Exception:
            default_printer = None
    except Exception:
        return None
    return _format_printer_response(printers, default_printer)


def list_windows_printers() -> dict[str, Any]:
    """Liste les imprimantes Windows disponibles avec un repli propre sans erreur."""
    for provider in (_list_printers_with_powershell, _list_printers_with_win32print):
        try:
            result = provider()
        except Exception:
            result = None
        if result is not None:
            return result
    return {"printers": [], "default_printer": None}


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Initialise la base SQLite locale dans `data/` au démarrage et valide le WAL à l'arrêt."""
    init_db()
    try:
        yield
    finally:
        checkpoint_db()


app = FastAPI(
    title="Inventory-Scan Local API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    """Vérifie la disponibilité de l'API, de la base SQLite et du build frontend."""
    db_path = get_db_path()
    frontend_dir = get_frontend_dir()
    with get_connection(db_path) as conn:
        conn.execute("SELECT 1").fetchone()

    return {
        "status": "ok",
        "db_path": str(db_path),
        "data_dir": str(get_data_dir()),
        "frontend_available": (frontend_dir / "index.html").is_file(),
        "timestamp": utc_now_iso(),
    }


@app.get("/api/printers")
def read_printers() -> dict[str, Any]:
    """Liste les imprimantes Windows disponibles et l'imprimante par défaut."""
    return list_windows_printers()


@app.get("/api/summary")
def read_summary() -> dict[str, Any]:
    """Retourne les compteurs et agrégats globaux de la base d'inventaire."""
    return get_summary()


@app.get("/api/catalog")
def read_catalog() -> dict[str, Any]:
    """Retourne l'ensemble des références articles et codes-barres stockés dans SQLite."""
    return {
        "references": list_stock_references(limit=100_000, offset=0),
        "barcodes": list_product_barcodes(limit=200_000, offset=0),
    }


@app.post("/api/catalog/sync")
def sync_catalog_endpoint(payload: CatalogSyncRequest) -> dict[str, Any]:
    """Synchronise le catalogue articles et codes-barres dans SQLite."""
    try:
        result = sync_catalog(
            references=[r.model_dump() for r in payload.references],
            barcodes=[b.model_dump() for b in payload.barcodes],
            replace=payload.replace,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
    return result


@app.get("/api/database/export")
def export_database_endpoint() -> dict[str, Any]:
    """Exporte l'intégralité des trois tables SQLite avec métadonnées de version et horodatage."""
    return export_database()


@app.post("/api/database/import")
def import_database_endpoint(request: DatabaseImportRequest) -> dict[str, Any]:
    """Restaure une sauvegarde JSON complète dans SQLite (`merge` ou `replace`)."""
    try:
        return import_database(request.payload, mode=request.mode)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc


@app.post("/api/database/reset")
def reset_database_endpoint() -> dict[str, Any]:
    """Vide intégralement les tables SQLite dans une transaction sûre (réinitialisation à blanc)."""
    return reset_all_tables()


@app.post("/api/shutdown")
def shutdown_backend() -> dict[str, Any]:
    """Valide toutes les écritures SQLite (WAL checkpoint) et demande l'arrêt propre du serveur."""
    checkpoint_db()
    server = getattr(app.state, "uvicorn_server", None)
    if server is not None:
        server.should_exit = True
    return {
        "ok": True,
        "flushed": True,
        "db_path": str(get_db_path()),
        "timestamp": utc_now_iso(),
    }


@app.get("/api/scans")
def read_scans(
    limit: int = Query(default=100, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    code_article: str | None = Query(default=None),
    emplacement: str | None = Query(default=None),
) -> list[dict[str, Any]]:
    """Liste les saisies d'inventaire triées de la plus récente à la plus ancienne."""
    return list_scans(
        limit=limit,
        offset=offset,
        code_article=code_article,
        emplacement=emplacement,
    )


@app.post("/api/scans")
def create_or_update_scan(
    payload: ScanCreateRequest,
    response: Response,
) -> dict[str, Any]:
    """Enregistre un nouveau scan (dont trame `CODE@QTE`) ou met à jour sur place."""
    try:
        entry, created = record_scan(
            code=payload.code,
            ref_id=payload.ref_id,
            code_article=payload.code_article,
            barcode_scanned=payload.barcode_scanned,
            quantite=payload.quantite,
            emplacement=payload.emplacement,
            entry_id=payload.id,
            timestamp=payload.timestamp,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    response.status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
    return entry


@app.patch("/api/scans/{entry_id}")
def patch_scan(entry_id: str, payload: ScanUpdateRequest) -> dict[str, Any]:
    """Met à jour sur place la quantité et/ou l'emplacement d'une saisie."""
    try:
        updated = update_scan_entry(
            entry_id=entry_id,
            quantite=payload.quantite,
            emplacement=payload.emplacement,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Saisie '{entry_id}' introuvable.",
        )
    return updated


@app.delete("/api/scans/{entry_id}")
def remove_scan(entry_id: str) -> dict[str, Any]:
    """Supprime une saisie d'inventaire par son identifiant."""
    deleted = delete_scan_entry(entry_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Saisie '{entry_id}' introuvable.",
        )
    return {"ok": True, "deleted_id": entry_id}


_frontend_assets = get_frontend_dir() / "assets"
if _frontend_assets.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_frontend_assets)), name="frontend-assets")


@app.get("/{full_path:path}", include_in_schema=False)
def serve_frontend(full_path: str) -> Response:
    """Sert les fichiers statiques compilés (`dist/`) avec repli SPA sur `index.html`."""
    clean_path = full_path.lstrip("/")
    if clean_path == "api" or clean_path.startswith("api/"):
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"detail": "Endpoint API introuvable."},
        )

    frontend_dir = get_frontend_dir().resolve()
    index_file = frontend_dir / "index.html"

    if clean_path:
        candidate = (frontend_dir / clean_path).resolve()
        if not candidate.is_relative_to(frontend_dir):
            return JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={"detail": "Accès interdit."},
            )
        if candidate.is_file():
            return FileResponse(candidate)

    if index_file.is_file():
        return FileResponse(index_file)

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={
            "detail": "Frontend statique indisponible (dist/index.html introuvable). Exécutez 'npm run build'."
        },
    )


if __name__ == "__main__":
    host = os.environ.get("INVENTORY_HOST", "127.0.0.1")
    port = int(os.environ.get("INVENTORY_PORT", "8010"))
    config = uvicorn.Config(app, host=host, port=port)
    server = uvicorn.Server(config)
    app.state.uvicorn_server = server
    server.run()
