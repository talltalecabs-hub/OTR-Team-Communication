# Inventory entry, counting and organization — V2.4.0

This pass builds on production V2.3.0 at `631d23646db6f4c963c76adc031dfd040cbf4d1a` and focuses on entering stock, counting bins and physical placement.

## Placement and entry

Choose a chassis and bin first. Bin choices display `ID — Name`. Normal bins own their cart assignment; Add/Edit, Verify and Quick Move fill that cart and make it read-only. Choosing another bin changes the inherited cart. Loose `000` stock and parts without a bin keep a manual location. Existing unbinned cart assignments survive opening Edit or Verify. Backstock can use a shop bin without a mobile cart or remain without a bin.

Add/Edit keeps name, quantity, New/Used/Mixed condition, inventory type, chassis/bin, Fits and Notes visible. Category, part number, vehicle assignment and use case are under **More Details**, closed initially. Hidden optional values still save and survive unrelated corrections. Editing retains the same part identity/barcode, units, source metadata and audit history. Add Another and condition-safe incoming-stock confirmation are preserved.

## Count from a list or scan

Open **Bin Activities → Reconcile Count → Start Count**. List mode offers **Count Is Right** for known quantities and **Enter Count** for actual numbers. Unknown counts require a number; they cannot be confirmed by assuming zero. Scan Part opens the existing camera/label flow. Both modes save observations in the same shared Supabase count session.

Observations do not change stock. Review the comparison and choose **Apply Reviewed Counts** with account initials. Only explicitly confirmed rows are physically verified. Matching counts now receive verification timestamps/initials and ledger events as well as differing counts. Quantity-correction totals count real quantity changes; matching verification is reported separately. Unconfirmed rows, including unknown quantities, remain unchanged. Existing revisions, request retries, current-role checks and concurrent-inventory conflict detection remain in effect. Refresh Comparison requests a new physical confirmation for changed parts.

## Empty stock and ordering

Known zero-quantity records disappear from normal bin contents, bin directory content counts and movement pickers. Unknown quantities and stock remaining after partial use stay visible. Records are retained for management, barcode lookup, receipts, shared counts and history. Receiving stock into an existing zero record makes it visible again without creating another identity.

A database trigger sets `reorder_flag` in the original inventory write after every successful Use Part, including partial/uncounted use, and whenever active stock has a known zero count. This covers quantity correction, bin count application and creation of an empty record. Archived/merged identities are excluded. A count increase does not silently clear a review flag.

Installation flags existing active zero records without altering quantities, placement, identities, source data or verification. These flag-only updates generate explicit **SYSTEM** ledger entries with operation type `automatic_reorder_initialization`. Existing events remain intact.

Staff can open **Inventory Management → Needs Ordering**, filter Mobile/Backstock and compatible chassis, and copy a purchasing list. It includes known empty and uncounted flagged records, with actual part name, condition, quantity on hand, part number, location and Bin ID. It is a read-only view: opening, filtering and copying do not change stock. If clipboard access is unavailable, a selectable text box is provided.

## Migrations and rollout

Apply only these reviewed new migrations, in order, before publishing the static client:

1. `20261215210600_automatic_inventory_reorder.sql`: original-write reorder trigger and audited flag initialization for existing active empty stock.
2. `20261215221004_bin_count_verification.sql`: counted-row verification in the existing checked/atomic Apply worker. Installation itself does not apply any count or change stock.

Production history timestamps may differ from repository migration filenames. Do not replay old migrations, broadly push or reseed production. Capture fresh before/after inventory fingerprints excluding only `reorder_flag` and `updated_at`, with unchanged quantities, units, placement, identities and source metadata; check bins/vehicles and the expected new SYSTEM events. An already-open count whose baseline was affected by flag initialization may require Refresh Comparison and explicit confirmation before applying.

Owner roles, credentials, the exact vehicle registry, public crew use/forms, labels and historical links remain as before. No offline inventory queue or new persistent device cache is added. The separate Move-to-Backstock shortcut change remains deferred; Quick Move's existing quantity selection still supports partial moves. Printer-specific Bluetooth/network transport, trackside quick-use redesign, undo, pack lists and homepage changes are outside this pass.

## Validation

Run `node scripts/validate.mjs`, barcode/label/Fast Move checks, `npm run test:sql`, and `python scripts/test_portal.py`. Browser tests intercept all backend traffic, including the new `test_entry_organization.py` scenarios. They cover named bin-first placement, loose/unbinned carts, collapsed details, same-record correction, shared list counts, unconfirmed/unknown safety, verification on Apply, hidden empty stock, receiving into an empty record, ordering filters/copy/fallback, authorization and iPhone/Fire layouts. Isolated PostgreSQL tests cover automatic reorder on use/correction/creation/unknown stock, auditable flag-only initialization, verified matching counts, unchanged unconfirmed rows and retry-safe Apply.

The released code text export is generated from the final main commit and includes every tracked file plus a read-only snapshot of installed application database definitions and access rules. PR rollout notes hold actual migration/deployment evidence.
