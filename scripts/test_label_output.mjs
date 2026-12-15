// Pure rendering checks. No network, printers, production inventory or child processes.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const nodes=new Map();
function node(){return {innerHTML:'',textContent:'',value:'',style:{setProperty(){}},classList:{toggle(){},contains(){return true;}},parentNode:null};}
const context=vm.createContext({console,File,URL,Blob,setTimeout,crypto,location:{href:'https://example.invalid/'},navigator:{},document:{getElementById:id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},body:{dataset:{},style:{setProperty(){}},classList:{toggle(){}}},head:{appendChild(n){n.parentNode=this;}},createElement:()=>node()},escapeHtml:value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;'),inventoryStockCategoryLabel:item=>item.stock_category||'Mobile',portalHasRole:()=>false,portalFetch:()=>{throw new Error('Rendering must not write inventory');},window:{print(){context.printCalls++;}},printCalls:0,showScreen(){}});
vm.runInContext(read('assets/vendor/qrcode-generator-1.4.4.js'),context);
vm.runInContext(read('assets/vendor/jsQR-1.4.0.js'),context);
vm.runInContext(read('assets/labels.js'),context);
vm.runInContext(read('assets/label-templates.js'),context);
const evaluate=code=>vm.runInContext(code,context);
evaluate(`inventoryBinsReady=true;inventoryBins=[{id:'bin-1',bin_code:'E92-023',name:'Misc Hardware',make:'BMW',model:'E92',cart_location:'A',status:'Active'}];`);
await evaluate(`openBinLabel('E92-023')`);
assert.equal((nodes.get('labelPrintCanvas').innerHTML.match(/class="label-copy"/g)||[]).length,4);
assert.equal(evaluate('currentLabelPayload.copies'),4);
assert.equal(evaluate('labelMediaFor(currentLabelPayload)'),'inch4x6');
assert.match(nodes.get('labelPrintCanvas').innerHTML,/E92-023/);
assert.match(nodes.get('labelPrintCanvas').innerHTML,/Misc Hardware/);
const binSvg=evaluate('currentLabelSvg()');assert.match(binSvg,/width="101.6mm" height="152.4mm"/);assert.match(binSvg,/E92-023/);
evaluate(`currentLabelPayload={type:'part',item:{id:'part-1',item_name:'Ignition Coil',tag_id:'TAG-PART-12345678',quantity:6,quantity_unit:'pcs',platform:'E92',condition:'New',part_number:'1213',inventory_bin_id:'bin-1'}};renderLabelPreview();`);
assert.equal(evaluate('labelMediaFor(currentLabelPayload)'),'inch2x1');assert.equal(evaluate('currentLabelPayload.copies'),1);
assert.equal((nodes.get('labelPrintCanvas').innerHTML.match(/class="label-copy"/g)||[]).length,1);
assert.doesNotMatch(nodes.get('labelPrintCanvas').innerHTML,/QTY 6|part-tag-quantity/);
assert.match(nodes.get('labelPrintCanvas').innerHTML,/IGNITION COIL/);
assert.match(nodes.get('labelPrintCanvas').innerHTML,/NEW/);
const partSvg=evaluate('currentLabelSvg()');assert.match(partSvg,/width="50.8mm" height="25.4mm"/);
evaluate('changeLabelCopies(2)');assert.equal((nodes.get('labelPrintCanvas').innerHTML.match(/class="label-copy"/g)||[]).length,2);
evaluate('printCurrentLabel()');assert.equal(context.printCalls,1);assert.equal(evaluate('currentLabelPayload.item.quantity'),6);
for(const [id,width,height] of [['inch4x6',101.6,152.4],['metric25x50',50,25],['metric150x100',150,100]]){
  evaluate(`changeLabelMedia('${id}')`);assert.equal(evaluate('LABEL_MEDIA[labelMediaFor(currentLabelPayload)].width_mm'),width);assert.equal(evaluate('LABEL_MEDIA[labelMediaFor(currentLabelPayload)].height_mm'),height);
}
evaluate(`currentLabelPayload.template={width_mm:80,height_mm:40,config:{heading:'SUPPORT',footer:'<script>alert(1)</script>',font_scale:1}};renderLabelPreview();`);
assert.equal(evaluate('labelMediaFor(currentLabelPayload)'),'template');assert.match(nodes.get('labelPrintCanvas').innerHTML,/&lt;script&gt;/i);assert.doesNotMatch(nodes.get('labelPrintCanvas').innerHTML,/<script>/);
assert.equal(evaluate('currentLabelPayload.item.tag_id'),'TAG-PART-12345678');
evaluate(`currentLabelPayload.template={width_mm:1000,height_mm:1,config:{}};configureLabelPayloadTemplate(currentLabelPayload)`);assert.equal(evaluate('currentLabelPayload.template'),null);
// Decode the actual QR matrix using an independent decoder at a conservative
// 203dpi thermal rendering: 3 dots/module, including four white modules/side.
const identity='TAG-'+('I'.repeat(20))+'-12345678';
context.testIdentity=identity;
const matrix=evaluate("(()=>{const qr=qrcode(0,'M');qr.addData(testIdentity);qr.make();return qr;})()");
const modules=matrix.getModuleCount(),dotSize=Math.floor(17*203/25.4/(modules+8));assert.ok(dotSize>=3);
const side=(modules+8)*dotSize,pixels=new Uint8ClampedArray(side*side*4).fill(255);
for(let row=0;row<modules;row++)for(let column=0;column<modules;column++)if(matrix.isDark(row,column)){
  for(let dy=0;dy<dotSize;dy++)for(let dx=0;dx<dotSize;dx++){const offset=4*(((row+4)*dotSize+dy)*side+(column+4)*dotSize+dx);pixels[offset]=pixels[offset+1]=pixels[offset+2]=0;}
}
context.testPixels=pixels;context.testSide=side;
assert.equal(evaluate('jsQR(testPixels,testSide,testSide).data'),identity);
// Confirmed bin creation and an already-saved retry both reach the Barcode
// label hook, without starting another insert or treating print failure as save failure.
context.document.querySelectorAll=()=>[];context.inventoryInitials=()=> 'QA';context.inventoryOperationId=()=> '22222222-2222-4222-8222-222222222222';
context.showPortalNavNotice=message=>{context.lastNotice=message;};context.alert=message=>{context.lastAlert=message;};
for(const [id,value] of Object.entries({binMake:'BMW',binModel:'E92',binSystem:'Miscellaneous',binSubsystem:'General',binCodePreview:'E92-024',binCartLocation:'A'}))context.document.getElementById(id).value=value;
context.barcodePendingCreation={type:'bin',code:'',autoLabel:true};context.binInserts=0;context.binLabelHooks=0;
context.barcodeFinishCreation=async(type,bin,actor)=>{assert.equal(type,'bin');assert.equal(actor,'QA');assert.equal(bin.bin_code,'E92-024');context.binLabelHooks++;return true;};
evaluate("binCodeAutomatic=false;loadInventoryBins=async()=>true;insertInventoryBin=async(payload)=>{binInserts++;return payload;};openBinDetail=async()=>{};");
await evaluate('createInventoryBin()');assert.equal(context.binInserts,1);assert.equal(context.binLabelHooks,1);assert.equal(context.lastAlert,undefined);
evaluate("inventoryBins=inventoryBins.filter(bin=>bin.bin_code!=='E92-024');");
await evaluate('createInventoryBin()');assert.equal(context.binInserts,2);assert.equal(context.binLabelHooks,2);
evaluate("inventoryBins=inventoryBins.filter(bin=>bin.bin_code!=='E92-024');");
context.barcodeFinishCreation=async()=>{throw new Error('Printer unavailable');};context.console={...console,error(){}};
await evaluate('createInventoryBin()');assert.equal(context.binInserts,3);assert.equal(context.lastAlert,undefined);assert.match(context.lastNotice,/saved.*prepare its label/i);
const css=read('assets/label-templates.css');assert.match(css,/\.label-copy\{[^}]*break-after:page/s);assert.match(css,/\.label-copy:last-child\{break-after:auto/);assert.match(css,/@page otr-part-inch\{size:2in 1in/);
// A frequently edited template must not hide older, still-current templates.
context.SUPABASE_URL='https://example.invalid';context.portalAuth={generation:1,session:{user:{id:'staff'}}};context.portalHasRole=()=>true;
const versions=Array.from({length:201},(_,index)=>({id:'v'+index,template_key:'one',revision:201-index,name:'Frequent template'}));
versions.push({id:'older',template_key:'two',revision:1,name:'Older template'});
let reads=0;
context.portalFetch=async resource=>{const offset=Number(new URL(resource).searchParams.get('offset'));reads++;return {ok:true,json:async()=>versions.slice(offset,offset+200)};};
assert.equal(await evaluate('loadLabelTemplates(true)'),true);assert.equal(reads,2);
assert.equal(evaluate('labelTemplatesState.rows.length'),2);
assert.equal(evaluate('labelTemplatesState.rows.find(row=>row.template_key==="one").revision'),201);
console.log('PASS default 4 bin / 1 part copies, exact inch stock, legacy stock, stable identities, escaped templates, export dimensions, 203dpi QR decoding and no print mutations');
