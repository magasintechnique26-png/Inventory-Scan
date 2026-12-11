#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
INVENTAIRE — Application graphique
- Import Excel / CSV / copier-coller
- Tableau type Odoo (tri simple + tri avancé multi-colonnes, filtres, recherche)
- Export PDF compact A4 avec codes-barres et pagination optimisée
- Export PDF de la liste des emplacements (code-barres) filtrée/triée

Dépendances : pip install pandas openpyxl reportlab
"""

import os
import sys
import io
import subprocess
import unicodedata
import traceback
from datetime import datetime

# ---------- Sécurité : erreurs visibles même au démarrage ----------
def crash(msg):
    try:
        import tkinter as tk
        from tkinter import messagebox
        r = tk.Tk(); r.withdraw()
        messagebox.showerror("Inventaire — Erreur", msg)
        r.destroy()
    except Exception:
        print(msg, file=sys.stderr)
    sys.exit(1)

# ---------- Imports avec messages clairs ----------
try:
    import tkinter as tk
    from tkinter import ttk, filedialog, messagebox
except ImportError:
    crash("tkinter n'est pas installé.\nRéinstallez Python depuis python.org.")

try:
    import pandas as pd
except ImportError:
    crash("Le module 'pandas' n'est pas installé.\n\nLancez :  pip install pandas openpyxl")

try:
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.units import mm
    from reportlab.lib import colors
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import (SimpleDocTemplate, Table, LongTable,
                                    TableStyle, Paragraph, Spacer)
    from reportlab.graphics.barcode import createBarcodeDrawing
    HAS_PDF = True
except Exception:
    HAS_PDF = False


# ==========================================================================
# UTILITAIRES
# ==========================================================================
COLS = ["Emplacement", "Code Article", "Désignation", "Quantité"]

DEFAULT_EXPORT_SETTINGS = {
    "orientation": "Paysage",
    "font_name":   "Helvetica",
    "font_size":   8,
}


def load_env(path=".env"):
    if not os.path.exists(path): return
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line: continue
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())
    except Exception: pass

def normalize(s):
    s = str(s)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.lower().strip()

def cell_to_str(v):
    if v is None: return ""
    try:
        if pd.isna(v): return ""
    except (TypeError, ValueError): pass
    if isinstance(v, float) and v.is_integer(): return str(int(v))
    return str(v).strip()

def fmt_qty(v):
    try:
        f = float(v)
        return int(f) if f.is_integer() else round(f, 3)
    except (TypeError, ValueError): return 0

def barcode_ascii(value):
    """Code 128 standard : translittère les accents et retire les contrôles."""
    raw = unicodedata.normalize("NFKD", str(value))
    raw = raw.encode("ascii", "ignore").decode("ascii")
    return "".join(ch for ch in raw if 32 <= ord(ch) <= 126).strip()


MIN_MODULE_MM = 0.25      # module minimal lisible par une douchette
QUIET_PT = 10             # zone calme (blanc) de chaque côté, en points

def draw_code128(canv, value, cell_w, y, bar_height, max_module_mm=0.42, min_module_mm=MIN_MODULE_MM, side_pad=QUIET_PT):
    """Dessine un Code 128 centré, sans déformation, avec zones calmes."""
    from reportlab.graphics.barcode.code128 import Code128
    side_pad = max(QUIET_PT, side_pad)
    usable = max(8, cell_w - 2 * side_pad)
    w1 = Code128(value, barWidth=1, barHeight=bar_height, quiet=False).width
    module = min(max_module_mm * mm, usable / w1)
    bc = Code128(value, barWidth=module, barHeight=bar_height, quiet=False)
    x = (cell_w - bc.width) / 2
    bc.drawOn(canv, x, y)
    return module >= min_module_mm * mm

PATTERNS = {
    "Emplacement": ["emplacement", "location", "emplac", "zone", "bin", "pos", "depot"],
    "Code Article": ["code article", "code_article", "codearticle", "article", "reference", "sku", "code", "produit"],
    "Désignation": ["designation", "désignation", "libelle", "libellé", "description", "nom", "intitule", "produit"],
    "Quantité": ["quantite", "quantité", "qte", "qty", "stock", "quantite th", "qte th"],
}

def guess_columns(df):
    cols = list(df.columns)
    used = set()
    mapping = {}
    for target, pats in PATTERNS.items():
        found = None
        for p in pats:
            for c in cols:
                if c in used: continue
                if p in normalize(c):
                    found = c; break
            if found: break
        mapping[target] = found
        if found: used.add(found)
    remaining = [c for c in cols if c not in used]
    for target in COLS:
        if mapping.get(target) is None and remaining:
            mapping[target] = remaining.pop(0)
    return mapping

def standardize(df: pd.DataFrame) -> pd.DataFrame:
    mapping = guess_columns(df)
    out = pd.DataFrame()
    for t in COLS:
        c = mapping.get(t)
        out[t] = df[c].apply(cell_to_str) if c is not None else ""
    q = (out["Quantité"].astype(str)
         .str.replace(r"[\s\u00A0]", "", regex=True)
         .str.replace(",", ".", regex=False))
    out["Quantité"] = pd.to_numeric(q, errors="coerce").fillna(0).apply(fmt_qty)
    return out

def open_file(path):
    try:
        if sys.platform.startswith("darwin"): subprocess.call(["open", path])
        elif os.name == "nt": os.startfile(path)  # noqa
        else: subprocess.call(["xdg-open", path])
    except Exception: pass


# ==========================================================================
# PDF + CODES-BARRES
# ==========================================================================
def build_pdf(df: pd.DataFrame, path: str, store_name: str, include_qty_bc: bool,
              orientation: str = "Paysage",
              font_name: str = "Helvetica",
              font_size: int = 8):
    """Génère une fiche d'inventaire compacte, paginée sans pages blanches."""
    if not HAS_PDF:
        raise RuntimeError("ReportLab n'est pas installé. Lancez : pip install reportlab")
    if df is None or df.empty:
        raise ValueError("Aucune donnée à exporter.")

    from xml.sax.saxutils import escape
    from reportlab.pdfbase.pdfmetrics import stringWidth
    from reportlab.platypus import Flowable
    from reportlab.pdfgen import canvas as pdfcanvas

    orientation = "Portrait" if orientation == "Portrait" else "Paysage"
    page_size = A4 if orientation == "Portrait" else landscape(A4)
    page_w, page_h = page_size
    font_size = max(6, min(12, int(font_size)))

    side_margin = 8 * mm
    top_margin = 9 * mm
    bottom_margin = 14 * mm

    bold_map = {
        "Helvetica": "Helvetica-Bold",
        "Times-Roman": "Times-Bold",
        "Courier": "Courier-Bold",
    }
    if font_name not in bold_map:
        font_name = "Helvetica"
    bold_font = bold_map[font_name]

    navy = colors.HexColor("#1E3A8A")
    navy_dark = colors.HexColor("#172B63")
    ink = colors.HexColor("#243247")
    muted = colors.HexColor("#64748B")
    grid = colors.HexColor("#D7DEE8")
    pale = colors.HexColor("#F4F7FB")
    white = colors.white

    styles = getSampleStyleSheet()
    body_size = min(8.2, max(6.5, font_size - 0.3))
    cell_style = ParagraphStyle(
        "InventoryCell", parent=styles["Normal"], fontName=font_name,
        fontSize=body_size, leading=body_size + 1.5, textColor=ink,
        alignment=1, spaceBefore=0, spaceAfter=0,
    )
    qty_style = ParagraphStyle(
        "InventoryQty", parent=cell_style, fontName=bold_font,
        fontSize=body_size + 1.1, leading=body_size + 2,
        textColor=navy_dark,
    )
    head_style = ParagraphStyle(
        "InventoryHead", parent=styles["Normal"], fontName=bold_font,
        fontSize=7.2, leading=8.3, textColor=white,
        alignment=1, spaceBefore=0, spaceAfter=0,
    )
    title_style = ParagraphStyle(
        "InventoryTitle", parent=styles["Title"], fontName=bold_font,
        fontSize=15, leading=17, textColor=navy_dark,
        alignment=0, spaceBefore=0, spaceAfter=1.5 * mm,
    )
    summary_style = ParagraphStyle(
        "InventorySummary", parent=styles["Normal"], fontName=font_name,
        fontSize=7.5, leading=9, textColor=muted,
        alignment=0, spaceBefore=0, spaceAfter=0,
    )

    class BarcodeCell(Flowable):
        def __init__(self, value, label, width_hint=100, bar_height=16,
                     label_font=6.0):
            super().__init__()
            self.value = barcode_ascii(value)
            self.label = str(label or "")
            self.width_hint = width_hint
            self.bar_height = bar_height
            self.label_font = label_font
            self.height = bar_height + 10
            self.width = width_hint

        def wrap(self, availWidth, availHeight):
            self.width = max(1, availWidth)
            return self.width, self.height

        def draw(self):
            if not self.value:
                return
            draw_code128(self.canv, self.value, self.width,
                         self.label_font + 3, self.bar_height,
                         side_pad=QUIET_PT)

            self.canv.saveState()
            self.canv.setFillColor(ink)
            label_size = self.label_font
            while label_size > 4.5 and stringWidth(self.label, font_name, label_size) > self.width - 4:
                label_size -= 0.25
            self.canv.setFont(font_name, label_size)
            self.canv.drawCentredString(self.width / 2, 1, self.label)
            self.canv.restoreState()

    def one_line(value, max_width, family, size):
        txt = str(value or "").replace("\r", " ").replace("\n", " ").strip()
        if not txt:
            return ""
        if stringWidth(txt, family, size) <= max_width:
            return txt
        suffix = "…"
        while txt and stringWidth(txt + suffix, family, size) > max_width:
            txt = txt[:-1]
        return (txt.rstrip() + suffix) if txt else suffix

    def wrap_lines(value, max_width, family, size, max_lines=2):
        """Coupe aux espaces sur 2 lignes max ; « … » seulement si ça déborde encore."""
        txt = " ".join(str(value or "").replace("\r", " ").replace("\n", " ").split())
        if not txt:
            return []
        if stringWidth(txt, family, size) <= max_width:
            return [txt]
        words, lines, cur = txt.split(" "), [], ""
        for i, w in enumerate(words):
            cand = (cur + " " + w).strip()
            if stringWidth(cand, family, size) <= max_width or not cur:
                cur = cand
                continue
            lines.append(cur)
            cur = w
            if len(lines) == max_lines - 1:
                cur = " ".join(words[i:])
                break
        lines.append(cur)
        lines[-1] = one_line(lines[-1], max_width, family, size)
        # un mot unique trop long pour la 1re ligne : on le tronque proprement
        lines[:-1] = [one_line(l, max_width, family, size) for l in lines[:-1]]
        return lines[:max_lines]

    title = "FICHE D'INVENTAIRE"
    if store_name.strip():
        title += f"  —  {escape(store_name.strip())}"
    created_at = datetime.now().strftime("%d/%m/%Y à %H:%M")
    quantities = pd.to_numeric(df["Quantité"], errors="coerce").fillna(0)
    total_qty = quantities.sum()
    try:
        total_qty_text = f"{float(total_qty):g}"
    except (TypeError, ValueError):
        total_qty_text = str(total_qty)
    summary = (
        f"<b>{len(df):,}</b> ligne(s)"
        f"  ·  Quantité totale : <b>{escape(total_qty_text)}</b>"
        f"  ·  Édité le {created_at}"
    ).replace(",", " ")

    story = [
        Paragraph(title, title_style),
        Paragraph(summary, summary_style),
        Spacer(1, 3 * mm),
    ]

    available_w = page_w - 2 * side_margin

    # Deux jeux de proportions (Emplacement, Code Article, Désignation, Qté, dernière col.)
    # selon la case « Exporter avec code-barre Quantité » et l'orientation.
    # Les colonnes code-barres sont ensuite ajustées aux données réelles (voir plus bas).
    if orientation == "Paysage":
        proportions = ([0.17, 0.22, 0.20, 0.05, 0.36] if include_qty_bc
                       else [0.20, 0.30, 0.35, 0.06, 0.09])
    else:
        proportions = ([0.15, 0.24, 0.14, 0.07, 0.40] if include_qty_bc
                       else [0.20, 0.34, 0.26, 0.08, 0.12])

    cell_pad = 3   # LEFTPADDING / RIGHTPADDING du tableau
    qty_strs = [f"{fmt_qty(v):g}" for v in df["Quantité"]]
    emp_vals = [barcode_ascii(cell_to_str(v)) for v in df["Emplacement"]]
    art_vals = [barcode_ascii(cell_to_str(v)) for v in df["Code Article"]]
    combo_vals = [barcode_ascii(f"{a}@{q}") if a else ""
                  for a, q in zip(df["Code Article"].map(cell_to_str), qty_strs)]

    def needed_width(values, module_mm, percentile=0.95):
        """Dimensionne sur le 95e percentile des longueurs pour éviter qu'une exception écrase tout le PDF."""
        from reportlab.graphics.barcode.code128 import Code128
        non_empty = [v for v in values if v]
        if not non_empty:
            return 0
        # Trie du plus court au plus long et prend l'élément au 95e percentile
        by_len = sorted(non_empty, key=len)
        idx = min(len(by_len) - 1, int(len(by_len) * percentile))
        ref_len = len(by_len[idx])
        # Teste les codes proches de cette longueur cible
        candidates = [v for v in set(non_empty) if len(v) <= ref_len]
        sample = sorted(candidates, key=len, reverse=True)[:15]
        w1 = max(Code128(v, barWidth=1, barHeight=10, quiet=False).width for v in sample)
        return w1 * module_mm * mm + 2 * QUIET_PT + 2 * cell_pad + 1

    def fit_columns():
        p_emp, p_art, p_des, p_qty, p_last = [available_w * p for p in proportions]
        # Qté : juste la largeur du nombre (plafonnée à la proportion + marge)
        qty_need = max([stringWidth(q, bold_font, body_size + 1.1) for q in qty_strs] + [0]) \
            + 2 * cell_pad + 6
        qty_need = max(qty_need, stringWidth("Qté", bold_font, 7.2) + 2 * cell_pad + 4)
        w_qty = min(max(qty_need, 0.6 * p_qty), max(p_qty, qty_need))
        # Code-barres : module mini garanti (0.25 mm), confort jusqu'à 0.33 mm si la place existe
        def bc_width(values, preset):
            lo, comfort = needed_width(values, MIN_MODULE_MM), needed_width(values, 0.33)
            return max(lo, min(preset, comfort)), lo
        w_emp, lo_emp = bc_width(emp_vals, p_emp)
        w_art, lo_art = bc_width(art_vals, p_art)
        if include_qty_bc:
            w_last, lo_last = bc_width(combo_vals, p_last)
        else:
            w_last, lo_last = p_last, 0          # Observation : réduite au strict minimum
        des_min = max(0.10 * available_w, 30 * mm if orientation == "Paysage" else 22 * mm)
        des_hard = 18 * mm if orientation == "Paysage" else 14 * mm   # plancher absolu
        w_des = available_w - (w_emp + w_art + w_qty + w_last)
        if w_des < des_min - 0.01 and not include_qty_bc:
            w_last = max(0.06 * available_w, w_last - (des_min - w_des))   # rogner Observation
            w_des = available_w - (w_emp + w_art + w_qty + w_last)
        if w_des < des_min - 0.01:
            # on rogne d'abord les barres au-dessus du minimum, puis Désignation passe au plancher
            bcs = [w_emp, w_art, w_last if include_qty_bc else 0]
            los = [lo_emp, lo_art, lo_last]
            deficit = des_hard - w_des      # Désignation cède jusqu'à son plancher absolu
            if deficit <= 0:
                deficit = 0
            if deficit > 0:
                for i in range(3):
                    give = min(max(0, bcs[i] - los[i]), deficit)
                    bcs[i] -= give; deficit -= give
                w_emp, w_art = bcs[0], bcs[1]
                if include_qty_bc: w_last = bcs[2]
                w_des = available_w - (w_emp + w_art + w_qty + w_last)
            if deficit > 0:
                # Impossible de tout caser : module < 0.25 mm. On garde Désignation au plancher
                # et on réduit les codes-barres au prorata (priorité aux barres sur Désignation).
                w_des = des_hard
                room = available_w - w_des - w_qty - (0 if include_qty_bc else w_last)
                tot = w_emp + w_art + (w_last if include_qty_bc else 0)
                k = room / tot
                w_emp, w_art = w_emp * k, w_art * k
                if include_qty_bc: w_last *= k
                print("AVERTISSEMENT : références trop longues pour garantir un module "
                      ">= 0,25 mm dans cette orientation. Passez en Paysage ou décochez "
                      "« code-barre Quantité ».")
        return [w_emp, w_art, w_des, w_qty, w_last]

    col_widths = fit_columns()
    if os.environ.get("INV_DEBUG"): print([round(w/mm,1) for w in col_widths])
    # Normalisation exacte à la largeur utile (évite tout débordement cumulé)
    k = available_w / sum(col_widths)
    col_widths = [w * k for w in col_widths]

    labels = ["Emplacement", "Code Article", "Désignation", "Qté",
              "Code Article @ Quantité" if include_qty_bc else "Observation"]
    data = [[Paragraph(escape(label), head_style) for label in labels]]

    row_height = 34 if orientation == "Paysage" else 36
    if font_size >= 10:
        row_height += min(4, font_size - 9)
    barcode_height = 15 if orientation == "Paysage" else 14
    barcode_label_size = 5.8 if orientation == "Paysage" else 5.4

    for _, row in df.iterrows():
        emp = cell_to_str(row.get("Emplacement", ""))
        art = cell_to_str(row.get("Code Article", ""))
        des = cell_to_str(row.get("Désignation", ""))
        qty = fmt_qty(row.get("Quantité", 0))
        qty_text = f"{qty:g}"
        combo = f"{art}@{qty_text}" if art else ""

        data.append([
            BarcodeCell(emp, emp, bar_height=barcode_height, label_font=barcode_label_size),
            BarcodeCell(art, art, bar_height=barcode_height, label_font=barcode_label_size),
            Paragraph("<br/>".join(escape(l) for l in wrap_lines(
                des, col_widths[2] - 2 * cell_pad - 2, font_name, body_size)), cell_style),
            Paragraph(escape(qty_text), qty_style),
            (BarcodeCell(combo, combo, bar_height=barcode_height, label_font=barcode_label_size)
             if include_qty_bc else ""),
        ])

    table = LongTable(
        data, colWidths=col_widths,
        rowHeights=[22] + [row_height] * len(df),
        repeatRows=1, splitByRow=1, hAlign="LEFT",
    )
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), navy),
        ("TEXTCOLOR", (0, 0), (-1, 0), white),
        ("GRID", (0, 0), (-1, -1), 0.35, grid),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [white, pale]),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, navy_dark),
    ]))
    story.append(table)

    def draw_footer(pdf_canvas, doc):
        pdf_canvas.saveState()
        pdf_canvas.setStrokeColor(grid)
        pdf_canvas.setLineWidth(0.45)
        pdf_canvas.line(side_margin, 10 * mm, page_w - side_margin, 10 * mm)
        pdf_canvas.setFont("Helvetica", 6.2)
        pdf_canvas.setFillColor(muted)
        pdf_canvas.drawString(side_margin, 6.2 * mm, "Généré via l'application Inventaire")
        pdf_canvas.restoreState()

    class NumberedCanvas(pdfcanvas.Canvas):
        def __init__(self, *args, **kwargs):
            self._saved_page_states = []
            super().__init__(*args, **kwargs)

        def showPage(self):
            self._saved_page_states.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total_pages = len(self._saved_page_states)
            for state in self._saved_page_states:
                self.__dict__.update(state)
                self.saveState()
                self.setFont("Helvetica", 6.2)
                self.setFillColor(muted)
                self.drawRightString(
                    page_w - side_margin, 6.2 * mm,
                    f"Page {self._pageNumber} / {total_pages}",
                )
                self.restoreState()
                pdfcanvas.Canvas.showPage(self)
            pdfcanvas.Canvas.save(self)

    doc = SimpleDocTemplate(
        path, pagesize=page_size,
        leftMargin=side_margin, rightMargin=side_margin,
        topMargin=top_margin, bottomMargin=bottom_margin,
        title="Fiche d'inventaire",
        author="Application Inventaire",
        subject=f"{len(df)} lignes - quantité totale {total_qty_text}",
        pageCompression=1,
    )
    doc.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer,
              canvasmaker=NumberedCanvas)


