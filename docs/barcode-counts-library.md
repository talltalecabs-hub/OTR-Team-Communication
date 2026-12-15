# V2.2 barcode, labels, counting and Library

Released on 2026-12-15 through [PR #23](https://github.com/talltalecabs-hub/OTR-Team-Communication/pull/23), merge `2d22c161b5b58c539a93e0f97148237c8934ee7b`. The source baseline was V2.1.0 at `f7b8cd373225710085b6f97d6fd2edcb4fecc059`. [Open the live V2.2 portal](https://talltalecabs-hub.github.io/OTR-Team-Communication/?v=2.2.0).

## Crew workflows

- **Home → Inventory → Barcode:** open the camera, use a keyboard scanner, or enter a code. Known parts/bins open directly. Unknown codes offer explicit linking or creation; scanning never creates stock or changes quantity on its own.
- **Add Part + Label / Add Bin + Labels:** use the existing creation and duplicate-review forms. After the shared record is saved, persist its label identity and open the print preview. Label failures offer Retry Prepare Label against that saved record, without repeating inventory creation. Add Another Part is available from the new part's label preview.
- **Bin labels:** four 4×6-inch pages by default, one for each box side. **Part labels:** one exact 2×1-inch page by default. Copies can be changed from 1–20. The earlier 50×25-mm and 150×100-mm stocks remain available; 50×25 mm is not silently treated as exact 2×1 inches.
- Identical parts share a stock-record barcode. Use, movement, and counting require an explicit quantity. These labels do not serialize each individual physical piece. Printed quantities are omitted to avoid stale counts.
- **Part → Fast Move:** retain that part, choose destination inventory, chassis/cart/bin, then confirm quantity and initials. **Bin → Move Parts From This Bin:** choose a source from that bin, then choose where it goes. The source bin is never silently reused as the destination. Partial moves retain the existing stock-lot and ledger rules.
- **Part → Edit Quantity:** refresh the current total, enter the physically confirmed total and initials, then save. A concurrent change requires reloading; placement, verification and compatibility are preserved.
- **Bin → Activities → Reconcile Count:** start or resume a shared session for that bin's direct contents. Scan a shared part code, then confirm the physical total. Repeated camera detections do not add units. Count sub-bins separately. Review differing, uncounted, unknown and unexpected observations before applying.
- Unscanned records stay unchanged. Zero requires an explicit count of zero. Concurrent usage, additions, moves or bin changes block stale application; refresh the comparison and recount flagged parts. Applying corrections and ledger events is atomic and retry protected.
- **Label Templates:** edit headings, optional fields, name size and stock dimensions, including bounded custom sizes. Saves create shared immutable versions. Record identity and QR quiet zones remain controlled. Templates apply to saved parts/assets or bins; this does not create a new support data model.
- **Home → Team Library:** signed-in Staff/Admin members share private resources and HTTPS links, recommendations and discussion replies. Owners and Admins can edit/archive entries. File uploads are limited to 50 MiB and supported document/photo/audio/video formats; larger media can be linked. Downloads use short-lived private URLs. HTML and SVG uploads are rejected.

## Printing and device support

The camera decoder is vendored and integrity pinned: jsQR 1.4.0 plus a tested decoder for the portal's existing Code39 labels. Native BarcodeDetector is used when available. Camera permission denial has manual/keyboard entry fallback. Camera streams stop on navigation, sign-out, hidden page and page exit. Existing tag aliases and `OTR:BIN:` codes remain readable.

Print opens the operating system/browser print dialog. Select the matching label stock at 100% / actual size; leave printer copies at **1**, because the document already contains the selected number of pages. Network printers work through a compatible OS printer/AirPrint connection. Download SVG and Share Label provide portable artwork; supported print dialogs can save PDF.

**Direct Bluetooth/network transport is not implemented or verified without the actual printer make/model.** iOS browser Bluetooth access is not a universal thermal-printer transport. A vendor app, compatible native bridge or network print gateway may be required. There is no fabricated generic Bluetooth button. Physical print/feed/cut quality and real iOS/macOS/Android/Windows camera/print behavior still require hardware acceptance.

## Access and persistence

Public inventory scanning/browsing, opening existing parts/bins and Use Part retain the existing access model. Creation, linking, direct quantity edits, movement, counts, templates and the Library require Staff/Admin on both client and database. Roles continue to come from the current server-controlled Auth record. Owner credentials and password-change behavior are unchanged.

Counts, observations, label templates, aliases and Library resources/discussions are shared through Supabase. Camera frames are processed in memory, with no photo upload. The scanner uses no device database or localStorage. Existing tab-scoped Auth sessions and historic public submission queue behavior remain unchanged. Printed artwork can be regenerated from the saved record and template.

## Applied production changes — 2026-12-15

These four feature migrations and one policy optimization are installed. Source files were generated with the Supabase CLI; the production migration API assigned the installed history versions below.

1. `20261214202004_inventory_barcode_aliases.sql`: private append-only aliases/audit requests; Staff linking and public mapping lookup; collision guards and consistent identity-lock ordering.
2. `20261214202006_inventory_bin_counts.sql`: shared count sessions/observations, protected snapshots, revision checks and atomic ledger application.
3. `20261214202007_label_templates.sql`: versioned templates, validated fields, optimistic saves and Staff policies.
4. `20261214202009_team_library.sql`: resources/posts/comments, immutable account attribution, private `otr-team-library` bucket and ownership/role policies.
5. `20261215153137_label_template_policy_initplan.sql`: evaluates the signed-in user once per template insertion statement, preserving the same Staff/Admin and immutable author checks.

| Migration name | Installed history version |
| --- | --- |
| `inventory_barcode_aliases` | `20261215151843` |
| `inventory_bin_counts` | `20261215151854` |
| `label_templates` | `20261215151903` |
| `team_library` | `20261215151911` |
| `label_template_policy_initplan` | `20261215153226` |

Do not reseed production or reapply these installed changes. The repository's original V2 Auth filename also differs from its deployed migration-history timestamp; reconcile the installed history by name and SQL before any broad CLI migration push. No new service key, frontend secret, owner account or Auth redirect configuration was required.

Full-row fingerprints matched before and after the feature migrations for all **462 inventory records, 65 bins and 23 vehicles**. The known quantity sum remained 922, with six uncounted records and original units preserved. The owner account remained an active confirmed Admin. The Library bucket is private with a 50 MiB limit.

[Release CI](https://github.com/talltalecabs-hub/OTR-Team-Communication/actions/runs/49571464725), [merged-main CI](https://github.com/talltalecabs-hub/OTR-Team-Communication/actions/runs/49574704805), and [Pages deployment](https://github.com/talltalecabs-hub/OTR-Team-Communication/actions/runs/49574702535) succeeded. Live read-only checks confirmed V2.2.0, all 462 public inventory records, legacy bin scanning, opening the Use Part form, login gates and iPhone/Fire widths, with no JavaScript errors or stock writes. Anonymous access returns 200 for public role/barcode lookup and 401 for private counts, templates and Library tables. The Cloud browser's proxy CA required forwarding real HTTPS responses through the system-trust client; TLS verification remained enabled.

Supabase security, performance and health checks completed. The new template-policy performance notice was resolved. The existing [leaked-password-protection setting](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) remains disabled; this rollout did not change owner credentials or Auth configuration.

Verify the real Supabase REST/Storage policies and upload/download behavior in staging. Before mass labeling, test a real bin and part with each intended printer/device: save, print, scan back, move, count and compare. If frontend rollback is needed, redeploy the prior main revision and retain the new shared records/audit history.

## Verification

`npm ci --ignore-scripts` installs pinned development tools. Run:

```sh
node scripts/validate.mjs
node scripts/test_barcode.mjs
node scripts/test_label_output.mjs
node scripts/test_fast_move.mjs
npm run test:sql
python scripts/test_portal.py
```

The browser suite requires Playwright 1.55.0, Chromium and PyMuPDF 1.26.6. It intercepts Auth/REST/Storage with isolated fixtures and makes no production writes. The SQL suites use isolated PGlite databases, including installation of all four new migrations together. CI retains responsive screenshots and exact-sized PDF artifacts. The actual printed 2×1 PDF is rasterized at 203 dpi and decoded to confirm its saved QR identity.
