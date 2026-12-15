// ----- Inventory Label & Bin Assistant V1 -----
// Stable record identities, explicit stock sizes, and repeatable print copies.

const BIN_MAKE_PREFIX={
  BMW:"B",
  Porsche:"P",
  "Trailer / Tow":"T",
  Ford:"F",
  Chevrolet:"C"
};

const BIN_MODEL_OPTIONS={
  BMW:["E92","F22","F30","M235 / M235iR","E46","Other BMW"],
  Porsche:["986 Boxster","Other Porsche"],
  "Trailer / Tow":["Tow","Trailer","Other support"],
  Ford:["F350","Other Ford"],
  Chevrolet:["Chevrolet","Other Chevrolet"]
};

const BIN_SYSTEM_OPTIONS=[
  "Engine",
  "Cooling",
  "Fuel",
  "Intake / Exhaust",
  "Transmission",
  "Driveline",
  "Suspension",
  "Steering",
  "Brakes",
  "Wheels / Tires",
  "Electrical",
  "Body / Aero",
  "Safety",
  "Interior",
  "Tools / Shop",
  "Fluids",
  "Fasteners",
  "Trailer / Tow",
  "Miscellaneous"
];

const BIN_SUBSYSTEM_OPTIONS={
  "Engine":["Long block","Cylinder head","Timing","Lubrication","Mounts","Sensors","Ancillary"],
  "Cooling":["Radiator","Water pump","Thermostat","Hoses / plumbing","Oil cooling","Diff cooling","Fans"],
  "Fuel":["Pump","Filter","Injectors","Lines / fittings","Cell / tank","Filler / vent"],
  "Intake / Exhaust":["Airbox / intake","Throttle","Manifold","Headers","Exhaust","O2 / emissions"],
  "Transmission":["Gearbox","Clutch","Flywheel","Shifter","Mounts","Hardware"],
  "Driveline":["Differential","Axles","Driveshaft","Hubs","Bearings"],
  "Suspension":["Control arms","Struts / shocks","Springs","Bushings","Sway bars","Mounts"],
  "Steering":["Rack","Tie rods","Pump / assist","Column","Hardware"],
  "Brakes":["Pads","Rotors","Calipers","Lines / fittings","Master / booster","ABS"],
  "Wheels / Tires":["Wheels","Tires","Studs / lug hardware","Spacers","Valves / sensors"],
  "Electrical":["Harness","Relays / fuses","Sensors","Data / AIM","Radio","Cameras","Power distribution"],
  "Body / Aero":["Body panels","Lexan","Splitter","Wing","Undertray","Ducting","Fasteners"],
  "Safety":["Belts","Seat","Fire system","Net","Kill switch","PPE"],
  "Interior":["Dash","Controls","Pedals","HVAC / ventilation","Trim"],
  "Tools / Shop":["Hand tools","Power tools","Special tools","Consumables","Measuring"],
  "Fluids":["Engine oil","Gear oil","Brake fluid","Coolant","Fuel / additives","Cleaners"],
  "Fasteners":["Metric","SAE","Clips / retainers","Washers / spacers","Special hardware"],
  "Trailer / Tow":["Tie-downs","Loading","Electrical","Hitch","Wheels / tires","Brakes","Recovery"],
  "Miscellaneous":["General"]
};

const BIN_SYSTEM_CODES={
  "Engine":"ENG",
  "Cooling":"COOL",
  "Fuel":"FUEL",
  "Intake / Exhaust":"INT",
  "Transmission":"TRANS",
  "Driveline":"DRV",
  "Suspension":"SUSP",
  "Steering":"STR",
  "Brakes":"BRK",
  "Wheels / Tires":"TIRE",
  "Electrical":"ELEC",
  "Body / Aero":"AERO",
  "Safety":"SAFE",
  "Interior":"INTL",
  "Tools / Shop":"TOOL",
  "Fluids":"FLUID",
  "Fasteners":"FAST",
  "Trailer / Tow":"TOW",
  "Miscellaneous":"MISC"
};

let inventoryBins=[];
let inventoryBinsReady=false;
let currentInventoryBin=null;
let currentBinAssignmentItem=null;
let currentLabelPayload=null;
let binAssignmentPending=false;
let binCartSavePending=false;
let binCreatePending=false;
let binCodeAutomatic=true;
let binCodeSeries="";
let binCreateRequestId=null;
let binMoveUnconfirmed=false;
let fastMoveSourceBinId=null;
let fastMovePartLocked=false;
let fastMoveOpenGeneration=0;

const CART_CHASSIS_CODES={E92:"E92",F22:"F22",F30:"F30","986 Boxster":"986"};
let inventoryCarts=[];
let inventoryCartsReady=false;

function isLooseInventoryBin(bin){
  return /-000$/.test(bin?.bin_code||"");
}
function binCartCode(bin){
  const prefix=CART_CHASSIS_CODES[bin?.model];
  return prefix && bin.cart_location && !isLooseInventoryBin(bin) ? `${prefix}-${bin.cart_location}` : "";
}
function binCartLocationLabel(bin){
  return binCartCode(bin)||"Unassigned";
}
function inventoryItemLocationLabel(item){
  if(inventoryStockCategoryLabel(item)==="Backstock") return "Backstock";
  const bin=item.inventory_bin_id ? findInventoryBin(item.inventory_bin_id) : null;
  if(bin && !isLooseInventoryBin(bin)) return binCartCode(bin)||"Unassigned";
  return item.cart_code||"Unassigned";
}
async function loadInventoryCarts(){
  try{
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/inventory_carts?select=*&order=cart_code.asc`,{headers:{"apikey":SUPABASE_KEY}});
    if(!response.ok) throw new Error(`Cart registry ${response.status}`);
    const rows=await response.json();
    if(!Array.isArray(rows)) throw new Error("Invalid cart registry");
    inventoryCarts=rows;
    inventoryCartsReady=true;
    return true;
  }catch(error){
    console.error("Cart registry unavailable",error);
    inventoryCarts=[];
    inventoryCartsReady=false;
    return false;
  }
}
function populateInventoryCartFilter(){
  const select=document.getElementById("inventoryCartSelect");
  select.innerHTML='<option value="ALL">All locations</option>'+inventoryCarts.map(cart=>`<option value="${escapeHtml(cart.cart_code)}">${escapeHtml(cart.cart_code)}</option>`).join("")+'<option>Backstock</option><option>Unassigned</option>';
  select.value=[...select.options].some(option=>option.value===inventoryCartFilter)?inventoryCartFilter:"ALL";
  inventoryCartFilter=select.value;
}
function inventoryPlacementPlatform(prefix){
  return prefix==="inv" ? currentInventoryItem?.platform||"" : document.getElementById("addPlatform").value;
}
function setupInventoryPlacement(prefix,item=null){
  const select=document.getElementById(prefix+"Location");
  const platform=inventoryPlacementPlatform(prefix);
  const previous=item ? inventoryItemLocationLabel(item) : select.value;
  select.innerHTML='<option>Unassigned</option>'+inventoryCarts.filter(cart=>cart.platform===platform).map(cart=>`<option value="${escapeHtml(cart.cart_code)}">${escapeHtml(cart.cart_code)}</option>`).join("")+'<option>Backstock</option>';
  select.value=[...select.options].some(option=>option.value===previous)?previous:"Unassigned";
  if(!item && document.getElementById(prefix+"StockCategory").value==="Backstock") select.value="Backstock";
  refreshInventoryPlacementBins(prefix,item?.inventory_bin_id||"");
  changeInventoryPlacementBin(prefix,{preserveManual:Boolean(item)});
}
function refreshInventoryPlacementBins(prefix,selectedBin=null){
  const select=document.getElementById(prefix+"BinId");
  const previous=selectedBin??select.value;
  const platform=inventoryPlacementPlatform(prefix);
  const location=document.getElementById(prefix+"Location").value;
  const bins=inventoryBins.filter(bin=>bin.status!=="Archived"&&bin.model===platform);
  select.innerHTML='<option value="">Unassigned bin</option>'+bins.map(bin=>`<option value="${escapeHtml(bin.id)}">${escapeHtml(bin.bin_code)} — ${escapeHtml(inventoryBinDisplayName(bin))}${isLooseInventoryBin(bin)?" (loose / bulky items)":""}</option>`).join("");
  select.value=bins.some(bin=>bin.id===previous)?previous:"";
  const bin=findInventoryBin(select.value);
  document.getElementById(prefix+"Location").disabled=Boolean(bin&&!isLooseInventoryBin(bin));
}
function changeInventoryPlacement(prefix){
  const location=document.getElementById(prefix+"Location").value;
  document.getElementById(prefix+"StockCategory").value=location==="Backstock"?"Backstock":"Mobile";
  const bin=findInventoryBin(document.getElementById(prefix+"BinId").value);
  if(bin&&!isLooseInventoryBin(bin)&&(location==="Backstock"?Boolean(bin.cart_location):binCartLocationLabel(bin)!==location))document.getElementById(prefix+"BinId").value="";
  refreshInventoryPlacementBins(prefix);
}
function changeInventoryAssignment(prefix){
  const location=document.getElementById(prefix+"Location");
  if(document.getElementById(prefix+"StockCategory").value==="Backstock") location.value="Backstock";
  else if(location.value==="Backstock") location.value="Unassigned";
  changeInventoryPlacement(prefix);
}
function changeAddInventoryBin(){changeInventoryPlacementBin("add");}
function changeInventoryPlacementBin(prefix,{preserveManual=false}={}){
  const location=document.getElementById(prefix+"Location");
  const category=document.getElementById(prefix+"StockCategory");
  const bin=findInventoryBin(document.getElementById(prefix+"BinId").value);
  const inherits=Boolean(bin&&!isLooseInventoryBin(bin));
  if(inherits)location.value=binCartCode(bin)||(category.value==="Backstock"?"Backstock":"Unassigned");
  else if(!bin&&!preserveManual)location.value=category.value==="Backstock"?"Backstock":"Unassigned";
  category.value=location.value==="Backstock"?"Backstock":"Mobile";
  location.disabled=inherits;
  const hint=document.getElementById(prefix+"LocationHint");
  if(hint)hint.textContent=inherits?"Location follows this bin. Select another bin to change its cart.":"Choose a cart for loose stock or parts without a bin. Backstock stays at the shop.";
}
function inventoryPlacementPatch(prefix){
  const location=document.getElementById(prefix+"Location").value;
  const bin=findInventoryBin(document.getElementById(prefix+"BinId").value);
  const cart=inventoryCarts.find(row=>row.cart_code===location);
  const existing=prefix==="inv"?currentInventoryItem:null;
  return {
    stock_category:location==="Backstock"?"Backstock":"Mobile",
    inventory_bin_id:bin?.id||null,
    cart_code:cart && (!bin||isLooseInventoryBin(bin))?cart.cart_code:null,
    location:bin?.bin_code || (existing && !existing.inventory_bin_id && inventoryItemLocationLabel(existing)===location ? existing.location : location)
  };
}

async function saveBinCartLocation(){
  const bin=currentInventoryBin;
  if(!bin || binCartSavePending || isLooseInventoryBin(bin) || bin.parent_bin_id) return;
  const initials=inventoryInitials("binCartInitials");
  if(!initials) return;
  const cart=document.getElementById("binCartLocationSelect").value;
  if(!["","A","B"].includes(cart)) return;
  binCartSavePending=true;
  try{
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/inventory_bins?id=eq.${encodeURIComponent(bin.id)}`,{
      method:"PATCH",
      headers:{...inventoryEventHeaders(initials),"Prefer":"return=representation"},
      body:JSON.stringify({cart_location:cart||null})
    });
    if(!response.ok) throw new Error(`Cart assignment failed: ${response.status}`);
    const rows=await response.json();
    if(!rows?.[0]) throw new Error("No bin was updated");
    Object.assign(bin,rows[0]);
    await loadInventoryBins();renderInventoryResults();
    if(currentInventoryBin?.id===bin.id&&document.getElementById("binDetail").classList.contains("active"))await openBinDetail(bin.bin_code,"replace");
    else showPortalNavNotice("Bin and sub-bin cart assignments saved.");
  }catch(error){
    console.error(error);
    alert("Unable to save this bin's cart location. Please retry.");
  }finally{
    binCartSavePending=false;
  }
}

