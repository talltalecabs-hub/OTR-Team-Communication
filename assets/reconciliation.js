// Shared bin counts are observations until an explicit, audited Apply action.
// A camera frame never changes quantity; each shared part code opens a count box.
const binCount={bin:null,session:null,observations:[],history:[],selection:null,entryMode:'list',busy:false,operation:null,message:'',generation:0};

function clearBinCountState(){
  binCount.generation+=1;
  Object.assign(binCount,{bin:null,session:null,observations:[],history:[],selection:null,entryMode:'list',busy:false,operation:null,message:''});
  document.getElementById('binCountWrap')?.replaceChildren();
}

function binCountStaff(){
  if(portalHasRole('staff'))return true;
  requestPortalSignIn({action:'openBinCount',args:[binCount.bin?.id||currentInventoryBin?.id],required:'staff'});
  return false;
}

async function binCountRead(path){
  const response=await portalFetch(`${SUPABASE_URL}/rest/v1/${path}`,{headers:{apikey:SUPABASE_KEY}});
  const result=await response.json();
  if(!response.ok)throw new Error(result.code==='PGRST205'?'Shared bin counts are unavailable. Check your connection or contact an Admin.':result.message||'The shared count could not be loaded.');
  return result;
}

async function openBinCount(key=currentInventoryBin?.id){
  if(!binCountStaff()||binCount.busy)return;
  if(!inventoryBinsReady)await loadInventoryBins();
  if(!portalHasRole('staff'))return;
  const bin=findInventoryBin(key);
  if(!bin){alert('Open a bin before viewing its count activities.');return;}
  if(binCount.operation&&binCount.bin?.id!==bin.id){alert('Retry or reload the pending count action before opening another bin.');return;}
  binCount.bin=bin;binCount.session=null;binCount.observations=[];binCount.selection=null;binCount.message='Loading saved bin counts…';
  showScreen('binReconciliation');renderBinCount();
  const generation=++binCount.generation;
  try{
    const history=await binCountRead(`inventory_count_sessions?bin_id=eq.${encodeURIComponent(bin.id)}&select=*&order=created_at.desc&limit=20`);
    if(generation!==binCount.generation)return;
    binCount.history=history;
    const active=history.find(row=>row.status==='open');
    if(active){await resumeBinCount(active.id);return;}
    binCount.message='';
  }catch(error){if(generation===binCount.generation)binCount.message=error.message;}
  if(generation===binCount.generation)renderBinCount();
}

async function resumeBinCount(id){
  if(!binCountStaff()||binCount.busy)return;
  const generation=++binCount.generation;
  binCount.busy=true;binCount.message='Loading shared count…';renderBinCount();
  try{
    const sessions=await binCountRead(`inventory_count_sessions?id=eq.${encodeURIComponent(id)}&select=*`);
    if(!sessions[0])throw new Error('This count session is no longer available.');
    const observations=await binCountRead(`inventory_count_observations?session_id=eq.${encodeURIComponent(id)}&select=*`);
    if(generation!==binCount.generation)return;
    binCount.session=sessions[0];binCount.bin=sessions[0].bin_snapshot;binCount.observations=observations;binCount.operation=null;binCount.message='';
  }catch(error){if(generation===binCount.generation)binCount.message=error.message;}
  finally{if(generation===binCount.generation){binCount.busy=false;renderBinCount();}}
}

function reloadBinCount(){
  if(binCount.busy)return;
  if(binCount.session)return resumeBinCount(binCount.session.id);
  return openBinCount(binCount.bin?.id);
}

function binCountAccept(result){
  if(!result?.session?.id||!Array.isArray(result.observations))throw new Error('The count response could not be confirmed.');
  binCount.session=result.session;binCount.bin=result.session.bin_snapshot;binCount.observations=result.observations;
}

