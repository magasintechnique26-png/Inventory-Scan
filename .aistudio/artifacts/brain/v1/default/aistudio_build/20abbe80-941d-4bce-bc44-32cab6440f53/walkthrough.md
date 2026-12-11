# Security Summary

**Reviewed Files**: 14
**Issues Resolved**: 2

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| CSV & Excel Formula Injection | `src/services/exportService.ts` | 18 | Exported text cells (`designation`, `barcode`, `code_article`, `emplacement`) starting with `=`, `+`, `-`, `@`, `\t`, or `\r` were written verbatim into CSV and XLSX exports, which could execute spreadsheet formulas when opened in Excel. | Medium | Fixed | Added `sanitizeSpreadsheetText` to prefix formula-triggering string cells with a leading apostrophe `'`, while leaving numeric columns (`stock_theorique`, `quantite_comptee`, `ecart`) unaltered. |
| Unsafe JSON Storage Deserialization | `src/services/inventoryRepository.ts` | 127 | `readTable` cast `JSON.parse(raw)` directly to array types without checking `Array.isArray`, which could throw runtime exceptions if browser storage contained malformed JSON values. | Low | Fixed | Split into `readArrayTable` and `readObjectTable` with runtime `Array.isArray` and plain-object guards. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `.env.example`, `vite.config.ts` | No `GEMINI_API_KEY` or server secret is referenced in `src/` or injected into the client bundle via `vite.config.ts` `define` or `VITE_*` prefixes. |
| XSS & HTML Rendering | `src/components/**` | All user-provided and imported strings are rendered via standard React JSX text bindings; no `dangerouslySetInnerHTML`, `innerHTML`, or `document.write` is used. |
| Client-Side Dependency Hygiene | `package.json` | Removed 8 unused dependencies (`@google/genai`, `dotenv`, `express`, `motion`, `autoprefixer`, `esbuild`, `tsx`, `@types/express`). Note: `xlsx@0.18.5` remains flagged by `bun audit` (write-only usage; recommended for replacement in the roadmap). |

## PoC Verification

### CSV & Excel Formula Injection Prevention

#### Summary
| Field | Value |
|---|---|
| Issue Type | CSV / Spreadsheet Formula Injection |
| Impact | Medium |
| Affected File | `src/services/exportService.ts:18` |
| Test Scenario | Importing an article whose designation is `=HYPERLINK("https://example.com","Click")` and exporting the consolidated CSV or barcodes XLSX file. |

#### How It Was Fixed
String values exported to CSV or XLSX are checked against `/^[=+\-@\t\r]/` in `sanitizeSpreadsheetText` and prefixed with `'` before CSV quoting or `XLSX.utils.aoa_to_sheet`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Malicious designation enters `buildConsolidatedCsv` or `downloadBarcodesXlsx` | Passed as `string` to `escapeCsvCell` or `sanitizeSpreadsheetText` |
| 2 | `sanitizeSpreadsheetText` matches leading `=` at `src/services/exportService.ts:19` | Value becomes `'=HYPERLINK("https://example.com","Click")` |
| 3 | Exported file is opened in Excel / LibreOffice | **Handled Safely** — treated as literal text, not an active formula |

#### Conclusion
**Fix Verified** - Formula-triggering string prefixes are neutralized before spreadsheet serialization without altering negative numeric variance values.
