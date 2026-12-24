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
    delete_stock_reference,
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


class LabelPrintRequest(BaseModel):
    """Charge utile pour l'impression directe d'une étiquette Zebra (flux ZPL)."""

    reference: str = Field(default="", description="Code article de la référence à imprimer.")
    designation: str = Field(default="", description="Désignation de la référence.")
    emplacement: str = Field(default="", description="Emplacement de la référence.")
    stock_theo: float = Field(default=0.0, description="Stock théorique de la référence.")
    barcodes: list[str] = Field(default_factory=list, description="Codes-barres associés.")
    active_emplacement: str | None = Field(
        default=None, description="Emplacement actif de la session de scan."
    )
    session: dict[str, Any] | None = Field(
        default=None, description="Configuration de session transmise par le frontend."
    )
    printer: str | None = Field(default=None, description="Imprimante Windows/Zebra cible.")
    label_format: str | None = Field(default=None, description="Format d'étiquette enregistré.")
    barcode_type: str | None = Field(default=None, description="Type de code-barres enregistré.")
    transport: Literal["auto", "spooler", "raw", "tcp", "usb"] = Field(
        default="auto", description="Canal d'envoi direct RAW vers l'imprimante."
    )
    tcp_host: str | None = Field(default=None, description="Hôte TCP/IP de l'imprimante.")
    tcp_port: int | None = Field(default=None, ge=1, le=65535, description="Port RAW TCP.")
    usb_device: str | None = Field(default=None, description="Chemin du périphérique USB.")
    timeout: float | None = Field(default=None, gt=0, le=30, description="Délai d'envoi en secondes.")
    zpl: str = Field(..., min_length=1, description="Flux ZPL II complet à envoyer.")


class LabelPrintError(RuntimeError):
    """Erreur applicative d'impression directe avec code HTTP associé."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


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


def _first_env_value(*names: str) -> str:
    """Retourne la première variable d'environnement non vide parmi `names`."""
    for name in names:
        value = os.environ.get(name)
        if value and value.strip():
            return value.strip()
    return ""


def _parse_tcp_printer_endpoint(value: str) -> tuple[str, int] | None:
    """Extrait `(hôte, port)` d'une imprimante déclarée `tcp://`, `socket://` ou `raw://`."""
    raw = value.strip()
    lower = raw.lower()
    for prefix in ("tcp://", "socket://", "raw://"):
        if lower.startswith(prefix):
            raw = raw[len(prefix) :].split("/", 1)[0]
            break
    else:
        return None
    if not raw:
        return None
    if raw.startswith("[") and "]" in raw:
        host, _, rest = raw[1:].partition("]")
        if rest.startswith(":") and rest[1:].isdigit():
            return host, int(rest[1:])
        return host, 9100
    if ":" in raw:
        host, port_text = raw.rsplit(":", 1)
        if host and port_text.isdigit():
            return host, int(port_text)
    return raw, 9100


