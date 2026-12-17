"""Tests de bout en bout du backend Inventory-Scan.

Couvre : initialisation SQLite, intégrité référentielle (clés étrangères,
cascade), upserts « sur place », API REST (health / summary / scans) et
service statique du frontend compilé.

Toutes les opérations utilisent ``INVENTORY_DATA_DIR`` pointant vers un
dossier temporaire (voir ``conftest.py``) : aucun fichier réel n'est modifié.
"""

from __future__ import annotations

from pathlib import Path
import sqlite3

import pytest

from backend import db
from backend.main import app  # noqa: F401  (importé pour valider le chargement du module)


# --------------------------------------------------------------------------- #
# 1. Initialisation de la base et résolution des chemins
# --------------------------------------------------------------------------- #

def test_init_db_respects_temp_data_dir(data_dir: Path) -> None:
    """init_db() doit créer le fichier SQLite dans le dossier temporaire demandé."""
    expected = data_dir / "inventory.db"
    assert expected.is_file()
    assert db.get_data_dir() == data_dir.resolve()
    assert db.get_db_path() == expected.resolve()


def test_init_db_creates_schema_and_is_idempotent(data_dir: Path) -> None:
    """Le schéma (tables + index) existe et init_db() peut être rejoué sans erreur."""
    db.init_db()  # deuxième appel : ne doit pas lever
    db.init_db()

    with db.get_connection() as conn:
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        indexes = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index'"
            )
        }
        assert {"stock_references", "product_barcodes", "inventory_entries"} <= tables
        assert "idx_product_barcodes_ref_id" in indexes
        assert "idx_product_barcodes_code_article" in indexes
        assert "idx_inventory_entries_ref_id" in indexes
        assert "idx_inventory_entries_timestamp" in indexes

        # Les contraintes CHECK sont appliquées.
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """
                INSERT INTO stock_references
                    (id, code_article, designation, emplacement_defaut, stock_theorique, updated_at)
                VALUES ('ref_neg', 'NEG', 'Negatif', '', -1, ?)
                """,
                (db.utc_now_iso(),),
            )


# --------------------------------------------------------------------------- #
# 2. Intégrité référentielle : clés étrangères et suppression en cascade
# --------------------------------------------------------------------------- #

def test_foreign_keys_are_enforced(data_dir: Path) -> None:
    """Une clé étrangère invalide (ref_id inexistant) doit être rejetée."""
    with db.get_connection() as conn:
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1

    with pytest.raises(sqlite3.IntegrityError):
        with db.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO product_barcodes
                    (id, ref_id, code_article, barcode, quantite_colis, updated_at)
                VALUES ('bc_orphan', 'ref_missing', 'GHOST', '000GHOST', 1, ?)
                """,
                (db.utc_now_iso(),),
            )


def test_delete_reference_cascades_barcodes_and_entries(data_dir: Path) -> None:
    """Supprimer une référence doit supprimer ses codes-barres et saisies (ON DELETE CASCADE)."""
    ref = db.upsert_stock_reference("CASCADE", "Article cascade", "LOC-C", 3)
    db.upsert_product_barcode("3760000000001", code_article="CASCADE", quantite_colis=2)
    entry, created = db.record_scan(code="3760000000001@4")
    assert created is True
    assert entry["ref_id"] == ref["id"]

    assert db.delete_stock_reference(ref["id"]) is True

    with db.get_connection() as conn:
        barcodes = conn.execute(
            "SELECT COUNT(*) FROM product_barcodes WHERE ref_id = ?", (ref["id"],)
        ).fetchone()[0]
        entries = conn.execute(
            "SELECT COUNT(*) FROM inventory_entries WHERE ref_id = ?", (ref["id"],)
        ).fetchone()[0]
    assert barcodes == 0
    assert entries == 0


# --------------------------------------------------------------------------- #
# 3. Upserts « sur place » (identifiants et lignes préservés)
# --------------------------------------------------------------------------- #

def test_upsert_stock_reference_updates_in_place(data_dir: Path) -> None:
    """Réappeler l'upsert sur le même code article conserve l'id d'origine."""
    first = db.upsert_stock_reference("ART-1", "Désignation 1", "LOC-1", 10)
    second = db.upsert_stock_reference("ART-1", "Désignation 2", "LOC-2", 25)

    assert second["id"] == first["id"]
    assert second["code_article"] == "ART-1"
    assert second["designation"] == "Désignation 2"
    assert second["emplacement_defaut"] == "LOC-2"
    assert second["stock_theorique"] == pytest.approx(25.0)

    all_refs = db.list_stock_references()
    assert len(all_refs) == 1  # aucun doublon


