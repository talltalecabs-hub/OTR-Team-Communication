// ----- Inventory Assistant V1 — Supabase authoritative -----
let inventoryData = [];
let inventoryTagAliases=new Map();
let inventoryFilter = "ALL";
let inventoryStockCategory = "Mobile";
let inventoryCartFilter = "ALL";
let currentInventoryItem = null;
let inventoryBackendReady = false;
let inventoryPatchPending=false;
let inventoryAddPending=false;
let inventoryLegacyPending=null;
let inventoryAddBinId=null;
let inventoryAddReturnByBack=false;
let inventoryLastAddedBinId=null;
let inventoryNotesPending=false;
let inventoryDetailRenderId=0;
const inventoryQuantityEdit={itemId:null,expectedUpdatedAt:null,generation:0,busy:false,ready:false};

// Unknown workbook counts remain unknown; units describe pieces, sets, or lots.
function inventoryQuantityLabel(item){
  if(item.quantity===null || item.quantity===undefined){
    return item.source_metadata?.quantity_raw==="VARIOUS" ? "VARIOUS (uncounted)" : "Uncounted";
  }
  return `${item.quantity} ${item.quantity_unit||"pcs"}`;
}

async function loadInventory(){
  const mode=document.getElementById("inventoryMode");
  const wrap=document.getElementById("inventoryResults");

  if(mode) mode.textContent="Loading shared inventory…";
  if(wrap) wrap.innerHTML='<div class="card"><strong>Loading shared inventory…</strong></div>';
  const loadingCount=document.getElementById("inventoryCount");
  if(loadingCount) loadingCount.textContent="";

  try{
    const resp=await portalFetch(`${SUPABASE_URL}/rest/v1/inventory_items?select=*&order=item_name.asc`,{
      headers:{"apikey":SUPABASE_KEY}
    });

    if(!resp.ok){
      const msg=await resp.text();
      throw new Error(`Inventory backend ${resp.status}: ${msg}`);
    }

    const rows=await resp.json();
    inventoryData=Array.isArray(rows) ? rows.map(x=>({...x,local_key:x.inventory_code||x.id})) : [];
    inventoryBackendReady=true;

    if(mode){
      mode.textContent=inventoryData.length
        ? "Shared OTR inventory • Supabase"
        : "Shared OTR inventory • database ready • no records loaded";
    }
  }catch(err){
    console.error("Shared inventory unavailable.",err);
    inventoryData=[];
    inventoryBackendReady=false;

    if(mode) mode.textContent="Shared inventory unavailable";
    if(wrap){
      wrap.innerHTML='<div class="card"><strong>Inventory database unavailable.</strong><p class="small">Inventory Assistant now uses Supabase as the authoritative source. Check the connection/database and try again.</p></div>';
    }
    const count=document.getElementById("inventoryCount");
    if(count) count.textContent="";
    return;
  }

  await Promise.all([loadInventoryBins(),loadInventoryCarts(),loadInventoryTagAliases()]);
  populateInventoryCartFilter();
  const cartFilter=document.getElementById("inventoryCartSelect");
  cartFilter.disabled=!inventoryBinsReady||!inventoryCartsReady;
  if(!inventoryBinsReady||!inventoryCartsReady){
    inventoryCartFilter="ALL";
    cartFilter.value="ALL";
    if(mode) mode.textContent+=" • Cart locations unavailable";
  }
  renderInventoryResults();
}
function openInventoryAssistant(){
  showScreen("inventoryHome");
}
function inventoryStockCategoryLabel(item){
  return item.stock_category||"Mobile";
}
function openMobileInventory(){
  return browseInventory("ALL","Mobile").then(()=>document.getElementById("inventorySearch").focus());
}
function updateInventoryBrowseTitle(){
  const labels={"E92":"E92 M3","F22":"F22","986 Boxster":"986 Boxster","F30":"F30 3XX","M235 / M235iR":"M235iR","ALL":"All chassis"};
  const category=inventoryStockCategory==="ALL" ? "All Inventory" : inventoryStockCategory==="Mobile" ? "Mobile Inventory Search" : inventoryStockCategory;
  document.getElementById("inventoryBrowseTitle").textContent=`${category} • ${labels[inventoryFilter]||inventoryFilter}`;
  document.getElementById("chassisBinsHint").textContent=inventoryFilter==="ALL" ? "Browse registered bins by chassis, ID, and name." : `Browse ${labels[inventoryFilter]||inventoryFilter} bins by ID and name, including loose bin 000.`;
}
function browseInventory(platform,stockCategory="Mobile"){
  inventoryFilter=platform;
  inventoryStockCategory=stockCategory;
  inventoryCartFilter="ALL";
  document.getElementById("inventoryCartSelect").value="ALL";
  document.getElementById("inventoryStockCategoryFilter").value=stockCategory;
  document.getElementById("inventoryPlatformFilter").value=platform;
  document.getElementById("inventorySearch").value="";
  updateInventoryBrowseTitle();
  showScreen("inventoryBrowse");
  return loadInventory();
}
function openChassisBins(){
  return openBinBrowser(inventoryFilter,"ALL");
}
function openChassisPartsSearch(){
  document.getElementById("inventorySearch").focus();
}
function setInventoryFilters(){
  inventoryStockCategory=document.getElementById("inventoryStockCategoryFilter").value;
  inventoryFilter=document.getElementById("inventoryPlatformFilter").value;
  inventoryCartFilter=document.getElementById("inventoryCartSelect").value;
  updateInventoryBrowseTitle();
  renderInventoryResults();
}
function canonicalInventoryChassis(platform){
  return platform==="M235 / M235iR"?"F22":String(platform||"").trim();
}
function inventoryCompatibleChassis(item){
  return [...new Set([item.platform,...(Array.isArray(item.compatibility)?item.compatibility:[])].map(canonicalInventoryChassis).filter(Boolean))];
}
function renderInventoryCompatibility(prefix,primary,values=[]){
  const wrap=document.getElementById(`${prefix}CompatibleChassis`);if(!wrap)return;
  const canonical=canonicalInventoryChassis(primary);
  const chosen=new Set([canonical,...values.map(canonicalInventoryChassis)].filter(Boolean));
  const options=[...new Set(["E92","F22","F30","986 Boxster","E46","Non-Race","Tow","Trailer",...chosen])];
  wrap.dataset.primary=canonical;
  wrap.innerHTML=options.map(chassis=>`<label class="checkrow"><input type="checkbox" value="${escapeHtml(chassis)}" ${chosen.has(chassis)?"checked":""} ${chassis===canonical?"disabled":""} /><span>${escapeHtml(chassis)}</span></label>`).join("");
}
function selectedInventoryCompatibility(prefix,primary){
  const chosen=[...document.querySelectorAll(`#${prefix}CompatibleChassis input:checked`)].map(input=>input.value);
  return [...new Set([canonicalInventoryChassis(primary),...chosen.map(canonicalInventoryChassis)].filter(Boolean))];
}
function changeAddInventoryPlatform(){
  const wrap=document.getElementById("addCompatibleChassis");
  const previous=wrap?.dataset.primary;
  const extra=[...document.querySelectorAll("#addCompatibleChassis input:checked")].map(input=>input.value).filter(value=>value!==previous);
  setupInventoryPlacement("add");
  renderInventoryCompatibility("add",document.getElementById("addPlatform").value,extra);
}
async function saveInventoryCompatibility(){
  if(inventoryPatchPending||!document.getElementById("inventoryDetail").classList.contains("active"))return;
  const item=inventoryDetailDisplayedItem();if(!item)return;
  const initials=inventoryInitials("inventoryDetailInitials");if(!initials)return;
  const compatibility=selectedInventoryCompatibility("detail",item.platform);
  const renderId=inventoryDetailRenderId;
  const controls=[...document.querySelectorAll("#detailCompatibleChassis input,#saveInventoryCompatibility,#inventoryDetailInitials")].map(input=>[input,input.disabled]);
  controls.forEach(([input])=>input.disabled=true);
  try{
    const saved=await persistInventoryPatch(item,{compatibility},initials);if(!saved)return;
    applyInventoryCachedPatch(item,{compatibility});renderInventoryResults();
    if(renderId===inventoryDetailRenderId&&document.getElementById("inventoryDetail").classList.contains("active")){
      document.getElementById("inventoryDetailInitials").value="";
      document.getElementById("inventoryDetailNoteStatus").textContent="Compatible chassis saved. Stock quantity and physical location are unchanged.";
    }
  }finally{controls.forEach(([input,disabled])=>input.disabled=disabled);}
}

