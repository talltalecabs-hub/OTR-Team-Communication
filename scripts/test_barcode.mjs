// Offline decoding and exact-identity resolution. No browser or production API calls.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {createHash} from 'node:crypto';

const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const read=path=>readFileSync(join(root,path),'utf8');
const context=vm.createContext({console,setTimeout,clearTimeout,Uint8ClampedArray,Map,
  document:{body:{},getElementById(){return null;},addEventListener(){}},
  window:{addEventListener(){}},MutationObserver:class{observe(){}},
  inventoryData:[],inventoryBins:[],inventoryTagAliases:new Map()});
vm.runInContext(read('assets/labels.js').match(/const CODE39_PATTERNS=\{[\s\S]*?\n\};/)[0],context);
vm.runInContext(read('assets/vendor/qrcode-generator-1.4.4.js'),context);
vm.runInContext(read('assets/vendor/jsQR-1.4.0.js'),context);
vm.runInContext(read('assets/barcode.js'),context);
const evalCode=code=>vm.runInContext(code,context);
const metadata=JSON.parse(read('assets/vendor/jsQR.source.json'));
assert.equal(createHash('sha256').update(readFileSync(join(root,'assets/vendor/jsQR-1.4.0.js'))).digest('hex'),metadata.sha256);

const part={id:'00000000-0000-4000-8000-000000000001',local_key:'E92-TEST-001',inventory_code:'E92-TEST-001',tag_id:'TAG-SHARED-COILS',item_name:'Six ignition coils',quantity:6};
const bin={id:'00000000-0000-4000-8000-000000000002',bin_code:'E92-018-A',qr_value:'OTR:BIN:E92-018-A'};
context.inventoryData.push(part);context.inventoryBins.push(bin);
context.inventoryTagAliases.set(part.id,['TAG-LEGACY-COILS','OEM-EXTERNAL-001']);
for(const code of ['TAG-SHARED-COILS','TAG-LEGACY-COILS','OEM-EXTERNAL-001','E92-TEST-001',part.id]){
  context.testCode=code;assert.equal(evalCode('resolveInventoryBarcode(testCode).item.id'),part.id);
}
for(const code of ['E92-018-A','OTR:BIN:E92-018-A',' otr:bin:e92-018-a ',']A0E92-018-A']){
  context.testCode=code;assert.equal(evalCode('resolveInventoryBarcode(testCode).bin.id'),bin.id);
}
context.testCode=part.id.toUpperCase();assert.equal(evalCode('resolveInventoryBarcode(testCode).item.id'),part.id);
assert.equal(evalCode("resolveInventoryBarcode('Six ignition coils').type"),'unknown');
assert.equal(evalCode("resolveInventoryBarcode('TAG-SHARED').type"),'unknown');
assert.equal(evalCode("resolveInventoryBarcode('https://example.com/?code=TAG-SHARED-COILS').type"),'unknown');
assert.equal(evalCode("resolveInventoryBarcode('BAD\\u0000CODE').type"),'invalid');
assert.equal(evalCode("resolveInventoryBarcode('\\nTAG-SHARED-COILS').type"),'invalid');
assert.equal(evalCode("normalizeInventoryBarcode(']A0  OEM-SPACE-001  ')"),'OEM-SPACE-001');
assert.equal(evalCode("resolveInventoryBarcode('A'.repeat(201)).type"),'invalid');
context.inventoryData.push({...part,id:'duplicate',inventory_code:'OTHER',local_key:'OTHER'});
assert.equal(evalCode("resolveInventoryBarcode('TAG-SHARED-COILS').type"),'ambiguous');
context.inventoryData.pop();
evalCode("inventoryBarcodeLinks=[{barcode:'OEM-TYPED-PART',inventory_item_id:inventoryData[0].id,inventory_bin_id:null},{barcode:'SHOP-TYPED-BIN',inventory_item_id:null,inventory_bin_id:inventoryBins[0].id},{barcode:'MISSING-RECORD',inventory_item_id:'unavailable',inventory_bin_id:null}]");
assert.equal(evalCode("resolveInventoryBarcode('OEM-TYPED-PART').item.id"),part.id);
assert.equal(evalCode("resolveInventoryBarcode('SHOP-TYPED-BIN').bin.id"),bin.id);
assert.equal(evalCode("resolveInventoryBarcode('MISSING-RECORD').type"),'invalid');
assert.equal(part.quantity,6);