def test_upsert_product_barcode_updates_in_place(data_dir: Path) -> None:
    """Réappeler l'upsert sur le même code-barres conserve l'id et met à jour les champs."""
    db.upsert_stock_reference("ART-2", "Article 2", "LOC-2", 5)
    first = db.upsert_product_barcode("3760000000002", code_article="ART-2", quantite_colis=6)
    second = db.upsert_product_barcode(
        "3760000000002", code_article="ART-2", quantite_colis=12, emplacement="LOC-9"
    )

    assert second["id"] == first["id"]
    assert second["quantite_colis"] == pytest.approx(12.0)
    assert second["emplacement"] == "LOC-9"

    barcodes = db.list_product_barcodes()
    assert len(barcodes) == 1


def test_record_scan_updates_existing_entry_in_place(data_dir: Path) -> None:
    """record_scan() avec un entry_id existant met à jour la ligne sans en créer une nouvelle."""
    db.upsert_stock_reference("ART-3", "Article 3", "LOC-3", 0)
    first, created = db.record_scan(code_article="ART-3", quantite=2)
    assert created is True

    updated, created_again = db.record_scan(
        entry_id=first["id"], code_article="ART-3", quantite=7, emplacement="LOC-3B"
    )
    assert created_again is False
    assert updated["id"] == first["id"]
    assert updated["quantite"] == pytest.approx(7.0)
    assert updated["emplacement"] == "LOC-3B"
    assert len(db.list_scans()) == 1


def test_upsert_product_barcode_rejects_conflicting_reference(data_dir: Path) -> None:
    """Un code-barres déjà rattaché à une autre référence ne peut pas être réaffecté."""
    db.upsert_stock_reference("ART-A", "A", "", 0)
    db.upsert_stock_reference("ART-B", "B", "", 0)
    db.upsert_product_barcode("3760000000003", code_article="ART-A")

    with pytest.raises(ValueError):
        db.upsert_product_barcode("3760000000003", code_article="ART-B")


# --------------------------------------------------------------------------- #
# 4. Endpoint /api/health
# --------------------------------------------------------------------------- #

def test_health_endpoint(client, data_dir: Path) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200

    body = response.json()
    assert body["status"] == "ok"
    assert Path(body["db_path"]) == (data_dir / "inventory.db").resolve()
    assert Path(body["data_dir"]) == data_dir.resolve()
    assert body["frontend_available"] is True
    assert isinstance(body["timestamp"], str) and body["timestamp"]


# --------------------------------------------------------------------------- #
# 5. Endpoint /api/summary
# --------------------------------------------------------------------------- #

def test_summary_endpoint_empty(client) -> None:
    body = client.get("/api/summary").json()
    assert body == {
        "stock_references_count": 0,
        "product_barcodes_count": 0,
        "inventory_entries_count": 0,
        "total_stock_theorique": 0.0,
        "total_quantite_comptee": 0.0,
        "references_counted_count": 0,
        "distinct_locations_count": 0,
        "last_scan_at": None,
    }