# ==========================================================================
# PDF — LISTE DES EMPLACEMENTS (code-barres)
# ==========================================================================
def build_locations_pdf(df: pd.DataFrame, path: str, store_name: str,
                        orientation: str = "Paysage",
                        font_name: str = "Helvetica",
                        font_size: int = 8):
    """Génère la liste des emplacements uniques avec codes-barres.

    Respecte l'ordre d'apparition dans ``df`` (donc celui de la vue filtrée/triée).
    """
    if not HAS_PDF:
        raise RuntimeError("ReportLab n'est pas installé. Lancez : pip install reportlab")
    if df is None or df.empty:
        raise ValueError("Aucune donnée à exporter.")

    from xml.sax.saxutils import escape
    from reportlab.pdfbase.pdfmetrics import stringWidth
    from reportlab.platypus import Flowable
    from reportlab.pdfgen import canvas as pdfcanvas

    # 1) Unicité dans l'ordre d'apparition
    df_loc = df["Emplacement"].apply(cell_to_str)
    seen = set()
    locations = []
    for loc in df_loc:
        if loc and loc not in seen:
            seen.add(loc)
            locations.append(loc)

    if not locations:
        raise ValueError("Aucun emplacement à imprimer.")

    # 2) Stats par emplacement
    stats = []
    for loc in locations:
        sub = df[df_loc == loc]
        nb = len(sub)
        qte = fmt_qty(sum(fmt_qty(v) for v in sub["Quantité"]))
        stats.append((loc, nb, qte))

    orientation = "Portrait" if orientation == "Portrait" else "Paysage"
    page_size = A4 if orientation == "Portrait" else landscape(A4)
    page_w, page_h = page_size
    font_size = max(6, min(12, int(font_size)))

    side_margin = 8 * mm
    top_margin = 9 * mm
    bottom_margin = 14 * mm

    bold_map = {"Helvetica": "Helvetica-Bold",
                "Times-Roman": "Times-Bold",
                "Courier": "Courier-Bold"}
    if font_name not in bold_map:
        font_name = "Helvetica"
    bold_font = bold_map[font_name]

    navy = colors.HexColor("#1E3A8A")
    navy_dark = colors.HexColor("#172B63")
    ink = colors.HexColor("#243247")
    muted = colors.HexColor("#64748B")
    grid = colors.HexColor("#D7DEE8")
    pale = colors.HexColor("#F4F7FB")
    white = colors.white

    styles = getSampleStyleSheet()
    body_size = min(8.5, max(6.5, font_size - 0.3))
    count_style = ParagraphStyle("LocCount", parent=styles["Normal"],
                                 fontName=bold_font, fontSize=body_size + 1.5,
                                 leading=body_size + 2.5, textColor=navy_dark,
                                 alignment=1, spaceBefore=0, spaceAfter=0)
    head_style = ParagraphStyle("LocHead", parent=styles["Normal"],
                                fontName=bold_font, fontSize=7.5, leading=8.6,
                                textColor=white, alignment=1,
                                spaceBefore=0, spaceAfter=0)
    title_style = ParagraphStyle("LocTitle", parent=styles["Title"],
                                 fontName=bold_font, fontSize=15, leading=17,
                                 textColor=navy_dark, alignment=0,
                                 spaceBefore=0, spaceAfter=1.5 * mm)
    summary_style = ParagraphStyle("LocSummary", parent=styles["Normal"],
                                   fontName=font_name, fontSize=7.5, leading=9,
                                   textColor=muted, alignment=0)

    class LocationBarcodeCell(Flowable):
        def __init__(self, value, bar_height=26, label_font=8.5):
            super().__init__()
            self.value = barcode_ascii(value)
            self.label = str(value or "")
            self.bar_height = bar_height
            self.label_font = label_font
            self.height = bar_height + 12
            self.width = 100

        def wrap(self, availWidth, availHeight):
            self.width = max(1, availWidth)
            return self.width, self.height

        def draw(self):
            if not self.value:
                return
            draw_code128(self.canv, self.value, self.width,
                         self.label_font + 4, self.bar_height, max_module_mm=0.5)

            self.canv.saveState()
            self.canv.setFillColor(ink)
            label_size = self.label_font
            while (label_size > 5.5
                   and stringWidth(self.label, bold_font, label_size) > self.width - 4):
                label_size -= 0.25
            self.canv.setFont(bold_font, label_size)
            self.canv.drawCentredString(self.width / 2, 1, self.label)
            self.canv.restoreState()

    title = "LISTE DES EMPLACEMENTS"
    if store_name.strip():
        title += f"  —  {escape(store_name.strip())}"
    created_at = datetime.now().strftime("%d/%m/%Y à %H:%M")
    summary = (f"<b>{len(stats)}</b> emplacement(s)"
               f"  ·  <b>{len(df):,}</b> ligne(s) source"
               f"  ·  Édité le {created_at}").replace(",", " ")

    story = [
        Paragraph(title, title_style),
        Paragraph(summary, summary_style),
        Spacer(1, 3 * mm),
    ]

    available_w = page_w - 2 * side_margin
    proportions = ([0.60, 0.20, 0.20] if orientation == "Paysage"
                   else [0.55, 0.225, 0.225])
    col_widths = [available_w * p for p in proportions]

    labels = ["Emplacement (code-barres)", "Nb Articles", "Qté Totale"]
    data = [[Paragraph(escape(label), head_style) for label in labels]]

    row_height = 54 if orientation == "Paysage" else 52
    barcode_height = 28 if orientation == "Paysage" else 26
    barcode_label_size = 8.5

    for loc, nb, qte in stats:
        data.append([
            LocationBarcodeCell(loc, bar_height=barcode_height,
                                label_font=barcode_label_size),
            Paragraph(str(nb), count_style),
            Paragraph(f"{qte:g}", count_style),
        ])

    table = LongTable(data, colWidths=col_widths,
                      rowHeights=[22] + [row_height] * len(stats),
                      repeatRows=1, splitByRow=1, hAlign="LEFT")
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), navy),
        ("TEXTCOLOR", (0, 0), (-1, 0), white),
        ("GRID", (0, 0), (-1, -1), 0.35, grid),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [white, pale]),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, navy_dark),
    ]))
    story.append(table)

    def draw_footer(pdf_canvas, doc):
        pdf_canvas.saveState()
        pdf_canvas.setStrokeColor(grid)
        pdf_canvas.setLineWidth(0.45)
        pdf_canvas.line(side_margin, 10 * mm, page_w - side_margin, 10 * mm)
        pdf_canvas.setFont("Helvetica", 6.2)
        pdf_canvas.setFillColor(muted)
        pdf_canvas.drawString(side_margin, 6.2 * mm,
                              "Liste des emplacements — Application Inventaire")
        pdf_canvas.restoreState()

    class NumberedCanvas(pdfcanvas.Canvas):
        def __init__(self, *args, **kwargs):
            self._saved_page_states = []
            super().__init__(*args, **kwargs)

        def showPage(self):
            self._saved_page_states.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._saved_page_states)
            for state in self._saved_page_states:
                self.__dict__.update(state)
                self.saveState()
                self.setFont("Helvetica", 6.2)
                self.setFillColor(muted)
                self.drawRightString(page_w - side_margin, 6.2 * mm,
                                     f"Page {self._pageNumber} / {total}")
                self.restoreState()
                pdfcanvas.Canvas.showPage(self)
            pdfcanvas.Canvas.save(self)

    doc = SimpleDocTemplate(
        path, pagesize=page_size,
        leftMargin=side_margin, rightMargin=side_margin,
        topMargin=top_margin, bottomMargin=bottom_margin,
        title="Liste des emplacements",
        author="Application Inventaire",
        subject=f"{len(stats)} emplacements",
        pageCompression=1,
    )
    doc.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer,
              canvasmaker=NumberedCanvas)