def _resolve_label_print_target(payload: LabelPrintRequest) -> dict[str, Any]:
    """Détermine le canal direct (TCP, USB ou spooler RAW) et la cible d'impression."""
    requested = (payload.transport or "auto").strip().lower()
    configured_transport = _first_env_value("INVENTORY_PRINTER_TRANSPORT").lower()
    if requested == "auto" and configured_transport in {"spooler", "raw", "tcp", "usb"}:
        requested = configured_transport

    printer = (payload.printer or "").strip() or _first_env_value(
        "INVENTORY_PRINTER_NAME", "INVENTORY_PRINTER"
    )
    host = (payload.tcp_host or "").strip() or _first_env_value(
        "INVENTORY_PRINTER_TCP_HOST", "INVENTORY_PRINTER_HOST"
    )
    usb_device = (payload.usb_device or "").strip() or _first_env_value(
        "INVENTORY_PRINTER_USB", "INVENTORY_PRINTER_USB_DEVICE"
    )
    parsed_endpoint = _parse_tcp_printer_endpoint(printer)

    env_port_text = _first_env_value("INVENTORY_PRINTER_PORT", "INVENTORY_PRINTER_TCP_PORT")
    if payload.tcp_port is not None:
        port = payload.tcp_port
    elif env_port_text.isdigit():
        port = int(env_port_text)
    elif parsed_endpoint is not None:
        port = parsed_endpoint[1]
    else:
        port = 9100

    timeout_text = _first_env_value("INVENTORY_PRINTER_TIMEOUT")
    try:
        env_timeout = float(timeout_text) if timeout_text else 5.0
    except ValueError:
        env_timeout = 5.0
    timeout = payload.timeout if payload.timeout is not None else env_timeout
    timeout = max(0.5, min(30.0, float(timeout)))

    if requested == "raw":
        requested = "spooler"
    if requested == "auto":
        if parsed_endpoint is not None or host:
            requested = "tcp"
        elif usb_device:
            requested = "usb"
        else:
            requested = "spooler"

    if requested == "tcp":
        if not host and parsed_endpoint is not None:
            host = parsed_endpoint[0]
        if not host:
            raise LabelPrintError(
                "Hôte TCP de l'imprimante non configuré (champ tcp_host ou variable "
                "INVENTORY_PRINTER_TCP_HOST).",
                status_code=503,
            )
        return {
            "transport": "tcp",
            "host": host,
            "port": port,
            "timeout": timeout,
        }

    if requested == "usb":
        if not usb_device:
            raise LabelPrintError(
                "Périphérique USB non configuré (champ usb_device ou variable "
                "INVENTORY_PRINTER_USB).",
                status_code=503,
            )
        return {
            "transport": "usb",
            "device": usb_device,
            "timeout": timeout,
        }

    import platform

    if not printer:
        detected = list_windows_printers()
        printer = (
            detected.get("default_printer")
            or (detected.get("printers") or [""])[0]
            or ""
        )
    if not printer and platform.system() == "Windows":
        raise LabelPrintError(
            "Aucune imprimante configurée. Sélectionnez une imprimante dans "
            "« Impression Étiquettes Zebra » ou renseignez INVENTORY_PRINTER_NAME.",
            status_code=503,
        )
    return {
        "transport": "spooler",
        "printer": printer,
        "timeout": timeout,
    }


def _print_raw_tcp(host: str, port: int, data: bytes, timeout: float) -> None:
    """Envoie un flux RAW (ZPL) directement sur le port TCP/IP d'une imprimante."""
    import socket

    try:
        with socket.create_connection((host, port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(data)
    except OSError as exc:
        raise LabelPrintError(
            f"Imprimante TCP {host}:{port} injoignable ({exc})."
        ) from exc


def _print_raw_usb(device: str, data: bytes, timeout: float) -> None:
    """Écrit un flux RAW directement sur un périphérique USB configuré."""
    del timeout
    try:
        with open(device, "wb", buffering=0) as handle:
            handle.write(data)
    except OSError as exc:
        raise LabelPrintError(
            f"Envoi USB vers '{device}' impossible ({exc})."
        ) from exc


def _print_raw_windows_spooler(printer_name: str, data: bytes, job_name: str) -> None:
    """Imprime un flux RAW via le spooler Windows (`winspool.drv`)."""
    import ctypes
    from ctypes import wintypes

    class DOC_INFO_1W(ctypes.Structure):
        _fields_ = [
            ("pDocName", wintypes.LPWSTR),
            ("pOutputFile", wintypes.LPWSTR),
            ("pDatatype", wintypes.LPWSTR),
        ]

    winspool = ctypes.WinDLL("winspool.drv", use_last_error=True)

    open_printer = winspool.OpenPrinterW
    open_printer.argtypes = [
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.HANDLE),
        wintypes.LPVOID,
    ]
    open_printer.restype = wintypes.BOOL

    close_printer = winspool.ClosePrinter
    close_printer.argtypes = [wintypes.HANDLE]
    close_printer.restype = wintypes.BOOL

    start_doc = winspool.StartDocPrinterW
    start_doc.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.POINTER(DOC_INFO_1W),
    ]
    start_doc.restype = wintypes.DWORD

    end_doc = winspool.EndDocPrinter
    end_doc.argtypes = [wintypes.HANDLE]
    end_doc.restype = wintypes.BOOL

    start_page = winspool.StartPagePrinter
    start_page.argtypes = [wintypes.HANDLE]
    start_page.restype = wintypes.BOOL

    end_page = winspool.EndPagePrinter
    end_page.argtypes = [wintypes.HANDLE]
    end_page.restype = wintypes.BOOL

    write_printer = winspool.WritePrinter
    write_printer.argtypes = [
        wintypes.HANDLE,
        wintypes.LPVOID,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    ]
    write_printer.restype = wintypes.BOOL

    def spool_error(action: str) -> LabelPrintError:
        code = ctypes.get_last_error()
        detail = ctypes.FormatError(code).strip() if code else "erreur inconnue"
        return LabelPrintError(
            f"{action} impossible pour '{printer_name}' ({detail})."
        )

    handle = wintypes.HANDLE()
    if not open_printer(printer_name, ctypes.byref(handle), None):
        raise spool_error("Ouverture de l'imprimante")
    try:
        doc_info = DOC_INFO_1W(job_name[:240], None, "RAW")
        job_id = start_doc(handle, 1, ctypes.byref(doc_info))
        if not job_id:
            raise spool_error("Démarrage du spool RAW")
        try:
            if not start_page(handle):
                raise spool_error("Démarrage de page RAW")
            try:
                buffer = ctypes.create_string_buffer(data, len(data))
                written = wintypes.DWORD(0)
                if not write_printer(handle, buffer, len(data), ctypes.byref(written)):
                    raise spool_error("Écriture RAW dans le spool")
                if written.value != len(data):
                    raise LabelPrintError(
                        f"Écriture RAW incomplète ({written.value}/{len(data)} octets)."
                    )
            finally:
                end_page(handle)
        finally:
            end_doc(handle)
    finally:
        close_printer(handle)