function inventoryMatchesPlatform(item){
  return (inventoryFilter==="ALL"||inventoryCompatibleChassis(item).includes(canonicalInventoryChassis(inventoryFilter)))&&
    (inventoryStockCategory==="ALL"||inventoryStockCategoryLabel(item)===inventoryStockCategory)&&
    (inventoryCartFilter==="ALL"||inventoryItemLocationLabel(item)===inventoryCartFilter);
}

async function changeInventoryStockCategory(category){
  const item=currentInventoryItem;
  if(!item || !["Mobile","Backstock"].includes(category)) return;
  const initials=inventoryInitials("inventoryActionInitials");
  if(!initials) return;
  const patch={stock_category:category};
  if(category==="Backstock"){
    patch.cart_code=null;
    const bin=item.inventory_bin_id?findInventoryBin(item.inventory_bin_id):null;
    if(!bin || bin.cart_location){
      patch.inventory_bin_id=null;
      patch.location="Backstock";
    }
  }else if(!item.inventory_bin_id && !item.cart_code){
    patch.location="Unassigned";
  }
  const saved=await persistInventoryPatch(item,patch,initials);
  if(!saved) return;
  Object.assign(item,patch);
  renderInventoryResults();
  if(currentInventoryItem?.id===item.id && document.getElementById("inventoryItemManagement").classList.contains("active")) openInventoryItemManagement("replace");
}
function invBadge(status){
  const s=status||"Imported";
  const cls=s==="Verified"?"verified":s==="Needs Review"?"review":s==="Not Found"?"notfound":"imported";
  return `<span class="inv-badge ${cls}">${escapeHtml(s.toUpperCase())}</span>`;
}
function inventoryMatchesSearch(item,query){
  const bin=item.inventory_bin_id?findInventoryBin(item.inventory_bin_id):null;
  const hay=[item.item_name,item.platform,item.location,item.category,item.condition,item.status,
    item.part_number,item.assigned_vehicle,item.use_case,item.tag_id,item.inventory_code,...(inventoryTagAliases.get(item.id)||[]),
    inventoryStockCategoryLabel(item),inventoryItemLocationLabel(item),inventoryItemBinDisplayLabel(item),
    bin?.name,bin?.description,bin?.system,...(Array.isArray(item.compatibility)?item.compatibility:[])]
    .filter(Boolean).join(" ").toLowerCase();
  return String(query||"").trim().toLowerCase().split(/\s+/).filter(Boolean).every(term=>hay.includes(term));
}
function renderInventoryResults(){
  const wrap=document.getElementById("inventoryResults");
  if(!wrap) return;
  const q=(document.getElementById("inventorySearch")?.value||"").trim().toLowerCase();
  const rows=inventoryData.filter(inventoryMatchesPlatform).filter(item=>inventoryMatchesSearch(item,q));
  const count=document.getElementById("inventoryCount");
  if(count) count.textContent=`${rows.length} item record${rows.length===1?"":"s"}`;
  if(!rows.length){
    wrap.innerHTML='<div class="card"><strong>No matching inventory records.</strong><p class="small">Try another search or use Inventory Management to check stock.</p><button class="secondary" type="button" onclick="showScreen(&quot;inventoryManagement&quot;)">Inventory Management</button></div>';
    return;
  }
  wrap.innerHTML=rows.map(item=>{
    const direct=item.assignment_type==="Specific Vehicle"&&item.assigned_vehicle
      ? `<span class="inv-badge direct">DIRECT SPARE • ${escapeHtml(item.assigned_vehicle)}</span>`:"";
    return `<button type="button" class="inventory-card" onclick="openInventoryDetail('${escapeHtml(String(item.local_key)).replace(/'/g,"&#39;")}')">
      <strong>${escapeHtml(item.item_name||"Unnamed item")}</strong>
      <div class="meta">${escapeHtml(item.platform||"Unassigned platform")} • ${escapeHtml(item.category||"Uncategorized")}</div>
      ${inventoryCompatibleChassis(item).length>1?`<div class="meta">Fits ${escapeHtml(inventoryCompatibleChassis(item).join(" / "))}</div>`:""}
      <div class="meta"><span class="qty">Qty ${escapeHtml(inventoryQuantityLabel(item))}</span></div>
      <div class="meta inventory-card-bin">📍 ${escapeHtml(inventoryItemLocationLabel(item))} • BIN <span class="label-mono">${escapeHtml(inventoryItemBinDisplayLabel(item))}</span></div>
      <div class="meta" style="margin-top:9px">${invBadge(item.verification_status)} <span class="inv-badge direct">${escapeHtml(inventoryStockCategoryLabel(item))}</span> ${direct}</div>
    </button>`;
  }).join("");
}
function findInventoryItem(key){
  return inventoryData.find(x=>String(x.local_key)===String(key)||x.id===key||x.tag_id===key||(inventoryTagAliases.get(x.id)||[]).includes(String(key)));
}
function openInventoryDetail(key,historyMode="push",justAdded=false){
  const item=findInventoryItem(key);
  if(!item) return;
  currentInventoryItem=item;
  inventoryDetailRenderId+=1;
  const wrap=document.getElementById("inventoryDetailWrap");
  const assignment=item.assignment_type||"General Inventory";
  const direct=assignment==="Specific Vehicle"&&item.assigned_vehicle ? `<span class="inv-badge direct">DIRECT SPARE • ${escapeHtml(item.assigned_vehicle)}</span>`:"";
  const imported=(item.verification_status||"Imported")==="Imported";
  wrap.innerHTML=`
    ${justAdded?'<div class="card" style="margin-bottom:18px"><p role="status"><strong>Inventory saved to the shared database.</strong></p><button id="addAnotherPartButton" class="primary" type="button" onclick="addAnotherInventoryPart()">Add Another Part</button></div>':""}
    <h2 class="sectiontitle">${escapeHtml(item.item_name||"Inventory Item")}</h2>
    <div id="inventoryDetailStatus" class="inventory-statusbar">${invBadge(item.verification_status)} <span class="inv-badge direct">${escapeHtml(inventoryStockCategoryLabel(item))}</span> ${direct}</div>
    <div class="card">
      <div class="inventory-detail-grid">
        <div class="inventory-field"><div class="k">Quantity</div><div class="v">${escapeHtml(inventoryQuantityLabel(item))}</div></div>
        <div class="inventory-field"><div class="k">Condition</div><div class="v">${escapeHtml(item.condition||"Unspecified")}</div></div>
        <div class="inventory-field" style="grid-column:1/-1"><div class="k">Location / Bin</div><div class="v inventory-physical-path">${inventoryLocationBinHtml(item,true)}</div></div>
        <div class="inventory-field"><div class="k">Platform</div><div class="v">${escapeHtml(item.platform||"Unassigned")}</div></div>
        <div class="inventory-field"><div class="k">Category</div><div class="v">${escapeHtml(item.category||"Uncategorized")}</div></div>
        <div class="inventory-field"><div class="k">Part Number</div><div class="v">${escapeHtml(item.part_number||"—")}</div></div>
        <div class="inventory-field"><div class="k">Reorder Flag</div><div class="v">${item.reorder_flag?"Yes":"No"}</div></div>
        <div class="inventory-field"><div class="k">Assignment</div><div class="v">${escapeHtml(inventoryStockCategoryLabel(item))} Inventory${assignment!=="General Inventory"?`<div class="small">${escapeHtml(assignment)}</div>`:""}</div></div>
        <div class="inventory-field"><div class="k">Use Case</div><div class="v">${escapeHtml(item.use_case||"—")}</div></div>
      </div>
      ${imported ? `<div class="seed-note"><strong>Imported record — not independently physically verified.</strong><br>Original: “${escapeHtml(item.original_item_text||item.item_name)}” • ${item.original_quantity===null ? "Uncounted" : escapeHtml(inventoryQuantityLabel({...item,quantity:item.original_quantity??item.quantity}))} • ${escapeHtml(item.original_location||item.location||"Unknown location")}</div>` : ""}
      ${item.source_metadata?.label_text ? `<div class="seed-note"><strong>Physical label:</strong> ${escapeHtml(item.source_metadata.label_text)}<br>Note: ${escapeHtml(item.source_metadata.label_note||"—")}<br>Photo: ${escapeHtml(item.source_metadata.source_photo||"—")} • Label date: ${escapeHtml(item.source_metadata.label_date||"—")}${item.source_metadata.review?`<br>${escapeHtml(item.source_metadata.review)}`:""}</div>` : ""}
      <div class="actions">
        <button class="primary" type="button" onclick="openUsePart()" ${item.quantity===0?"disabled":""}>Use Part</button>
        <button class="secondary" type="button" onclick="openInventoryItemManagement()">Inventory Management</button>
        <button id="inventoryDetailEditQuantity" class="secondary requires-staff" type="button" onclick="openInventoryQuantity()">Edit Quantity</button>
        <button id="inventoryDetailNotFound" class="danger requires-staff" type="button" onclick="markInventoryNotFound('inventoryDetailInitials')">Not Found</button>
      </div>
      <div class="public-inventory-notes"><h3>Notes</h3><p>${escapeHtml(item.notes||'No notes recorded.')}</p></div>
      <div class="requires-staff">
      <label for="inventoryDetailName">Part Name</label><input id="inventoryDetailName" maxlength="200" value="${escapeHtml(item.item_name||'')}" />
      <button id="inventoryNameSave" class="secondary" type="button" onclick="saveInventoryPartName()">Save Part Name</button><p id="inventoryNameStatus" class="small" role="status"></p>
      <h3>Compatible chassis</h3><div id="detailCompatibleChassis" class="compatibility-options"></div>
      <p class="small">One stock record and one quantity, available under every checked chassis. Cart and bin stay unchanged.</p>
      <button id="saveInventoryCompatibility" class="secondary" type="button" onclick="saveInventoryCompatibility()">Save Compatible Chassis</button>
      <label for="inventoryDetailNotes">Notes</label>
      <textarea id="inventoryDetailNotes" data-inventory-key="${escapeHtml(String(item.local_key))}" rows="4" placeholder="Part condition, fitment, or crew notes...">${escapeHtml(item.notes||"")}</textarea>
      <label for="inventoryDetailInitials">Initials</label>
      <input id="inventoryDetailInitials" class="inventory-initials" type="text" maxlength="8" autocapitalize="characters" autocomplete="off" required placeholder="Required for name, Notes, compatibility or Not Found" />
      <div class="actions"><button id="inventoryDetailSaveNotes" class="secondary" type="button" onclick="saveInventoryNotes()">Save Notes</button></div>
      <p id="inventoryDetailNoteStatus" class="small" role="status" aria-live="polite"></p></div>
    </div>`;
  renderInventoryCompatibility("detail",item.platform,inventoryCompatibleChassis(item));
  prepareInventoryNameEditor(item);
  showScreen("inventoryDetail",{historyMode});
}
function inventoryDetailDisplayedItem(){
  const key=document.getElementById("inventoryDetailNotes")?.dataset.inventoryKey;
  return key?findInventoryItem(key):null;
}
function applyInventoryCachedPatch(item,patch){
  Object.assign(item,patch);
  const latest=inventoryData.find(row=>row.id===item.id);
  if(latest && latest!==item) Object.assign(latest,patch);
  if(currentInventoryItem?.id===item.id && currentInventoryItem!==item && currentInventoryItem!==latest) Object.assign(currentInventoryItem,patch);
}
async function saveInventoryNotes(){
  const screen=document.getElementById("inventoryDetail");
  if(!screen?.classList.contains("active") || inventoryNotesPending || inventoryPatchPending) return;
  const item=inventoryDetailDisplayedItem();
  if(!item) return;
  const initials=inventoryInitials("inventoryDetailInitials");
  if(!initials) return;
  const input=document.getElementById("inventoryDetailNotes");
  const initialsInput=document.getElementById("inventoryDetailInitials");
  const save=document.getElementById("inventoryDetailSaveNotes");
  const notFound=document.getElementById("inventoryDetailNotFound");
  const status=document.getElementById("inventoryDetailNoteStatus");
  const renderId=inventoryDetailRenderId;
  const patch={notes:input.value.trim()||null};
  if(patch.notes===(item.notes||null)){
    status.textContent="No note changes to save.";
    return;
  }
  inventoryNotesPending=true;
  for(const control of [input,initialsInput,save,notFound]) control.disabled=true;
  save.textContent="Saving Notes...";
  status.textContent="Saving notes...";
  try{
    const saved=await persistInventoryPatch(item,patch,initials);
    if(!saved){
      if(renderId===inventoryDetailRenderId) status.textContent="Notes could not be confirmed. Refresh before retrying.";
      return;
    }
    applyInventoryCachedPatch(item,patch);
    renderInventoryResults();
    if(renderId===inventoryDetailRenderId && screen.classList.contains("active")){
      input.value=patch.notes||"";
      input.defaultValue=input.value;
      status.textContent="Notes saved.";
      initialsInput.value="";
    }else{
      // A reload/reopen may have replaced this item's form while the write ran.
      // Refresh an untouched form, while preserving any newer unsaved note.
      const shown=inventoryDetailDisplayedItem();
      const freshInput=document.getElementById("inventoryDetailNotes");
      if(shown?.id===item.id && freshInput && freshInput.value===freshInput.defaultValue){
        freshInput.value=patch.notes||"";
        freshInput.defaultValue=freshInput.value;
      }
      showPortalNavNotice("Notes saved.");
    }
  }finally{
    inventoryNotesPending=false;
    // Restore only these captured controls; a newly opened part has its own form.
    for(const control of [input,initialsInput,save,notFound]) control.disabled=false;
    save.textContent="Save Notes";
  }
}
function inventoryLocationBinHtml(item,clickable=false){
  const location=escapeHtml(inventoryItemLocationLabel(item));
  const bin=escapeHtml(inventoryItemBinDisplayLabel(item));
  const reference=clickable && item.inventory_bin_id
    ? `<button class="bin-inline-link" type="button" onclick="openBinDetail('${escapeHtml(item.inventory_bin_id)}')">${bin}</button>` : `<span class="label-mono">${bin}</span>`;
  return `${location} • ${reference}`;
}
function openInventoryItemManagement(historyMode="push"){
  const item=currentInventoryItem;
  if(!item) return;
  document.getElementById("inventoryItemManagementWrap").innerHTML=`
    <h2 class="sectiontitle">${escapeHtml(item.item_name||"Inventory Item")}</h2>
    <div class="card">
      <p><strong>Qty ${escapeHtml(inventoryQuantityLabel(item))}</strong></p>
      <p class="inventory-physical-path">${inventoryLocationBinHtml(item,true)}</p>
      <p class="small">${escapeHtml(inventoryStockCategoryLabel(item))} Inventory • ${escapeHtml(item.platform||"Unassigned chassis")}</p>
      <label for="inventoryActionInitials">Initials</label>
      <input id="inventoryActionInitials" class="inventory-initials" type="text" maxlength="8" autocapitalize="characters" autocomplete="off" required placeholder="Required for changes" />
      <div class="actions">
        <button id="inventoryManagementEditQuantity" class="primary" type="button" onclick="openInventoryQuantity()">Edit Quantity</button>
        <button class="secondary" type="button" onclick="openInventoryVerify()">Verify / Correct</button>
        <button class="secondary" type="button" onclick="openAssignPartToBin('', '${escapeHtml(String(item.local_key)).replace(/'/g,"&#39;")}')">Fast Move / Placement</button>
        <button class="secondary" type="button" onclick="changeInventoryStockCategory('${inventoryStockCategoryLabel(item)==="Mobile"?"Backstock":"Mobile"}')">Move to ${inventoryStockCategoryLabel(item)==="Mobile"?"Backstock":"Mobile"}</button>
        <button class="secondary" type="button" onclick="markInventoryNeedsReview()">Needs Review</button>
        <button class="danger" type="button" onclick="markInventoryNotFound()">Not Found</button>        <button class="secondary" type="button" onclick="openPartTag('${escapeHtml(String(item.local_key)).replace(/'/g,"&#39;")}')">Print Part Tag</button>
      </div>
      <p class="small">Enter initials here for flag and stock-category changes. Placement, count, and tag changes ask for initials on their own screen.</p>
    </div>`;
  showScreen("inventoryItemManagement",{historyMode});
}
function clearInventoryQuantityState(){
  inventoryQuantityEdit.generation+=1;
  Object.assign(inventoryQuantityEdit,{itemId:null,expectedUpdatedAt:null,busy:false,ready:false});
  for(const id of ["inventoryQuantityValue","inventoryQuantityInitials"])if(document.getElementById(id))document.getElementById(id).value="";
  document.getElementById("inventoryQuantitySummary")?.replaceChildren();
  const status=document.getElementById("inventoryQuantityStatus");if(status)status.textContent="";
}
async function openInventoryQuantity(){
  const item=currentInventoryItem;if(!item||inventoryQuantityEdit.busy)return;
  const generation=++inventoryQuantityEdit.generation;
  Object.assign(inventoryQuantityEdit,{itemId:item.id,expectedUpdatedAt:null,ready:false});
  const value=document.getElementById("inventoryQuantityValue"),initials=document.getElementById("inventoryQuantityInitials"),button=document.getElementById("inventoryQuantitySave"),status=document.getElementById("inventoryQuantityStatus");
  value.value="";initials.value="";value.disabled=true;button.disabled=true;
  document.getElementById("inventoryQuantitySummary").innerHTML=`<h3>${escapeHtml(item.item_name||"Inventory item")}</h3><p class="small">${escapeHtml(item.inventory_code||"")}</p>`;
  document.getElementById("inventoryQuantityLabel").textContent=`Physical quantity found (${item.quantity_unit||"pcs"})`;
  status.textContent="Refreshing the shared count…";showScreen("inventoryQuantity");
  await loadInventory();
  if(generation!==inventoryQuantityEdit.generation||!document.getElementById("inventoryQuantity").classList.contains("active"))return;
  const fresh=inventoryBackendReady?findInventoryItem(item.id):null;
  if(!fresh||!fresh.updated_at){status.textContent="The current count could not be loaded. Reopen this part when connected before editing quantity.";return;}
  inventoryQuantityEdit.expectedUpdatedAt=fresh.updated_at;inventoryQuantityEdit.ready=true;
  if(currentInventoryItem?.id===fresh.id)currentInventoryItem=fresh;
  document.getElementById("inventoryQuantitySummary").innerHTML=`<h3>${escapeHtml(fresh.item_name||"Inventory item")}</h3><p>Current count: <strong>${escapeHtml(inventoryQuantityLabel(fresh))}</strong></p><p class="inventory-physical-path">${inventoryLocationBinHtml(fresh,true)}</p>`;
  value.value=fresh.quantity??"";value.disabled=false;button.disabled=false;status.textContent="Confirm the total physically present, then save.";
  value.focus();
}
async function saveInventoryQuantity(event){
  event?.preventDefault();
  if(inventoryQuantityEdit.busy||!inventoryQuantityEdit.ready||inventoryPatchPending)return;
  const item=findInventoryItem(inventoryQuantityEdit.itemId);if(!item)return;
  const value=document.getElementById("inventoryQuantityValue"),raw=value.value.trim(),quantity=Number(raw),status=document.getElementById("inventoryQuantityStatus"),button=document.getElementById("inventoryQuantitySave");
  if(!raw||!Number.isSafeInteger(quantity)||quantity<0||quantity>2147483647){status.textContent="Enter a whole-number count of zero or more. An uncounted item stays unknown until physically counted.";return;}
  const initials=inventoryInitials("inventoryQuantityInitials");if(!initials)return;
  if(quantity===item.quantity){status.textContent="Quantity is unchanged. No correction was needed.";return;}
  const generation=inventoryQuantityEdit.generation,expectedUpdatedAt=inventoryQuantityEdit.expectedUpdatedAt;
  inventoryQuantityEdit.busy=true;value.disabled=true;button.disabled=true;status.textContent="Saving the shared quantity…";
  const patch={quantity,status:quantity===0?"Out of Stock":"In Stock"};
  try{
    const saved=await persistInventoryPatch(item,patch,initials,{expectedUpdatedAt});
    if(generation!==inventoryQuantityEdit.generation)return;
    if(!saved){inventoryQuantityEdit.ready=false;status.textContent="The correction could not be confirmed, or this part changed. Reload Current Count before trying again.";return;}
    applyInventoryCachedPatch(item,patch);inventoryQuantityEdit.ready=false;
    document.getElementById("inventoryQuantityInitials").value="";
    if(currentInventoryItem?.id===item.id&&document.getElementById("inventoryQuantity").classList.contains("active")){
      openInventoryDetail(item.local_key||item.id,"replace");showPortalNavNotice("Quantity saved to the inventory ledger.");
    }else showPortalNavNotice("Quantity saved.");
  }finally{
    if(generation===inventoryQuantityEdit.generation){inventoryQuantityEdit.busy=false;value.disabled=false;button.disabled=!inventoryQuantityEdit.ready;}
  }
}
function openInventoryVerify(){
  const i=currentInventoryItem;if(!i)return;
  document.getElementById("inventoryEditTitle").textContent=(i.verification_status==="Verified"?"Update Inventory":"Verify Inventory");
  document.getElementById("invQty").value=i.quantity??"";
  document.getElementById("invQtyLabel").textContent=`Quantity found (${i.quantity_unit||"pcs"}; blank = uncounted)`;
  document.getElementById("invCondition").value=i.condition||"Unspecified";
  document.getElementById("invLocation").value=i.location||"";
  document.getElementById("invStockCategory").value=inventoryStockCategoryLabel(i);
  setupInventoryPlacement("inv",i);
  document.getElementById("invInitials").value="";
  document.getElementById("invPartNumber").value=i.part_number||"";
  document.getElementById("invAssignment").value=i.assignment_type||"General Inventory";
  document.getElementById("invAssignedVehicle").value=i.assigned_vehicle||"";
  document.getElementById("invUseCase").value=i.use_case||i.notes||"";
  toggleAssignedVehicle();
  showScreen("inventoryEdit");
}
function toggleAssignedVehicle(){
  const show=document.getElementById("invAssignment").value==="Specific Vehicle";
  document.getElementById("assignedVehicleWrap").classList.toggle("hidden",!show);
}
function toggleAddAssignedVehicle(){
  const show=document.getElementById("addAssignment").value==="Specific Vehicle";
  document.getElementById("addAssignedVehicleWrap").classList.toggle("hidden",!show);
}
async function persistInventoryPatch(item,patch,initials,{expectedUpdatedAt=null}={}){
  if(!inventoryBackendReady || !item.id){
    alert("Shared inventory is unavailable. No inventory change was saved.");
    return false;
  }
  if(inventoryPatchPending) return false;
  if(!initials) return false;
  inventoryPatchPending=true;
  try{
    const expectedFilter=expectedUpdatedAt?`&updated_at=eq.${encodeURIComponent(expectedUpdatedAt)}`:"";
    const resp=await portalFetch(`${SUPABASE_URL}/rest/v1/inventory_items?id=eq.${encodeURIComponent(item.id)}${expectedFilter}`,{
      method:"PATCH",
      headers:{...inventoryEventHeaders(initials),"Prefer":"return=representation"},
      body:JSON.stringify({...patch,updated_at:new Date().toISOString()})
    });
    if(!resp.ok) throw new Error(`Inventory update ${resp.status}: ${await resp.text()}`);
    const saved=await resp.json();
    if(!saved?.some(row=>row.id===item.id))throw new Error(expectedUpdatedAt?'This item changed after the count was loaded. Reload before correcting it.':'The record was not updated. Refresh account access before retrying.');
    return true;
  }catch(error){
    console.error("Inventory update could not be confirmed",error);
    alert("Inventory update could not be confirmed. Refresh the item before retrying.");
    return false;
  }finally{
    inventoryPatchPending=false;
  }
}
async function saveInventoryVerification(){
  const item=currentInventoryItem;
  if(!item)return;
  const initials=inventoryInitials("invInitials");
  if(!initials) return;
  const rawQuantity=document.getElementById("invQty").value.trim();
  const quantity=rawQuantity==="" ? null : Number(rawQuantity);
  if((quantity===null && item.quantity!==null) ||
     (quantity!==null && (!Number.isInteger(quantity) || quantity<0))){
    alert("Enter a whole-number count of zero or more. Leave an uncounted item blank until counted.");
    return;
  }
  const stockCategory=document.getElementById("invStockCategory").value;
  if(!["Mobile","Backstock"].includes(stockCategory)) return;
  const patch={
    ...inventoryPlacementPatch("inv"),
    quantity,
    condition:document.getElementById("invCondition").value,
    part_number:document.getElementById("invPartNumber").value.trim()||null,
    assignment_type:document.getElementById("invAssignment").value,
    assigned_vehicle:document.getElementById("invAssignment").value==="Specific Vehicle" ? (document.getElementById("invAssignedVehicle").value.trim()||null) : null,
    use_case:document.getElementById("invUseCase").value.trim()||null,
    verification_status:quantity===null ? "Needs Review" : "Verified",
    status:quantity===null ? "Uncounted" : quantity===0 ? "Out of Stock" : "In Stock",
    verified_at:new Date().toISOString()
  };
  const saved=await persistInventoryPatch(item,patch,initials);
  if(!saved) return;
  Object.assign(item,patch);
  renderInventoryResults();
  if(currentInventoryItem?.id===item.id){
    const active=document.getElementById("inventoryEdit").classList.contains("active");
    if(active || document.getElementById("inventoryDetail").classList.contains("active")) openInventoryDetail(item.local_key,active?"replace":"none");
  }
}
async function markInventoryNeedsReview(){
  const item=currentInventoryItem;
  if(!item)return;
  const initials=inventoryInitials("inventoryActionInitials");
  if(!initials) return;
  const patch={verification_status:"Needs Review"};
  const saved=await persistInventoryPatch(item,patch,initials);
  if(!saved) return;
  Object.assign(item,patch);
  renderInventoryResults();
  if(currentInventoryItem?.id===item.id && document.getElementById("inventoryItemManagement").classList.contains("active")) openInventoryItemManagement("replace");
}
async function markInventoryNotFound(fieldId="inventoryActionInitials"){
  const fromDetail=fieldId==="inventoryDetailInitials";
  const item=fromDetail?inventoryDetailDisplayedItem():currentInventoryItem;
  if(!item || inventoryPatchPending) return;
  const initials=inventoryInitials(fieldId);
  if(!initials) return;
  if(!confirm("Mark this imported/current record as Not Found? The history is preserved.")) return;
  const renderId=inventoryDetailRenderId;
  const patch={verification_status:"Not Found",status:"Missing"};
  const saved=await persistInventoryPatch(item,patch,initials);
  if(!saved) return;
  applyInventoryCachedPatch(item,patch);
  renderInventoryResults();
  if(fromDetail){
    if(renderId===inventoryDetailRenderId && document.getElementById("inventoryDetail").classList.contains("active")){
      const badge=document.getElementById("inventoryDetailStatus").firstElementChild;
      if(badge) badge.outerHTML=invBadge(item.verification_status);
      document.getElementById("inventoryDetailInitials").value="";
      document.getElementById("inventoryDetailNoteStatus").textContent="Marked Not Found.";
    }else showPortalNavNotice("Inventory marked Not Found.");
  }else if(currentInventoryItem?.id===item.id && document.getElementById("inventoryItemManagement").classList.contains("active")) openInventoryItemManagement("replace");
}
function openAddInventory(){
  return openLegacyAddInventory();
}
async function openAddInventoryInBin(key=currentInventoryBin?.id){
  if(!inventoryBinsReady||!inventoryCartsReady)await Promise.all([loadInventoryBins(),loadInventoryCarts()]);
  const bin=findInventoryBin(key);
  if(!bin||bin.status==="Archived"){alert("This bin is no longer available. Open an active bin before adding a part.");return;}
  return openLegacyAddInventory({binId:bin.id,returnByBack:document.querySelector(".screen.active")?.id==="binDetail"&&currentInventoryBin?.id===bin.id});
}
function addAnotherInventoryPart(){
  const bin=findInventoryBin(inventoryLastAddedBinId);
  return bin&&bin.status!=="Archived"?openAddInventoryInBin(bin.id):openAddInventory();
}
async function cancelInventoryAddition(){
  if(typeof clearBarcodeCreationContext==='function')clearBarcodeCreationContext('part',{force:true});
  const bin=findInventoryBin(inventoryAddBinId);
  if(bin&&bin.status!=="Archived"){
    if(inventoryAddReturnByBack)portalBack("binDetail");
    else return openBinDetail(bin.id,"replace");
  }else portalBack("inventoryManagement");
}
async function openLegacyAddInventory(options={}){
  if(typeof clearBarcodeCreationContext==='function')clearBarcodeCreationContext();
  if(!inventoryBinsReady||!inventoryCartsReady) await Promise.all([loadInventoryBins(),loadInventoryCarts()]);
  const bin=options.binId?findInventoryBin(options.binId):null;
  if(options.binId&&(!bin||bin.status==="Archived")){alert("This bin is no longer available.");return;}
  inventoryAddBinId=bin?.id||null;
  inventoryAddReturnByBack=Boolean(options.returnByBack);
  ["addItemName","addCategory","addPartNumber","addAssignedVehicle","addNotes"].forEach(id=>{const el=document.getElementById(id);if(el)el.value="";});
  document.getElementById("addQty").value=1;
  document.getElementById("addCondition").value="";
  document.getElementById("addInitials").value="";
  document.getElementById("addStockCategory").value=bin?"Mobile":inventoryStockCategory==="Backstock"?"Backstock":"Mobile";
  document.getElementById("addAssignment").value="General Inventory";
  document.getElementById("addLocation").value="Unassigned";
  if(bin)document.getElementById("addPlatform").value=bin.model;
  setupInventoryPlacement("add",bin?{platform:bin.model,stock_category:"Mobile",inventory_bin_id:bin.id,cart_code:null}:null);
  renderInventoryCompatibility("add",document.getElementById("addPlatform").value);
  const context=document.getElementById("inventoryAddContext");
  context.textContent=bin?"Adding directly to "+bin.bin_code+" — "+inventoryBinDisplayName(bin):"";
  context.classList.toggle("hidden",!bin);
  document.getElementById("inventoryAddBack").textContent=bin?"← "+bin.bin_code:"← Inventory Management";
  toggleAddAssignedVehicle();
  showScreen("inventoryAdd",{historyMode:options.historyMode||"push"});
  document.getElementById("addItemName").focus();
}
function newInventoryCode(platform){
  const prefix=(platform||"GEN").toUpperCase().replace(/[^A-Z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,12)||"GEN";
  return `${prefix}-NEW-${Date.now().toString(36).toUpperCase()}`;
}
async function addInventoryItem(){
  const addScreen=document.getElementById("inventoryAdd");
  if(!addScreen || !addScreen.classList.contains("active") || inventoryAddPending) return;
  const initials=inventoryInitials("addInitials");
  if(!initials) return;

  const name=document.getElementById("addItemName").value.trim();

  if(!name){
    alert("Add a part or item name first.");
    return;
  }

  const condition=document.getElementById("addCondition").value;
  if(!["New","Used","Mixed"].includes(condition)){alert("Choose New, Used, or Mixed for the part condition.");document.getElementById("addCondition").focus();return;}
  const sourceBinId=inventoryAddBinId;
  const rawQuantity=document.getElementById("addQty").value.trim();
  const quantity=Number(rawQuantity);
  if(!rawQuantity || !Number.isInteger(quantity) || quantity<0){
    alert("Enter a whole-number count of zero or more.");
    return;
  }
  const stockCategory=document.getElementById("addStockCategory").value;
  if(!["Mobile","Backstock"].includes(stockCategory)) return;
  const platform=document.getElementById("addPlatform").value;
  const item={
    inventory_code:newInventoryCode(platform),
    ...inventoryPlacementPatch("add"),
    platform,
    category:document.getElementById("addCategory").value.trim()||"Uncategorized",
    item_name:name,
    quantity,
    condition,
    status:quantity===0 ? "Out of Stock" : "In Stock",
    notes:null,
    source:"Inventory Assistant V1",
    verification_status:"Verified",
    original_quantity:null,
    original_item_text:null,
    original_location:null,
    part_number:document.getElementById("addPartNumber").value.trim()||null,
    assignment_type:document.getElementById("addAssignment").value,
    assigned_vehicle:document.getElementById("addAssignment").value==="Specific Vehicle"
      ? (document.getElementById("addAssignedVehicle").value.trim()||null)
      : null,
    use_case:document.getElementById("addNotes").value.trim()||null,
    tag_id:null,
    compatibility:selectedInventoryCompatibility("add",platform),
    verified_at:new Date().toISOString(),
    created_at:new Date().toISOString()
  };

  if(inventoryLegacyPending){alert('A previous addition is unconfirmed. Use Retry Previous Addition before adding another part.');return;}
  inventoryAddPending=true;
  try{
    if(await reviewInventoryAddition(item,initials,(choice,actor)=>completeLegacyInventoryAddition(item,actor,choice,sourceBinId)))return;
    const choice={mode:'separate',request_id:inventoryOperationId()};
    inventoryLegacyPending={item,initials,choice,binId:sourceBinId};
    await completeLegacyInventoryAddition(item,initials,choice,sourceBinId);
  }catch(error){
    if(error.status)inventoryLegacyPending=null;
    const wrap=document.getElementById('inventoryAdd');
    let status=document.getElementById('legacyAddStatus');
    if(!status){status=document.createElement('div');status.id='legacyAddStatus';status.className='card';wrap.append(status);}
    status.innerHTML=inventoryLegacyPending?'<p>Previous addition is unconfirmed. Retry confirms the same request without adding twice.</p><button class="secondary" type="button" onclick="retryLegacyInventoryAddition()">Retry Previous Addition</button>':'';
    if(!inventoryLegacyPending)status.textContent=error.message;
  }finally{inventoryAddPending=false;}
}
async function retryLegacyInventoryAddition(){
  const pending=inventoryLegacyPending;if(!pending||inventoryAddPending)return;
  inventoryAddPending=true;
  try{await completeLegacyInventoryAddition(pending.item,pending.initials,pending.choice,pending.binId);}
  catch(error){document.getElementById('legacyAddStatus').firstElementChild.textContent=error.message+' Retry confirms the same previous addition.';}
  finally{inventoryAddPending=false;}
}
async function completeLegacyInventoryAddition(item,initials,choice,sourceBinId=inventoryAddBinId){
  const origin=document.querySelector('.screen.active')?.id;
  const barcodeIntent=typeof barcodePendingCreation==='undefined'?null:barcodePendingCreation;
  const saved=choice.mode==='separate'
    ?await intakeRequest('create_inventory_stock',{p_item:item,p_request_id:choice.request_id,p_actor_initials:initials},initials)
    :await intakeRequest('reconcile_inventory_stock',{p_item_id:choice.existing_id,p_mode:choice.mode,p_quantity:item.quantity,p_expected_quantity:choice.expected_quantity,p_request_id:choice.request_id,p_actor_initials:initials},initials);
  if(!saved?.id)throw new Error('The saved inventory record was not returned.');
  inventoryLegacyPending=null;inventoryLastAddedBinId=sourceBinId;document.getElementById('legacyAddStatus')?.remove();
  const liveItem={...saved,local_key:saved.inventory_code||saved.id};
  const index=inventoryData.findIndex(row=>row.id===saved.id);if(index>=0)inventoryData[index]=liveItem;else inventoryData.push(liveItem);
  currentInventoryItem=liveItem;inventoryBackendReady=true;
  inventoryFilter='ALL';inventoryStockCategory=saved.stock_category;inventoryCartFilter='ALL';
  document.getElementById('inventoryCartSelect').value='ALL';
  document.getElementById('inventoryStockCategoryFilter').value=saved.stock_category;
  document.getElementById('inventoryPlatformFilter').value='ALL';
  updateInventoryBrowseTitle();renderInventoryResults();
  if(document.querySelector('.screen.active')?.id===origin&&barcodeIntent?.type==='part'&&barcodeIntent===barcodePendingCreation&&typeof barcodeFinishCreation==='function'){
    // The stock save is confirmed. Printing/alias failures must never retry it.
    try{if(await barcodeFinishCreation('part',liveItem,initials))return;}
    catch(error){showPortalNavNotice('Inventory saved. Reopen the part to prepare its label.');}
  }
  if(document.querySelector('.screen.active')?.id===origin)openInventoryDetail(liveItem.local_key,'replace',true);else showPortalNavNotice('Inventory saved to the shared database.');
}