# ==========================================================================
# DIALOGUE PARAMÈTRES D'EXPORT PDF
# ==========================================================================
class ExportSettingsDialog(tk.Toplevel):
    """Demande l'orientation et les polices AVANT l'export."""
    def __init__(self, master, current: dict, on_apply, title_suffix=""):
        super().__init__(master)
        self.title(f"Paramètres d'export PDF{title_suffix}")
        self.geometry("440x370")
        self.resizable(False, False)
        self.transient(master)
        self.grab_set()
        self.on_apply = on_apply

        self.orientation_var = tk.StringVar(value=current.get("orientation", "Paysage"))
        self.font_var        = tk.StringVar(value=current.get("font_name",   "Helvetica"))
        self.font_size_var   = tk.IntVar   (value=current.get("font_size",   9))

        frame = ttk.Frame(self, padding=20)
        frame.pack(fill="both", expand=True)

        ttk.Label(frame, text="Orientation de la page",
                  font=("Segoe UI", 10, "bold")).grid(
                  row=0, column=0, columnspan=2, sticky="w", pady=(0, 8))
        ttk.Radiobutton(frame, text="📄 Portrait  (A4 vertical)",
                        variable=self.orientation_var, value="Portrait").grid(
                        row=1, column=0, sticky="w", padx=10, pady=4)
        ttk.Radiobutton(frame, text="📄 Paysage  (A4 horizontal)",
                        variable=self.orientation_var, value="Paysage").grid(
                        row=1, column=1, sticky="w", padx=10, pady=4)

        ttk.Separator(frame, orient="horizontal").grid(
            row=2, column=0, columnspan=2, sticky="ew", pady=12)

        ttk.Label(frame, text="Police",
                  font=("Segoe UI", 10, "bold")).grid(
                  row=3, column=0, columnspan=2, sticky="w", pady=(0, 8))

        ttk.Label(frame, text="Famille :").grid(row=4, column=0, sticky="w", padx=10, pady=4)
        ttk.Combobox(frame, textvariable=self.font_var,
                     values=["Helvetica", "Times-Roman", "Courier"],
                     state="readonly", width=20).grid(row=4, column=1, sticky="w")

        ttk.Label(frame, text="Taille :").grid(row=5, column=0, sticky="w", padx=10, pady=4)
        ttk.Spinbox(frame, from_=6, to=12, increment=1,
                    textvariable=self.font_size_var, width=6).grid(
                    row=5, column=1, sticky="w")

        ttk.Label(frame, text="(Recommandé : 7 – 9 ; export compact)",
                  foreground="#64748b").grid(
                  row=6, column=0, columnspan=2, sticky="w", padx=10, pady=(0, 6))

        ttk.Separator(frame, orient="horizontal").grid(
            row=7, column=0, columnspan=2, sticky="ew", pady=10)
        self.lbl_preview = ttk.Label(frame, text="Aperçu : ART-1001 @ 12")
        self.lbl_preview.grid(row=8, column=0, columnspan=2, sticky="w", padx=10)

        tk_font_map = {
            "Helvetica":   "Arial",
            "Times-Roman": "Times New Roman",
            "Courier":     "Courier New",
        }
        def update_preview(*_):
            try:
                fsize = int(self.font_size_var.get())
            except (ValueError, tk.TclError):
                fsize = 9
            fname = tk_font_map.get(self.font_var.get(), self.font_var.get())
            self.lbl_preview.configure(font=(fname, max(8, fsize + 2)))

        self.font_var.trace_add("write", update_preview)
        self.font_size_var.trace_add("write", update_preview)
        update_preview()

        btn_frame = ttk.Frame(self, padding=10)
        btn_frame.pack(fill="x", side="bottom")
        ttk.Button(btn_frame, text="Annuler",
                   command=self.destroy).pack(side="right", padx=5)
        ttk.Button(btn_frame, text="Choisir l'emplacement…",
                   command=self.apply).pack(side="right", padx=5)

    def apply(self):
        try:
            size = int(self.font_size_var.get())
        except (ValueError, tk.TclError):
            size = 9
        size = max(6, min(12, size))
        self.on_apply({
            "orientation": self.orientation_var.get(),
            "font_name":   self.font_var.get(),
            "font_size":   size,
        })
        self.destroy()


