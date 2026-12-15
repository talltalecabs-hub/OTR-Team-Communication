// All databases in these suites are isolated PGlite instances, without credentials.
import {execFileSync} from 'node:child_process';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const directory=dirname(fileURLToPath(import.meta.url));
for(const suite of ['test_inventory_update.mjs','test_inventory_crew.mjs',
  'test_inventory_workspace.mjs','test_vehicle_admin.mjs','test_auth_access.mjs',
  'test_barcode_aliases.mjs','test_inventory_counts.mjs','test_label_templates.mjs',
  'test_team_library.mjs','test_inventory_management.mjs']){
  execFileSync(process.execPath,[join(directory,suite)],{stdio:'inherit'});
}