def _print_raw_spooler(printer_name: str, data: bytes, timeout: float) -> None:
    """Envoie un flux RAW via le spooler système (Windows ou CUPS/LPR)."""
    import platform

    if platform.system() == "Windows":
        _print_raw_windows_spooler(printer_name, data, "Etiquette Zebra")
        return

    import shutil
    import subprocess

    lp = shutil.which("lp")
    lpr = shutil.which("lpr")
    if lp:
        command = [lp]
        if printer_name:
            command.extend(["-d", printer_name])
        command.extend(["-o", "raw"])
    elif lpr:
        command = [lpr]
        if printer_name:
            command.extend(["-P", printer_name])
        command.append("-l")
    else:
        raise LabelPrintError(
            "Aucun spooler d'impression disponible (ni winspool, ni lp/lpr).",
            status_code=503,
        )
    try:
        completed = subprocess.run(
            command,
            input=data,
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except Exception as exc:
        raise LabelPrintError(f"Envoi au spooler impossible ({exc}).") from exc
    if completed.returncode != 0:
        stderr = (completed.stderr or b"").decode("utf-8", errors="replace").strip()
        raise LabelPrintError(
            f"Le spooler a refusé le job RAW{f' ({stderr})' if stderr else ''}."
        )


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


@app.post("/api/labels/print")
def print_label_endpoint(payload: LabelPrintRequest) -> dict[str, Any]:
    """Imprime directement une étiquette ZPL via TCP, USB ou spooler Windows/Zebra."""
    zpl_bytes = payload.zpl.encode("utf-8")
    if not zpl_bytes.strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Flux ZPL vide : aucune étiquette à imprimer.",
        )

    try:
        target = _resolve_label_print_target(payload)
        transport = target["transport"]
        if transport == "tcp":
            _print_raw_tcp(
                target["host"],
                target["port"],
                zpl_bytes,
                target["timeout"],
            )
            target_label = f"{target['host']}:{target['port']}"
        elif transport == "usb":
            _print_raw_usb(target["device"], zpl_bytes, target["timeout"])
            target_label = target["device"]
        else:
            _print_raw_spooler(target["printer"], zpl_bytes, target["timeout"])
            target_label = target["printer"] or "imprimante par défaut"
    except LabelPrintError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Envoi de l'étiquette vers l'imprimante impossible : {exc}",
        ) from exc

    reference = payload.reference.strip()
    message = (
        f"Étiquette {reference} envoyée vers {target_label} ({transport.upper()})."
        if reference
        else f"Étiquette envoyée vers {target_label} ({transport.upper()})."
    )
    return {
        "ok": True,
        "transport": transport,
        "printer": target_label,
        "bytes_sent": len(zpl_bytes),
        "reference": reference,
        "designation": payload.designation,
        "emplacement": payload.emplacement,
        "stock_theo": payload.stock_theo,
        "barcodes": payload.barcodes,
        "active_emplacement": payload.active_emplacement,
        "label_format": payload.label_format,
        "barcode_type": payload.barcode_type,
        "message": message,
    }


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


@app.delete("/api/references/{reference_id}")
def remove_reference(reference_id: str) -> dict[str, Any]:
    """Supprime une référence article et ses codes-barres/saisies en cascade SQLite."""
    if not delete_stock_reference(reference_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Référence '{reference_id}' introuvable.",
        )
    return {"ok": True, "deleted_id": reference_id}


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