# ==========================================================================
# DIALOGUE TRI AVANCÉ
# ==========================================================================
class AdvancedSortDialog(tk.Toplevel):
    def __init__(self, master, current_criteria, on_apply):
        super().__init__(master)
        self.title("Tri Avancé")
        self.geometry("400x300")
        self.transient(master)
        self.grab_set()
        self.on_apply = on_apply

        self.criteria_vars = []
        frame = ttk.Frame(self, padding=15)
        frame.pack(fill="both", expand=True)

        ttk.Label(frame, text="Définissez jusqu'à 3 niveaux de tri.\nLes colonnes vides sont ignorées.",
                  justify="left").pack(anchor="w", pady=(0, 10))

        for i in range(3):
            f = ttk.Frame(frame)
            f.pack(fill="x", pady=5)
            col_var = tk.StringVar()
            order_var = tk.StringVar(value="Croissant")
            ttk.Label(f, text=f"Niveau {i+1} :").pack(side="left")
            ttk.Combobox(f, textvariable=col_var, values=[""] + COLS,
                         state="readonly", width=15).pack(side="left", padx=5)
            ttk.Combobox(f, textvariable=order_var,
                         values=["Croissant", "Décroissant"],
                         state="readonly", width=12).pack(side="left", padx=5)
            self.criteria_vars.append((col_var, order_var))

        for i, (c, asc) in enumerate(current_criteria[:3]):
            self.criteria_vars[i][0].set(c)
            self.criteria_vars[i][1].set("Croissant" if asc else "Décroissant")

        btn_frame = ttk.Frame(self, padding=10)
        btn_frame.pack(fill="x", side="bottom")
        ttk.Button(btn_frame, text="Annuler", command=self.destroy).pack(side="right", padx=5)
        ttk.Button(btn_frame, text="Appliquer", command=self.apply_sort).pack(side="right", padx=5)

    def apply_sort(self):
        new_criteria = []
        for col_var, order_var in self.criteria_vars:
            col = col_var.get()
            if col:
                new_criteria.append((col, order_var.get() == "Croissant"))
        self.on_apply(new_criteria)
        self.destroy()


