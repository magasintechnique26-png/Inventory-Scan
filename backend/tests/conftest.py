"""Fixtures partagées pour la suite de tests du backend Inventory-Scan.

Chaque test dispose d'un répertoire de données isolé via ``INVENTORY_DATA_DIR``
afin de ne jamais toucher au fichier ``data/inventory.db`` réel de l'application.
"""

from __future__ import annotations

from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:  # pragma: no cover - sécurité d'import
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Pointe ``INVENTORY_DATA_DIR`` vers un dossier temporaire et initialise le schéma."""
    from backend import db

    directory = tmp_path / "appdata"
    monkeypatch.setenv("INVENTORY_DATA_DIR", str(directory))
    db.init_db()
    return directory


@pytest.fixture
def frontend_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Crée un faux build frontend statique (``index.html`` + un asset JS)."""
    directory = tmp_path / "frontend"
    (directory / "assets").mkdir(parents=True)
    (directory / "index.html").write_text(
        "<!doctype html><html><head><title>Inventory-Scan</title></head>"
        "<body><div id=\"root\"></div></body></html>",
        encoding="utf-8",
    )
    (directory / "app.js").write_text("console.log('inventory-scan');", encoding="utf-8")
    monkeypatch.setenv("INVENTORY_FRONTEND_DIR", str(directory))
    return directory


@pytest.fixture
def client(data_dir: Path, frontend_dir: Path):
    """Retourne un ``TestClient`` dont le cycle de vie (lifespan) est exécuté."""
    from fastapi.testclient import TestClient

    from backend.main import app

    with TestClient(app) as test_client:
        yield test_client