function labelSafeText(value){
  return String(value??"").trim();
}

function binToken(value,max=7){
  return labelSafeText(value)
    .toUpperCase()
    .replace(/&/g,"AND")
    .replace(/[^A-Z0-9]+/g,"-")
    .replace(/^-+|-+$/g,"")
    .slice(0,max)||"GEN";
}

function modelCode(value){
  const known={
    "M235 / M235iR":"M235",
    "986 Boxster":"986",
    "Other BMW":"BMW",
    "Other Porsche":"POR",
    "Other support":"SUP",
    "Other Ford":"FORD",
    "Other Chevrolet":"CHEV"
  };
  return known[value]||binToken(value,7);
}

function subsystemCode(value){
  const known={
    "Long block":"LB",
    "Cylinder head":"HEAD",
    "Timing":"TIME",
    "Lubrication":"LUBE",
    "Mounts":"MNT",
    "Sensors":"SNSR",
    "Ancillary":"ANC",
    "Water pump":"WP",
    "Thermostat":"TSTAT",
    "Hoses / plumbing":"HOSE",
    "Oil cooling":"OILC",
    "Diff cooling":"DIFC",
    "Lines / fittings":"LINE",
    "Cell / tank":"TANK",
    "Filler / vent":"VENT",
    "Airbox / intake":"AIR",
    "Throttle":"THR",
    "Manifold":"MAN",
    "Headers":"HDR",
    "O2 / emissions":"O2",
    "Gearbox":"GBX",
    "Clutch":"CLT",
    "Flywheel":"FLY",
    "Shifter":"SHFT",
    "Hardware":"HW",
    "Differential":"DIFF",
    "Axles":"AXLE",
    "Driveshaft":"DS",
    "Hubs":"HUB",
    "Bearings":"BRG",
    "Control arms":"ARM",
    "Struts / shocks":"SHK",
    "Springs":"SPR",
    "Bushings":"BUSH",
    "Sway bars":"SWAY",
    "Rack":"RACK",
    "Tie rods":"TIE",
    "Pump / assist":"PUMP",
    "Column":"COL",
    "Pads":"PAD",
    "Rotors":"RTR",
    "Calipers":"CAL",
    "Master / booster":"MSTR",
    "ABS":"ABS",
    "Wheels":"WHL",
    "Tires":"TIRE",
    "Studs / lug hardware":"LUG",
    "Spacers":"SPCR",
    "Valves / sensors":"TPMS",
    "Harness":"HRNS",
    "Relays / fuses":"RLY",
    "Data / AIM":"DATA",
    "Radio":"RAD",
    "Cameras":"CAM",
    "Power distribution":"PWR",
    "Body panels":"BODY",
    "Lexan":"LEX",
    "Splitter":"SPLT",
    "Wing":"WING",
    "Undertray":"UNDER",
    "Ducting":"DUCT",
    "Belts":"BELT",
    "Seat":"SEAT",
    "Fire system":"FIRE",
    "Net":"NET",
    "Kill switch":"KILL",
    "PPE":"PPE",
    "Dash":"DASH",
    "Controls":"CTRL",
    "Pedals":"PED",
    "HVAC / ventilation":"VENT",
    "Trim":"TRIM",
    "Hand tools":"HAND",
    "Power tools":"PWR",
    "Special tools":"SPEC",
    "Consumables":"CONS",
    "Measuring":"MEAS",
    "Engine oil":"EOIL",
    "Gear oil":"GOIL",
    "Brake fluid":"BFLD",
    "Coolant":"COOL",
    "Fuel / additives":"FADD",
    "Cleaners":"CLN",
    "Metric":"MET",
    "SAE":"SAE",
    "Clips / retainers":"CLIP",
    "Washers / spacers":"WASH",
    "Special hardware":"SPHW",
    "Tie-downs":"TIE",
    "Loading":"LOAD",
    "Electrical":"ELEC",
    "Hitch":"HITCH",
    "Wheels / tires":"WHL",
    "Brakes":"BRK",
    "Recovery":"RCV",
    "General":"GEN"
  };
  return known[value]||binToken(value,5);
}

