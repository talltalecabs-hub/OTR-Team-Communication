# Inventory management V2.3

This update starts from production main `c96b15fec81a229d234f19e326b3428b3797277a` (V2.2.0) and preserves newer inventory entered by the crew. Deployment never reloads a historical seed or workbook.

## Crew workflow

- Choose a Bin ID first when adding a part. The form fills the bin's current cart location. All active bins for that chassis are available. Loose `000` stock can still choose its own cart, and non-cart bins can hold explicit Backstock.
- Public Part Detail shows information, notes, compatible chassis and Use Part. Open **Inventory Management → Edit Part** to reopen the prefilled entry form. Save Changes updates that record, including its name, without changing its UUID, inventory code, tag, barcode, units or source history. Only changed fields are sent. Name-only corrections do not silently verify imported stock or count unknown quantities.
- **Delete Part** requires confirmation and removes the record from active stock/search/move choices. The last count, printed identity and ledger remain. Opening its barcode permits Staff to restore it in Management; restored stock returns Unassigned (or Backstock), with no stale bin/cart placement. Deleted records cannot be consumed or changed by older clients/API calls.
- **Create Bin** offers the lowest unused positive chassis number, including vacated numbers. `000` is reserved, and active sub-bins occupy their parent number. Reusing a deleted Bin ID reopens the same empty historical row; it never restores old contents or sub-bins. Reopened sub-bins inherit their current parent cart.
- Incoming stock confirmation shows the incoming and existing conditions. Add/Replace requires the same New, Used or Mixed group. Other conditions require a separate record or a deliberate condition correction first. Unknown legacy descriptions are never guessed. Quantity/unit/unknown-count checks remain.
- Inventory Activity shows the current actual part name, with snapshot fallback. Codes, bins, carts, actors and quantities remain visible as context; historical snapshots are not rewritten.

## Account initials

Signed-in accounts store `otr_initials` in their own Supabase Auth display metadata. This field never grants access. Current server-controlled app metadata still determines Public/Staff/Admin roles and password setup requirements.

The owner explicitly supplied **NPH**; the additive migration sets it only if their existing profile is empty. Other accounts set initials once, then return to their intended action. **My Initials** changes this display profile. Initials inputs are filled/hidden for signed-in accounts; logged-out Use Part still asks for initials.

New inventory ledger events retain both canonical initials and the authenticated user UUID. Existing event rows are unchanged. Legacy clients without the profile API remain compatible during deployment. Session tokens remain tab-scoped; no new local inventory storage is added.

## Database changes and deployment

Apply only these new reviewed migrations, in order, after PR validation and before publishing the new static client:

1. `20261215163424_portal_account_initials.sql`: own-account initials lookup, owner display profile, access response, legacy actor normalization and new-event UUID attribution.
2. `20261215163715_inventory_management_controls.sql`: private request journal; Staff-only part edit/delete/restore and empty-bin create/reuse operations; archived-part write guard; required-condition intake overload; consistent retirement/identity lock order.

New private workers re-check the current Staff role and use a fixed search path. Private journal rows are inaccessible to clients and protected by RLS. Expected timestamps prevent stale full-form edits; UUID request identities make response-loss retries safe. Public Use Part, existing six-argument intake and printed barcode mappings stay available. No existing inventory, bin or vehicle row is changed by installing either migration.

The migration journal timestamps in production may differ from historical repository filenames. Do not run a broad push, replay old SQL or reseed production. Capture current inventory/bin/vehicle fingerprints immediately before and after installation, accounting for real crew activity. Confirm the owner remains an active Admin, then merge the validated feature PR and verify Pages plus public read-only browser flows. PR rollout notes hold the production migration/deployment evidence.

## Validation

`node scripts/validate.mjs` checks JavaScript syntax, inline handlers and historical fixtures. Barcode, label and Fast Move rendering/transport checks retain exact four 4×6 bin copies and one 2×1 part tag.

`npm run test:sql` includes isolated PostgreSQL coverage for current-role denial, canonical account attribution, same-record preservation, concurrent edit rejection, idempotent retries, archive/restore guards, empty-bin reuse/parent inheritance and cross-condition count rejection with unchanged stock.

`python scripts/test_portal.py` intercepts all Auth/REST/Storage requests. It covers the existing portal, new edit flow, activity names, default/legacy manual initials, owner automatic initials, future-user profile setup/destination return, deletion/restoration, bin reuse, condition separation, and iPhone/Fire layouts. Lost-response tests verify one correction/bin with a successful retry. No fixture test writes production.

Direct Bluetooth/network transport still requires the actual printer make/model; OS/browser printing and exact SVG/PDF output remain available.
