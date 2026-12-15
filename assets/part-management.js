// One entry form for creation and corrections. Saved identities and labels never change.
let inventoryPartEdit=null;
let inventoryPartEditGeneration=0;
const inventoryPartLifecycleRequests=new Map();
function clearInventoryPartEdit(){
  inventoryPartEditGeneration+=1;inventoryPartEdit=null;
  document.querySelectorAll('#inventoryAdd [data-edit-locked]').forEach(input=>{input.disabled=input.dataset.editDisabledBefore==='true';delete input.dataset.editLocked;delete input.dataset.editDisabledBefore;});
}
function partEntryValues(){
  const platform=document.getElementById('addPlatform').value;
  return {item_name:document.getElementById('addItemName').value.trim(),platform,
    category:document.getElementById('addCategory').value.trim()||null,
    quantity:document.getElementById('addQty').value.trim(),condition:document.getElementById('addCondition').value,
    part_number:document.getElementById('addPartNumber').value.trim()||null,
    assignment_type:document.getElementById('addAssignment').value,
    assigned_vehicle:document.getElementById('addAssignment').value==='Specific Vehicle'?document.getElementById('addAssignedVehicle').value.trim()||null:null,
    use_case:document.getElementById('addNotes').value.trim()||null,notes:document.getElementById('addPartNotes').value.trim()||null,
    compatibility:selectedInventoryCompatibility('add',platform),...inventoryPlacementPatch('add')};
}
function populateInventoryPartEdit(item){
  for(const [field,key] of Object.entries({addItemName:'item_name',addPlatform:'platform',addCategory:'category',addCondition:'condition',addPartNumber:'part_number',addAssignment:'assignment_type',addAssignedVehicle:'assigned_vehicle',addNotes:'use_case',addPartNotes:'notes'})){
    const input=document.getElementById(field),value=item[key]??'';
    if(input.tagName==='SELECT'&&![...input.options].some(option=>option.value===value)){
      const option=new Option(value||'Unspecified (current)',value);option.dataset.legacy='true';input.add(option);
    }
    input.value=value;
  }
  document.getElementById('addQty').value=item.quantity??'';
  document.querySelector('label[for="addQty"]').textContent=`Quantity (${item.quantity_unit||'pcs'})`;
  document.getElementById('addStockCategory').value=inventoryStockCategoryLabel(item);
  setupInventoryPlacement('add',item);
  renderInventoryCompatibility('add',item.platform,inventoryCompatibleChassis(item));
  toggleAddAssignedVehicle();
  inventoryPartEdit={itemId:item.id,expectedUpdatedAt:item.updated_at,initial:partEntryValues(),request:null,busy:false};
  document.getElementById('inventoryAddTitle').textContent='Edit Part';
  document.getElementById('inventoryAddSave').textContent='Save Changes';
  document.getElementById('inventoryAddSubtitle').textContent='Correct this entry and save it to the same part. Its barcode and history stay with it.';
  document.getElementById('inventoryAddContext').textContent=item.inventory_code;
  document.getElementById('inventoryAddContext').classList.remove('hidden');
  document.getElementById('inventoryAddBack').textContent='← Part Management';
}
async function openEditInventoryPart(){
  const item=currentInventoryItem;if(!inventoryItemIsActive(item))return;
  if(inventoryPartEdit?.itemId===item.id&&inventoryPartEdit.request){showScreen('inventoryAdd');return;}
  const generation=++inventoryPartEditGeneration,origin=document.querySelector('.screen.active')?.id;
  await loadInventory();
  if(generation!==inventoryPartEditGeneration||!portalHasRole('staff')||document.querySelector('.screen.active')?.id!==origin||currentInventoryItem?.id!==item.id)return;
  const fresh=inventoryBackendReady?findInventoryItem(item.id):null;
  if(!inventoryItemIsActive(fresh)||!fresh.updated_at){showPortalNavNotice('Reopen this part when connected to edit the current shared entry.');return;}
  currentInventoryItem=fresh;
  await openLegacyAddInventory({editItem:fresh});
}
async function saveInventoryPartEdit(){
  const edit=inventoryPartEdit;if(!edit||edit.busy||!document.getElementById('inventoryAdd').classList.contains('active'))return;
  const actor=inventoryInitials('addInitials');if(!actor)return;
  const status=document.getElementById('inventoryPartEditStatus');
  if(!edit.request){
    const values=partEntryValues(),patch={};
    for(const [key,value] of Object.entries(values))if(JSON.stringify(value)!==JSON.stringify(edit.initial[key]))patch[key]=value;
    if(!Object.keys(patch).length){status.textContent='No changes to save.';return;}
    if(!values.item_name||values.item_name.length>200){status.textContent='Enter a part name from 1 to 200 characters.';return;}
    if(Object.hasOwn(patch,'quantity')){
      const count=Number(patch.quantity);
      if(!patch.quantity||!Number.isSafeInteger(count)||count<0||count>2147483647){status.textContent='Enter a whole-number quantity of zero or more. Leave an unchanged unknown count blank.';return;}
      patch.quantity=count;
    }
    if(Object.hasOwn(patch,'condition')&&!['New','Used','Mixed'].includes(patch.condition)){status.textContent='Choose New, Used, or Mixed.';return;}
    if(['platform','inventory_bin_id','cart_code','location','stock_category'].some(key=>Object.hasOwn(patch,key))){
      for(const key of ['platform','inventory_bin_id','cart_code','location','stock_category'])patch[key]=values[key];
    }
    edit.request={p_item_id:edit.itemId,p_operation:'edit_part',p_patch:patch,p_expected_updated_at:edit.expectedUpdatedAt,p_request_id:inventoryOperationId(),p_actor_initials:actor};
  }
  const controls=[...document.querySelectorAll('#inventoryAdd input,#inventoryAdd textarea,#inventoryAdd select,#inventoryAdd button')];
  controls.forEach(input=>{if(!input.dataset.editLocked)input.dataset.editDisabledBefore=String(input.disabled);input.disabled=true;input.dataset.editLocked='true';});
  edit.busy=true;status.textContent='Saving changes…';
  try{
    const saved=await intakeRequest('manage_inventory_part',edit.request,edit.request.p_actor_initials);
    if(!saved?.id||saved.id!==edit.itemId)throw new Error('The corrected part could not be confirmed.');
    const cached=findInventoryItem(saved.id);if(cached)applyInventoryCachedPatch(cached,saved);
    if(inventoryPartEdit!==edit)return;
    currentInventoryItem=findInventoryItem(saved.id)||{...saved,local_key:saved.inventory_code||saved.id};
    clearInventoryPartEdit();renderInventoryResults();
    if(document.getElementById('inventoryAdd').classList.contains('active'))openInventoryItemManagement('replace');
    showPortalNavNotice('Part changes saved. The same barcode still opens this part.');
  }catch(error){
    if(inventoryPartEdit!==edit)return;
    if(error.status)edit.request=null;
    status.textContent=error.message+(error.status?' Reopen the part to review the current entry.':' Retry Save Changes confirms the same correction without applying it twice.');
  }finally{
    edit.busy=false;
    if(inventoryPartEdit===edit&&edit.request){document.getElementById('inventoryAddSave').disabled=false;document.getElementById('inventoryAddBack').disabled=false;}
    else if(inventoryPartEdit===edit)controls.forEach(input=>{input.disabled=input.dataset.editDisabledBefore==='true';delete input.dataset.editLocked;delete input.dataset.editDisabledBefore;});
  }
}
function renderArchivedPartManagement(item,historyMode='push'){
  document.getElementById('inventoryItemManagementWrap').innerHTML=`<h2 class="sectiontitle">${escapeHtml(item.item_name)}</h2><div class="card"><p><strong>Deleted part</strong></p><p>This record is kept for its history and barcode. It is excluded from active inventory.</p><p class="small">${escapeHtml(item.inventory_code)} • Last count: ${escapeHtml(inventoryQuantityLabel(item))}</p><label for="inventoryActionInitials">Initials</label><input id="inventoryActionInitials" class="inventory-initials" maxlength="8" autocapitalize="characters" /><div class="actions"><button class="primary" type="button" onclick="restoreInventoryPart()">Restore Part</button></div><p id="partManagementStatus" class="small" role="status"></p></div>`;
  showScreen('inventoryItemManagement',{historyMode});
}
async function deleteInventoryPart(){return changeInventoryPartLifecycle('delete_part');}
async function restoreInventoryPart(){return changeInventoryPartLifecycle('restore_part');}
async function changeInventoryPartLifecycle(operation){
  const item=currentInventoryItem;if(!item||!document.getElementById('inventoryItemManagement').classList.contains('active')||inventoryPatchPending)return;
  const actor=inventoryInitials('inventoryActionInitials');if(!actor)return;
  let request=inventoryPartLifecycleRequests.get(item.id);
  if(request&&request.p_operation!==operation){showPortalNavNotice('Confirm the previous part operation before continuing.');return;}
  if(!request){
    const message=operation==='delete_part'?`Delete “${item.item_name}” from active inventory? This removes its bin/cart placement and active stock. Its last count, barcode, and history are kept, and it can be restored later.`:`Restore “${item.item_name}”? It returns to ${item.stock_category==='Backstock'?'Backstock':'Unassigned'} so its placement can be checked.`;
    if(!confirm(message))return;
    request={p_item_id:item.id,p_operation:operation,p_patch:{},p_expected_updated_at:item.updated_at,p_request_id:inventoryOperationId(),p_actor_initials:actor};
    inventoryPartLifecycleRequests.set(item.id,request);
  }
  const status=document.getElementById('partManagementStatus');inventoryPatchPending=true;status.textContent='Saving…';
  try{
    const saved=await intakeRequest('manage_inventory_part',request,request.p_actor_initials);
    if(saved?.id!==item.id)throw new Error('The part change could not be confirmed.');
    inventoryPartLifecycleRequests.delete(item.id);applyInventoryCachedPatch(item,saved);renderInventoryResults();
    if(currentInventoryItem?.id===item.id&&document.getElementById('inventoryItemManagement').classList.contains('active'))openInventoryItemManagement('replace');
    showPortalNavNotice(operation==='delete_part'?'Part deleted from active inventory. Its history is preserved.':'Part restored. Check its location before moving it.');
  }catch(error){
    if(error.status)inventoryPartLifecycleRequests.delete(item.id);
    status.textContent=error.message+(error.status?' Reopen this part before trying again.':' Retry the same action to confirm the previous request.');
  }finally{inventoryPatchPending=false;}
}
