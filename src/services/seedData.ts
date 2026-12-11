/**
 * @fileoverview Générateurs de jeux de données d'essai et de test de charge
 * pour initialiser ou stress-tester la base locale d'inventaire.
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

/**
 * Génère un jeu de test volumétrique (~1 800 références pour 5 400 codes-barres par défaut)
 * afin de valider les performances de pagination et de recherche hybride.
 *
 * @param targetBarcodes - Nombre exact de codes-barres à générer (défaut : `5400`).
 * @returns Les tableaux `references` et `barcodes` générés.
 */
export function createStressSeed(targetBarcodes = 5400): {
  references: StockReference[];
  barcodes: ProductBarcode[];
} {
  const now = new Date().toISOString();
  const families = [
    'Roulement à billes SKF',
    'Capteur inductif M12 PNP',
    'Électrovanne hydraulique 24VDC',
    'Vérin pneumatique double effet',
    'Disjoncteur magnétothermique',
    'Courroie trapézoïdale renforcée',
    'Joint d’étanchéité Viton haute température',
    'Crémaillère acier trempé module 2',
    'Filtre séparateur huile haute pression',
    'Contacteur auxiliaire tripolaire',
    'Vis CHC Inox A4 filetage métrique',
    'Manomètre glycérine raccord radial',
    'Relais thermique différentiel',
    'Poulie crantée aluminium anodisé',
    'Flexibles tressés raccord JIC',
  ];
  const specs = [
    'Série Pro',
    'Inox 316L',
    'IP67 Étanche',
    'Boîte de 10',
    'Conditionnement Standard',
    'Version Renforcée',
    'Norme ISO 9001',
    'Haute Précision',
  ];
  const aisles = ['A', 'B', 'C', 'D', 'E', 'F'];

  const refCount = Math.max(100, Math.ceil(targetBarcodes / 3));
  const refs: StockReference[] = new Array(refCount);
  const barcodes: ProductBarcode[] = [];

  for (let i = 0; i < refCount; i++) {
    const num = String(i + 1001);
    const code_article = `ART-${num}`;
    const fam = families[i % families.length];
    const spec = specs[(i * 7) % specs.length];
    const aisle = aisles[i % aisles.length];
    const rack = String((i % 12) + 1).padStart(2, '0');
    const level = String(((i * 3) % 4) + 1).padStart(2, '0');
    const refId = `ref_load_${num}`;

    refs[i] = {
      id: refId,
      code_article,
      designation: `${fam} ${spec} #${num}`,
      emplacement_defaut: `${aisle}-${rack}-${level}`,
      stock_theorique: ((i * 13) % 140) + 2,
      updated_at: now,
    };

    const barcodesForThisRef = i % 5 === 0 ? 4 : i % 2 === 0 ? 3 : 2;
    for (let b = 0; b < barcodesForThisRef && barcodes.length < targetBarcodes; b++) {
      const bcValue =
        b === 0
          ? `3760${String(100000000 + i).slice(0, 9)}`
          : b === 1
          ? `COLIS-${num}-X10`
          : b === 2
          ? `FOURN-${aisle}${num}`
          : `PAL-${num}-X25`;
      const qty = b === 1 ? 10 : b === 3 ? 25 : 1;

      barcodes.push({
        id: `bc_load_${num}_${b}`,
        ref_id: refId,
        code_article,
        barcode: bcValue,
        quantite_colis: qty,
        updated_at: now,
      });
    }
  }

  let extraIdx = 0;
  while (barcodes.length < targetBarcodes) {
    const ref = refs[extraIdx % refs.length];
    barcodes.push({
      id: `bc_load_extra_${extraIdx}`,
      ref_id: ref.id,
      code_article: ref.code_article,
      barcode: `ALT-${ref.code_article}-${extraIdx}`,
      quantite_colis: 5,
      updated_at: now,
    });
    extraIdx++;
  }

  return { references: refs, barcodes };
}
