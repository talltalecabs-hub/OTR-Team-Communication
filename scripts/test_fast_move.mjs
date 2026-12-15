// Destination selection and source scoping. Uses isolated records and a fake
// transport; the real mutation/ledger rules remain in the SQL/browser suites.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const nodes=new Map();
class Element{
  constructor(){this.value='';this.options=[];this.hidden=false;this.disabled=false;this.checked=false;this._html='';this.textContent='';this.classList={toggle:(name,on)=>{this[name]=on;}};}
  set innerHTML(html){this._html=html;this.options=[...html.matchAll(/<option(?: value="([^"]*)")?[^>]*>([^<]*)<\/option>/g)].map(m=>({value:m[1]??m[2]}));if(this.options.length)this.value=this.options[0].value;}
  get innerHTML(){return this._html;}
  replaceChildren(){this.innerHTML='';}
  focus(){}
  closest(){return this;}
}
const element=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
const records=[
  {id:'part-coil',local_key:'COIL',inventory_code:'COIL',item_name:'Ignition coil',quantity:6,quantity_unit:'pcs',platform:'E92',stock_category:'Mobile',cart_code:'E92-A',inventory_bin_id:'bin-source'},
  {id:'part-fan',local_key:'FAN',inventory_code:'FAN',item_name:'Radiator fan',quantity:2,quantity_unit:'pcs',platform:'F30',stock_category:'Mobile',cart_code:'F30-B',inventory_bin_id:'bin-destination'},
  {id:'part-unknown',local_key:'UNKNOWN',inventory_code:'UNKNOWN',item_name:'Uncounted clips',quantity:null,platform:'E92',stock_category:'Mobile',inventory_bin_id:'bin-source'},
  {id:'part-merged',local_key:'MERGED',inventory_code:'MERGED',item_name:'Merged obsolete row',quantity:0,status:'Merged',platform:'E92',inventory_bin_id:'bin-source'}
];
const alerts=[],requests=[];let active='inventoryItemManagement';
const context=vm.createContext({console,document:{getElementById:element,querySelector:()=>({id:active})},inventoryData:records,inventoryBackendReady:true,
  inventoryInitials:id=>element(id).value.trim().toUpperCase(),inventoryOperationId:()=> '55555555-5555-4555-8555-555555555555',inventoryEventHeaders:actor=>({'x-otr-initials':actor}),
  portalHasRole:()=>true,loadInventory:async()=>{},findInventoryItem:key=>records.find(r=>[r.id,r.local_key].includes(key)),
  inventoryItemIsActive:item=>Boolean(item)&&!['Archived','Merged'].includes(item.status),
  inventoryMatchesSearch:(item,q)=>[item.item_name,item.inventory_code].join(' ').toLowerCase().includes(q),
  inventoryStockCategoryLabel:item=>item.stock_category||'Mobile',inventoryQuantityLabel:item=>item.quantity===null?'Uncounted':`${item.quantity} ${item.quantity_unit||'pcs'}`,
  inventoryItemLocationLabel:item=>item.stock_category==='Backstock'?'Backstock':item.cart_code||'Unassigned',
  escapeHtml:value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;').replaceAll("'",'&#39;'),
  SUPABASE_URL:'https://fixture.invalid',showScreen:id=>{active=id;},showPortalNavNotice(){},alert:message=>alerts.push(message),openInventoryDetail(){},
  portalFetch:async(url,options)=>{requests.push({url,payload:JSON.parse(options.body)});return {ok:true,json:async()=>({item_id:'part-coil'})};}
});
const evaluate=code=>vm.runInContext(code,context);
vm.runInContext(readFileSync(new URL('../assets/labels.js',import.meta.url),'utf8'),context);
evaluate(`inventoryBinsReady=true;inventoryCartsReady=true;
  inventoryBins=[
    {id:'bin-source',bin_code:'E92-006',name:'Ignition',model:'E92',cart_location:'A',status:'Active'},
    {id:'bin-destination',bin_code:'F30-007',name:'Destination',model:'F30',cart_location:'B',status:'Active'},
    {id:'bin-loose',bin_code:'F30-000',name:'Loose',model:'F30',status:'Active'},
    {id:'bin-deleted',bin_code:'F30-020',model:'F30',cart_location:'B',status:'Archived'}];
  inventoryCarts=[{platform:'E92',cart_code:'E92-A'},{platform:'F30',cart_code:'F30-B'}];
  openBinDetail=async()=>{};`);

// A part entry retains its source and immediately asks where it should go.
await evaluate(`openAssignPartToBin('','COIL')`);
assert.equal(evaluate('currentBinAssignmentItem.id'),'part-coil');
assert.equal(element('assignPartPicker').hidden,true);
assert.equal(element('assignPartDestination').hidden,false);
assert.equal(element('assignInventoryType').value,'');
assert.equal(element('assignBinSelect').value,'__CHOOSE__');
assert.match(element('assignPartSelected').innerHTML,/From: E92-A/);
assert.doesNotMatch(element('assignPartSelected').innerHTML,/Choose a Different Part/);
await evaluate('assignSelectedPartToBin()');assert.equal(requests.length,0);
element('assignInventoryType').value='Mobile';evaluate('refreshFastMovePlacement()');
assert.equal(element('assignPartCart').value,'__CHOOSE__');
await evaluate('assignSelectedPartToBin()');assert.equal(requests.length,0);
element('assignChassis').value='F30';evaluate('refreshFastMovePlacement()');
assert.equal(element('assignBinSelect').disabled,false);
// The destination bin can be chosen before any cart.
assert.equal(element('assignPartCart').value,'__CHOOSE__');
assert.ok(element('assignBinSelect').options.some(o=>o.value==='bin-destination'));
assert.ok(element('assignBinSelect').options.some(o=>o.value==='bin-loose'));
assert.ok(!element('assignBinSelect').options.some(o=>['bin-source','bin-deleted'].includes(o.value)));
element('assignBinSelect').value='bin-destination';evaluate('refreshLooseCartAssignment()');
assert.equal(element('assignPartCart').value,'F30-B');assert.equal(element('assignPartCart').disabled,true);
assert.match(element('assignPartDestinationSummary').textContent,/F30-B.*F30-007/);
element('assignBinSelect').value='bin-loose';evaluate('refreshLooseCartAssignment()');assert.equal(element('assignPartCart').disabled,false);
element('assignBinSelect').value='bin-destination';evaluate('refreshLooseCartAssignment()');assert.equal(element('assignPartCart').disabled,true);
element('assignPartQty').value='2';element('assignPartInitials').value='qa';
await evaluate('assignSelectedPartToBin()');
assert.equal(requests.length,1);
assert.deepEqual(Object.fromEntries(Object.entries(requests[0].payload).filter(([key])=>['p_item_id','p_quantity','p_bin_id','p_cart_code','p_stock_category'].includes(key))),{p_item_id:'part-coil',p_stock_category:'Mobile',p_cart_code:'F30-B',p_bin_id:'bin-destination',p_quantity:2});
assert.equal(records[0].quantity,6);

// A bin entry chooses a source FROM that bin rather than bringing arbitrary
// stock into it. The destination starts empty after selecting the source.
await evaluate(`openAssignPartToBin('E92-006')`);
assert.equal(element('assignPartPicker').hidden,false);
assert.equal(element('assignPartDestination').hidden,true);
assert.match(element('assignPartMatches').innerHTML,/Ignition coil/);
assert.match(element('assignPartMatches').innerHTML,/Uncounted clips/);
assert.doesNotMatch(element('assignPartMatches').innerHTML,/Radiator fan|Merged obsolete row/);
assert.equal(evaluate(`selectPartForBin('FAN')`),false);
assert.equal(evaluate('currentBinAssignmentItem'),null);
assert.equal(evaluate(`selectPartForBin('COIL')`),true);
assert.equal(element('assignPartPicker').hidden,true);
assert.equal(element('assignInventoryType').value,'');
assert.equal(element('assignBinSelect').value,'__CHOOSE__');
evaluate('clearFastMovePart()');assert.equal(element('assignPartPicker').hidden,false);

// Backstock is an explicit destination even without a physical bin/cart.
evaluate(`selectPartForBin('COIL')`);element('assignInventoryType').value='Backstock';evaluate('refreshFastMovePlacement()');
assert.equal(element('assignBinSelect').value,'');assert.equal(element('assignPartCart').disabled,true);
element('assignPartQty').value='1';element('assignPartInitials').value='qa';
await evaluate('assignSelectedPartToBin()');
assert.equal(requests.length,2);assert.equal(requests[1].payload.p_stock_category,'Backstock');assert.equal(requests[1].payload.p_bin_id,null);assert.equal(requests[1].payload.p_cart_code,null);

// Unknown counts cannot be moved, and logout clears stale source/initials.
await evaluate(`openAssignPartToBin('','UNKNOWN')`);element('assignInventoryType').value='Backstock';evaluate('refreshFastMovePlacement()');
element('assignPartQty').value='1';element('assignPartInitials').value='qa';
await evaluate('assignSelectedPartToBin()');assert.equal(requests.length,2);assert.match(alerts.at(-1),/Count this inventory/);
evaluate('clearFastMoveState()');assert.equal(evaluate('currentBinAssignmentItem'),null);assert.equal(element('assignPartInitials').value,'');
console.log('PASS part-to-destination Fast Move, source-bin scoping, explicit target choices, Backstock, quantity safeguards and unchanged transport contract');