def test_summary_endpoint_aggregates(client) -> None:
    db.upsert_stock_reference("ART-S1", "Article S1", "LOC-S1", 10)
    db.upsert_stock_reference("ART-S2", "Article S2", "LOC-S2", 5)
    db.upsert_product_barcode("3760000000010", code_article="ART-S1", quantite_colis=6)
    db.record_scan(code="3760000000010@2")

    body = client.get("/api/summary").json()
    assert body["stock_references_count"] == 2
    assert body["product_barcodes_count"] == 1
    assert body["inventory_entries_count"] == 1
    assert body["total_stock_theorique"] == pytest.approx(15.0)
    assert body["total_quantite_comptee"] == pytest.approx(2.0)
    assert body["references_counted_count"] == 1
    assert body["distinct_locations_count"] == 2  # LOC-S1 + LOC-S2
    assert body["last_scan_at"] is not None


# --------------------------------------------------------------------------- #
# 6. Endpoints /api/scans : POST / PATCH / DELETE et trame CODE@QTE
# --------------------------------------------------------------------------- #

@pytest.fixture
def seeded(data_dir: Path) -> dict:
    """Jeu de données minimal : une référence + un code-barres colisé."""
    ref = db.upsert_stock_reference("ART-API", "Article API", "LOC-API", 10)
    barcode = db.upsert_product_barcode(
        "3760000000020", code_article="ART-API", quantite_colis=6
    )
    return {"ref": ref, "barcode": barcode}


def test_scan_create_with_code_at_qte(client, seeded) -> None:
    """POST /api/scans avec une trame CODE@QTE crée la saisie avec la quantité explicite."""
    response = client.post("/api/scans", json={"code": "3760000000020@3"})
    assert response.status_code == 201

    body = response.json()
    assert body["quantite"] == pytest.approx(3.0)
    assert body["code_article"] == "ART-API"
    assert body["barcode_scanned"] == "3760000000020"
    assert body["emplacement"] == "LOC-API"  # emplacement par défaut de la référence
    assert body["id"].startswith("ent_")


def test_scan_create_uses_barcode_pack_quantity_by_default(client, seeded) -> None:
    """Sans quantité explicite, la quantité par colis du code-barres est utilisée."""
    response = client.post("/api/scans", json={"code": "3760000000020"})
    assert response.status_code == 201
    assert response.json()["quantite"] == pytest.approx(6.0)


def test_scan_create_explicit_quantity_overrides_trame(client, seeded) -> None:
    """Le champ `quantite` est prioritaire sur la quantité lue dans la trame."""
    response = client.post(
        "/api/scans", json={"code": "3760000000020@3", "quantite": 9}
    )
    assert response.status_code == 201
    assert response.json()["quantite"] == pytest.approx(9.0)


def test_scan_create_with_comma_decimal_trame(client, seeded) -> None:
    """Les décimales à virgule (CODE@2,5) sont acceptées."""
    response = client.post("/api/scans", json={"code": "3760000000020@2,5"})
    assert response.status_code == 201
    assert response.json()["quantite"] == pytest.approx(2.5)


def test_scan_create_by_code_article_defaults_quantity(client, seeded) -> None:
    """Un scan direct par code article sans code-barres compte 1 par défaut."""
    response = client.post("/api/scans", json={"code": "ART-API"})
    assert response.status_code == 201
    body = response.json()
    assert body["quantite"] == pytest.approx(1.0)
    assert body["barcode_scanned"] == "ART-API"


