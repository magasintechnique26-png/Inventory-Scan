"""Couche d'accès aux données SQLite locale pour Inventory-Scan.

Gère la résolution des chemins (mode développement et mode packagé sans droits admin),
l'initialisation du schéma relationnel à trois tables (`stock_references`,
`product_barcodes`, `inventory_entries`) avec clés étrangères et mises à jour sur place.
"""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import sqlite3
import sys
from typing import Any, Iterator
import uuid

_STRICT_DECIMAL_RE = re.compile(r"^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$")


def get_app_dir() -> Path:
    """Retourne le répertoire racine de l'application (dev ou exécutable packagé)."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def get_data_dir() -> Path:
    """Retourne le dossier `data/` accessible en écriture à côté de l'application."""
    override = os.environ.get("INVENTORY_DATA_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve()
    return get_app_dir() / "data"


def get_db_path() -> Path:
    """Retourne le chemin complet vers le fichier SQLite `data/inventory.db`."""
    return get_data_dir() / "inventory.db"


def get_frontend_dir() -> Path:
    """Retourne le dossier contenant le build statique frontend (`dist/`)."""
    override = os.environ.get("INVENTORY_FRONTEND_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve()

    app_dir = get_app_dir()
    external = app_dir / "dist"
    if external.is_dir() and (external / "index.html").is_file():
        return external

    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            bundled = Path(meipass) / "dist"
            if bundled.exists():
                return bundled

    return external


def normalize_code(value: str) -> str:
    """Normalise un code métier (article, code-barres ou emplacement) en majuscules."""
    return value.strip().upper()


def round_qty(value: float) -> float:
    """Arrondit une quantité à 4 décimales et normalise `-0.0` en `0.0`."""
    rounded = round(float(value), 4)
    return 0.0 if rounded == 0 else rounded


def utc_now_iso() -> str:
    """Retourne l'horodatage UTC courant au format ISO 8601."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def generate_id(prefix: str) -> str:
    """Génère un identifiant technique préfixé (`ref_`, `bc_`, `ent_`)."""
    return f"{prefix}_{uuid.uuid4()}"


def parse_scan_trame(raw_input: str) -> tuple[str, float | None, str | None]:
    """Analyse une trame scannée pouvant contenir une quantité explicite (`CODE@QTE`).

    Retourne `(code_normalise, quantite_explicite, message_erreur)`.
    """
    trimmed = raw_input.strip()
    if not trimmed:
        return "", None, None

    at_index = trimmed.rfind("@")
    if at_index == -1:
        return normalize_code(trimmed), None, None

    code_part = normalize_code(trimmed[:at_index])
    qty_raw = trimmed[at_index + 1 :].strip()

    if not code_part:
        return "", None, f"Code article ou code-barres manquant avant '@' dans '{trimmed}'."
    if not qty_raw:
        return code_part, None, f"Quantité manquante après '@' dans '{trimmed}'."
    if not _STRICT_DECIMAL_RE.match(qty_raw):
        return code_part, None, f"Quantité invalide '{qty_raw}' dans '{trimmed}'."

    parsed = float(qty_raw.replace(",", "."))
    if parsed <= 0:
        return code_part, None, f"Quantité doit être strictement positive dans '{trimmed}'."

    rounded = round_qty(parsed)
    if rounded <= 0:
        return code_part, None, f"Quantité trop faible dans '{trimmed}' (arrondie à 0)."

    return code_part, rounded, None


@contextmanager
def get_connection(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    """Ouvre une connexion SQLite configurée (Row factory, FK, WAL) et gère la transaction."""
    resolved_path = db_path or get_db_path()
    resolved_path.parent.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(str(resolved_path), timeout=5.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def checkpoint_db(db_path: Path | None = None) -> None:
    """Force la validation du journal WAL dans le fichier SQLite principal."""
    resolved_path = db_path or get_db_path()
    if not resolved_path.exists():
        return
    conn = sqlite3.connect(str(resolved_path), timeout=5.0, check_same_thread=False)
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
        conn.commit()
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> Path:
    """Crée le dossier `data/` et initialise les tables relationnelles si absentes."""
    resolved_path = db_path or get_db_path()
    with get_connection(resolved_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS stock_references (
                id TEXT PRIMARY KEY,
                code_article TEXT NOT NULL UNIQUE,
                designation TEXT NOT NULL,
                emplacement_defaut TEXT NOT NULL DEFAULT '',
                stock_theorique REAL NOT NULL DEFAULT 0 CHECK (stock_theorique >= 0),
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS product_barcodes (
                id TEXT PRIMARY KEY,
                ref_id TEXT NOT NULL,
                code_article TEXT NOT NULL,
                barcode TEXT NOT NULL UNIQUE,
                quantite_colis REAL NOT NULL DEFAULT 1 CHECK (quantite_colis > 0),
                emplacement TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (ref_id)
                    REFERENCES stock_references(id)
                    ON UPDATE CASCADE
                    ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_product_barcodes_ref_id
                ON product_barcodes(ref_id);
            CREATE INDEX IF NOT EXISTS idx_product_barcodes_code_article
                ON product_barcodes(code_article);

            CREATE TABLE IF NOT EXISTS inventory_entries (
                id TEXT PRIMARY KEY,
                emplacement TEXT NOT NULL,
                ref_id TEXT NOT NULL,
                code_article TEXT NOT NULL,
                designation TEXT NOT NULL,
                barcode_scanned TEXT NOT NULL,
                quantite REAL NOT NULL CHECK (quantite > 0),
                timestamp TEXT NOT NULL,
                FOREIGN KEY (ref_id)
                    REFERENCES stock_references(id)
                    ON UPDATE CASCADE
                    ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_inventory_entries_ref_id
                ON inventory_entries(ref_id);
            CREATE INDEX IF NOT EXISTS idx_inventory_entries_timestamp
                ON inventory_entries(timestamp DESC);
            """
        )
    return resolved_path


def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    """Convertit un `sqlite3.Row` en dictionnaire Python standard."""
    return dict(row) if row is not None else None


def upsert_stock_reference(
    code_article: str,
    designation: str,
    emplacement_defaut: str = "",
    stock_theorique: float = 0.0,
    ref_id: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Crée ou met à jour sur place une référence article en préservant son `id` d'origine."""
    norm_code = normalize_code(code_article)
    if not norm_code:
        raise ValueError("Le code article ne peut pas être vide.")

    qty = round_qty(stock_theorique)
    if qty < 0:
        raise ValueError("Le stock théorique ne peut pas être négatif.")

    clean_designation = designation.strip() or norm_code
    norm_emplacement = normalize_code(emplacement_defaut)
    now = utc_now_iso()
    new_id = ref_id.strip() if ref_id and ref_id.strip() else generate_id("ref")

    with get_connection(db_path) as conn:
        conn.execute(
            """
            INSERT INTO stock_references (
                id, code_article, designation, emplacement_defaut, stock_theorique, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(code_article) DO UPDATE SET
                designation = excluded.designation,
                emplacement_defaut = excluded.emplacement_defaut,
                stock_theorique = excluded.stock_theorique,
                updated_at = excluded.updated_at
            """,
            (new_id, norm_code, clean_designation, norm_emplacement, qty, now),
        )
        row = conn.execute(
            "SELECT * FROM stock_references WHERE code_article = ?",
            (norm_code,),
        ).fetchone()
    assert row is not None
    return dict(row)


def get_stock_reference(
    ref_id: str | None = None,
    code_article: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    """Recherche une référence article par `id` ou par `code_article`."""
    if not ref_id and not code_article:
        return None
    with get_connection(db_path) as conn:
        if ref_id:
            row = conn.execute(
                "SELECT * FROM stock_references WHERE id = ?",
                (ref_id.strip(),),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM stock_references WHERE code_article = ?",
                (normalize_code(code_article or ""),),
            ).fetchone()
    return _row_to_dict(row)


def list_stock_references(
    limit: int = 100,
    offset: int = 0,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Retourne les références articles paginées par ordre alphabétique de code article."""
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM stock_references
            ORDER BY code_article ASC
            LIMIT ? OFFSET ?
            """,
            (limit, offset),
        ).fetchall()
    return [dict(r) for r in rows]


def delete_stock_reference(ref_id: str, db_path: Path | None = None) -> bool:
    """Supprime une référence article (et en cascade ses codes-barres et saisies)."""
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            "DELETE FROM stock_references WHERE id = ?",
            (ref_id.strip(),),
        )
    return cursor.rowcount > 0


def sync_catalog(
    references: list[dict[str, Any]],
    barcodes: list[dict[str, Any]] | None = None,
    *,
    replace: bool = False,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Synchronise en lot `stock_references` et `product_barcodes` dans SQLite.

    Préserve les identifiants existants sur place, normalise les codes en majuscules,
    arrondit les quantités à 4 décimales et respecte les contraintes de clés étrangères.
    """
    now = utc_now_iso()
    clean_refs: list[dict[str, Any]] = []
    seen_ref_codes: set[str] = set()

    for raw_ref in references:
        code_article = normalize_code(str(raw_ref.get("code_article", "")))
        if not code_article or code_article in seen_ref_codes:
            continue
        seen_ref_codes.add(code_article)

        raw_stock = float(raw_ref.get("stock_theorique", 0.0) or 0.0)
        stock_qty = round_qty(raw_stock)
        if stock_qty < 0:
            raise ValueError(f"Stock théorique négatif pour '{code_article}'.")

        raw_id = str(raw_ref.get("id") or "").strip()
        ref_id = raw_id or generate_id("ref")
        designation = str(raw_ref.get("designation") or "").strip() or code_article
        emplacement_defaut = normalize_code(str(raw_ref.get("emplacement_defaut") or ""))
        updated_at = str(raw_ref.get("updated_at") or "").strip() or now

        clean_refs.append(
            {
                "id": ref_id,
                "code_article": code_article,
                "designation": designation,
                "emplacement_defaut": emplacement_defaut,
                "stock_theorique": stock_qty,
                "updated_at": updated_at,
            }
        )

    with get_connection(db_path) as conn:
        if replace:
            conn.execute("DELETE FROM stock_references")

        id_by_input_id: dict[str, str] = {}
        id_by_code: dict[str, str] = {}

        for ref in clean_refs:
            conn.execute(
                """
                INSERT INTO stock_references (
                    id, code_article, designation, emplacement_defaut, stock_theorique, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(code_article) DO UPDATE SET
                    designation = excluded.designation,
                    emplacement_defaut = excluded.emplacement_defaut,
                    stock_theorique = excluded.stock_theorique,
                    updated_at = excluded.updated_at
                """,
                (
                    ref["id"],
                    ref["code_article"],
                    ref["designation"],
                    ref["emplacement_defaut"],
                    ref["stock_theorique"],
                    ref["updated_at"],
                ),
            )
            row = conn.execute(
                "SELECT id, code_article FROM stock_references WHERE code_article = ?",
                (ref["code_article"],),
            ).fetchone()
            assert row is not None
            canonical_id = str(row["id"])
            id_by_input_id[ref["id"]] = canonical_id
            id_by_code[ref["code_article"]] = canonical_id

        # Compléter la résolution avec les références déjà présentes en base
        for existing_row in conn.execute(
            "SELECT id, code_article FROM stock_references"
        ).fetchall():
            id_by_input_id.setdefault(str(existing_row["id"]), str(existing_row["id"]))
            id_by_code.setdefault(str(existing_row["code_article"]), str(existing_row["id"]))

        for raw_bc in barcodes or []:
            norm_bc = normalize_code(str(raw_bc.get("barcode") or ""))
            if not norm_bc:
                continue

            raw_ref_id = str(raw_bc.get("ref_id") or "").strip()
            raw_code = normalize_code(str(raw_bc.get("code_article") or ""))
            target_ref_id = id_by_input_id.get(raw_ref_id) or id_by_code.get(raw_code)
            if not target_ref_id:
                continue

            parent_row = conn.execute(
                "SELECT id, code_article FROM stock_references WHERE id = ?",
                (target_ref_id,),
            ).fetchone()
            if parent_row is None:
                continue

            qty_colis = round_qty(float(raw_bc.get("quantite_colis", 1.0) or 1.0))
            if qty_colis <= 0:
                qty_colis = 1.0

            raw_emp = raw_bc.get("emplacement")
            norm_emp = (
                normalize_code(str(raw_emp))
                if raw_emp is not None and str(raw_emp).strip()
                else None
            )
            bc_id = str(raw_bc.get("id") or "").strip() or generate_id("bc")
            bc_updated_at = str(raw_bc.get("updated_at") or "").strip() or now

            existing_bc = conn.execute(
                "SELECT id, ref_id FROM product_barcodes WHERE barcode = ?",
                (norm_bc,),
            ).fetchone()
            if existing_bc is not None and existing_bc["ref_id"] != parent_row["id"]:
                continue

            conn.execute(
                """
                INSERT INTO product_barcodes (
                    id, ref_id, code_article, barcode, quantite_colis, emplacement, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(barcode) DO UPDATE SET
                    code_article = excluded.code_article,
                    quantite_colis = excluded.quantite_colis,
                    emplacement = excluded.emplacement,
                    updated_at = excluded.updated_at
                """,
                (
                    bc_id,
                    parent_row["id"],
                    parent_row["code_article"],
                    norm_bc,
                    qty_colis,
                    norm_emp,
                    bc_updated_at,
                ),
            )

        all_refs = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM stock_references ORDER BY code_article ASC"
            ).fetchall()
        ]
        all_barcodes = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM product_barcodes ORDER BY barcode ASC"
            ).fetchall()
        ]

    return {
        "references": all_refs,
        "barcodes": all_barcodes,
    }


def _resolve_parent_reference(
    conn: sqlite3.Connection,
    ref_id: str | None,
    code_article: str | None,
) -> sqlite3.Row:
    """Résout la référence parente ou lève `LookupError` si introuvable."""
    row: sqlite3.Row | None = None
    if ref_id and ref_id.strip():
        row = conn.execute(
            "SELECT * FROM stock_references WHERE id = ?",
            (ref_id.strip(),),
        ).fetchone()
    elif code_article and code_article.strip():
        row = conn.execute(
            "SELECT * FROM stock_references WHERE code_article = ?",
            (normalize_code(code_article),),
        ).fetchone()

    if row is None:
        raise LookupError("Référence article parente introuvable pour ce code-barres.")
    return row


def upsert_product_barcode(
    barcode: str,
    ref_id: str | None = None,
    code_article: str | None = None,
    quantite_colis: float = 1.0,
    emplacement: str | None = None,
    barcode_id: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Ajoute ou met à jour sur place un code-barres rattaché à une référence existante."""
    norm_barcode = normalize_code(barcode)
    if not norm_barcode:
        raise ValueError("Le code-barres ne peut pas être vide.")

    qty_colis = round_qty(quantite_colis)
    if qty_colis <= 0:
        raise ValueError("La quantité par colis doit être strictement positive.")

    norm_emplacement = (
        normalize_code(emplacement)
        if emplacement is not None and emplacement.strip()
        else None
    )
    now = utc_now_iso()
    new_id = barcode_id.strip() if barcode_id and barcode_id.strip() else generate_id("bc")

    with get_connection(db_path) as conn:
        parent = _resolve_parent_reference(conn, ref_id, code_article)
        existing = conn.execute(
            "SELECT id, ref_id FROM product_barcodes WHERE barcode = ?",
            (norm_barcode,),
        ).fetchone()
        if existing is not None and existing["ref_id"] != parent["id"]:
            raise ValueError(
                f"Conflit : le code-barres '{norm_barcode}' est déjà attribué à une autre référence ({existing['ref_id']})."
            )

        conn.execute(
            """
            INSERT INTO product_barcodes (
                id, ref_id, code_article, barcode, quantite_colis, emplacement, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(barcode) DO UPDATE SET
                code_article = excluded.code_article,
                quantite_colis = excluded.quantite_colis,
                emplacement = excluded.emplacement,
                updated_at = excluded.updated_at
            """,
            (
                new_id,
                parent["id"],
                parent["code_article"],
                norm_barcode,
                qty_colis,
                norm_emplacement,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM product_barcodes WHERE barcode = ?",
            (norm_barcode,),
        ).fetchone()
    assert row is not None
    return dict(row)


def list_product_barcodes(
    ref_id: str | None = None,
    limit: int = 100,
    offset: int = 0,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Retourne les codes-barres enregistrés, éventuellement filtrés par `ref_id`."""
    with get_connection(db_path) as conn:
        if ref_id:
            rows = conn.execute(
                """
                SELECT * FROM product_barcodes
                WHERE ref_id = ?
                ORDER BY barcode ASC
                LIMIT ? OFFSET ?
                """,
                (ref_id.strip(), limit, offset),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM product_barcodes
                ORDER BY barcode ASC
                LIMIT ? OFFSET ?
                """,
                (limit, offset),
            ).fetchall()
    return [dict(r) for r in rows]


def delete_product_barcode(barcode_id: str, db_path: Path | None = None) -> bool:
    """Supprime un code-barres spécifique par son `id`."""
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            "DELETE FROM product_barcodes WHERE id = ?",
            (barcode_id.strip(),),
        )
    return cursor.rowcount > 0


def resolve_code(
    conn: sqlite3.Connection,
    raw_code: str,
) -> tuple[sqlite3.Row, sqlite3.Row | None] | None:
    """Résout un code scanné : priorité à `product_barcodes`, sinon `stock_references`."""
    norm = normalize_code(raw_code)
    if not norm:
        return None

    bc_row = conn.execute(
        "SELECT * FROM product_barcodes WHERE barcode = ?",
        (norm,),
    ).fetchone()
    if bc_row is not None:
        ref_row = conn.execute(
            "SELECT * FROM stock_references WHERE id = ?",
            (bc_row["ref_id"],),
        ).fetchone()
        if ref_row is not None:
            return ref_row, bc_row

    ref_row = conn.execute(
        "SELECT * FROM stock_references WHERE code_article = ?",
        (norm,),
    ).fetchone()
    if ref_row is not None:
        return ref_row, None

    return None


def record_scan(
    *,
    code: str | None = None,
    ref_id: str | None = None,
    code_article: str | None = None,
    barcode_scanned: str | None = None,
    quantite: float | None = None,
    emplacement: str | None = None,
    entry_id: str | None = None,
    timestamp: str | None = None,
    db_path: Path | None = None,
) -> tuple[dict[str, Any], bool]:
    """Enregistre un scan ou met à jour une saisie sur place si `entry_id` existe déjà.

    Supporte les trames `CODE@QTE`, la résolution par code-barres ou code article,
    ainsi que le rattachement direct par `ref_id`.
    Retourne `(entry_dict, created)`.
    """
    explicit_trame_qty: float | None = None
    parsed_code = ""

    if code is not None and code.strip():
        parsed_code, explicit_trame_qty, trame_error = parse_scan_trame(code)
        if trame_error:
            raise ValueError(trame_error)

    with get_connection(db_path) as conn:
        matched_barcode: sqlite3.Row | None = None
        ref_row: sqlite3.Row | None = None

        if parsed_code:
            resolved = resolve_code(conn, parsed_code)
            if resolved is not None:
                ref_row, matched_barcode = resolved
        elif ref_id and ref_id.strip():
            ref_row = conn.execute(
                "SELECT * FROM stock_references WHERE id = ?",
                (ref_id.strip(),),
            ).fetchone()
        elif code_article and code_article.strip():
            ref_row = conn.execute(
                "SELECT * FROM stock_references WHERE code_article = ?",
                (normalize_code(code_article),),
            ).fetchone()
        else:
            raise ValueError("Un code scanné, un ref_id ou un code_article est requis.")

        if ref_row is None:
            target_label = parsed_code or ref_id or code_article or ""
            raise LookupError(f"Référence introuvable pour '{target_label}'.")

        raw_qty = (
            quantite
            if quantite is not None
            else (
                explicit_trame_qty
                if explicit_trame_qty is not None
                else (matched_barcode["quantite_colis"] if matched_barcode is not None else 1.0)
            )
        )
        final_qty = round_qty(raw_qty)
        if final_qty <= 0:
            raise ValueError("La quantité doit être strictement supérieure à 0.")

        if emplacement is not None and emplacement.strip():
            final_emplacement = normalize_code(emplacement)
        elif matched_barcode is not None and matched_barcode["emplacement"]:
            final_emplacement = normalize_code(matched_barcode["emplacement"])
        elif ref_row["emplacement_defaut"]:
            final_emplacement = normalize_code(ref_row["emplacement_defaut"])
        else:
            final_emplacement = "NON DÉFINI"

        final_barcode = normalize_code(
            barcode_scanned
            or parsed_code
            or (matched_barcode["barcode"] if matched_barcode is not None else ref_row["code_article"])
        )
        final_timestamp = timestamp.strip() if timestamp and timestamp.strip() else utc_now_iso()
        clean_id = entry_id.strip() if entry_id and entry_id.strip() else generate_id("ent")

        existing = (
            conn.execute(
                "SELECT id FROM inventory_entries WHERE id = ?",
                (clean_id,),
            ).fetchone()
            if entry_id and entry_id.strip()
            else None
        )

        created = existing is None
        conn.execute(
            """
            INSERT INTO inventory_entries (
                id, emplacement, ref_id, code_article, designation,
                barcode_scanned, quantite, timestamp
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                emplacement = excluded.emplacement,
                ref_id = excluded.ref_id,
                code_article = excluded.code_article,
                designation = excluded.designation,
                barcode_scanned = excluded.barcode_scanned,
                quantite = excluded.quantite,
                timestamp = excluded.timestamp
            """,
            (
                clean_id,
                final_emplacement,
                ref_row["id"],
                ref_row["code_article"],
                ref_row["designation"],
                final_barcode,
                final_qty,
                final_timestamp,
            ),
        )
        row = conn.execute(
            "SELECT * FROM inventory_entries WHERE id = ?",
            (clean_id,),
        ).fetchone()
    assert row is not None
    return dict(row), created


def list_scans(
    limit: int = 100,
    offset: int = 0,
    code_article: str | None = None,
    emplacement: str | None = None,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Liste les saisies d'inventaire les plus récentes avec filtres optionnels."""
    clauses: list[str] = []
    params: list[Any] = []

    if code_article and code_article.strip():
        clauses.append("code_article = ?")
        params.append(normalize_code(code_article))
    if emplacement and emplacement.strip():
        clauses.append("emplacement = ?")
        params.append(normalize_code(emplacement))

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.extend([limit, offset])

    with get_connection(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM inventory_entries
            {where_sql}
            ORDER BY timestamp DESC, rowid DESC
            LIMIT ? OFFSET ?
            """,
            params,
        ).fetchall()
    return [dict(r) for r in rows]


def get_scan_entry(entry_id: str, db_path: Path | None = None) -> dict[str, Any] | None:
    """Retourne une saisie d'inventaire par son `id`."""
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM inventory_entries WHERE id = ?",
            (entry_id.strip(),),
        ).fetchone()
    return _row_to_dict(row)


def update_scan_entry(
    entry_id: str,
    quantite: float | None = None,
    emplacement: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    """Met à jour sur place la quantité et/ou l'emplacement d'une saisie existante."""
    clean_id = entry_id.strip()
    updates: list[str] = []
    params: list[Any] = []

    if quantite is not None:
        rounded = round_qty(quantite)
        if rounded <= 0:
            raise ValueError("La quantité doit être strictement supérieure à 0.")
        updates.append("quantite = ?")
        params.append(rounded)

    if emplacement is not None:
        clean_loc = normalize_code(emplacement)
        if not clean_loc:
            raise ValueError("L'emplacement ne peut pas être vide.")
        updates.append("emplacement = ?")
        params.append(clean_loc)

    if not updates:
        raise ValueError("Aucun champ à mettre à jour (quantite ou emplacement requis).")

    params.append(clean_id)
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            f"UPDATE inventory_entries SET {', '.join(updates)} WHERE id = ?",
            params,
        )
        if cursor.rowcount == 0:
            return None
        row = conn.execute(
            "SELECT * FROM inventory_entries WHERE id = ?",
            (clean_id,),
        ).fetchone()
    return _row_to_dict(row)


def delete_scan_entry(entry_id: str, db_path: Path | None = None) -> bool:
    """Supprime une saisie d'inventaire par son `id`."""
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            "DELETE FROM inventory_entries WHERE id = ?",
            (entry_id.strip(),),
        )
    return cursor.rowcount > 0


def get_summary(db_path: Path | None = None) -> dict[str, Any]:
    """Calcule les statistiques agrégées de la base locale."""
    with get_connection(db_path) as conn:
        ref_stats = conn.execute(
            """
            SELECT
                COUNT(*) AS stock_references_count,
                COALESCE(SUM(stock_theorique), 0.0) AS total_stock_theorique
            FROM stock_references
            """
        ).fetchone()
        bc_count = conn.execute(
            "SELECT COUNT(*) AS product_barcodes_count FROM product_barcodes"
        ).fetchone()
        entry_stats = conn.execute(
            """
            SELECT
                COUNT(*) AS inventory_entries_count,
                COALESCE(SUM(quantite), 0.0) AS total_quantite_comptee,
                COUNT(DISTINCT ref_id) AS references_counted_count,
                MAX(timestamp) AS last_scan_at
            FROM inventory_entries
            """
        ).fetchone()
        loc_stats = conn.execute(
            """
            SELECT COUNT(*) AS distinct_locations_count FROM (
                SELECT emplacement_defaut AS loc FROM stock_references WHERE emplacement_defaut != ''
                UNION
                SELECT emplacement AS loc FROM product_barcodes WHERE emplacement IS NOT NULL AND emplacement != ''
                UNION
                SELECT emplacement AS loc FROM inventory_entries WHERE emplacement != '' AND emplacement != 'NON DÉFINI'
            )
            """
        ).fetchone()

    return {
        "stock_references_count": int(ref_stats["stock_references_count"]),
        "product_barcodes_count": int(bc_count["product_barcodes_count"]),
        "inventory_entries_count": int(entry_stats["inventory_entries_count"]),
        "total_stock_theorique": round_qty(ref_stats["total_stock_theorique"]),
        "total_quantite_comptee": round_qty(entry_stats["total_quantite_comptee"]),
        "references_counted_count": int(entry_stats["references_counted_count"]),
        "distinct_locations_count": int(loc_stats["distinct_locations_count"]),
        "last_scan_at": entry_stats["last_scan_at"],
    }