function binSeriesPrefix(model){
  return CART_CHASSIS_CODES[model]||(model==="M235 / M235iR"?"F22":modelCode(model));
}
function binBaseCode(){
  const make=document.getElementById("binMake")?.value;
  const model=document.getElementById("binModel")?.value;
  return make&&model?binSeriesPrefix(model):"";
}
function nextBinCode(base){
  if(!base)return "";
  const used=new Set(inventoryBins.filter(bin=>bin.status!=="Archived").map(bin=>String(bin.bin_code||""))
    .filter(code=>code.startsWith(`${base}-`)).map(code=>code.slice(base.length+1).match(/^(\d{3,})(?:-[A-Z]+)?$/)?.[1]).map(Number));
  let next=1;while(used.has(next))next+=1;
  return `${base}-${String(next).padStart(3,"0")}`;
}
function editProposedBinCode(){
  binCodeAutomatic=false;
  const input=document.getElementById("binCodePreview");input.value=input.value.toUpperCase();
}
async function useNextBinCode(){if(await loadInventoryBins()){binCodeAutomatic=true;refreshBinCodePreview();}}
function refreshBinCodePreview(){
  const input=document.getElementById("binCodePreview");if(!input)return;
  const cartSelect=document.getElementById("binCartLocation");
  const model=document.getElementById("binModel")?.value;
  const prefix=CART_CHASSIS_CODES[model]||(model==="M235 / M235iR"?"F22":null);
  const previous=cartSelect.value;
  cartSelect.innerHTML='<option value="">Unassigned</option>'+(prefix?`<option value="A">${prefix}-A</option><option value="B">${prefix}-B</option>`:"");
  cartSelect.value=prefix&&["A","B"].includes(previous)?previous:"";
  const base=binBaseCode();
  if(base!==binCodeSeries){binCodeAutomatic=true;binCodeSeries=base;}
  if(binCodeAutomatic)input.value=base&&inventoryBinsReady?nextBinCode(base):"";
  input.placeholder="Choose make and chassis first";
}