const patterns=evalCode('CODE39_PATTERNS');
function blankImage(width,height){const data=new Uint8ClampedArray(width*height*4);data.fill(255);return {width,height,data};}
function code39Image(value,scale=3){
  let bits='0'.repeat(20);for(const character of '*'+value+'*')bits+=patterns[character]+'0';bits+='0'.repeat(20);
  const image=blankImage(bits.length*scale,120);
  for(let y=15;y<105;y++)for(let x=0;x<image.width;x++)if(bits[Math.floor(x/scale)]==='1'){
    const offset=(y*image.width+x)*4;image.data[offset]=image.data[offset+1]=image.data[offset+2]=0;
  }
  return image;
}
function rotate(image){
  const result=blankImage(image.height,image.width);
  for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
    const source=4*(y*image.width+x),target=4*(x*result.width+(result.width-y-1));
    result.data.set(image.data.subarray(source,source+4),target);
  }
  return result;
}
for(const code of ['E92-018-A','F22-023','TAG-SHARED-COILS','986-000']){
  for(const image of [code39Image(code),rotate(code39Image(code)),rotate(rotate(code39Image(code)))]){
    context.testImage=image;assert.equal(evalCode('decodeInventoryBarcodeImage(testImage)'),code);
  }
}
context.qrCode='TAG-E92-NEW-TEST-00000001';
const matrix=evalCode("(()=>{const qr=qrcode(0,'M');qr.addData(qrCode);qr.make();return Array.from({length:qr.getModuleCount()},(_,r)=>Array.from({length:qr.getModuleCount()},(_,c)=>qr.isDark(r,c)));})()");
const scale=5,margin=4,size=(matrix.length+margin*2)*scale,qrImage=blankImage(size,size);
for(let r=0;r<matrix.length;r++)for(let c=0;c<matrix.length;c++)if(matrix[r][c]){
  for(let y=0;y<scale;y++)for(let x=0;x<scale;x++){
    const offset=(((r+margin)*scale+y)*size+(c+margin)*scale+x)*4;
    qrImage.data[offset]=qrImage.data[offset+1]=qrImage.data[offset+2]=0;
  }
}
for(const image of [qrImage,rotate(qrImage)]){context.testImage=image;assert.equal(evalCode('decodeInventoryBarcodeImage(testImage)'),context.qrCode);}
context.testImage=blankImage(320,240);assert.equal(evalCode('decodeInventoryBarcodeImage(testImage)'),'');
assert.equal(part.quantity,6);

// A late play()/native-format promise from an older camera must never stop or
// replace the next camera. These checks control promises rather than timing sleeps.
const elements={
  barcodeHome:{classList:{contains(){return true;}}},
  barcodeCameraStart:{disabled:false},
  barcodeCameraWrap:{classList:{add(){},remove(){}}},
  barcodeStatus:{textContent:'',classList:{toggle(){}}},
  barcodeVideo:{srcObject:null,pause(){},play(){return Promise.resolve();}}
};
context.document.getElementById=id=>elements[id]||null;context.document.hidden=false;context.window.isSecureContext=true;
const makeStream=()=>{const track={stopped:false,stop(){this.stopped=true;},addEventListener(){}};return {track,getTracks(){return [track];},getVideoTracks(){return [track];}};};
let streams=[],playCount=0,releasePlay,firstVideoStarted;
const firstVideoReady=new Promise(resolve=>{firstVideoStarted=resolve;});
const firstPlay=new Promise(resolve=>{releasePlay=resolve;});
elements.barcodeVideo.play=()=>{if(++playCount===1){firstVideoStarted();return firstPlay;}return Promise.resolve();};
context.navigator={mediaDevices:{async getUserMedia(){return streams.shift();}}};
const first=makeStream(),second=makeStream();streams=[first,second];
const firstStart=evalCode('startBarcodeCamera()');await firstVideoReady;
evalCode('stopBarcodeCamera()');await evalCode('startBarcodeCamera()');
assert.equal(second.track.stopped,false);releasePlay();await firstStart;
assert.equal(second.track.stopped,false,'A late old video.play() must not stop the current stream.');
evalCode('stopBarcodeCamera()');assert.equal(first.track.stopped,true);assert.equal(second.track.stopped,true);

let formatCount=0,releaseFormats,firstFormatsStarted;
const formatsReady=new Promise(resolve=>{firstFormatsStarted=resolve;});
const firstFormats=new Promise(resolve=>{releaseFormats=resolve;});
context.BarcodeDetector=class{constructor(){this.number=formatCount;}static getSupportedFormats(){if(++formatCount===1){firstFormatsStarted();return firstFormats;}return Promise.resolve(['qr_code','code_39']);}async detect(){return [];}};
const third=makeStream(),fourth=makeStream();streams=[third,fourth];
const thirdStart=evalCode('startBarcodeCamera()');await formatsReady;
evalCode('stopBarcodeCamera()');await evalCode('startBarcodeCamera()');const currentDetector=evalCode('barcodeCameraState.detector');
releaseFormats(['qr_code']);await thirdStart;
assert.equal(fourth.track.stopped,false,'A late old supported-formats response must not stop the new stream.');
assert.equal(evalCode('barcodeCameraState.detector'),currentDetector,'An old startup must not overwrite the current detector.');
evalCode('stopBarcodeCamera()');assert.equal(fourth.track.stopped,true);

