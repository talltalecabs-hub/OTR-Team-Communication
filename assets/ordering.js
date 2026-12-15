// A staff view of shared reorder flags. Filters and copy never change stock.
const inventoryOrdering={generation:0,ready:false,rows:[]};
function clearInventoryOrderingState(){
  inventoryOrdering.generation+=1;inventoryOrdering.ready=false;inventoryOrdering.rows=[];
  document.getElementById('inventoryOrderingResults')?.replaceChildren();
  const copy=document.getElementById('inventoryOrderingCopy');if(copy){copy.value='';copy.classList.add('hidden');}
}
async function openInventoryOrdering(){
  const generation=++inventoryOrdering.generation;
  const userId=portalAuth.session?.user?.id;
  inventoryOrdering.ready=false;inventoryOrdering.rows=[];
  showScreen('inventoryOrdering');
  document.getElementById('inventoryOrderingStatus').textContent='Loading flagged inventory…';
  document.getElementById('inventoryOrderingResults').replaceChildren();
  document.getElementById('inventoryOrderingCopy').classList.add('hidden');
  await loadInventory();
  if(generation!==inventoryOrdering.generation||portalAuth.session?.user?.id!==userId||!portalHasRole('staff'))return;
  if(!inventoryBackendReady){document.getElementById('inventoryOrderingStatus').textContent='Shared inventory is unavailable. Refresh when connected to review current flags.';return;}
  const chassis=document.getElementById('inventoryOrderingChassis'),previous=chassis.value;
  const platforms=[...new Set(inventoryData.flatMap(inventoryCompatibleChassis))].sort();
  chassis.innerHTML='<option value="ALL">All chassis</option>'+platforms.map(platform=>`<option value="${escapeHtml(platform)}">${escapeHtml(platform)}</option>`).join('');
  chassis.value=platforms.includes(previous)?previous:'ALL';
  inventoryOrdering.ready=true;renderInventoryOrdering();
}
function renderInventoryOrdering(){
  if(!portalHasRole('staff')||!inventoryOrdering.ready)return;
  const category=document.getElementById('inventoryOrderingCategory').value;
  const chassis=document.getElementById('inventoryOrderingChassis').value;
  inventoryOrdering.rows=inventoryData.filter(item=>inventoryItemIsActive(item)&&item.reorder_flag&&
    (category==='ALL'||inventoryStockCategoryLabel(item)===category)&&
    (chassis==='ALL'||inventoryCompatibleChassis(item).includes(chassis)))
    .sort((a,b)=>Number(b.quantity===0)-Number(a.quantity===0)||String(a.item_name).localeCompare(String(b.item_name))||String(a.id).localeCompare(String(b.id)));
  const rows=inventoryOrdering.rows;
  document.getElementById('inventoryOrderingStatus').textContent=`${rows.length} flagged part record${rows.length===1?'':'s'}. Known empty stock appears first.`;
  document.getElementById('inventoryOrderingCopyButton').disabled=!rows.length;
  const copy=document.getElementById('inventoryOrderingCopy');copy.value='';copy.classList.add('hidden');
  document.getElementById('inventoryOrderingResults').innerHTML=rows.length?rows.map(item=>`<button type="button" class="card ordering-item" onclick="openInventoryDetail('${escapeHtml(item.id)}')"><strong>${escapeHtml(item.item_name||'Unnamed part')}</strong><p><span class="inv-badge review">REORDER</span> <b>Qty ${escapeHtml(inventoryQuantityLabel(item))}</b></p><p class="ordering-meta">${escapeHtml(item.condition||'Unspecified condition')} · ${escapeHtml(inventoryStockCategoryLabel(item))} · ${escapeHtml(inventoryCompatibleChassis(item).join(' / '))}</p><p class="ordering-meta">Part number: ${escapeHtml(item.part_number||'Not recorded')}</p><p class="ordering-meta">${escapeHtml(inventoryItemLocationLabel(item))} · BIN ${escapeHtml(inventoryItemBinDisplayLabel(item))}${item.inventory_bin_id&&findInventoryBin(item.inventory_bin_id)?' — '+escapeHtml(inventoryBinDisplayName(findInventoryBin(item.inventory_bin_id))):''}</p></button>`).join(''):'<div class="card"><strong>No flagged parts match these filters.</strong><p>Refresh to check for new replenishment requests.</p></div>';
}
function inventoryOrderingText(){
  const clean=value=>String(value??'').replace(/[\r\n\t]+/g,' ').trim();
  const category=document.getElementById('inventoryOrderingCategory').value,chassis=document.getElementById('inventoryOrderingChassis').value;
  const heading=`OTR Needs Ordering — ${category==='ALL'?'All inventory':category} — ${chassis==='ALL'?'All chassis':chassis}`;
  return heading+'\n\n'+inventoryOrdering.rows.map(item=>[
    clean(item.item_name),`Qty on hand: ${clean(inventoryQuantityLabel(item))}`,clean(item.condition||'Unspecified'),
    `Part #: ${clean(item.part_number||'Not recorded')}`,clean(inventoryStockCategoryLabel(item)),
    clean(inventoryCompatibleChassis(item).join('/')),`Location: ${clean(inventoryItemLocationLabel(item))}`,
    `Bin: ${clean(inventoryItemBinDisplayLabel(item))}`
  ].join(' | ')).join('\n');
}
async function copyInventoryOrdering(){
  if(!portalHasRole('staff')||!inventoryOrdering.ready||!inventoryOrdering.rows.length)return;
  const text=inventoryOrderingText(),generation=inventoryOrdering.generation,userId=portalAuth.session?.user?.id;
  const copy=document.getElementById('inventoryOrderingCopy');copy.value=text;
  try{
    if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(text);
    if(generation===inventoryOrdering.generation&&portalAuth.session?.user?.id===userId&&portalHasRole('staff'))document.getElementById('inventoryOrderingStatus').textContent='Ordering list copied. Quantities shown are stock on hand.';
  }catch{
    if(generation!==inventoryOrdering.generation||!portalHasRole('staff'))return;
    copy.classList.remove('hidden');copy.focus();copy.select();
    document.getElementById('inventoryOrderingStatus').textContent='Select and copy the ordering list below.';
  }
}