function refreshBinModelOptions(){
  const make=document.getElementById("binMake")?.value||"";
  const model=document.getElementById("binModel");
  if(!model) return;
  const previous=model.value;
  const options=BIN_MODEL_OPTIONS[make]||[];
  model.innerHTML='<option value="">Choose model / platform…</option>'+options
    .map(value=>`<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
    .join("");
  if(options.includes(previous)) model.value=previous;
  refreshBinCodePreview();
}

function refreshBinSubsystemOptions(){
  const system=document.getElementById("binSystem")?.value||"";
  const subsystem=document.getElementById("binSubsystem");
  if(!subsystem) return;
  const previous=subsystem.value;
  const options=BIN_SUBSYSTEM_OPTIONS[system]||[];
  subsystem.innerHTML='<option value="">General / no subsystem</option>'+options
    .map(value=>`<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
    .join("");
  if(options.includes(previous)) subsystem.value=previous;
  refreshBinCodePreview();
}

async function loadInventoryBins(){
  const status=document.getElementById("binBackendStatus");
  if(status) status.textContent="Loading bin registry…";
  try{
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/inventory_bins?select=*&order=bin_code.asc`,{
      headers:{"apikey":SUPABASE_KEY}
    });
    if(!response.ok){
      const message=await response.text();
      throw new Error(`Bin registry ${response.status}: ${message}`);
    }
    const rows=await response.json();
    inventoryBins=Array.isArray(rows)?rows:[];
    inventoryBinsReady=true;
    if(status) status.textContent=`${inventoryBins.length} registered bin${inventoryBins.length===1?"":"s"} • Supabase`;
    return true;
  }catch(error){
    console.error("Bin registry unavailable.",error);
    inventoryBins=[];
    inventoryBinsReady=false;
    if(status) status.textContent="Bin registry unavailable — please retry when the connection is restored";
    return false;
  }
}

async function openLabelAssistant(){
  showScreen("labelAssistantHome");
  await Promise.all([loadInventoryBins(),loadInventoryCarts()]);
}

let binCreateSubmission=null;
function resetCreateBinForm(){
  binCreateSubmission=null;
  binCodeAutomatic=true;binCodeSeries="";binCreateRequestId=inventoryOperationId();
  ["binMake","binModel","binSystem","binSubsystem","binCartLocation"].forEach(id=>{
    const field=document.getElementById(id);
    if(field) field.selectedIndex=0;
  });
  ["binLocation","binDescription"].forEach(id=>{
    const field=document.getElementById(id);
    if(field) field.value="";
  });
  refreshBinModelOptions();
  refreshBinSubsystemOptions();
  refreshBinCodePreview();
}

async function openCreateBin(){
  if(binCreateSubmission){showScreen("binCreate");return;}
  if(typeof clearBarcodeCreationContext==='function')clearBarcodeCreationContext();
  await loadInventoryBins();
  resetCreateBinForm();
  document.getElementById("binCreateInitials").value="";
  showScreen("binCreate");
}

async function insertInventoryBin(payload,initials,retry=true,allowRenumber=true){
  try{
    return await intakeRequest('create_or_reuse_inventory_bin',{p_bin:payload,p_request_id:payload.id,p_actor_initials:initials},initials);
  }catch(error){
    if(error.status===409&&retry&&allowRenumber){
      if(!await loadInventoryBins())throw new Error('Refresh the bin registry before retrying.');
      const code=nextBinCode(binSeriesPrefix(payload.model));
      const updated={...payload,bin_code:code,qr_value:`OTR:BIN:${code}`};
      if(binCreateSubmission)binCreateSubmission.payload=updated;
      document.getElementById('binCodePreview').value=code;
      return insertInventoryBin(updated,initials,false,true);
    }
    throw error;
  }
}
async function createInventoryBin(){
  if(binCreatePending)return;
  let submission=binCreateSubmission;
  if(!submission){
    const initials=inventoryInitials('binCreateInitials');if(!initials)return;
    const make=document.getElementById('binMake').value;
    const chosenModel=document.getElementById('binModel').value,model=chosenModel==='M235 / M235iR'?'F22':chosenModel;
    const system=document.getElementById('binSystem').value;
    if(!make||!model||!system){alert('Choose make, chassis and system first.');return;}
    const formId=binCreateRequestId;binCreatePending=true;
    const available=await loadInventoryBins();binCreatePending=false;
    if(!document.getElementById('binCreate').classList.contains('active')||formId!==binCreateRequestId)return;
    if(!available){alert('The shared bin registry is unavailable. Refresh before creating a bin.');return;}
    const base=binSeriesPrefix(model),automatic=binCodeAutomatic;
    let code=automatic?nextBinCode(base):document.getElementById('binCodePreview').value.trim().toUpperCase();
    const match=(code.startsWith(`${base}-`)?code.slice(base.length+1):'').match(/^(\d+)(?:-([A-Z]+))?$/);
    if(!match||!Number.isSafeInteger(Number(match[1]))||Number(match[1])<1){alert(`Use the established format, such as ${base}-023. Bin 000 is reserved for loose stock.`);return;}
    const number=String(Number(match[1])).padStart(3,'0');code=`${base}-${number}${match[2]?'-'+match[2]:''}`;
    const registered=inventoryBins.find(bin=>bin.bin_code.toUpperCase()===code);
    if(registered&&registered.status!=='Archived'){alert('That Bin ID is already active. Choose another ID or use the next available number.');return;}
    const parent=match[2]?inventoryBins.find(bin=>bin.bin_code===`${base}-${number}`&&bin.status!=='Archived'):null;
    if(match[2]&&!parent){alert('Create the numbered parent bin before adding a lettered sub-bin.');return;}
    const payload={id:binCreateRequestId||(binCreateRequestId=inventoryOperationId()),make,make_prefix:BIN_MAKE_PREFIX[make]||'X',model,system,
      subsystem:document.getElementById('binSubsystem').value||null,location:document.getElementById('binLocation').value.trim()||null,
      cart_location:parent?parent.cart_location:document.getElementById('binCartLocation').value||null,parent_bin_id:parent?.id||null,
      description:document.getElementById('binDescription').value.trim()||null,label_format:'4x6',status:'Active',bin_code:code,qr_value:`OTR:BIN:${code}`};
    document.getElementById('binCodePreview').value=code;
    submission={payload,initials,automatic,barcodeIntent:typeof barcodePendingCreation==='undefined'?null:barcodePendingCreation};
    binCreateSubmission=submission;
  }
  const controls=[...document.querySelectorAll('#binCreate input,#binCreate select,#binCreate textarea,#binCreate button')];
  binCreatePending=true;controls.forEach(control=>control.disabled=true);
  try{
    const saved=await insertInventoryBin(submission.payload,submission.initials,true,submission.automatic);
    if(!saved?.id)throw new Error('The bin save could not be confirmed.');
    const index=inventoryBins.findIndex(bin=>bin.id===saved.id);if(index>=0)inventoryBins[index]=saved;else inventoryBins.push(saved);
    inventoryBins.sort(compareInventoryBins);currentInventoryBin=saved;
    if(binCreateSubmission!==submission)return;
    binCreateSubmission=null;
    const sameForm=document.getElementById('binCreate').classList.contains('active')&&binCreateRequestId===submission.payload.id;
    if(sameForm&&submission.barcodeIntent?.type==='bin'&&submission.barcodeIntent===barcodePendingCreation){
      try{if(await barcodeFinishCreation('bin',saved,submission.initials))return;}
      catch(error){showPortalNavNotice(`Bin ${saved.bin_code} saved. Reopen it to prepare its label.`);}
    }
    if(sameForm)await openBinDetail(saved.id,'replace');else showPortalNavNotice(`Bin ${saved.bin_code} saved.`);
  }catch(error){
    if(error.status)binCreateSubmission=null;
    alert(error.message+(error.status?'':' Retry Create Bin confirms the same request without creating another bin.'));
  }finally{
    binCreatePending=false;
    controls.forEach(control=>control.disabled=Boolean(binCreateSubmission)&&!control.matches('button.back,button[onclick="createInventoryBin()"]'));
  }
}

function findInventoryBin(key){
  return inventoryBins.find(bin=>String(bin.id)===String(key)||String(bin.bin_code)===String(key));
}

async function openBinBrowser(model="ALL",cart="ALL"){
  const selectedCart=inventoryCarts.find(row=>row.cart_code===cart);
  if(selectedCart){model=selectedCart.platform;cart=selectedCart.cart_letter;}
  if(cart==="Unassigned") cart="UNASSIGNED";
  showScreen("binBrowse");
  await loadInventoryBins();
  const models=[...new Set([...Object.values(BIN_MODEL_OPTIONS).flat(),...inventoryBins.map(bin=>bin.model),...inventoryData.map(item=>item.platform).filter(Boolean)])].sort();
  const chassis=document.getElementById("binChassisFilter");
  chassis.innerHTML='<option value="ALL">All chassis</option>'+models.map(value=>`<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("");
  chassis.value=models.includes(model)?model:"ALL";
  document.getElementById("binCartFilter").value=["ALL","A","B","UNASSIGNED"].includes(cart)?cart:"ALL";
  const search=document.getElementById("binSearch");
  if(search) search.value="";
  renderBinResults();
}

function inventoryBinDisplayName(bin){
  if(bin.name)return bin.name;
  if(isLooseInventoryBin(bin)) return "Loose / bulky items";
  return bin.name||bin.description||[bin.system,bin.subsystem].filter(Boolean).join(" / ")||"Unnamed bin";
}

function compareInventoryBins(left,right){
  const number=bin=>Number(bin.bin_code.match(/-(\d{3,})(?:-[A-Z]+)?$/i)?.[1]??Infinity);
  const difference=number(left)-number(right);
  return (Number.isNaN(difference)?0:difference)||left.bin_code.localeCompare(right.bin_code,undefined,{numeric:true});
}

function renderBinResults(){
  const wrap=document.getElementById("binResults");
  if(!wrap) return;
  const q=(document.getElementById("binSearch")?.value||"").trim().toLowerCase();
  const selectedModel=document.getElementById("binChassisFilter").value;
  document.getElementById("binBrowseTitle").textContent=`${selectedModel==="ALL"?"All Chassis":selectedModel} — Open Bins`;
  const rows=inventoryBins.filter(bin=>{
    if(bin.status==="Archived")return false;
    const model=document.getElementById("binChassisFilter").value;
    const cart=document.getElementById("binCartFilter").value;
    if(model!=="ALL" && bin.model!==model) return false;
    if(cart!=="ALL" && (bin.cart_location||"UNASSIGNED")!==cart) return false;
    if(!q) return true;
    return [bin.bin_code,inventoryBinDisplayName(bin),bin.make,bin.model,bin.system,bin.subsystem,bin.location,bin.description,binCartLocationLabel(bin)]
      .filter(Boolean).join(" ").toLowerCase().includes(q);
  }).sort(compareInventoryBins);
  const count=document.getElementById("binCount");
  if(count) count.textContent=`${rows.length} bin${rows.length===1?"":"s"}`;
  if(!rows.length){
    wrap.innerHTML='<div class="card"><strong>No matching bins.</strong><p class="small">Create a new bin or try another search.</p></div>';
    return;
  }
  wrap.innerHTML=rows.map(bin=>`<button type="button" class="inventory-card" onclick="openBinDetail('${escapeHtml(String(bin.bin_code)).replace(/'/g,"&#39;")}')">
    <strong>${escapeHtml(bin.bin_code)}</strong>
    <div class="meta bin-card-name">${escapeHtml(inventoryBinDisplayName(bin))}</div>
    <div class="meta">${escapeHtml(bin.make)} • ${escapeHtml(bin.model)}</div>
    <div class="meta">Location: ${escapeHtml(binCartLocationLabel(bin))}</div>
    ${inventoryBackendReady?`<div class="meta">${stockedItemsForBin(bin).length} direct item records${inventoryBins.some(child=>child.parent_bin_id===bin.id)?" • Has sub-bins":""}</div>`:""}
  </button>`).join("");
}

function stockedItemsForBin(bin){return itemsForBin(bin).filter(item=>inventoryItemIsActive(item)&&item.quantity!==0);}
function itemsForBin(bin){
  if(!bin) return [];
  return inventoryData.filter(item=>String(item.inventory_bin_id||"")===String(bin.id));
}

async function openBinDetail(key,historyMode="push"){
  if(!inventoryBinsReady) await loadInventoryBins();
  const bin=findInventoryBin(key);
  if(!bin) return;
  currentInventoryBin=bin;
  if(bin.status==="Archived"){
    document.getElementById("binDetailWrap").innerHTML=`<h2 class="sectiontitle">${escapeHtml(bin.bin_code)} — Deleted</h2><p>This physical bin is no longer available. Its stock was moved when the bin was removed.</p><button class="secondary" type="button" onclick="openInventoryEventHistory()">Inventory Activity</button>`;
    showScreen("binDetail",{historyMode});return;
  }
  if(!inventoryBackendReady) await loadInventory();
  const wrap=document.getElementById("binDetailWrap");
  const items=stockedItemsForBin(bin);
  const parent=bin.parent_bin_id ? findInventoryBin(bin.parent_bin_id) : null;
  const children=inventoryBins.filter(child=>child.status!=="Archived"&&child.parent_bin_id===bin.id);
  wrap.innerHTML=`
    <div class="bin-heading-row">
      <div>
        <div class="eyebrow">BIN</div>
        <h2 class="sectiontitle" style="margin-bottom:5px">${escapeHtml(bin.bin_code)} — ${escapeHtml(inventoryBinDisplayName(bin))}</h2>
        <p class="subtitle">${escapeHtml(bin.make)} • ${escapeHtml(bin.model)} • ${escapeHtml(bin.system)}${bin.subsystem?` • ${escapeHtml(bin.subsystem)}`:""}</p>
      </div>
      <span class="inv-badge verified">${escapeHtml(bin.status||"Active").toUpperCase()}</span>
    </div>
    <div class="card">
      <div class="inventory-detail-grid">
        <div class="inventory-field"><div class="k">Location</div><div class="v">${escapeHtml(binCartLocationLabel(bin))}</div></div>
        <div class="inventory-field"><div class="k">Direct contents</div><div class="v">${items.length} record${items.length===1?"":"s"}</div></div>
        <div class="inventory-field"><div class="k">Label stock</div><div class="v">4 × 6 thermal</div></div>
        <div class="inventory-field"><div class="k">Scan ID</div><div class="v label-mono">${escapeHtml(bin.qr_value||`OTR:BIN:${bin.bin_code}`)}</div></div>
      </div>
      ${parent?`<p>Parent bin: <button class="secondary" type="button" onclick="openBinDetail('${escapeHtml(parent.bin_code)}')">${escapeHtml(parent.bin_code)}</button></p>`:""}
      ${bin.description?`<p><strong>Notes:</strong> ${escapeHtml(bin.description)}</p>`:""}
      <button class="secondary" type="button" onclick="openBinManagement('${escapeHtml(bin.id)}')">Manage Bin</button>
      <details id="binManagementControls" class="requires-staff"><summary>Bin Management</summary>
      <div class="actions"><button class="secondary" type="button" onclick="openBinCount(currentInventoryBin.id)">Activities / Reconcile Count</button><button id="binAddPart" class="primary" type="button" onclick="openAddInventoryInBin('${escapeHtml(bin.id)}')">Add Part to This Bin</button></div>
      <p class="small">Start a new part with this bin and its location already selected.</p>
      <label for="binDisplayName">Bin Name</label><input id="binDisplayName" maxlength="120" value="${escapeHtml(inventoryBinDisplayName(bin))}" />
      <button id="binNameSave" class="secondary" type="button" onclick="saveInventoryBinName()">Save Bin Name</button><p id="binNameStatus" class="small" role="status"></p>
      <label for="binCartLocationSelect">Assign this ${escapeHtml(bin.model)} bin to a cart</label>
      <select id="binCartLocationSelect" ${isLooseInventoryBin(bin)||bin.parent_bin_id?"disabled":""}><option value="">Unassigned</option><option value="A" ${bin.cart_location==="A"?"selected":""}>${escapeHtml(CART_CHASSIS_CODES[bin.model]||bin.model)}-A</option><option value="B" ${bin.cart_location==="B"?"selected":""}>${escapeHtml(CART_CHASSIS_CODES[bin.model]||bin.model)}-B</option></select>
      <p class="small">${isLooseInventoryBin(bin)?"Loose items use this Bin ID on either cart. Assign their locations on each part.":bin.parent_bin_id?"This sub-bin follows its parent cart. Open the parent bin to change its cart.":"All sub-bins follow this bin when its cart changes."}</p>
      <label for="binCartInitials">Initials</label>
      <input id="binCartInitials" class="inventory-initials" type="text" maxlength="8" autocapitalize="characters" autocomplete="off" required placeholder="Required to save bin changes" />
      <div class="actions">
        ${!isLooseInventoryBin(bin)?'<button class="danger" type="button" onclick="openDeleteInventoryBin()">Delete Bin…</button>':""}
        <button class="primary" type="button" onclick="saveBinCartLocation()" ${isLooseInventoryBin(bin)||bin.parent_bin_id?"disabled":""}>Save Cart Location</button>
        <button class="primary" type="button" onclick="openBinLabel('${escapeHtml(String(bin.bin_code)).replace(/'/g,"&#39;")}')">Print 4×6 Bin Label</button>
        <button class="secondary" type="button" onclick="openAssignPartToBin('${escapeHtml(String(bin.bin_code)).replace(/'/g,"&#39;")}')">Move Parts From This Bin</button>
      </div></details>
    </div>
    ${children.length?`<h3 style="margin:22px 0 10px">Sub-bins</h3><div class="inventory-results">${children.map(child=>`<button type="button" class="inventory-card" onclick="openBinDetail('${escapeHtml(child.bin_code)}')"><strong>${escapeHtml(child.bin_code)}</strong><div class="meta">${escapeHtml(inventoryBinDisplayName(child))} • ${stockedItemsForBin(child).length} direct records • ${escapeHtml(binCartLocationLabel(child))}</div></button>`).join("")}</div>`:""}
    <h3 style="margin:22px 0 10px">Contents</h3>
    <label for="binContentsSearch">Search this bin</label>
    <input id="binContentsSearch" class="inventory-search" type="search" placeholder="Search this bin's parts, part numbers, notes…" oninput="renderBinContents()" />
    <p id="binContentsCount" class="small" role="status" aria-live="polite"></p>
    <div id="binContents" class="inventory-results bin-contents-list"></div>`;
  renderBinContents();
  showScreen("binDetail",{historyMode});
}

function renderBinContents(){
  const wrap=document.getElementById("binContents");
  if(!wrap || !currentInventoryBin) return;
  const all=stockedItemsForBin(currentInventoryBin);
  const terms=String(document.getElementById("binContentsSearch")?.value||"").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows=all.filter(item=>{
    const hay=[item.item_name,item.part_number,item.inventory_code,item.condition,item.category,item.notes,item.use_case,
      item.source_metadata?.label_text,item.source_metadata?.label_note].filter(Boolean).join(" ").toLowerCase();
    return terms.every(term=>hay.includes(term));
  });
  document.getElementById("binContentsCount").textContent=`${rows.length} of ${all.length} direct item record${all.length===1?"":"s"}`;
  wrap.innerHTML=rows.length?rows.map(item=>`<button type="button" class="inventory-card" onclick="openInventoryDetail('${escapeHtml(String(item.local_key)).replace(/'/g,"&#39;")}')">
    <strong>${escapeHtml(item.item_name||"Unnamed item")}</strong>
    <div class="meta"><span class="qty">Qty ${escapeHtml(inventoryQuantityLabel(item))}</span> • ${escapeHtml(item.condition||"Unspecified")}</div>
    <div class="meta inventory-card-bin">📍 ${escapeHtml(inventoryItemLocationLabel(item))} • BIN <span class="label-mono">${escapeHtml(inventoryItemBinDisplayLabel(item))}</span></div>
    <div class="meta">${escapeHtml(item.part_number||item.inventory_code||"")}</div>
    ${item.reorder_flag?'<div class="meta" style="margin-top:8px"><span class="inv-badge review">REORDER</span></div>':""}
  </button>`).join(""):all.length
    ? '<div class="card"><strong>No matching parts in this bin.</strong><p class="small">Clear the search to see all of this bin’s contents.</p></div>'
    : '<div class="card"><strong>No stocked parts recorded directly in this bin.</strong><p class="small">This does not establish a physical count of zero. Review any sub-bins or count the contents.</p></div>';
}

function fastMoveShow(node,visible){
  if(!node)return;
  node.hidden=!visible;
  node.classList.toggle("hidden",!visible);
}
function renderFastMoveStage(){
  const item=currentBinAssignmentItem;
  const source=fastMoveSourceBinId?findInventoryBin(fastMoveSourceBinId):null;
  fastMoveShow(document.getElementById("assignPartPicker")||document.getElementById("assignPartSearch")?.closest(".card"),!item);
  fastMoveShow(document.getElementById("assignPartMatches"),!item);
  fastMoveShow(document.getElementById("assignPartDestination")||document.getElementById("assignPartSelected")?.closest(".card"),Boolean(item));
  const title=document.getElementById("assignPartTitle");
  if(title)title.textContent=item?`Move ${item.item_name||"Part"}`:source?`Move Parts From ${source.bin_code}`:"Move a Part";
  const intro=document.getElementById("assignPartIntro");
  if(intro)intro.textContent=item?"Choose where this part goes, then confirm how many to move.":source?`Choose a part currently recorded in ${source.bin_code}, then choose its destination.`:"Choose the part to move. Its destination is selected on the next step.";
  const summary=document.getElementById("assignPartDestinationSummary");
  if(summary)summary.textContent="Choose a destination before moving stock.";
}
function clearFastMoveState(){
  fastMoveOpenGeneration++;
  currentBinAssignmentItem=null;fastMoveSourceBinId=null;fastMovePartLocked=false;
  binMoveUnconfirmed=false;
  for(const id of ["assignPartSearch","assignPartQty","assignPartInitials"]){const node=document.getElementById(id);if(node)node.value="";}
  for(const id of ["assignPartSelected","assignPartMatches"]){const node=document.getElementById(id);if(node)node.replaceChildren();}
}
function refreshFastMoveSummary(){
  const node=document.getElementById("assignPartDestinationSummary");if(!node)return;
  const category=document.getElementById("assignInventoryType").value;
  const chassis=document.getElementById("assignChassis").value;
  const cart=document.getElementById("assignPartCart").value;
  const binValue=document.getElementById("assignBinSelect").value;
  const bin=findInventoryBin(binValue);
  if(!["Mobile","Backstock"].includes(category)||(category==="Mobile"&&(!chassis||cart==="__CHOOSE__"||binValue==="__CHOOSE__"))){
    node.textContent="Choose a destination before moving stock.";return;
  }
  const placement=bin?`${bin.bin_code} — ${inventoryBinDisplayName(bin)}`:cart&&cart!=="__CHOOSE__"?"No assigned bin":"Unassigned bin";
  node.textContent=`Destination: ${[category,category==="Mobile"?cart||"Unassigned cart":null,placement].filter(Boolean).join(" • ")}`;
}
function refreshFastMovePlacement(){
  const category=document.getElementById("assignInventoryType").value;
  const chassis=document.getElementById("assignChassis").value;
  const select=document.getElementById("assignPartCart");
  const previous=select.value;
  const mobile=category==="Mobile";
  select.innerHTML=mobile?'<option value="__CHOOSE__">Choose destination cart…</option><option value="">Unassigned cart</option>'+inventoryCarts.filter(cart=>cart.platform===chassis).map(cart=>`<option value="${escapeHtml(cart.cart_code)}">${escapeHtml(cart.cart_code)}</option>`).join(""):'<option value="">'+(category==="Backstock"?"Backstock":"Choose inventory type first")+'</option>';
  select.disabled=!mobile;
  select.value=mobile&&[...select.options].some(option=>option.value===previous)&&previous!==""?previous:mobile?"__CHOOSE__":"";
  document.getElementById("assignChassis").disabled=!["Mobile","Backstock"].includes(category);
  refreshFastMoveBins("__CHOOSE__");
}
function refreshFastMoveBins(selected=null){
  const category=document.getElementById("assignInventoryType").value;
  const chassis=document.getElementById("assignChassis").value;
  const cart=document.getElementById("assignPartCart").value;
  const select=document.getElementById("assignBinSelect");
  const previous=selected??select.value;
  const choose=!["Mobile","Backstock"].includes(category)||(category==="Mobile"&&!chassis);
  const bins=inventoryBins.filter(bin=>{
    if(choose||bin.status==="Archived"||!chassis||bin.model!==chassis)return false;
    if(isLooseInventoryBin(bin))return true;
    return category==="Backstock"?!bin.cart_location:true;
  }).sort(compareInventoryBins);
  select.innerHTML='<option value="__CHOOSE__">Choose destination bin…</option><option value="">No assigned bin</option>'+bins.map(bin=>`<option value="${escapeHtml(bin.id)}">${escapeHtml(bin.bin_code)} — ${escapeHtml(inventoryBinDisplayName(bin))}</option>`).join("");
  select.disabled=choose;
  // Selecting Backstock is itself an explicit shop destination. A shop bin is optional.
  select.value=choose?"__CHOOSE__":previous!=="__CHOOSE__"&&[...select.options].some(option=>option.value===previous)?previous:category==="Backstock"?"":"__CHOOSE__";
  refreshLooseCartAssignment();
}
function refreshLooseCartAssignment(){
  const bin=findInventoryBin(document.getElementById("assignBinSelect").value);
  const mobile=document.getElementById("assignInventoryType").value==="Mobile";
  const cart=document.getElementById("assignPartCart");
  const inherits=Boolean(bin&&!isLooseInventoryBin(bin));
  if(mobile&&inherits)cart.value=binCartCode(bin);
  cart.disabled=!mobile||inherits;
  const hint=document.getElementById("assignPartCartHint");
  if(hint)hint.textContent=mobile&&inherits?"Cart follows the selected bin. Change the bin to choose another cart.":mobile?"Choose the cart for loose stock or a part without a bin.":"Backstock stays at the shop.";
  refreshFastMoveSummary();
}
function populateFastMoveChassis(selected=""){
  const select=document.getElementById("assignChassis");
  const platforms=[...new Set([...Object.keys(CART_CHASSIS_CODES),...inventoryData.map(item=>item.platform),...inventoryBins.map(bin=>bin.model)].filter(Boolean))].sort();
  select.innerHTML='<option value="">Choose chassis…</option>'+platforms.map(platform=>`<option value="${escapeHtml(platform)}">${escapeHtml(platform)}</option>`).join("");
  select.value=platforms.includes(selected)?selected:"";
}
function resetFastMoveDestination(item=null){
  const category=document.getElementById("assignInventoryType");
  category.innerHTML='<option value="">Choose destination inventory…</option><option value="Mobile">Mobile</option><option value="Backstock">Backstock</option>';
  category.value="";
  populateFastMoveChassis(item?.platform||"");
  document.getElementById("assignPartCart").innerHTML='<option value="__CHOOSE__">Choose destination cart…</option>';
  refreshFastMovePlacement();
  document.getElementById("assignPartInitials").value="";
}
async function openAssignPartToBin(binKey="",itemKey=""){
  if(binAssignmentPending){alert("Wait for the current move to finish before starting another.");return;}
  const generation=++fastMoveOpenGeneration;
  const origin=document.querySelector(".screen.active")?.id;
  // The bin is the SOURCE, never an implicit destination. Reload current stock
  // before choosing a source or opening a part's destination picker.
  await Promise.all([loadInventory(),inventoryBinsReady?Promise.resolve():loadInventoryBins(),inventoryCartsReady?Promise.resolve():loadInventoryCarts()]);
  if(generation!==fastMoveOpenGeneration||typeof portalHasRole==="function"&&!portalHasRole('staff'))return;
  if(origin&&document.querySelector(".screen.active")?.id!==origin)return;
  if(!inventoryBackendReady||!inventoryBinsReady||!inventoryCartsReady){alert("Shared inventory and locations are unavailable. Please retry when the connection is restored.");return;}
  const source=binKey?findInventoryBin(binKey):null;
  if(binKey&&(!source||source.status==="Archived")){alert("That source bin is no longer available. Open an active bin before moving its contents.");return;}
  currentBinAssignmentItem=null;binMoveUnconfirmed=false;fastMoveSourceBinId=source?.id||null;fastMovePartLocked=Boolean(itemKey);
  document.getElementById("assignPartSearch").value="";
  document.getElementById("assignPartSelected").innerHTML='<p class="small">Choose a part to move.</p>';
  document.getElementById("assignPartQty").value="";
  document.getElementById("assignPartReorder").checked=false;
  resetFastMoveDestination();renderAssignPartMatches();renderFastMoveStage();
  if(itemKey&&!selectPartForBin(itemKey)){alert("This part is no longer in the selected source. Refresh inventory before moving it.");return;}
  showScreen("binAssignPart");
}
function renderAssignPartMatches(){
  const wrap=document.getElementById("assignPartMatches");if(!wrap)return;
  const q=(document.getElementById("assignPartSearch")?.value||"").trim().toLowerCase();
  const rows=inventoryData.filter(item=>inventoryItemIsActive(item)&&item.quantity!==0&&(!fastMoveSourceBinId||String(item.inventory_bin_id||"")===String(fastMoveSourceBinId))&&inventoryMatchesSearch(item,q)).slice(0,40);
  wrap.innerHTML=rows.length?rows.map(item=>`<button type="button" class="inventory-card" onclick="selectPartForBin('${escapeHtml(String(item.local_key)).replace(/'/g,"&#39;")}')">
    <strong>${escapeHtml(item.item_name||"Unnamed item")}</strong>
    <div class="meta"><span class="qty">Qty ${escapeHtml(inventoryQuantityLabel(item))}</span> • ${escapeHtml(inventoryStockCategoryLabel(item))} • ${escapeHtml(item.platform||"Unassigned")}</div>
    <div class="meta inventory-card-bin">📍 ${escapeHtml(inventoryItemLocationLabel(item))} • BIN <span class="label-mono">${escapeHtml(inventoryItemBinDisplayLabel(item))}</span></div>
  </button>`).join(""):'<div class="card"><strong>No matching parts.</strong><p class="small">'+(fastMoveSourceBinId?'Only parts currently recorded in this source bin are shown.':'Try another search or scan/open the part first.')+'</p></div>';
}
function clearFastMovePart(){
  if(fastMovePartLocked||binAssignmentPending)return;
  currentBinAssignmentItem=null;document.getElementById("assignPartQty").value="";document.getElementById("assignPartSelected").replaceChildren();
  resetFastMoveDestination();renderAssignPartMatches();renderFastMoveStage();
  document.getElementById("assignPartSearch").focus();
}
function selectPartForBin(key){
  if(binAssignmentPending)return false;
  const item=findInventoryItem(key);
  if(!inventoryItemIsActive(item)||item.quantity===0||(fastMoveSourceBinId&&String(item.inventory_bin_id||"")!==String(fastMoveSourceBinId)))return false;
  currentBinAssignmentItem=item;resetFastMoveDestination(item);
  document.getElementById("assignPartSelected").innerHTML=`<strong>${escapeHtml(item.item_name||"Unnamed item")}</strong><div class="meta">Available: ${escapeHtml(inventoryQuantityLabel(item))} • ${escapeHtml(item.platform||"Unassigned chassis")}</div><div class="meta inventory-card-bin">From: ${escapeHtml(inventoryItemLocationLabel(item))} • BIN ${escapeHtml(inventoryItemBinDisplayLabel(item))}</div>${fastMovePartLocked?'':'<button class="secondary" type="button" onclick="clearFastMovePart()">Choose a Different Part</button>'}`;
  document.getElementById("assignPartQty").value=item.quantity===null?"":Math.max(1,Number(item.quantity||1));
  document.getElementById("assignPartQty").max=Math.max(1,Number(item.quantity||1));
  document.getElementById("assignPartReorder").checked=Boolean(item.reorder_flag);
  renderFastMoveStage();return true;
}
async function assignSelectedPartToBin(){
  if(binAssignmentPending) return;
  if(binMoveUnconfirmed){
    alert("The previous move could not be confirmed. Reopen Fast Move to reload current inventory before another move.");
    return;
  }
  const item=currentBinAssignmentItem;
  if(!item){alert("Choose a part first.");return;}
  const category=document.getElementById("assignInventoryType").value;
  const chassis=document.getElementById("assignChassis").value;
  if(!["Mobile","Backstock"].includes(category)) return;
  if(category==="Mobile" && !chassis){alert("Choose the destination chassis for Mobile inventory.");return;}
  const binValue=document.getElementById("assignBinSelect").value;
  const cart=category==="Mobile"?document.getElementById("assignPartCart").value:null;
  if(binValue==="__CHOOSE__"||cart==="__CHOOSE__"){alert("Choose where the part goes. Select a destination cart and bin, or explicitly choose an unassigned location.");return;}
  const bin=findInventoryBin(binValue);
  if(binValue&&(!bin||bin.status==="Archived")){alert("That destination bin is no longer available. Choose an active bin.");return;}
  if(bin && chassis && bin.model!==chassis){alert("Choose a bin from the selected chassis.");return;}
  if(bin && !isLooseInventoryBin(bin) && category==="Mobile" && binCartCode(bin)!==(cart||"")){
    alert("Choose a bin on the selected cart.");return;
  }
  const quantity=Number(document.getElementById("assignPartQty").value);
  if(item.quantity===null || item.quantity===undefined){alert("Count this inventory item before moving a quantity.");return;}
  if(!Number.isInteger(quantity)||quantity<1||quantity>Number(item.quantity||0)){
    alert(`Enter a quantity from 1 to ${Number(item.quantity||0)}.`);return;
  }
  const initials=inventoryInitials("assignPartInitials");
  if(!initials) return;
  binAssignmentPending=true;
  let confirmed=false;
  try{
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/rpc/move_inventory_part`,{
      method:"POST",
      headers:inventoryEventHeaders(initials),
      body:JSON.stringify({
        p_item_id:item.id,p_stock_category:category,p_chassis:chassis||null,
        p_cart_code:cart||null,p_bin_id:bin?.id||null,p_quantity:quantity,
        p_reorder_flag:Boolean(document.getElementById("assignPartReorder").checked),
        p_actor_initials:initials,p_request_id:inventoryOperationId()
      })
    });
    if(!response.ok){
      if(response.status>=500) binMoveUnconfirmed=true;
      throw new Error(`Move failed: ${response.status} ${await response.text()}`);
    }
    const result=await response.json();
    confirmed=true;
    await loadInventory();
    if(!inventoryBackendReady){
      alert("Move saved. The latest inventory could not be loaded; refresh before another change.");
      showScreen("inventoryManagement",{historyMode:"replace"});
      return;
    }
    const moved=inventoryData.find(row=>row.id===result.item_id);
    if(moved) currentInventoryItem=moved;
    if(bin) await openBinDetail(bin.bin_code,"replace");
    else if(moved) openInventoryDetail(moved.local_key,"replace");
    else showScreen("inventoryManagement",{historyMode:"replace"});
    showPortalNavNotice("Inventory move saved");
  }catch(error){
    console.error(error);
    if(!confirmed){
      if(!(error.message||"").startsWith("Move failed:")) binMoveUnconfirmed=true;
      alert(binMoveUnconfirmed?"Move result could not be confirmed. Reopen Fast Move to reload current inventory before retrying.":"Unable to move that inventory. Check the placement and try again.");
    }else alert("Move saved. Refresh inventory to see the updated placement.");
  }finally{
    binAssignmentPending=false;
  }
}

function inventoryItemBinLabel(item){
  if(!item?.inventory_bin_id) return "";
  return findInventoryBin(item.inventory_bin_id)?.bin_code||"";
}

function inventoryItemBinDisplayLabel(item){
  const code=inventoryItemBinLabel(item);
  if(code) return code;
  return item.inventory_bin_id ? item.location||"Assigned (details unavailable)" : "Unassigned";
}

function stablePartTagId(item){
  if(item.tag_id) return item.tag_id;
  const inventoryToken=binToken(item.inventory_code||"PART",20);
  const uniqueToken=String(item.id||cryptoId()).replace(/[^A-Za-z0-9]/g,"").slice(0,8).toUpperCase();
  return `TAG-${inventoryToken}-${uniqueToken}`;
}

async function ensurePartTagId(item,initials){
  if(item.tag_id) return item.tag_id;
  const tagId=stablePartTagId(item);
  const saved=await persistInventoryPatch(item,{tag_id:tagId},initials);
  if(!saved) throw new Error("Unable to save part tag ID");
  item.tag_id=tagId;
  return tagId;
}

async function openPartTag(key=""){
  if(!inventoryBackendReady) await loadInventory();
  if(!inventoryBinsReady) await loadInventoryBins();
  const item=key?findInventoryItem(key):currentInventoryItem;
  if(!item) return;
  currentInventoryItem=item;
  document.getElementById("partTagItemName").textContent=item.item_name||"Inventory item";
  document.getElementById("partTagMeta").textContent=[item.part_number,item.platform,item.location].filter(Boolean).join(" • ");
  document.getElementById("partTagAdjustCount").checked=false;
  document.getElementById("partTagCountWrap").classList.add("hidden");
  document.getElementById("partTagNewQty").value=item.quantity??"";
  document.getElementById("partTagQtyLabel").textContent=`New quantity (${item.quantity_unit||"pcs"})`;
  document.getElementById("partTagInitials").value="";
  showScreen("partTag");
}

function togglePartTagCountAdjustment(){
  const enabled=document.getElementById("partTagAdjustCount").checked;
  document.getElementById("partTagCountWrap").classList.toggle("hidden",!enabled);
}

async function preparePartTag(){
  const item=currentInventoryItem;
  if(!item) return;
  const changingCount=document.getElementById("partTagAdjustCount").checked;
  const initials=changingCount || !item.tag_id ? inventoryInitials("partTagInitials") : "";
  if((changingCount || !item.tag_id) && !initials) return;
  try{
    if(changingCount){
      const input=document.getElementById("partTagNewQty").value.trim();
      const quantity=Number(input);
      if(!input || !Number.isInteger(quantity) || quantity<0){
        alert("Enter a whole-number inventory count of zero or more.");
        return;
      }
      const countPatch={quantity,status:quantity===0 ? "Out of Stock" : "In Stock"};
      const saved=await persistInventoryPatch(item,countPatch,initials);
      if(!saved) return;
      Object.assign(item,countPatch);
    }
    await ensurePartTagId(item,initials);
    currentLabelPayload={type:"part",item,copies:1};
    renderLabelPreview();
    showScreen("labelPrint");
  }catch(error){
    console.error(error);
    alert("Unable to prepare the part tag.");
  }
}

async function prepareSavedPartLabel(item,initials,historyMode="replace"){
  if(!item?.id)throw new Error("Save the part before preparing its label.");
  if(!portalHasRole("staff"))throw new Error("Sign in with Staff access to prepare the saved part label.");
  const tagId=await ensurePartTagId(item,initials);
  if(!tagId||!item.tag_id||!portalHasRole("staff"))throw new Error("The saved label identity could not be confirmed.");
  currentInventoryItem=item;
  currentLabelPayload={type:"part",item,copies:1};
  renderLabelPreview();showScreen("labelPrint",{historyMode});
  return item.tag_id;
}

async function openBinLabel(key="",historyMode="push"){
  if(!inventoryBinsReady) await loadInventoryBins();
  const bin=key?findInventoryBin(key):currentInventoryBin;
  if(!bin) return;
  currentInventoryBin=bin;
  currentLabelPayload={type:"bin",bin,copies:4};
  renderLabelPreview();
  showScreen("labelPrint",{historyMode});
}

const CODE39_PATTERNS={
  "0":"101000111011101","1":"111010001010111","2":"101110001010111","3":"111011100010101",
  "4":"101000111010111","5":"111010001110101","6":"101110001110101","7":"101000101110111",
  "8":"111010001011101","9":"101110001011101","A":"111010100010111","B":"101110100010111",
  "C":"111011101000101","D":"101011100010111","E":"111010111000101","F":"101110111000101",
  "G":"101010001110111","H":"111010100011101","I":"101110100011101","J":"101011100011101",
  "K":"111010101000111","L":"101110101000111","M":"111011101010001","N":"101011101000111",
  "O":"111010111010001","P":"101110111010001","Q":"101010111000111","R":"111010101110001",
  "S":"101110101110001","T":"101011101110001","U":"111000101010111","V":"100011101010111",
  "W":"111000111010101","X":"100010111010111","Y":"111000101110101","Z":"100011101110101",
  "-":"100010101110111",".":"111000101011101"," ":"100011101011101","*":"100010111011101"
};

function code39Value(value){
  return labelSafeText(value).toUpperCase().replace(/[^A-Z0-9. -]/g,"-");
}

function code39Svg(value){
  const data=code39Value(value);
  const encoded=`*${data}*`;
  let bits="0000000000";
  for(const character of encoded){
    bits+=(CODE39_PATTERNS[character]||CODE39_PATTERNS["-"])+"0";
  }
  bits+="0000000000";
  const rects=[];
  let start=-1;
  for(let index=0;index<=bits.length;index+=1){
    const on=bits[index]==="1";
    if(on && start<0) start=index;
    if(!on && start>=0){
      rects.push(`<rect x="${start}" y="0" width="${index-start}" height="48" />`);
      start=-1;
    }
  }
  return `<svg class="label-code39" viewBox="0 0 ${bits.length} 48" preserveAspectRatio="none" role="img" aria-label="Code 39 barcode ${escapeHtml(data)}"><g fill="#000">${rects.join("")}</g></svg>`;
}

function labelScanBlock(value){
  const data=code39Value(value);
  return `<div class="label-scan-block">${code39Svg(data)}<div class="label-scan-id">${escapeHtml(data)}</div></div>`;
}

const LABEL_MEDIA={
  inch2x1:{name:"2×1 in",width:"2in",height:"1in",width_mm:50.8,height_mm:25.4,page:"otr-part-inch",small:true},
  inch4x6:{name:"4×6 in",width:"4in",height:"6in",width_mm:101.6,height_mm:152.4,page:"otr-bin",small:false},
  metric25x50:{name:"25×50 mm",width:"50mm",height:"25mm",width_mm:50,height_mm:25,page:"otr-small",small:true},
  metric150x100:{name:"150×100 mm",width:"150mm",height:"100mm",width_mm:150,height_mm:100,page:"otr-metric",small:false}
};
function labelMediaFor(payload){
  if(LABEL_MEDIA[payload.media_id]) return payload.media_id;
  return payload.type==="bin"?"inch4x6":"inch2x1";
}
function changeLabelMedia(value){
  if(!currentLabelPayload || !LABEL_MEDIA[value]) return;
  currentLabelPayload.media_id=value;
  currentLabelPayload.template=null;
  renderLabelPreview();
}

function partFaceHtml(item,large=false,config={}){
  // Uppercase presentation only. Stored inventory/tag/source identity is untouched.
  const upper=value=>labelSafeText(value).toUpperCase();
  const code=item.tag_id||stablePartTagId(item);
  const bin=inventoryItemBinDisplayLabel(item);
  const location=inventoryItemLocationLabel(item);
  const placement=location===bin?location:`${location} • ${bin}`;
  const name=upper(item.item_name||"Inventory Item");
  const points=large?(name.length>50?22:name.length>32?26:32):(name.length>50?7:name.length>32?8:9);
  const size=`${points*(config.font_scale||1)}pt`;
  const compactQr=!large||code.length>24;
  let scan;
  if(compactQr){
    const qr=qrcode(0,'M');qr.addData(code);qr.make();
    scan=`<div class="part-tag-qr" data-scan-value="${escapeHtml(code)}">${qr.createSvgTag({cellSize:1,margin:4,scalable:true})}<div class="label-scan-id">${escapeHtml(large?code:code.slice(-8))}</div></div>`;
  }else scan=`<div class="label-scan-block">${code39Svg(code)}${code.length<=24?`<div class="label-scan-id">${escapeHtml(upper(code))}</div>`:""}</div>`;
  return `<div class="part-tag-face ${compactQr?'has-qr':''}" data-tag-id="${escapeHtml(code)}">
    <div class="part-tag-brand">${escapeHtml(config.heading|| (item.workspace_draft?"DRAFT • OTR PART":"OTR PART"))}</div>
    <div class="part-tag-name" style="font-size:${size}">${escapeHtml(name)}</div>
    ${config.show_location===false?"":`<div class="part-tag-location">${escapeHtml(upper(placement))}</div>`}
    <div class="part-tag-details">${escapeHtml([config.show_condition===false?"":upper(item.condition),config.show_part_number===false?"":upper(item.part_number),config.show_category?upper(item.category):""].filter(Boolean).join(" • "))}</div>
    ${config.footer?`<div class="label-template-footer">${escapeHtml(upper(config.footer))}</div>`:""}
    ${scan}
  </div>`;
}

function binLabelHtml(bin,config={}){
  const code=bin.bin_code;
  return `<div class="bin-label-sheet">
    <div class="bin-label-brand">${escapeHtml(config.heading||"OPEN THROTTLE RACING")}</div>
    <div class="bin-label-id">${escapeHtml(bin.bin_code)}</div>
    <div class="bin-label-class">${escapeHtml(bin.make)} • ${escapeHtml(bin.model)}</div>
    <div class="bin-label-system">${escapeHtml(bin.name||bin.system)}${!bin.name&&bin.subsystem?` / ${escapeHtml(bin.subsystem)}`:""}</div>
    ${config.show_location===false?"":`<div class="bin-label-location">${escapeHtml(binCartLocationLabel(bin))}</div>`}
    ${bin.description?`<div class="bin-label-note">${escapeHtml(bin.description)}</div>`:""}
    ${config.footer?`<div class="label-template-footer">${escapeHtml(config.footer)}</div>`:""}
    ${labelScanBlock(code)}
  </div>`;
}

function labelCopyCount(payload=currentLabelPayload){
  const number=Number(payload?.copies??(payload?.type==="bin"?4:1));
  return Number.isInteger(number)&&number>=1&&number<=20?number:payload?.type==="bin"?4:1;
}
function changeLabelCopies(value){
  if(!currentLabelPayload)return;
  const number=Number(value);
  if(!Number.isInteger(number)||number<1||number>20){
    alert("Choose 1 to 20 label copies.");renderLabelPreview();return;
  }
  currentLabelPayload.copies=number;renderLabelPreview();
}
function renderLabelPreview(){
  const wrap=document.getElementById("labelPrintCanvas");
  const note=document.getElementById("labelPrintNote");
  const button=document.getElementById("labelPrintButton");
  const select=document.getElementById("labelMediaSelect");
  if(!wrap||!currentLabelPayload)return;
  if(typeof configureLabelPayloadTemplate==="function")configureLabelPayloadTemplate(currentLabelPayload);
  const part=currentLabelPayload.type==="part";
  const mediaId=labelMediaFor(currentLabelPayload),media=LABEL_MEDIA[mediaId];
  const config=currentLabelPayload.template?.config||{};
  const copies=labelCopyCount();currentLabelPayload.copies=copies;
  currentLabelPayload.media_id=mediaId;
  document.body.dataset.labelMedia=mediaId;
  document.body.style.setProperty("--label-width",media.width);
  document.body.style.setProperty("--label-height",media.height);
  document.body.classList.toggle("print-part-label",part);
  wrap.classList.toggle("part-label-canvas",part);
  wrap.classList.toggle("small-label-canvas",media.small);
  wrap.classList.toggle("large-label-canvas",!media.small);
  wrap.classList.toggle("metric-label-canvas",mediaId==="metric150x100");
  wrap.style.setProperty("--label-font-scale",String(config.font_scale||1));
  wrap.style.setProperty("--label-margin",`${config.margin_mm||1.5}mm`);
  const sizeStyle=document.getElementById("labelDynamicPageSize")||Object.assign(document.createElement("style"),{id:"labelDynamicPageSize"});
  sizeStyle.textContent=`@page otr-label-output{size:${media.width} ${media.height};margin:0}@media print{body[data-label-media]{page:otr-label-output}}`;
  if(!sizeStyle.parentNode)document.head.appendChild(sizeStyle);
  if(select){
    select.innerHTML=Object.entries(LABEL_MEDIA).map(([id,profile])=>`<option value="${id}">${escapeHtml(profile.name)}${id==="metric25x50"?" — 50 mm wide × 25 mm high":""}</option>`).join("");
    select.value=mediaId;
  }
  const face=part?partFaceHtml(currentLabelPayload.item,!media.small,config):binLabelHtml(currentLabelPayload.bin,config);
  wrap.innerHTML=Array.from({length:copies},(_,index)=>`<div class="label-copy" data-copy-index="${index+1}">${face}</div>`).join("");
  if(note)note.textContent=`${copies} ${media.name} ${part?"part":"bin"} label${copies===1?"":"s"} • Print at 100% / actual size`;
  if(button)button.textContent=`Print ${copies} ${media.name} Label${copies===1?"":"s"}`;
  if(typeof renderLabelPrintControls==="function")renderLabelPrintControls();
}
function printCurrentLabel(){
  if(!currentLabelPayload)return;
  renderLabelPreview();window.print();
}