// Preparation is downstream of an already-confirmed stock save. Retry only tags
// and aliases that saved record; it never invokes create/add/count operations.
let activeScreen='inventoryAdd',tagWrites=0,failAlias=false;
const calls=[],failures=[];
context.portalAuth={session:{user:{id:'staff-user'}},resuming:false};context.portalHasRole=()=>true;
context.document.querySelector=()=>({id:activeScreen});
context.showScreen=id=>{activeScreen=id;};context.showPortalNavNotice=()=>{};
context.inventoryOperationId=()=> 'fixed-request-id';
context.renderLabelPreview=()=>calls.push({name:'preview'});
context.ensurePartTagId=async record=>{if(!record.tag_id){tagWrites++;record.tag_id='TAG-'+record.id;}return record.tag_id;};
context.intakeRequest=async(name,data)=>{calls.push({name,data:{...data}});if(failAlias)throw new Error('Response lost');return {barcode:data.p_code};};
context.loadInventoryBarcodeLinks=async()=>true;
context.loadInventory=async()=>{};
context.findInventoryItem=id=>context.savedRecord?.id===id?context.savedRecord:null;
context.findInventoryBin=id=>context.savedBin?.id===id?context.savedBin:null;
context.showBarcodePreparationFailure=async job=>{failures.push(job.key);activeScreen=job.type==='part'?'inventoryDetail':'binDetail';};
context.openBinLabel=async(id,mode)=>{calls.push({name:'bin-preview',id,mode});context.currentLabelPayload={type:'bin',copies:4};activeScreen='labelPrint';};
context.savedRecord={id:'saved-part',local_key:'SAVED-PART',inventory_code:'SAVED-PART',item_name:'Saved Part',quantity:6,tag_id:null};
evalCode("barcodePendingCreation={type:'part',code:'',autoLabel:true}");
assert.equal(await evalCode("barcodeFinishCreation('part',savedRecord,'np')"),true);
assert.equal(tagWrites,1);assert.equal(context.currentLabelPayload.copies,1);assert.equal(context.currentLabelPayload.media_id,'inch2x1');assert.equal(activeScreen,'labelPrint');
assert.equal(evalCode('barcodePendingCreation'),null);
assert.equal(await evalCode("barcodeFinishCreation('part',savedRecord,'np')"),false);
context.savedBin={id:'saved-bin',bin_code:'F22-023'};activeScreen='binCreate';
evalCode("barcodePendingCreation={type:'bin',code:'',autoLabel:true}");
assert.equal(await evalCode("barcodeFinishCreation('bin',savedBin,'NP')"),true);
assert.equal(context.currentLabelPayload.copies,4);assert.equal(calls.at(-1).mode,'replace');

activeScreen='inventoryAdd';failAlias=true;const beforeTagWrites=tagWrites;
evalCode("barcodePendingCreation={type:'part',code:'OEM-RETRY-001',autoLabel:true}");
assert.equal(await evalCode("barcodeFinishCreation('part',savedRecord,'NP')"),true,'A saved record remains successful even if only its label alias fails.');
assert.equal(tagWrites,beforeTagWrites);assert.equal(evalCode('barcodePreparationJobs.size'),1);assert.equal(failures.at(-1),'part:saved-part');
failAlias=false;await evalCode("retryBarcodeLabelPreparation('part:saved-part')");
const aliasCalls=calls.filter(call=>call.name==='link_inventory_barcode');assert.equal(aliasCalls.length,2);assert.deepEqual(aliasCalls[0].data,aliasCalls[1].data);
assert.equal(evalCode('barcodePreparationJobs.size'),0);assert.equal(context.savedRecord.quantity,6);assert.equal(activeScreen,'labelPrint');
assert(calls.every(call=>['preview','bin-preview','link_inventory_barcode'].includes(call.name)));

activeScreen='inventoryManagement';evalCode("barcodePendingCreation={type:'part',code:'STALE'};barcodeOpeningCreation=true;clearBarcodeCreationContext()");
assert.equal(evalCode('barcodePendingCreation'),null,'An unrelated creation clears stale origin even while another opening promise is pending.');
activeScreen='barcodeHome';evalCode("barcodePendingCreation={type:'part',code:''};clearBarcodeCreationContext()");
assert.equal(evalCode('barcodePendingCreation.type'),'part','The scanner opening its own form preserves origin.');
evalCode('clearBarcodeCreationContext(null,{force:true})');assert.equal(evalCode('barcodePendingCreation'),null);
console.log('PASS: exact aliases; QR/Code39 pixels; vendor integrity; unchanged quantities; stale camera startup isolation; blank create/print defaults; saved-record-only label retries; creation-origin cleanup.');
