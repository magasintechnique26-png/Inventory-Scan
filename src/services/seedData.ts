/**
 * @fileoverview Générateur du jeu de données d'essai standard
 * pour initialiser la base locale d'inventaire.
 */

import { InventoryEntry, ProductBarcode, StockReference } from '../types/inventory';

/**
 * Génère le jeu d'essai standard illustrant la gestion multi-codes-barres (1:N),
 * les conditionnements par colis et les emplacements par défaut.
 *
 * @returns Un jeu complet de références, codes-barres associés et journal de saisies vide.
 */
export function createDemoSeed(): {
  references: StockReference[];
  barcodes: ProductBarcode[];
  entries: InventoryEntry[];
} {
  const now = new Date().toISOString();
  const refs: StockReference[] = [
    {
      id: 'ref_101',
      code_article: 'ART-101',
      designation: 'Roulement à billes SKF 6204-2RS',
      emplacement_defaut: 'A-01-02',
      stock_theorique: 24,
      updated_at: now,
    },
    {
      id: 'ref_102',
      code_article: 'ART-102',
      designation: 'Capteur inductif M12 PNP 24VDC',
      emplacement_defaut: 'A-02-04',
      stock_theorique: 15,
      updated_at: now,
    },
    {
      id: 'ref_103',
      code_article: 'ART-103',
      designation: 'Vis CHC M8x30 Inox A2 (Boîte de 50)',
      emplacement_defaut: 'B-01-01',
      stock_theorique: 120,
      updated_at: now,
    },
    {
      id: 'ref_104',
      code_article: 'ART-104',
      designation: 'Courroie trapézoïdale SPA 1250',
      emplacement_defaut: 'B-03-02',
      stock_theorique: 8,
      updated_at: now,
    },
    {
      id: 'ref_105',
      code_article: 'ART-105',
      designation: 'Filtre hydraulique haute pression 10µm',
      emplacement_defaut: 'C-01-03',
      stock_theorique: 6,
      updated_at: now,
    },
    {
      id: 'ref_106',
      code_article: 'ART-106',
      designation: 'Disjoncteur magnétothermique 16A Courbe C',
      emplacement_defaut: 'C-02-01',
      stock_theorique: 18,
      updated_at: now,
    },
  ];

  const barcodes: ProductBarcode[] = [
    // ART-101 possède 3 codes-barres distincts (EAN unité, boîte 10, ancien code)
    {
      id: 'bc_101_1',
      ref_id: 'ref_101',
      code_article: 'ART-101',
      barcode: '3760123450011',
      quantite_colis: 1,
      updated_at: now,
    },
    {
      id: 'bc_101_2',
      ref_id: 'ref_101',
      code_article: 'ART-101',
      barcode: 'BOX-6204-10',
      quantite_colis: 10,
      updated_at: now,
    },
    {
      id: 'bc_101_3',
      ref_id: 'ref_101',
      code_article: 'ART-101',
      barcode: 'OLD-SKF-6204',
      quantite_colis: 1,
      updated_at: now,
    },
    // ART-102 possède 2 codes-barres distincts
    {
      id: 'bc_102_1',
      ref_id: 'ref_102',
      code_article: 'ART-102',
      barcode: '3760123450028',
      quantite_colis: 1,
      updated_at: now,
    },
    {
      id: 'bc_102_2',
      ref_id: 'ref_102',
      code_article: 'ART-102',
      barcode: 'SN-M12-PNP',
      quantite_colis: 1,
      updated_at: now,
    },
    // ART-103 code-barres boîte
    {
      id: 'bc_103_1',
      ref_id: 'ref_103',
      code_article: 'ART-103',
      barcode: '3760123450035',
      quantite_colis: 50,
      updated_at: now,
    },
    {
      id: 'bc_104_1',
      ref_id: 'ref_104',
      code_article: 'ART-104',
      barcode: '3760123450042',
      quantite_colis: 1,
      updated_at: now,
    },
    {
      id: 'bc_105_1',
      ref_id: 'ref_105',
      code_article: 'ART-105',
      barcode: '3760123450059',
      quantite_colis: 1,
      updated_at: now,
    },
  ];

  return {
    references: refs,
    barcodes,
    entries: [],
  };
}

