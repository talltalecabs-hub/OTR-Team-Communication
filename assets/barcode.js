// Inventory identity is shared. Camera frames and pending scan text stay in memory.
// A scan only resolves a record; quantities change through an explicit part/count action.
const barcodeCameraState={stream:null,detector:null,timer:null,generation:0,busy:false,candidate:'',matches:0,canvas:null};
const inventoryBarcodeState={mode:'browse',onScan:null,returnScreen:'inventoryHome',pendingCode:'',busy:false,loadGeneration:0,linkRequest:null};
let barcodePendingCreation=null;
let barcodeOpeningCreation=false;
let inventoryBarcodeLinks=[];
let inventoryBarcodeLinksReady=false;
let inventoryBarcodeLinksGeneration=0;
const barcodePreparationJobs=new Map();

function normalizeInventoryBarcode(value){
  const raw=String(value??'');if(/[\x00-\x1f\x7f]/.test(raw))return '';
  let code=raw.trim();
  // Ignore a scanner's AIM symbology identifier, never arbitrary leading characters.
  code=code.replace(/^\][A-Za-z][0-9]/,'').trim();
  if(!code||code.length>200||/[\x00-\x1f\x7f]/.test(code))return '';
  const wrapped=code.match(/^OTR:(BIN|PART|ITEM):(.+)$/i);
  if(wrapped)code=wrapped[2].trim();
  if(/^(?:E92|F22|F30|986)-\d{3,}(?:-[A-Z]+)?$/i.test(code))return code.toUpperCase();
  if(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(code))return code.toLowerCase();
  return code;
}

function resolveInventoryBarcode(value){
  const code=normalizeInventoryBarcode(value);
  if(!code)return {type:'invalid',code:'',message:'Enter a barcode of 1–200 characters without control characters.'};
  // Match identities exactly. Part names and partial search matches must never resolve scans.
  const aliases=inventoryBarcodeLinks.filter(link=>normalizeInventoryBarcode(link.barcode)===code);
  const items=inventoryData.filter(item=>item.status!=='Merged'&&([
    item.id,item.local_key,item.inventory_code,item.tag_id,...(inventoryTagAliases.get(item.id)||[])
  ].some(key=>key!==null&&key!==undefined&&String(key)===code)||aliases.some(link=>link.inventory_item_id===item.id)));
  const bins=inventoryBins.filter(bin=>[bin.id,bin.bin_code,bin.qr_value].some(key=>key&&normalizeInventoryBarcode(key)===code)||aliases.some(link=>link.inventory_bin_id===bin.id));
  if(items.length+bins.length>1)return {type:'ambiguous',code,message:'This code matches more than one record. Open inventory search to review it.'};
  if(items.length)return {type:'part',code,item:items[0]};
  if(bins.length)return {type:'bin',code,bin:bins[0]};
  if(aliases.length)return {type:'invalid',code,message:'This barcode is linked, but its record could not be loaded. Refresh shared inventory before continuing.'};
  return {type:'unknown',code};
}