# ==========================================================================
# ASSISTANT DE COLLAGE
# ==========================================================================
class PasteWizard(tk.Toplevel):
    def __init__(self, master, on_import):
        super().__init__(master)
        self.title("Coller des données")
        self.geometry("760x520")
        self.transient(master)
        self.grab_set()
        self.on_import = on_import
        self.has_header = tk.BooleanVar(value=True)

        ttk.Label(self, padding=8, justify="left",
                  text=("Collez vos données (Excel, CSV…). Séparateur auto-détecté.\n"
                        "Colonnes idéales : Emplacement | Code Article | Désignation | Quantité")
                  ).pack(fill="x")

        frame = ttk.Frame(self, padding=(8, 0))
        frame.pack(fill="both", expand=True)
        self.text = tk.Text(frame, wrap="none", undo=True, font=("Consolas", 10))
        vs = ttk.Scrollbar(frame, orient="vertical",   command=self.text.yview)
        hs = ttk.Scrollbar(frame, orient="horizontal", command=self.text.xview)
        self.text.configure(yscrollcommand=vs.set, xscrollcommand=hs.set)
        self.text.grid(row=0, column=0, sticky="nsew")
        vs.grid(row=0, column=1, sticky="ns")
        hs.grid(row=1, column=0, sticky="ew")
        frame.rowconfigure(0, weight=1)
        frame.columnconfigure(0, weight=1)

        bottom = ttk.Frame(self, padding=8)
        bottom.pack(fill="x")
        ttk.Checkbutton(bottom, text="1ʳᵉ ligne = en-têtes",
                        variable=self.has_header).pack(side="left")
        ttk.Button(bottom, text="Annuler", command=self.destroy).pack(side="right", padx=4)
        ttk.Button(bottom, text="✔ Importer", command=self.do_import).pack(side="right", padx=4)
        ttk.Button(bottom, text="📋 Coller le presse-papier",
                   command=self.paste_clipboard).pack(side="right", padx=4)

    def paste_clipboard(self):
        try: self.text.insert("end", self.clipboard_get())
        except tk.TclError: messagebox.showwarning("Vide", "Presse-papier vide.")

    def do_import(self):
        raw = self.text.get("1.0", "end").rstrip("\n")
        if not raw.strip(): return
        try:
            df = pd.read_csv(io.StringIO(raw), sep=None, engine="python",
                             header=0 if self.has_header.get() else None)
        except Exception as e:
            messagebox.showerror("Erreur lecture", str(e)); return
        if df.empty: return
        if not self.has_header.get():
            names = list(COLS)
            while len(names) < len(df.columns):
                names.append(f"Colonne {len(names)+1}")
            df.columns = names[:len(df.columns)]
        self.on_import(df)
        self.destroy()