def test_scan_create_with_existing_id_updates_in_place(client, seeded) -> None:
    """POST avec un `id` existant renvoie 200 et met à jour la ligne (pas de doublon)."""
    created = client.post("/api/scans", json={"code": "3760000000020@1"}).json()
    assert len(db.list_scans()) == 1

    response = client.post(
        "/api/scans",
        json={"id": created["id"], "code": "3760000000020@4", "emplacement": "LOC-NEW"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == created["id"]
    assert body["quantite"] == pytest.approx(4.0)
    assert body["emplacement"] == "LOC-NEW"
    assert len(db.list_scans()) == 1


def test_scan_create_unknown_code_returns_404(client) -> None:
    response = client.post("/api/scans", json={"code": "CODE-INCONNU@2"})
    assert response.status_code == 404


def test_scan_create_invalid_trame_returns_422(client, seeded) -> None:
    for code in ("3760000000020@abc", "3760000000020@0", "3760000000020@", "@3"):
        response = client.post("/api/scans", json={"code": code})
        assert response.status_code == 422, code


def test_scan_create_without_target_returns_422(client) -> None:
    response = client.post("/api/scans", json={})
    assert response.status_code == 422


def test_scans_list_and_filters(client, seeded) -> None:
    client.post("/api/scans", json={"code": "3760000000020@2", "emplacement": "LOC-X"})
    client.post("/api/scans", json={"code": "ART-API", "quantite": 1})

    all_entries = client.get("/api/scans").json()
    assert len(all_entries) == 2

    by_article = client.get("/api/scans", params={"code_article": "art-api"}).json()
    assert len(by_article) == 2

    by_location = client.get("/api/scans", params={"emplacement": "loc-x"}).json()
    assert len(by_location) == 1
    assert by_location[0]["emplacement"] == "LOC-X"

    assert client.get("/api/scans", params={"limit": 0}).status_code == 422
    assert client.get("/api/scans", params={"limit": 1, "offset": 5}).json() == []


def test_scan_patch_and_delete_lifecycle(client, seeded) -> None:
    created = client.post("/api/scans", json={"code": "3760000000020@1"}).json()
    entry_id = created["id"]

    patched = client.patch(
        f"/api/scans/{entry_id}", json={"quantite": 8, "emplacement": "LOC-PATCH"}
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["quantite"] == pytest.approx(8.0)
    assert body["emplacement"] == "LOC-PATCH"

    # Mise à jour partielle : seul l'emplacement change.
    only_loc = client.patch(f"/api/scans/{entry_id}", json={"emplacement": "LOC-ONLY"})
    assert only_loc.status_code == 200
    assert only_loc.json()["quantite"] == pytest.approx(8.0)
    assert only_loc.json()["emplacement"] == "LOC-ONLY"

    deleted = client.delete(f"/api/scans/{entry_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True, "deleted_id": entry_id}

    assert client.get("/api/scans").json() == []
    assert client.delete(f"/api/scans/{entry_id}").status_code == 404


def test_scan_patch_validation_and_missing(client, seeded) -> None:
    created = client.post("/api/scans", json={"code": "3760000000020@1"}).json()

    assert (
        client.patch(f"/api/scans/{created['id']}", json={"quantite": 0}).status_code
        == 422
    )
    assert (
        client.patch(f"/api/scans/{created['id']}", json={"emplacement": ""}).status_code
        == 422
    )
    assert client.patch("/api/scans/ent_inexistant", json={"quantite": 2}).status_code == 404
    assert client.delete("/api/scans/ent_inexistant").status_code == 404


# --------------------------------------------------------------------------- #
# 7. Service statique du frontend compilé
# --------------------------------------------------------------------------- #

def test_static_root_serves_index(client, frontend_dir: Path) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    assert "Inventory-Scan" in response.text


def test_static_asset_is_served(client, frontend_dir: Path) -> None:
    response = client.get("/app.js")
    assert response.status_code == 200
    assert "javascript" in response.headers["content-type"]
    assert "inventory-scan" in response.text

    index_from_file = client.get("/index.html")
    assert index_from_file.status_code == 200
    assert "Inventory-Scan" in index_from_file.text


def test_static_spa_fallback_for_unknown_route(client, frontend_dir: Path) -> None:
    response = client.get("/scanner/route/inconnue")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    assert "Inventory-Scan" in response.text


def test_unknown_api_route_returns_json_404(client, frontend_dir: Path) -> None:
    response = client.get("/api/inexistant")
    assert response.status_code == 404
    assert response.json() == {"detail": "Endpoint API introuvable."}


def test_static_returns_503_when_frontend_missing(
    client, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    empty_dir = tmp_path / "frontend-vide"
    empty_dir.mkdir()
    monkeypatch.setenv("INVENTORY_FRONTEND_DIR", str(empty_dir))

    response = client.get("/")
    assert response.status_code == 503
    assert "dist/index.html" in response.json()["detail"]


def test_catalog_sync_and_scan_persistence(client, data_dir: Path) -> None:
    """POST /api/catalog/sync persiste les références/codes-barres et permet POST /api/scans."""
    sync_resp = client.post(
        "/api/catalog/sync",
        json={
            "references": [
                {
                    "id": "ref_sync_1",
                    "code_article": " art-sync ",
                    "designation": "Article synchronisé",
                    "emplacement_defaut": " zone-a ",
                    "stock_theorique": 12.34567,
                }
            ],
            "barcodes": [
                {
                    "id": "bc_sync_1",
                    "ref_id": "ref_sync_1",
                    "code_article": "art-sync",
                    "barcode": " 3769990001112 ",
                    "quantite_colis": 2.5,
                }
            ],
            "replace": False,
        },
    )
    assert sync_resp.status_code == 200
    synced = sync_resp.json()
    assert len(synced["references"]) == 1
    assert synced["references"][0]["code_article"] == "ART-SYNC"
    assert synced["references"][0]["stock_theorique"] == pytest.approx(12.3457)
    assert synced["barcodes"][0]["barcode"] == "3769990001112"

    scan_resp = client.post(
        "/api/scans",
        json={"code": "3769990001112@3,25"},
    )
    assert scan_resp.status_code == 201
    assert scan_resp.json()["quantite"] == pytest.approx(3.25)

    shutdown_resp = client.post("/api/shutdown")
    assert shutdown_resp.status_code == 200
    assert shutdown_resp.json()["ok"] is True
    assert shutdown_resp.json()["flushed"] is True

    catalog_resp = client.get("/api/catalog")
    assert catalog_resp.status_code == 200
    assert len(catalog_resp.json()["references"]) == 1
    assert len(catalog_resp.json()["barcodes"]) == 1


def test_database_reset_clears_all_tables_in_transaction(client, data_dir: Path) -> None:
    """POST /api/database/reset vide les 3 tables liées par clés étrangères sans erreur."""
    sync_resp = client.post(
        "/api/catalog/sync",
        json={
            "references": [
                {
                    "id": "ref_reset_1",
                    "code_article": "ART-RESET",
                    "designation": "Article à réinitialiser",
                    "emplacement_defaut": "ZONE-R",
                    "stock_theorique": 7,
                }
            ],
            "barcodes": [
                {
                    "id": "bc_reset_1",
                    "ref_id": "ref_reset_1",
                    "code_article": "ART-RESET",
                    "barcode": "3769990002229",
                    "quantite_colis": 2,
                }
            ],
            "replace": False,
        },
    )
    assert sync_resp.status_code == 200

    scan_resp = client.post("/api/scans", json={"code": "3769990002229@4"})
    assert scan_resp.status_code == 201

    reset_resp = client.post("/api/database/reset")
    assert reset_resp.status_code == 200
    assert reset_resp.json() == {
        "ok": True,
        "deleted": {
            "inventory_entries": 1,
            "product_barcodes": 1,
            "stock_references": 1,
        },
    }

    summary = client.get("/api/summary").json()
    assert summary["stock_references_count"] == 0
    assert summary["product_barcodes_count"] == 0
    assert summary["inventory_entries_count"] == 0
    assert summary["total_stock_theorique"] == 0
    assert summary["total_quantite_comptee"] == 0


def test_database_export_returns_all_tables_and_metadata(client) -> None:
    """GET /api/database/export expose les 3 tables liées et les métadonnées de sauvegarde."""
    sync_resp = client.post(
        "/api/catalog/sync",
        json={
            "references": [
                {
                    "id": "ref_exp_1",
                    "code_article": "ART-EXP",
                    "designation": "Article export",
                    "emplacement_defaut": "ZONE-E",
                    "stock_theorique": 15,
                }
            ],
            "barcodes": [
                {
                    "id": "bc_exp_1",
                    "ref_id": "ref_exp_1",
                    "code_article": "ART-EXP",
                    "barcode": "3769990003336",
                    "quantite_colis": 3,
                    "emplacement": "ZONE-E",
                }
            ],
            "replace": False,
        },
    )
    assert sync_resp.status_code == 200

    scan_resp = client.post(
        "/api/scans",
        json={
            "id": "ent_exp_1",
            "code": "3769990003336@6",
            "timestamp": "2026-05-01T09:00:00Z",
        },
    )
    assert scan_resp.status_code == 201

    export_resp = client.get("/api/database/export")
    assert export_resp.status_code == 200
    exported = export_resp.json()

    assert exported["schemaVersion"] == 1
    assert exported["app"] == "inventaire-douchette"
    assert isinstance(exported["exportedAt"], str) and exported["exportedAt"]
    assert exported["counts"] == {
        "stock_references": 1,
        "product_barcodes": 1,
        "inventory_entries": 1,
    }
    assert exported["tables"]["stock_references"] == [
        {
            "id": "ref_exp_1",
            "code_article": "ART-EXP",
            "designation": "Article export",
            "emplacement_defaut": "ZONE-E",
            "stock_theorique": 15.0,
            "updated_at": exported["tables"]["stock_references"][0]["updated_at"],
        }
    ]
    barcode = exported["tables"]["product_barcodes"][0]
    assert barcode["id"] == "bc_exp_1"
    assert barcode["ref_id"] == "ref_exp_1"
    assert barcode["barcode"] == "3769990003336"
    assert barcode["quantite_colis"] == pytest.approx(3.0)
    entry = exported["tables"]["inventory_entries"][0]
    assert entry["id"] == "ent_exp_1"
    assert entry["ref_id"] == "ref_exp_1"
    assert entry["code_article"] == "ART-EXP"
    assert entry["quantite"] == pytest.approx(6.0)
    assert entry["timestamp"] == "2026-05-01T09:00:00Z"


def test_database_import_replace_roundtrip_preserves_ids_and_history(client) -> None:
    """POST /api/database/import mode replace restaure à l'identique ids et historique."""
    assert client.post(
        "/api/catalog/sync",
        json={
            "references": [
                {
                    "id": "ref_hist_1",
                    "code_article": "ART-HIST",
                    "designation": "Article historique",
                    "emplacement_defaut": "ZONE-H",
                    "stock_theorique": 20,
                }
            ],
            "barcodes": [
                {
                    "id": "bc_hist_1",
                    "ref_id": "ref_hist_1",
                    "code_article": "ART-HIST",
                    "barcode": "3769990004443",
                    "quantite_colis": 2,
                }
            ],
            "replace": False,
        },
    ).status_code == 200
    for entry_id, timestamp, quantite in [
        ("ent_hist_1", "2026-05-01T08:00:00Z", 2),
        ("ent_hist_2", "2026-05-01T09:30:00Z", 4),
    ]:
        scan = client.post(
            "/api/scans",
            json={
                "id": entry_id,
                "code": "3769990004443",
                "quantite": quantite,
                "timestamp": timestamp,
            },
        )
        assert scan.status_code == 201

    exported = client.get("/api/database/export").json()

    # Ajoute des données parasites qui doivent disparaître en mode replace.
    assert client.post(
        "/api/catalog/sync",
        json={
            "references": [
                {
                    "id": "ref_extra",
                    "code_article": "ART-EXTRA",
                    "designation": "À supprimer",
                    "emplacement_defaut": "ZONE-X",
                    "stock_theorique": 1,
                }
            ],
            "barcodes": [
                {
                    "id": "bc_extra",
                    "ref_id": "ref_extra",
                    "code_article": "ART-EXTRA",
                    "barcode": "3769990005550",
                    "quantite_colis": 1,
                }
            ],
            "replace": False,
        },
    ).status_code == 200
    assert client.post("/api/scans", json={"code": "3769990005550@1"}).status_code == 201

    import_resp = client.post(
        "/api/database/import",
        json={"mode": "replace", "payload": exported},
    )
    assert import_resp.status_code == 200
    body = import_resp.json()
    assert body["ok"] is True
    assert body["mode"] == "replace"
    assert body["counts"]["stock_references"] == {"created": 1, "updated": 0, "ignored": 0}
    assert body["counts"]["product_barcodes"] == {"created": 1, "updated": 0, "ignored": 0}
    assert body["counts"]["inventory_entries"] == {"created": 2, "updated": 0, "ignored": 0}
    assert body["deleted"] == {
        "inventory_entries": 3,
        "product_barcodes": 2,
        "stock_references": 2,
    }

    restored = client.get("/api/database/export").json()
    assert restored["tables"]["stock_references"] == exported["tables"]["stock_references"]
    assert restored["tables"]["product_barcodes"] == exported["tables"]["product_barcodes"]
    assert sorted(
        restored["tables"]["inventory_entries"], key=lambda row: str(row["id"])
    ) == sorted(exported["tables"]["inventory_entries"], key=lambda row: str(row["id"]))
    assert [row["id"] for row in restored["tables"]["inventory_entries"]] == [
        "ent_hist_2",
        "ent_hist_1",
    ]


def test_database_import_merge_updates_in_place_and_keeps_existing(client) -> None:
    """POST /api/database/import mode merge met à jour par clé naturelle sans perte."""
    assert client.post(
        "/api/catalog/sync",
        json={
            "references": [
                {
                    "id": "ref_merge_a",
                    "code_article": "ART-A",
                    "designation": "Article A",
                    "emplacement_defaut": "ZONE-A",
                    "stock_theorique": 10,
                }
            ],
            "barcodes": [
                {
                    "id": "bc_merge_a",
                    "ref_id": "ref_merge_a",
                    "code_article": "ART-A",
                    "barcode": "3769990006667",
                    "quantite_colis": 2,
                }
            ],
            "replace": False,
        },
    ).status_code == 200
    assert client.post(
        "/api/scans",
        json={"id": "ent_merge_a", "code": "3769990006667@2", "timestamp": "2026-05-02T08:00:00Z"},
    ).status_code == 201

    payload = {
        "schemaVersion": 1,
        "app": "inventaire-douchette",
        "exportedAt": "2026-05-02T10:00:00Z",
        "counts": {"stock_references": 2, "product_barcodes": 2, "inventory_entries": 1},
        "tables": {
            "stock_references": [
                {
                    "id": "ref_imported_new_id",
                    "code_article": "art-a",
                    "designation": "Article A mis à jour",
                    "emplacement_defaut": "ZONE-A2",
                    "stock_theorique": 42,
                    "updated_at": "2026-05-02T09:00:00Z",
                },
                {
                    "id": "ref_merge_b",
                    "code_article": "ART-B",
                    "designation": "Article B",
                    "emplacement_defaut": "ZONE-B",
                    "stock_theorique": 5,
                    "updated_at": "2026-05-02T09:00:00Z",
                },
            ],
            "product_barcodes": [
                {
                    "id": "bc_imported_new_id",
                    "ref_id": "ref_imported_new_id",
                    "code_article": "art-a",
                    "barcode": "3769990006667",
                    "quantite_colis": 6,
                    "emplacement": "ZONE-A2",
                    "updated_at": "2026-05-02T09:00:00Z",
                },
                {
                    "id": "bc_merge_b",
                    "ref_id": "ref_merge_b",
                    "code_article": "ART-B",
                    "barcode": "3769990007774",
                    "quantite_colis": 1,
                    "updated_at": "2026-05-02T09:00:00Z",
                },
            ],
            "inventory_entries": [
                {
                    "id": "ent_merge_b",
                    "emplacement": "ZONE-B",
                    "ref_id": "ref_merge_b",
                    "code_article": "ART-B",
                    "designation": "Article B",
                    "barcode_scanned": "3769990007774",
                    "quantite": 3,
                    "timestamp": "2026-05-02T09:30:00Z",
                }
            ],
        },
    }

    import_resp = client.post(
        "/api/database/import",
        json={"mode": "merge", "payload": payload},
    )
    assert import_resp.status_code == 200
    body = import_resp.json()
    assert body["mode"] == "merge"
    assert body["counts"]["stock_references"] == {"created": 1, "updated": 1, "ignored": 0}
    assert body["counts"]["product_barcodes"] == {"created": 1, "updated": 1, "ignored": 0}
    assert body["counts"]["inventory_entries"] == {"created": 1, "updated": 0, "ignored": 0}

    exported = client.get("/api/database/export").json()
    refs_by_code = {row["code_article"]: row for row in exported["tables"]["stock_references"]}
    assert set(refs_by_code) == {"ART-A", "ART-B"}
    assert refs_by_code["ART-A"]["id"] == "ref_merge_a"
    assert refs_by_code["ART-A"]["designation"] == "Article A mis à jour"
    assert refs_by_code["ART-A"]["stock_theorique"] == pytest.approx(42.0)
    barcodes_by_val = {row["barcode"]: row for row in exported["tables"]["product_barcodes"]}
    assert barcodes_by_val["3769990006667"]["id"] == "bc_merge_a"
    assert barcodes_by_val["3769990006667"]["quantite_colis"] == pytest.approx(6.0)
    assert barcodes_by_val["3769990006667"]["ref_id"] == "ref_merge_a"
    entries_by_id = {row["id"]: row for row in exported["tables"]["inventory_entries"]}
    assert set(entries_by_id) == {"ent_merge_a", "ent_merge_b"}
    assert entries_by_id["ent_merge_a"]["ref_id"] == "ref_merge_a"
    assert entries_by_id["ent_merge_b"]["ref_id"] == "ref_merge_b"


def test_database_import_rejects_invalid_payload_and_dangling_foreign_key(client) -> None:
    """POST /api/database/import refuse en 422 une clé étrangère orpheline sans rien écrire."""
    invalid_payload = {
        "schemaVersion": 1,
        "app": "inventaire-douchette",
        "tables": {
            "stock_references": [
                {
                    "id": "ref_valid",
                    "code_article": "ART-VALID",
                    "designation": "Valide",
                    "stock_theorique": 1,
                }
            ],
            "product_barcodes": [
                {
                    "id": "bc_orphan",
                    "ref_id": "ref_missing",
                    "code_article": "ART-VALID",
                    "barcode": "3769990008881",
                    "quantite_colis": 1,
                }
            ],
            "inventory_entries": [
                {
                    "id": "ent_orphan",
                    "emplacement": "ZONE",
                    "ref_id": "ref_missing",
                    "code_article": "ART-MISSING",
                    "quantite": 1,
                }
            ],
        },
    }

    response = client.post(
        "/api/database/import",
        json={"mode": "replace", "payload": invalid_payload},
    )
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert "ref_missing" in detail
    assert "introuvable" in detail

    summary = client.get("/api/summary").json()
    assert summary["stock_references_count"] == 0
    assert summary["product_barcodes_count"] == 0
    assert summary["inventory_entries_count"] == 0