async function runBinCountOperation(kind,payload){
  if(!binCountStaff()||binCount.busy)return;
  if(binCount.operation&&(binCount.operation.kind!==kind||JSON.stringify(binCount.operation.payload)!==JSON.stringify(payload))){
    binCount.message='Retry or reload the pending action before changing this count.';renderBinCount();return;
  }
  binCount.operation={kind,payload};binCount.busy=true;binCount.message='Saving shared count…';renderBinCount();
  const generation=binCount.generation;
  try{
    const headers={'apikey':SUPABASE_KEY,'Content-Type':'application/json'};
    if(payload.p_actor_initials)headers['x-otr-initials']=payload.p_actor_initials;
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/rpc/inventory_count_${kind}`,{method:'POST',headers,body:JSON.stringify(payload)});
    const result=await response.json();
    if(!response.ok){
      const error=new Error(result.code==='PGRST202'?'Shared bin counts are unavailable. Check your connection or contact an Admin.':result.message||'The count action was rejected.');
      error.knownRejection=response.status>=400&&response.status<500;throw error;
    }
    if(generation!==binCount.generation)return;
    binCountAccept(result);binCount.operation=null;
    if(kind==='observe')binCount.selection=null;
    binCount.message=kind==='apply'?'Count applied. Confirmed records were verified; corrections and ledger entries were saved together. Uncounted parts were left unchanged.':kind==='rebase'?'Comparison refreshed. Confirm a new physical count for every part marked Recount required.':kind==='cancel'?'Count closed without changing inventory.':'Saved to the shared count.';
    if(kind==='apply')await loadInventory();
  }catch(error){
    if(generation!==binCount.generation)return;
    if(error.knownRejection||error.status===403){binCount.operation=null;binCount.message=error.message;}
    else binCount.message='The response could not be confirmed. Retry this same action, or reload the saved count to check its result.';
  }finally{if(generation===binCount.generation){binCount.busy=false;renderBinCount();}}
}

function retryBinCountOperation(){
  if(binCount.operation)return runBinCountOperation(binCount.operation.kind,binCount.operation.payload);
}

function startBinCount(){
  if(!binCountStaff()||binCount.busy||!binCount.bin||binCount.bin.status==='Archived')return;
  if(binCount.operation)return retryBinCountOperation();
  return runBinCountOperation('start',{p_bin_id:binCount.bin.id,p_request_id:inventoryOperationId()});
}

function binCountOpen(){return binCount.session?.status==='open';}

async function scanBinCount(){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  binCount.entryMode='scan';
  return openBarcodeScanner({mode:'count',onScan:handleBinCountScan,returnScreen:'binReconciliation'});
}

function chooseBinCountList(){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  binCount.entryMode='list';binCount.message='Confirm each physical count below. Unknown quantities require a number.';renderBinCount();
}
function editBinCountQuantity(value){if(binCount.selection)binCount.selection.quantity=String(value);}
function confirmBinCountExpected(id){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  if(binCount.selection){binCount.message='Finish or cancel the current part count first.';renderBinCount();return;}
  const item=binCount.session.baseline.find(row=>row.id===id);
  if(!item||!Number.isInteger(item.quantity)||item.quantity<0){binCount.message='Enter the physical quantity for an uncounted part.';renderBinCount();return;}
  return runBinCountOperation('observe',{p_session_id:binCount.session.id,p_expected_revision:binCount.session.revision,
    p_item_id:item.id,p_raw_code:item.inventory_code||item.tag_id||item.id,p_quantity:item.quantity,p_excluded:false,p_request_id:inventoryOperationId()});
}

async function handleBinCountScan(raw){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  const text=String(raw||'').trim();
  if(!text||text.length>256){binCount.message='Scan a valid part barcode of 256 characters or fewer.';renderBinCount();return;}
  const resolved=await resolveInventoryBarcode(text);
  if(resolved.type==='part'){
    selectBinCountItem(resolved.item.id,text);return;
  }
  if(resolved.type==='invalid'||resolved.type==='ambiguous'){
    binCount.message=resolved.message||'This barcode cannot be resolved to one part.';renderBinCount();return;
  }
  binCount.selection={item:null,raw:text,quantity:'',type:resolved.type};
  binCount.message=resolved.type==='bin'?'That is a bin label. Scan a part label to confirm its physical quantity.':'Unknown barcode. Record it for review or link/create the part through Barcode, then refresh this comparison.';
  renderBinCount();
}

function selectBinCountItem(id,raw=''){
  if(!binCountOpen()||binCount.busy||binCount.operation)return;
  const item=findInventoryItem(id)||binCount.session.baseline.find(row=>row.id===id);
  if(!item)return;
  const observation=binCount.observations.find(row=>row.item_id===id);
  binCount.selection={item,raw:raw||item.tag_id||item.inventory_code||id,quantity:observation&&!observation.needs_recount&&!observation.excluded?String(observation.counted_quantity??''):'',type:'part'};
  binCount.message='';renderBinCount();document.getElementById('binCountQty')?.focus();
}

function clearBinCountSelection(){binCount.selection=null;renderBinCount();}

function saveBinCountObservation(){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation||!binCount.selection)return;
  const selection=binCount.selection;
  const quantityInput=document.getElementById('binCountQty');
  const raw=quantityInput?.value.trim()||'';
  selection.quantity=raw;
  let quantity=null;
  if(selection.item){
    quantity=Number(raw);
    if(!raw||!Number.isSafeInteger(quantity)||quantity<0||quantity>2147483647){
      binCount.message='Enter the physical quantity you counted: a whole number of zero or more.';renderBinCount();document.getElementById('binCountQty')?.focus();return;
    }
  }
  return runBinCountOperation('observe',{p_session_id:binCount.session.id,p_expected_revision:binCount.session.revision,
    p_item_id:selection.item?.id||null,p_raw_code:selection.raw,p_quantity:quantity,p_excluded:false,p_request_id:inventoryOperationId()});
}

function excludeBinCountObservation(key){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  const observation=binCount.observations.find(row=>row.observation_key===key);
  if(!observation)return;
  return runBinCountOperation('observe',{p_session_id:binCount.session.id,p_expected_revision:binCount.session.revision,
    p_item_id:observation.item_id,p_raw_code:observation.raw_code,p_quantity:observation.counted_quantity,p_excluded:true,p_request_id:inventoryOperationId()});
}

function rebaseBinCount(){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  return runBinCountOperation('rebase',{p_session_id:binCount.session.id,p_expected_revision:binCount.session.revision,p_request_id:inventoryOperationId()});
}

function cancelBinCount(){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  if(!confirm('Close this shared count without changing inventory? Saved observations remain in its history.'))return;
  return runBinCountOperation('cancel',{p_session_id:binCount.session.id,p_expected_revision:binCount.session.revision,p_request_id:inventoryOperationId()});
}

function binCountClassification(item,observation){
  if(!observation||observation.excluded)return 'Not counted';
  if(observation.needs_recount)return 'Recount required';
  return item.quantity===observation.counted_quantity?'Matched':'Quantity differs';
}

function applyBinCount(){
  if(!binCountStaff()||!binCountOpen()||binCount.busy||binCount.operation)return;
  if(!document.getElementById('binCountReviewConfirmed')?.checked){
    binCount.message='Review the counted quantities and check the confirmation before applying.';document.getElementById('binCountStatus').textContent=binCount.message;return;
  }
  const initials=inventoryInitials('binCountInitials');if(!initials)return;
  return runBinCountOperation('apply',{p_session_id:binCount.session.id,p_expected_revision:binCount.session.revision,
    p_request_id:inventoryOperationId(),p_actor_initials:initials});
}

function renderBinCount(){
  const wrap=document.getElementById('binCountWrap');if(!wrap)return;
  const bin=binCount.bin||binCount.session?.bin_snapshot;
  if(!bin){wrap.textContent='Open a bin to view count activities.';return;}
  const session=binCount.session;const baseline=session?.baseline||[];const observations=binCount.observations;
  const open=binCountOpen();const locked=binCount.busy||Boolean(binCount.operation);const disabled=locked?'disabled':'';
  const baselineIds=new Set(baseline.map(row=>row.id));
  const activeObservations=observations.filter(row=>!row.excluded);
  const counted=activeObservations.filter(row=>row.item_id&&baselineIds.has(row.item_id)&&!row.needs_recount);
  const unexpected=activeObservations.filter(row=>!row.item_id||!baselineIds.has(row.item_id));
  const different=counted.filter(row=>baseline.find(item=>item.id===row.item_id)?.quantity!==row.counted_quantity);
  const notCounted=baseline.length-counted.length;
  const selection=binCount.selection;
  const selectedExpected=selection?.item?baseline.find(row=>row.id===selection.item.id):null;
  const history=binCount.history.filter(row=>row.status!=='open'&&row.id!==session?.id);
  wrap.innerHTML=`<div class="hero count-hero"><div class="eyebrow">BIN ACTIVITIES</div><h2 class="sectiontitle">${escapeHtml(bin.bin_code)} · Reconcile Count</h2><p>${escapeHtml(bin.name||bin.system||'Bin contents')}</p><p class="small">Count this bin's direct contents. Open each sub-bin for its own count. Saved sessions are shared with the crew.</p></div>
    <p id="binCountStatus" class="count-status" role="status">${escapeHtml(binCount.message)}</p>
    ${binCount.operation&&!binCount.busy?'<div class="card count-retry"><p>This action has an unconfirmed response. Retrying reuses its original request ID.</p><div class="actions"><button id="binCountRetry" class="primary" type="button" onclick="retryBinCountOperation()">Retry Same Action</button><button class="secondary" type="button" onclick="reloadBinCount()">Reload Saved Count</button></div></div>':''}
    ${!session?`<div class="card"><h3>Start a physical count</h3><p>Use the listed parts or scan labels, confirm physical quantities, and review the comparison. Starting a count does not change stock.</p><button id="binCountStart" class="primary" type="button" onclick="startBinCount()" ${disabled} ${bin.status==='Archived'?'disabled':''}>Start Count</button><button class="secondary" type="button" onclick="reloadBinCount()" ${disabled}>Reload Activities</button></div>`:`
    <div class="card"><div class="count-session-heading"><strong>${open?'Count in progress':session.status==='applied'?'Count applied':'Count closed'}</strong><span class="small">${escapeHtml(new Date(session.created_at).toLocaleString())} · Revision ${Number(session.revision)}</span></div>
      ${session.status==='applied'?`<p>${session.apply_result?.verified_count!==undefined?`Verified ${Number(session.apply_result.verified_count)} counted record(s); corrected ${Number(session.apply_result.changed_count||0)} quantities.`:`Updated ${Number(session.apply_result?.changed_count||0)} stock record(s).`} ${Number(session.apply_result?.not_counted_count||0)} uncounted record(s) were left unchanged.</p>`:''}
      <div class="count-totals"><span><b>${counted.length}</b> Counted</span><span><b>${different.length}</b> Different</span><span><b>${notCounted}</b> Not counted</span><span><b>${unexpected.length}</b> Unexpected / unknown</span></div>
      ${open?`<div class="actions count-entry-modes"><button id="binCountList" class="secondary" type="button" onclick="chooseBinCountList()" aria-pressed="${binCount.entryMode==='list'}" ${disabled}>Count from List</button><button id="binCountScan" class="primary" type="button" onclick="scanBinCount()" aria-pressed="${binCount.entryMode==='scan'}" ${disabled}>Scan Part</button><button id="binCountRefresh" class="secondary" type="button" onclick="reloadBinCount()" ${binCount.busy?'disabled':''}>Reload Saved Count</button><button id="binCountRebase" class="secondary" type="button" onclick="rebaseBinCount()" ${disabled}>Refresh Comparison</button></div><p class="small">List mode works before labels are printed. Tap Count Is Right only after physically checking that quantity, or enter the actual count. Identical parts share one barcode; scan once and confirm their total. Repeated scans do not add units. Refresh Comparison flags parts changed since the previous baseline for a recount.</p>`:`<button class="secondary" type="button" onclick="openBinCount('${escapeHtml(bin.id)}')">Back to Bin Activities</button>`}
    </div>
    ${selection&&open?`<div id="binCountObservationEditor" class="card count-editor"><div class="eyebrow">${selection.item?(selectedExpected?'CONFIRM PHYSICAL COUNT':'UNEXPECTED PART'):'UNKNOWN / NON-PART BARCODE'}</div><h3>${escapeHtml(selection.item?.item_name||selection.raw)}</h3>${selection.item?`<p>${selectedExpected?'Expected: '+escapeHtml(selectedExpected.quantity===null?'Uncounted':`${selectedExpected.quantity} ${selectedExpected.quantity_unit||'pcs'}`):'This part is outside the saved bin contents. Resolve its placement separately, then refresh the comparison.'}</p><label for="binCountQty">Physical quantity found (${escapeHtml(selection.item.quantity_unit||'pcs')})</label><input id="binCountQty" type="number" min="0" max="2147483647" step="1" inputmode="numeric" value="${escapeHtml(selection.quantity)}" oninput="editBinCountQuantity(this.value)" ${disabled}>`:'<p>Record this code for review. It will not create a part or alter inventory.</p>'}<div class="actions"><button id="binCountSaveObservation" class="primary" type="button" onclick="saveBinCountObservation()" ${disabled}>${selection.item?'Confirm Count':'Record for Review'}</button><button class="secondary" type="button" onclick="clearBinCountSelection()" ${disabled}>Cancel</button></div></div>`:''}
    <h3>Expected contents</h3><div id="binCountExpected" class="count-rows">${baseline.length?baseline.map(item=>{
      const observation=observations.find(row=>row.item_id===item.id);const classification=binCountClassification(item,observation);
      return `<div class="card count-row"><div><strong>${escapeHtml(item.item_name)}</strong><p class="small">${escapeHtml(item.tag_id||item.inventory_code||item.id)} · Expected ${escapeHtml(item.quantity===null?'Uncounted':item.quantity)} ${escapeHtml(item.quantity_unit||'pcs')}</p><span class="count-badge ${classification==='Matched'?'count-matched':classification==='Not counted'?'count-pending':'count-different'}">${classification}</span>${observation&&!observation.excluded?`<p>Counted: <strong>${Number(observation.counted_quantity)}</strong> ${escapeHtml(item.quantity_unit||'pcs')}</p>`:''}</div>${open?`<div class="count-list-actions">${binCount.entryMode==='list'&&Number.isInteger(item.quantity)?`<button class="secondary" type="button" onclick="confirmBinCountExpected('${escapeHtml(item.id)}')" ${disabled} ${selection||classification==='Matched'?'disabled':''}>${classification==='Matched'?'Confirmed':'Count Is Right'}</button>`:''}<button class="secondary" type="button" onclick="selectBinCountItem('${escapeHtml(item.id)}')" ${disabled}>${observation&&!observation.excluded?'Edit Count':'Enter Count'}</button></div>`:''}</div>`;
    }).join(''):'<div class="card">No direct contents were saved in this baseline.</div>'}</div>
    ${observations.some(row=>!row.item_id||!baselineIds.has(row.item_id)||row.excluded)?`<h3>Review observations</h3><div id="binCountUnexpected" class="count-rows">${observations.filter(row=>!row.item_id||!baselineIds.has(row.item_id)||row.excluded).map(row=>{
      const item=row.item_id?findInventoryItem(row.item_id):null;
      return `<div class="card count-row"><div><strong>${escapeHtml(item?.item_name||row.raw_code)}</strong><p class="small">${row.excluded?'Excluded from stock changes':row.item_id?'Unexpected part — resolve placement separately':'Unknown barcode — link or create through Barcode'}</p>${row.counted_quantity!==null?`<p>Observed: ${Number(row.counted_quantity)}</p>`:''}</div>${open&&!row.excluded?`<button class="secondary" type="button" data-key="${escapeHtml(row.observation_key)}" onclick="excludeBinCountObservation(this.dataset.key)" ${disabled}>Exclude from This Count</button>`:''}</div>`;
    }).join('')}</div>`:''}
    ${open?`<div class="card count-apply"><h3>Review and apply</h3><p>${counted.length} counted record(s); ${different.length} quantity correction(s). ${notCounted} not-counted record(s) stay unchanged.</p><p class="small">Unknown or unexpected observations must be resolved or excluded. Parts flagged Recount required must be physically counted again. Concurrent stock changes will block applying until reviewed.</p><label class="checkrow"><input id="binCountReviewConfirmed" type="checkbox" ${disabled}><span>I reviewed these counted quantities and exclusions.</span></label><label for="binCountInitials">Initials for inventory corrections</label><input id="binCountInitials" class="inventory-initials" maxlength="8" autocapitalize="characters" autocomplete="off" ${disabled}><div class="actions"><button id="binCountApply" class="primary" type="button" onclick="applyBinCount()" ${disabled}>Apply Reviewed Counts</button><button id="binCountCancel" class="secondary" type="button" onclick="cancelBinCount()" ${disabled}>Close Without Changing Stock</button></div></div>`:''}`}
    ${history.length?`<details class="card"><summary>Previous counts (${history.length})</summary><div class="count-history">${history.map(row=>`<button class="secondary" type="button" onclick="resumeBinCount('${escapeHtml(row.id)}')" ${disabled}>${escapeHtml(new Date(row.created_at).toLocaleString())} · ${escapeHtml(row.status)}</button>`).join('')}</div></details>`:''}`;
}