# ==========================================================================
# APPLICATION PRINCIPALE
# ==========================================================================
class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Inventaire — Tri / Filtres / Export PDF")
        self.geometry("1180x700")
        self.minsize(900, 520)

        self.df = pd.DataFrame({c: pd.Series(dtype="object") for c in COLS})
        self.view = self.df.copy()

        self.sort_col = None
        self.sort_asc = True
        self.adv_sort_criteria = []

        self.filter_vars = {}
        self.pdf_dir = "exports"

        self.store_var = tk.StringVar()
        self.include_qty_bc = tk.BooleanVar(value=True)
        self.search_var = tk.StringVar()
        self.search_var.trace_add("write", lambda *a: self.refresh())

        self.export_settings = dict(DEFAULT_EXPORT_SETTINGS)

        self._style()
        self._build_ui()
        self.refresh()

        self.lift()
        self.attributes("-topmost", True)
        self.after(500, lambda: self.attributes("-topmost", False))

    def _style(self):
        style = ttk.Style(self)
        try: style.theme_use("clam")
        except tk.TclError: pass
        style.configure("Treeview", rowheight=26, font=("Segoe UI", 9))
        style.configure("Treeview.Heading", font=("Segoe UI", 9, "bold"))

    def _build_ui(self):
        # 1. Barre d'outils supérieure
        bar = ttk.Frame(self, padding=8)
        bar.pack(side="top", fill="x")
        ttk.Button(bar, text="📥 Importer Excel / CSV", command=self.import_file).pack(side="left", padx=3)
        ttk.Button(bar, text="📋 Coller (Assistant)", command=self.open_paste_wizard).pack(side="left", padx=3)
        ttk.Button(bar, text="🧪 Données d'exemple", command=self.load_demo).pack(side="left", padx=3)
        ttk.Button(bar, text="🧹 Effacer", command=self.clear_data).pack(side="left", padx=3)
        ttk.Button(bar, text="📄 Exporter PDF", command=self.export_pdf).pack(side="right", padx=3)
        ttk.Button(bar, text="🏷️ Emplacements PDF",
                   command=self.export_locations_pdf).pack(side="right", padx=3)

        # 2. Barre de recherche et options
        sbar = ttk.Frame(self, padding=(8, 0))
        sbar.pack(side="top", fill="x")
        ttk.Label(sbar, text="🏪 Nom du magasin :").pack(side="left")
        ttk.Entry(sbar, textvariable=self.store_var, width=20).pack(side="left", padx=6)
        ttk.Separator(sbar, orient="vertical").pack(side="left", fill="y", padx=10, pady=2)
        ttk.Label(sbar, text="🔎 Recherche :").pack(side="left")
        ttk.Entry(sbar, textvariable=self.search_var, width=30).pack(side="left", padx=6)
        ttk.Button(sbar, text="✖", width=3,
                   command=lambda: self.search_var.set("")).pack(side="left")
        ttk.Separator(sbar, orient="vertical").pack(side="left", fill="y", padx=10, pady=2)
        ttk.Checkbutton(sbar, text="Exporter avec code-barre Quantité",
                        variable=self.include_qty_bc).pack(side="left")

        # 3. Filtres par colonne
        fbox = ttk.LabelFrame(self, text="Filtres par colonne", padding=6)
        fbox.pack(side="top", fill="x", padx=8, pady=6)
        for col in COLS:
            f = ttk.Frame(fbox)
            f.pack(side="left", padx=10)
            ttk.Label(f, text=col).pack(anchor="w")
            var = tk.StringVar()
            var.trace_add("write", lambda *a: self.refresh())
            self.filter_vars[col] = var
            ttk.Entry(f, textvariable=var, width=20).pack()
        ttk.Button(fbox, text="Réinitialiser",
                   command=self.reset_filters).pack(side="left", padx=16, pady=12)

        # 4. Tableau (Treeview)
        tframe = ttk.Frame(self, padding=(8, 0))
        tframe.pack(fill="both", expand=True)

        tool_frame = ttk.Frame(tframe)
        tool_frame.pack(fill="x", pady=(0, 4))
        ttk.Button(tool_frame, text="↔️ Ajuster colonnes",
                   command=self.auto_resize_columns).pack(side="left")
        ttk.Button(tool_frame, text="🔀 Tri Avancé",
                   command=self.open_advanced_sort).pack(side="left", padx=10)
        self.lbl_sort_status = ttk.Label(tool_frame, text="",
                                         foreground="#1e3a8a",
                                         font=("Segoe UI", 9, "italic"))
        self.lbl_sort_status.pack(side="left", padx=10)

        tree_container = ttk.Frame(tframe)
        tree_container.pack(fill="both", expand=True)

        self.tree = ttk.Treeview(tree_container, columns=COLS,
                                 show="headings", selectmode="extended")
        for col in COLS:
            self.tree.heading(col, text=col,
                              command=lambda c=col: self.sort_by(c))
            anchor = "center" if col == "Quantité" else "w"
            width = 90 if col == "Quantité" else (300 if col == "Désignation" else 150)
            self.tree.column(col, width=width, anchor=anchor, stretch=True)

        self.tree.tag_configure("odd", background="#f6f8fb")
        vsb = ttk.Scrollbar(tree_container, orient="vertical",
                            command=self.tree.yview)
        hsb = ttk.Scrollbar(tree_container, orient="horizontal",
                            command=self.tree.xview)
        self.tree.configure(yscrollcommand=vsb.set, xscrollcommand=hsb.set)
        self.tree.grid(row=0, column=0, sticky="nsew")
        vsb.grid(row=0, column=1, sticky="ns")
        hsb.grid(row=1, column=0, sticky="ew")
        tree_container.rowconfigure(0, weight=1)
        tree_container.columnconfigure(0, weight=1)
        self.tree.bind("<Double-1>", self.copy_barcode)

        # 5. Barre d'état
        self.status = tk.StringVar(value="Prêt")
        ttk.Label(self, textvariable=self.status, relief="sunken",
                  anchor="w", padding=5).pack(side="bottom", fill="x")

    # ---- Tri / filtres / recherche / colonnes ----
    def sort_by(self, col):
        self.adv_sort_criteria = []
        self.lbl_sort_status.config(text="")
        if self.sort_col == col:
            self.sort_asc = not self.sort_asc
        else:
            self.sort_col = col
            self.sort_asc = True
        self.refresh()

    def open_advanced_sort(self):
        self.sort_col = None
        AdvancedSortDialog(self, self.adv_sort_criteria, self.apply_advanced_sort)

    def apply_advanced_sort(self, criteria):
        self.adv_sort_criteria = criteria
        self.refresh()

    def reset_filters(self):
        for v in self.filter_vars.values(): v.set("")
        self.search_var.set("")
        self.adv_sort_criteria = []
        self.sort_col = None
        self.lbl_sort_status.config(text="")
        self.refresh()

    def auto_resize_columns(self):
        for col in COLS:
            max_len = len(col) + 2
            for row in self.view[col]:
                max_len = max(max_len, len(str(row)))
            width = max(80, min(max_len * 8, 500))
            self.tree.column(col, width=width)

    def refresh(self):
        df = self.df.copy()

        for col in COLS:
            val = normalize(self.filter_vars[col].get())
            if val:
                df = df[df[col].apply(lambda v: val in normalize(v))]

        q = self.search_var.get().strip()
        if q and not df.empty:
            tokens = [normalize(t) for t in q.split() if t.strip()]
            mask = pd.Series(True, index=df.index)
            for t in tokens:
                m = pd.Series(False, index=df.index)
                for col in COLS:
                    m |= df[col].apply(lambda v: t in normalize(v))
                mask &= m
            df = df[mask]

        if not df.empty:
            if self.adv_sort_criteria:
                sort_cols, sort_asc = [], []
                df_to_sort = df.copy()
                for c, asc in self.adv_sort_criteria:
                    if c == "Quantité":
                        sort_cols.append(c)
                    else:
                        key = f"_{c}"
                        df_to_sort[key] = df_to_sort[c].apply(normalize)
                        sort_cols.append(key)
                    sort_asc.append(asc)
                df = (df_to_sort.sort_values(by=sort_cols, ascending=sort_asc,
                                             kind="mergesort")
                                .drop(columns=[c for c in df_to_sort.columns
                                               if c.startswith("_")]))
                self.lbl_sort_status.config(
                    text="Tri Avancé : " + ", ".join(
                        f"{c} ({'Asc' if a else 'Desc'})"
                        for c, a in self.adv_sort_criteria))
            elif self.sort_col:
                self.lbl_sort_status.config(text="")
                if self.sort_col == "Quantité":
                    df = df.sort_values("Quantité", ascending=self.sort_asc,
                                        kind="mergesort")
                else:
                    df = (df.assign(_k=df[self.sort_col].apply(normalize))
                            .sort_values("_k", ascending=self.sort_asc,
                                         kind="mergesort")
                            .drop(columns="_k"))
            else:
                self.lbl_sort_status.config(text="")

        self.view = df.reset_index(drop=True)
        self._populate_tree()

    def _populate_tree(self):
        self.tree.delete(*self.tree.get_children())
        for i, row in self.view.iterrows():
            self.tree.insert("", "end", values=(
                row["Emplacement"], row["Code Article"],
                row["Désignation"], row["Quantité"]
            ), tags=("odd",) if i % 2 else ())

        for col in COLS:
            arrow = ""
            if col == self.sort_col:
                arrow = " ▲" if self.sort_asc else " ▼"
            self.tree.heading(col, text=col + arrow)

        total = sum(fmt_qty(v) for v in self.view["Quantité"])
        self.status.set(
            f"{len(self.view)} ligne(s) affichée(s) / {len(self.df)} total   "
            f"|   Somme Qté : {total:g}   "
            f"|   Double-clic = copier CODE@QTE")

    # ---- Import / Actions ----
    def import_file(self):
        path = filedialog.askopenfilename(
            title="Choisir un fichier",
            filetypes=[("Excel / CSV", "*.xlsx *.xlsm *.xls *.csv"),
                       ("Tous", "*.*")])
        if not path: return
        try:
            if path.lower().endswith(".csv"):
                df = pd.read_csv(path, sep=None, engine="python")
            else:
                df = pd.read_excel(path)
        except Exception as e:
            messagebox.showerror("Erreur", f"Lecture impossible :\n{e}"); return
        self._load(df, os.path.basename(path))

    def open_paste_wizard(self):
        PasteWizard(self, lambda df: self._load(df, "presse-papier"))

    def _load(self, df, source):
        if df is None or df.empty:
            messagebox.showwarning("Vide", "Aucune donnée."); return
        self.df = standardize(df)
        self.sort_col = None
        self.adv_sort_criteria = []
        self.reset_filters()
        self.refresh()
        self.auto_resize_columns()
        messagebox.showinfo("Import réussi",
                            f"{len(self.df)} ligne(s).\nSource : {source}")

    def clear_data(self):
        if not messagebox.askyesno("Confirmation",
                                   "Effacer toutes les données ?"): return
        self.df = pd.DataFrame({c: pd.Series(dtype="object") for c in COLS})
        self.sort_col = None
        self.adv_sort_criteria = []
        self.reset_filters()
        self.refresh()

    def load_demo(self):
        demo = pd.DataFrame({
            "Emplacement": ["A-01-01", "A-01-02", "B-02-10", "B-02-11", "C-03-05"],
            "Code Article": ["ART-1001", "ART-1002", "ART-2001", "ART-2002", "ART-3001"],
            "Désignation": ["Vis M8 inox", "Écrou M8", "Rondelle plate",
                            "Boulon TH", "Clé Allen"],
            "Quantité": [12, 5, 48, 3, 120],
        })
        self._load(demo, "démo")

    def copy_barcode(self, _e=None):
        item = self.tree.focus()
        if not item: return
        vals = self.tree.item(item, "values")
        txt = f"{vals[1]}@{vals[3]}"
        self.clipboard_clear()
        self.clipboard_append(txt)
        self.status.set(f"Copié : {txt}")

    # ---- Export PDF fiche d'inventaire ----
    def export_pdf(self):
        if not HAS_PDF:
            messagebox.showerror("ReportLab manquant",
                                 "Installez-le :\n    pip install reportlab")
            return
        if self.view.empty:
            messagebox.showwarning("Vide", "Rien à exporter."); return
        ExportSettingsDialog(self, self.export_settings, self._on_export_settings)

    def _on_export_settings(self, settings: dict):
        self.export_settings = dict(settings)
        try: os.makedirs(self.pdf_dir, exist_ok=True)
        except Exception: pass

        path = filedialog.asksaveasfilename(
            title="Enregistrer le PDF", defaultextension=".pdf",
            initialdir=self.pdf_dir,
            initialfile=f"inventaire_{datetime.now():%Y%m%d_%H%M}.pdf",
            filetypes=[("PDF", "*.pdf")])
        if not path: return

        try:
            build_pdf(
                self.view, path,
                self.store_var.get().strip(),
                self.include_qty_bc.get(),
                orientation=settings["orientation"],
                font_name=settings["font_name"],
                font_size=settings["font_size"],
            )
        except PermissionError:
            messagebox.showerror(
                "Erreur PDF",
                f"Impossible d'écrire dans le fichier :\n{path}\n\n"
                "Le fichier est probablement déjà ouvert dans un autre programme "
                "(lecteur PDF).\nFermez-le ou choisissez un autre nom de fichier.")
            return
        except Exception as e:
            messagebox.showerror("Erreur PDF", f"{e}\n\n{traceback.format_exc()}")
            return

        if messagebox.askyesno("Export terminé",
                               f"PDF créé :\n{path}\n\nOuvrir ?"):
            open_file(path)

    # ---- Export PDF liste des emplacements (code-barres) ----
    def export_locations_pdf(self):
        if not HAS_PDF:
            messagebox.showerror("ReportLab manquant",
                                 "Installez-le :\n    pip install reportlab")
            return
        if self.view.empty:
            messagebox.showwarning("Vide", "Rien à exporter."); return

        has_loc = self.view["Emplacement"].apply(cell_to_str).str.len().gt(0).any()
        if not has_loc:
            messagebox.showwarning(
                "Aucun emplacement",
                "Aucune valeur d'emplacement dans les données filtrées.")
            return

        ExportSettingsDialog(
            self, self.export_settings,
            self._on_export_locations_settings,
            title_suffix=" — Emplacements",
        )

    def _on_export_locations_settings(self, settings: dict):
        self.export_settings = dict(settings)
        try: os.makedirs(self.pdf_dir, exist_ok=True)
        except Exception: pass

        path = filedialog.asksaveasfilename(
            title="Enregistrer la liste des emplacements",
            defaultextension=".pdf",
            initialdir=self.pdf_dir,
            initialfile=f"emplacements_{datetime.now():%Y%m%d_%H%M}.pdf",
            filetypes=[("PDF", "*.pdf")])
        if not path:
            return

        try:
            build_locations_pdf(
                self.view, path,
                self.store_var.get().strip(),
                orientation=settings["orientation"],
                font_name=settings["font_name"],
                font_size=settings["font_size"],
            )
        except PermissionError:
            messagebox.showerror(
                "Erreur PDF",
                f"Impossible d'écrire dans le fichier :\n{path}\n\n"
                "Le fichier est probablement déjà ouvert dans un autre programme "
                "(lecteur PDF).\nFermez-le ou choisissez un autre nom de fichier.")
            return
        except Exception as e:
            messagebox.showerror("Erreur PDF",
                                 f"{e}\n\n{traceback.format_exc()}")
            return

        if messagebox.askyesno("Export terminé",
                               f"PDF créé :\n{path}\n\nOuvrir ?"):
            open_file(path)


# ==========================================================================
if __name__ == "__main__":
    load_env()
    try:
        app = App()
        app.mainloop()
    except Exception as e:
        crash(f"Erreur au démarrage :\n{e}\n\n{traceback.format_exc()}")