async function loadInventoryBarcodeLinks(){
  const generation=++inventoryBarcodeLinksGeneration;
  try{
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/rpc/inventory_barcode_links`,{headers:{apikey:SUPABASE_KEY},cache:'no-store'});
    if(!response.ok)throw new Error('Barcode links unavailable');
    const rows=await response.json();
    if(!Array.isArray(rows)||rows.some(row=>!normalizeInventoryBarcode(row.barcode)||Boolean(row.inventory_item_id)===Boolean(row.inventory_bin_id)))throw new Error('Invalid barcode links');
    if(generation!==inventoryBarcodeLinksGeneration)return false;
    inventoryBarcodeLinks=rows;inventoryBarcodeLinksReady=true;return true;
  }catch(error){if(generation===inventoryBarcodeLinksGeneration){inventoryBarcodeLinks=[];inventoryBarcodeLinksReady=false;}return false;}
}

function barcodeScreenActive(){return document.getElementById('barcodeHome')?.classList.contains('active');}
function barcodeStatus(message,isError=false){
  const node=document.getElementById('barcodeStatus');if(!node)return;
  node.textContent=message;node.classList.toggle('barcode-error',Boolean(isError));
}

async function openBarcodeScanner(options={}){
  stopBarcodeCamera();
  const generation=++inventoryBarcodeState.loadGeneration;
  inventoryBarcodeState.mode=options.mode==='count'?'count':'browse';
  inventoryBarcodeState.onScan=options.onScan||null;
  inventoryBarcodeState.returnScreen=options.returnScreen||'inventoryHome';
  inventoryBarcodeState.pendingCode='';inventoryBarcodeState.busy=false;inventoryBarcodeState.linkRequest=null;
  const wrap=document.getElementById('barcodeWrap');if(!wrap)return;
  wrap.innerHTML=`<div class="barcode-heading"><div class="eyebrow">INVENTORY</div><h2 class="sectiontitle">${inventoryBarcodeState.mode==='count'?'Scan for Bin Count':'Barcode'}</h2><p>${inventoryBarcodeState.mode==='count'?'Scan one part code, then confirm the quantity physically present.':'Scan a label to open its part or bin, or create a new record and label.'}</p></div>
    <div class="card barcode-panel">
      <div class="actions"><button id="barcodeCameraStart" type="button" class="primary" onclick="startBarcodeCamera()">Open Camera</button><button type="button" class="secondary" onclick="focusBarcodeInput()">Enter / Scan Code</button></div>
      <div id="barcodeCameraWrap" class="barcode-camera-wrap hidden"><video id="barcodeVideo" autoplay playsinline muted aria-label="Barcode camera preview"></video><p class="small">Hold one QR or OTR Code 39 label inside the camera view.</p><button id="barcodeCameraStop" type="button" class="secondary" onclick="stopBarcodeCamera()">Stop Camera</button></div>
      <form id="barcodeForm" onsubmit="submitBarcodeScan(event)"><label for="barcodeValue">Barcode or Bin ID</label><div class="barcode-input-row"><input id="barcodeValue" type="text" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Scan or enter a code" /><button id="barcodeOpenButton" type="submit" class="primary">${inventoryBarcodeState.mode==='count'?'Confirm Code':'Open'}</button></div></form>
      <p id="barcodeStatus" class="small" role="status" aria-live="polite">Loading shared inventory…</p>
      <div id="barcodeUnknownActions" class="hidden"></div><div id="barcodeLinkWrap" class="hidden"></div>
    </div>
    ${inventoryBarcodeState.mode==='browse'?'<div class="grid barcode-create-grid"><button class="bigbtn live-feature" type="button" onclick="barcodeCreatePart(\'\')"><strong>Add Part + Label</strong><span>Save a shared part record, confirm quantity, and print one tag.</span></button><button class="bigbtn live-feature" type="button" onclick="barcodeCreateBin(\'\')"><strong>Add Bin + Labels</strong><span>Use the next chassis Bin ID and print four sides.</span></button></div>':''}
    <div id="barcodePendingLabels"></div><p class="small barcode-privacy">Camera images are processed on this device and are not uploaded or stored. Keyboard scanners also work in the code field.</p>`;
  showScreen('barcodeHome');
  renderBarcodePendingPreparations();
  await Promise.all([loadInventory(),loadInventoryBarcodeLinks()]);
  if(generation!==inventoryBarcodeState.loadGeneration||!barcodeScreenActive())return;
  barcodeStatus(inventoryBackendReady&&inventoryBinsReady?(inventoryBarcodeLinksReady?'Ready to scan. Shared part labels identify a stock record; confirm quantity during the part action.':'Existing label IDs are ready. Additional barcode links are unavailable; unknown codes cannot be safely linked or created until the connection is restored.'):'Shared inventory could not be loaded. Reopen Barcode when connected before creating or linking labels.',!inventoryBackendReady||!inventoryBinsReady||!inventoryBarcodeLinksReady);
}

function focusBarcodeInput(){stopBarcodeCamera();document.getElementById('barcodeValue')?.focus();}
function cancelBarcodeScanner(){
  const target=inventoryBarcodeState.returnScreen;stopBarcodeCamera();
  inventoryBarcodeState.onScan=null;inventoryBarcodeState.pendingCode='';
  portalBack(target);
}
function submitBarcodeScan(event,value){event?.preventDefault();return acceptInventoryBarcode(value??document.getElementById('barcodeValue')?.value);}

async function acceptInventoryBarcode(value){
  if(inventoryBarcodeState.busy||!barcodeScreenActive())return;
  stopBarcodeCamera();
  const resolved=resolveInventoryBarcode(value);
  const input=document.getElementById('barcodeValue');if(input)input.value=resolved.code;
  const unknown=document.getElementById('barcodeUnknownActions');if(unknown){unknown.replaceChildren();unknown.classList.add('hidden');}
  document.getElementById('barcodeLinkWrap')?.classList.add('hidden');
  inventoryBarcodeState.pendingCode='';
  if(resolved.type==='invalid'||resolved.type==='ambiguous'){barcodeStatus(resolved.message,true);return;}
  if(!inventoryBackendReady||!inventoryBinsReady){barcodeStatus('Shared inventory is unavailable. Reopen Barcode before resolving a code.',true);return;}
  inventoryBarcodeState.busy=true;
  try{
    if(inventoryBarcodeState.mode==='count'&&inventoryBarcodeState.onScan){
      const callback=typeof inventoryBarcodeState.onScan==='function'?inventoryBarcodeState.onScan:window[inventoryBarcodeState.onScan];
      if(typeof callback!=='function'){barcodeStatus('The count session is no longer available. Return to the bin and reopen its count.',true);return;}
      showScreen(inventoryBarcodeState.returnScreen,{historyMode:'replace'});
      await callback(resolved.code);return;
    }
    if(resolved.type==='part'){openInventoryDetail(resolved.item.local_key||resolved.item.id);return;}
    if(resolved.type==='bin'){await openBinDetail(resolved.bin.id);return;}
    if(!inventoryBarcodeLinksReady){barcodeStatus('Additional barcode links could not be checked. Reopen Barcode before linking or creating from an unknown code.',true);return;}
    inventoryBarcodeState.pendingCode=resolved.code;
    barcodeStatus('This barcode is not linked yet. Link it to existing stock or explicitly create a part or bin.');
    if(unknown){
      unknown.innerHTML=`<h3>Unknown barcode</h3><p class="barcode-code">${escapeHtml(resolved.code)}</p><div class="actions"><button type="button" class="primary" onclick="openBarcodeLink(inventoryBarcodeState.pendingCode)">Link to Existing Part</button><button type="button" class="secondary" onclick="barcodeCreatePart(inventoryBarcodeState.pendingCode)">Add Part</button><button type="button" class="secondary" onclick="barcodeCreateBin(inventoryBarcodeState.pendingCode)">Add Bin</button></div><p class="small">Creating or linking labels requires Staff / Manager access. Nothing has been added to inventory.</p>`;
      unknown.classList.remove('hidden');
    }
  }finally{inventoryBarcodeState.busy=false;}
}

function requireBarcodeStaff(action,args=[]){
  if(typeof portalHasRole==='function'&&portalHasRole('staff'))return true;
  requestPortalSignIn({action,args,required:'staff'});return false;
}
async function barcodeCreatePart(code=inventoryBarcodeState.pendingCode,keepBin=false){
  code=code?normalizeInventoryBarcode(code):'';
  if(!requireBarcodeStaff('barcodeCreatePart',[code,keepBin]))return;
  stopBarcodeCamera();barcodePendingCreation={type:'part',code,autoLabel:true};
  barcodeOpeningCreation=true;
  try{if(keepBin)await addAnotherInventoryPart();else await openAddInventory();}finally{barcodeOpeningCreation=false;}
  const context=document.getElementById('inventoryAddContext');
  if(code&&context){context.textContent=`New part from barcode ${code}. Review possible duplicates before saving.`;context.classList.remove('hidden');}
}
async function barcodeCreateBin(code=inventoryBarcodeState.pendingCode){
  code=code?normalizeInventoryBarcode(code):'';
  if(!requireBarcodeStaff('barcodeCreateBin',[code]))return;
  stopBarcodeCamera();barcodePendingCreation={type:'bin',code,autoLabel:true};
  barcodeOpeningCreation=true;
  try{await openCreateBin();}finally{barcodeOpeningCreation=false;}
  // A chassis-style scanned Bin ID can be reviewed and edited using the existing form.
  const match=code.match(/^(E92|F22|F30|986)-(\d{3,})(?:-([A-Z]+))?$/);
  if(match){
    const make=document.getElementById('binMake');make.value=match[1]==='986'?'Porsche':'BMW';refreshBinModelOptions();
    document.getElementById('binModel').value=match[1]==='986'?'986 Boxster':match[1];
    refreshBinCodePreview();document.getElementById('binCodePreview').value=code;
    editProposedBinCode();
  }
}

async function openBarcodeLink(code=inventoryBarcodeState.pendingCode){
  code=normalizeInventoryBarcode(code);if(!code)return;
  if(!requireBarcodeStaff('openBarcodeLink',[code]))return;
  if(!document.getElementById('barcodeLinkWrap'))await openBarcodeScanner();
  stopBarcodeCamera();inventoryBarcodeState.pendingCode=code;inventoryBarcodeState.linkRequest=null;
  const wrap=document.getElementById('barcodeLinkWrap');if(!wrap)return;
  wrap.innerHTML=`<h3>Link Existing Part</h3><p>This adds a barcode alias. It does not add parts or change quantities.</p><p class="barcode-code">${escapeHtml(code)}</p><label for="barcodeLinkSearch">Find the existing part</label><input id="barcodeLinkSearch" type="search" oninput="renderBarcodeLinkOptions()" placeholder="Name, part number, chassis, or bin" /><label for="barcodeLinkPart">Part record</label><select id="barcodeLinkPart"><option value="">Choose an existing part…</option></select><label for="barcodeLinkInitials">Initials</label><input id="barcodeLinkInitials" class="inventory-initials" maxlength="8" autocapitalize="characters" autocomplete="off" /><label class="checkrow"><input id="barcodeLinkConfirm" type="checkbox" />I checked that this barcode identifies the selected stock record.</label><button id="barcodeLinkSave" class="primary" type="button" onclick="saveBarcodeLink()">Save Barcode Link</button><p id="barcodeLinkStatus" class="small" role="status"></p>`;
  wrap.classList.remove('hidden');renderBarcodeLinkOptions();showScreen('barcodeHome');document.getElementById('barcodeLinkSearch').focus();
}
function renderBarcodeLinkOptions(){
  const select=document.getElementById('barcodeLinkPart');if(!select)return;
  const before=select.value,query=String(document.getElementById('barcodeLinkSearch')?.value||'').trim().toLowerCase();
  const options=inventoryData.filter(item=>inventoryItemIsActive(item)&&(!query||[item.item_name,item.part_number,item.platform,...inventoryCompatibleChassis(item),item.inventory_code,inventoryItemBinDisplayLabel(item)].join(' ').toLowerCase().includes(query)));
  select.innerHTML='<option value="">Choose an existing part…</option>'+options.map(item=>`<option value="${escapeHtml(item.id)}">${escapeHtml(item.item_name)} — ${escapeHtml(item.condition||'Unspecified')} — ${escapeHtml(inventoryQuantityLabel(item))} — ${escapeHtml(inventoryItemBinDisplayLabel(item))} — ${escapeHtml(item.inventory_code)}</option>`).join('');
  if(options.some(item=>item.id===before))select.value=before;
}
async function saveBarcodeLink(){
  if(!requireBarcodeStaff('openBarcodeLink',[inventoryBarcodeState.pendingCode])||!barcodeScreenActive()||inventoryBarcodeState.busy)return;
  const item=findInventoryItem(document.getElementById('barcodeLinkPart')?.value);
  const status=document.getElementById('barcodeLinkStatus');if(!status)return;
  const previous=inventoryBarcodeState.linkRequest;
  const actor=previous?.actor||inventoryInitials('barcodeLinkInitials');if(!actor)return;
  if(!previous&&(!item||!document.getElementById('barcodeLinkConfirm')?.checked)){status.textContent='Choose a part and confirm the barcode matches it.';return;}
  const request=previous||{code:inventoryBarcodeState.pendingCode,itemId:item.id,actor,requestId:inventoryOperationId()};
  inventoryBarcodeState.linkRequest=request;inventoryBarcodeState.busy=true;
  const controls=[...document.querySelectorAll('#barcodeLinkWrap input,#barcodeLinkWrap select,#barcodeLinkWrap button')];controls.forEach(control=>control.disabled=true);
  try{
    await intakeRequest('link_inventory_barcode',{p_code:request.code,p_item_id:request.itemId,p_actor_initials:request.actor,p_request_id:request.requestId},request.actor);
    inventoryBarcodeState.linkRequest=null;await Promise.all([loadInventoryTagAliases(),loadInventoryBarcodeLinks()]);
    const linked=findInventoryItem(request.itemId);
    if(linked&&barcodeScreenActive())openInventoryDetail(linked.local_key||linked.id);
    else showPortalNavNotice('Barcode linked to the existing part. Quantities were unchanged.');
  }catch(error){
    if(error.status)inventoryBarcodeState.linkRequest=null;
    status.textContent=error.message+(error.status?' Review the barcode and part before retrying.':' Retry Save Barcode Link to confirm the same request.');
  }finally{
    inventoryBarcodeState.busy=false;controls.forEach(control=>control.disabled=Boolean(inventoryBarcodeState.linkRequest));
    const save=document.getElementById('barcodeLinkSave');if(save)save.disabled=false;
  }
}

function clearBarcodeCreationContext(type=null,{force=false}={}){
  const active=document.querySelector('.screen.active')?.id;
  const launchSource=active==='barcodeHome'||active==='signIn'&&portalAuth.resuming||active==='labelPrint'&&currentLabelPayload?.just_created===true;
  if(barcodeOpeningCreation&&!force&&launchSource)return;
  if(!type||barcodePendingCreation?.type===type)barcodePendingCreation=null;
}
async function barcodeFinishCreation(type,record,actorInitials){
  const origin=barcodePendingCreation;
  if(!origin||origin.type!==type||!record?.id)return false;
  barcodePendingCreation=null;
  const key=type+':'+record.id;
  const job={key,type,record,code:origin.code||'',actor:String(actorInitials||'').trim().toUpperCase(),requestId:inventoryOperationId(),userId:portalAuth.session?.user?.id,busy:false};
  barcodePreparationJobs.set(key,job);
  await runBarcodeLabelPreparation(job);
  // The inventory save is complete, including when only label preparation failed.
  return true;
}
async function retryBarcodeLabelPreparation(key){
  const job=barcodePreparationJobs.get(key);if(!job||job.busy)return;
  if(!requireBarcodeStaff('retryBarcodeLabelPreparation',[key]))return;
  if(job.userId!==portalAuth.session?.user?.id){showPortalNavNotice('Use the same team account to retry this label.');return;}
  await runBarcodeLabelPreparation(job,true);
}
async function runBarcodeLabelPreparation(job,refresh=false){
  if(job.busy)return;job.busy=true;
  const screen=document.querySelector('.screen.active')?.id;
  const authorized=()=>barcodePreparationJobs.get(job.key)===job&&portalHasRole('staff')&&portalAuth.session?.user?.id===job.userId;
  const canShow=()=>portalHasRole('staff')&&portalAuth.session?.user?.id===job.userId&&document.querySelector('.screen.active')?.id===screen;
  try{
    if(!authorized())throw new Error('Sign in with the same team account to prepare this saved label.');
    if(refresh){
      // Confirm a lost tag/alias response before attempting another update.
      await Promise.all([loadInventory(),loadInventoryBarcodeLinks()]);
      const latest=job.type==='part'?findInventoryItem(job.record.id):findInventoryBin(job.record.id);
      if(!latest)throw new Error('The saved record could not be loaded. Refresh the connection and retry.');
      job.record=latest;
    }
    if(!authorized())throw new Error('The account changed before label preparation was confirmed.');
    if(job.code){
      const params={p_code:job.code,p_actor_initials:job.actor,p_request_id:job.requestId};
      params[job.type==='part'?'p_item_id':'p_bin_id']=job.record.id;
      await intakeRequest(job.type==='part'?'link_inventory_barcode':'link_inventory_bin_barcode',params,job.actor);
      await loadInventoryBarcodeLinks();
    }
    if(!authorized())throw new Error('The account changed before label preparation was confirmed.');
    if(job.type==='part')await ensurePartTagId(job.record,job.actor);
    if(!authorized())throw new Error('The account changed before label preparation was confirmed.');
    barcodePreparationJobs.delete(job.key);
    if(canShow()){
      if(job.type==='part'){
        currentInventoryItem=job.record;currentLabelPayload={type:'part',item:job.record,copies:1,media_id:'inch2x1',just_created:true};
        renderLabelPreview();showScreen('labelPrint',{historyMode:'replace'});
      }else await openBinLabel(job.record.id,'replace');
    }else showPortalNavNotice('The saved record and label are ready. Reopen the record to print.');
  }catch(error){
    if(barcodePreparationJobs.get(job.key)!==job)return;
    job.error=error.message||'The label could not be prepared.';
    if(canShow())await showBarcodePreparationFailure(job);
    else showPortalNavNotice('Inventory was saved. Reopen Barcode to retry preparing its label.');
  }finally{job.busy=false;renderBarcodePendingPreparations();}
}
async function showBarcodePreparationFailure(job){
  const current=document.querySelector('.screen.active')?.id;
  if(job.type==='part')openInventoryDetail(job.record.local_key||job.record.inventory_code||job.record.id,'replace',true);
  else await openBinDetail(job.record.id,'replace');
  if(!portalHasRole('staff')||portalAuth.session?.user?.id!==job.userId)return;
  const screen=document.querySelector('.screen.active')?.id;
  if(screen!==(job.type==='part'?'inventoryDetail':'binDetail')&&screen!==current)return;
  const wrap=document.getElementById(job.type==='part'?'inventoryDetailWrap':'binDetailWrap');if(!wrap)return;
  document.getElementById('barcodeLabelPreparationStatus')?.remove();
  const card=document.createElement('div');card.id='barcodeLabelPreparationStatus';card.className='card';card.setAttribute('role','status');
  const title=document.createElement('strong');title.textContent='Inventory saved. Label preparation needs a retry.';
  const explanation=document.createElement('p');explanation.textContent=job.error+' Retrying prepares this saved record; it does not add inventory again.';
  const button=document.createElement('button');button.id='barcodeLabelPreparationRetry';button.className='primary';button.type='button';button.textContent='Retry Prepare Label';button.addEventListener('click',()=>retryBarcodeLabelPreparation(job.key));
  card.append(title,explanation,button);wrap.prepend(card);
}
function renderBarcodePendingPreparations(){
  const wrap=document.getElementById('barcodePendingLabels');if(!wrap)return;wrap.replaceChildren();
  if(!portalHasRole('staff'))return;
  for(const job of barcodePreparationJobs.values()){
    if(job.userId!==portalAuth.session?.user?.id)continue;
    const card=document.createElement('div');card.className='card';
    const text=document.createElement('p');text.textContent=`Saved ${job.type}: ${job.record.item_name||job.record.bin_code}. ${job.error||'Label preparation is in progress.'}`;
    const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent='Retry Prepare Label';button.disabled=job.busy;button.addEventListener('click',()=>retryBarcodeLabelPreparation(job.key));
    card.append(text,button);wrap.append(card);
  }
}

async function startBarcodeCamera(){
  if(!barcodeScreenActive()||barcodeCameraState.busy)return;
  stopBarcodeCamera();
  if(!window.isSecureContext){barcodeStatus('Camera access needs HTTPS. Use the published portal, or enter a code below.',true);return;}
  if(!navigator.mediaDevices?.getUserMedia){barcodeStatus('This browser cannot open the camera. Use a current browser or enter/scan the code below.',true);return;}
  const generation=++barcodeCameraState.generation;barcodeCameraState.busy=true;
  const start=document.getElementById('barcodeCameraStart');if(start)start.disabled=true;
  barcodeStatus('Requesting camera access…');
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}});
    if(generation!==barcodeCameraState.generation||!barcodeScreenActive()||document.hidden){stream.getTracks().forEach(track=>track.stop());return;}
    barcodeCameraState.stream=stream;
    for(const track of stream.getVideoTracks())track.addEventListener('ended',()=>{if(generation===barcodeCameraState.generation){stopBarcodeCamera();barcodeStatus('The camera stopped. Restart it or enter the code below.');}},{once:true});
    const video=document.getElementById('barcodeVideo');video.srcObject=stream;
    document.getElementById('barcodeCameraWrap').classList.remove('hidden');await video.play();
    if(generation!==barcodeCameraState.generation)return;
    if(!barcodeScreenActive()){stopBarcodeCamera();return;}
    barcodeCameraState.detector=null;
    if(typeof BarcodeDetector==='function'){
      try{
        const supported=typeof BarcodeDetector.getSupportedFormats==='function'?await BarcodeDetector.getSupportedFormats():['qr_code','code_39'];
        if(generation!==barcodeCameraState.generation)return;
        const formats=['qr_code','code_39','code_128','ean_13','ean_8','upc_a','upc_e','data_matrix'].filter(format=>supported.includes(format));
        if(formats.length)barcodeCameraState.detector=new BarcodeDetector({formats});
      }catch(error){/* QR and OTR Code39 decoding below works without the native API. */}
    }
    if(generation!==barcodeCameraState.generation)return;
    if(!barcodeScreenActive()){stopBarcodeCamera();return;}
    if(!barcodeCameraState.detector&&typeof jsQR!=='function')throw new Error('The camera decoder did not load. Reload the portal or enter a code below.');
    barcodeCameraState.busy=false;barcodeStatus('Camera ready. Hold one label still; a successful scan opens once.');
    scheduleBarcodeFrame(generation);
  }catch(error){
    if(generation!==barcodeCameraState.generation)return;
    stopBarcodeCamera();
    const messages={NotAllowedError:'Camera permission was denied. Allow Camera in your browser settings, or enter/scan a code below.',NotFoundError:'No camera was found. Enter the code or use a keyboard-style scanner.',NotReadableError:'The camera is in use by another app. Close that app and retry.',OverconstrainedError:'The camera could not use these settings. Enter the code or try another camera.'};
    barcodeStatus(messages[error.name]||error.message||'The camera could not start. Enter the code below.',true);
  }finally{
    if(generation===barcodeCameraState.generation){barcodeCameraState.busy=false;if(start)start.disabled=false;}
  }
}
function stopBarcodeCamera(){
  ++barcodeCameraState.generation;clearTimeout(barcodeCameraState.timer);barcodeCameraState.timer=null;
  if(barcodeCameraState.stream)barcodeCameraState.stream.getTracks().forEach(track=>track.stop());
  barcodeCameraState.stream=null;barcodeCameraState.detector=null;barcodeCameraState.busy=false;barcodeCameraState.candidate='';barcodeCameraState.matches=0;
  if(barcodeCameraState.canvas){barcodeCameraState.canvas.width=0;barcodeCameraState.canvas.height=0;barcodeCameraState.canvas=null;}
  const video=document.getElementById('barcodeVideo');if(video){video.pause();video.srcObject=null;}
  document.getElementById('barcodeCameraWrap')?.classList.add('hidden');
  const start=document.getElementById('barcodeCameraStart');if(start)start.disabled=false;
}
function scheduleBarcodeFrame(generation){barcodeCameraState.timer=setTimeout(()=>readBarcodeCameraFrame(generation),180);}
async function readBarcodeCameraFrame(generation){
  try{
  if(generation!==barcodeCameraState.generation)return;
  if(!barcodeScreenActive()||document.hidden){stopBarcodeCamera();return;}
  const video=document.getElementById('barcodeVideo');if(!video||video.readyState<2){scheduleBarcodeFrame(generation);return;}
  let raw='';
  if(barcodeCameraState.detector){
    try{const results=await barcodeCameraState.detector.detect(video);if(results.length===1)raw=results[0].rawValue||'';}
    catch(error){if(generation===barcodeCameraState.generation)barcodeCameraState.detector=null;}
  }
  if(generation!==barcodeCameraState.generation)return;
  if(!raw){
    const canvas=barcodeCameraState.canvas||(barcodeCameraState.canvas=document.createElement('canvas'));
    const factor=Math.min(1,960/video.videoWidth);canvas.width=Math.max(1,Math.round(video.videoWidth*factor));canvas.height=Math.max(1,Math.round(video.videoHeight*factor));
    const context=canvas.getContext('2d',{willReadFrequently:true});context.drawImage(video,0,0,canvas.width,canvas.height);
    const image=context.getImageData(0,0,canvas.width,canvas.height);raw=decodeInventoryBarcodeImage(image)||'';
  }
  if(generation!==barcodeCameraState.generation)return;
  if(raw&&raw===barcodeCameraState.candidate)barcodeCameraState.matches++;
  else{barcodeCameraState.candidate=raw;barcodeCameraState.matches=raw?1:0;}
  if(barcodeCameraState.matches>=2){stopBarcodeCamera();await acceptInventoryBarcode(raw);return;}
  scheduleBarcodeFrame(generation);
  }catch(error){
    if(generation!==barcodeCameraState.generation)return;
    stopBarcodeCamera();barcodeStatus('The camera could not read this frame. Restart the camera or enter the code below.',true);
  }
}

function decodeInventoryBarcodeImage(image){
  if(!image?.width||!image?.height||!image.data)return '';
  if(typeof jsQR==='function'){
    const result=jsQR(image.data,image.width,image.height,{inversionAttempts:'dontInvert'});
    if(result?.data)return result.data;
  }
  return decodeInventoryCode39(image);
}

// Small, bounded fallback for OTR's existing standard Code39 labels. Two distinct
// image rows must agree; framing with a clear quiet zone improves camera reads.
function decodeInventoryCode39(image){
  const hits=new Map();
  for(const vertical of [false,true])for(const fraction of [0.5,0.43,0.57,0.35,0.65]){
    const count=vertical?image.height:image.width;
    const fixed=Math.floor((vertical?image.width:image.height)*fraction);
    const luminance=[];let low=255,high=0;
    for(let i=0;i<count;i++){
      const offset=4*(vertical?i*image.width+fixed:fixed*image.width+i);
      const level=(image.data[offset]*77+image.data[offset+1]*150+image.data[offset+2]*29)/256;
      luminance.push(level);low=Math.min(low,level);high=Math.max(high,level);
    }
    if(high-low<80)continue;
    for(const reverse of [false,true]){
      const values=reverse?[...luminance].reverse():luminance;
      const decoded=decodeCode39Scanline(values,(low+high)/2);
      if(decoded){const key=vertical+':'+decoded;hits.set(key,(hits.get(key)||0)+1);if(hits.get(key)>=2)return decoded;}
    }
  }
  return '';
}
function decodeCode39Scanline(luminance,threshold){
  if(typeof CODE39_PATTERNS==='undefined')return '';
  const runs=[];let black=luminance[0]<threshold,width=0;
  for(const level of luminance){const next=level<threshold;if(next===black)width++;else{runs.push({black,width});black=next;width=1;}}
  runs.push({black,width});
  const glyphs=new Map(Object.entries(CODE39_PATTERNS).map(([character,bits])=>[bits.match(/1+|0+/g).map(run=>run.length>1?'w':'n').join(''),character]));
  function characterAt(index){
    const bars=runs.slice(index,index+9);if(bars.length!==9||!bars[0].black||!bars[8].black)return null;
    const widths=bars.map(run=>run.width),ordered=[...widths].sort((a,b)=>a-b);
    const narrow=ordered.slice(0,6).reduce((sum,value)=>sum+value,0)/6,wide=ordered.slice(6).reduce((sum,value)=>sum+value,0)/3;
    if(narrow<1||wide/narrow<1.8||wide/narrow>4.5||ordered[5]>narrow*1.6||ordered[6]<narrow*1.8||ordered[8]>wide*1.7)return null;
    const boundary=(ordered[5]+ordered[6])/2,pattern=widths.map(value=>value>boundary?'w':'n').join('');
    return {character:glyphs.get(pattern),narrow};
  }
  for(let start=1;start+18<runs.length;start++){
    if(!runs[start].black||runs[start-1].black)continue;
    const opening=characterAt(start);if(opening?.character!=='*'||runs[start-1].width<opening.narrow*6)continue;
    let result='',position=start+10;
    while(position+8<runs.length&&result.length<=200){
      const glyph=characterAt(position);if(!glyph?.character)break;
      const gap=runs[position-1];if(gap.black||gap.width<glyph.narrow*0.5||gap.width>glyph.narrow*2)break;
      if(glyph.character==='*'){
        const trailing=runs[position+9];if(result&&trailing&&!trailing.black&&trailing.width>=glyph.narrow*6)return result;
        break;
      }
      result+=glyph.character;position+=10;
    }
  }
  return '';
}

function resetBarcodeState(){
  stopBarcodeCamera();++inventoryBarcodeState.loadGeneration;inventoryBarcodeState.pendingCode='';inventoryBarcodeState.onScan=null;inventoryBarcodeState.linkRequest=null;barcodePendingCreation=null;
  barcodeOpeningCreation=false;barcodePreparationJobs.clear();
  document.getElementById('barcodeLinkWrap')?.replaceChildren();
  document.getElementById('barcodePendingLabels')?.replaceChildren();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopBarcodeCamera();});
window.addEventListener('pagehide',stopBarcodeCamera);
new MutationObserver(()=>{if(!barcodeScreenActive())stopBarcodeCamera();}).observe(document.body,{attributes:true,attributeFilter:['data-screen']});
