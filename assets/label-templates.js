// Shared, versioned label layouts. Barcode values always come from saved records.
const labelTemplatesState={rows:[],loaded:false,loading:null,editing:null,pending:null,busy:false};
function labelTemplateDefaultConfig(){return {heading:'',footer:'',font_scale:1,margin_mm:1.5,show_location:true,show_condition:true,show_part_number:true,show_category:false};}
function labelTemplateDimensions(mediaId){const media=LABEL_MEDIA[mediaId];return media?{width_mm:media.width_mm,height_mm:media.height_mm}:null;}
function labelTemplateMediaId(width,height){return Object.keys(LABEL_MEDIA).find(id=>id!=='template'&&Math.abs(LABEL_MEDIA[id].width_mm-width)<.01&&Math.abs(LABEL_MEDIA[id].height_mm-height)<.01)||'custom';}
async function loadLabelTemplates(force=false){
  if(!portalHasRole('staff'))return false;
  if(labelTemplatesState.loading)return labelTemplatesState.loading;
  if(labelTemplatesState.loaded&&!force)return true;
  const generation=portalAuth.generation,userId=portalAuth.session?.user?.id;
  labelTemplatesState.loading=(async()=>{
    try{
      const latest=new Map();
      for(let offset=0;;offset+=200){
        const response=await portalFetch(`${SUPABASE_URL}/rest/v1/label_templates?select=*&order=template_key.asc,revision.desc&limit=200&offset=${offset}`);
        if(!response.ok)throw new Error('Shared templates are not available yet.');
        const rows=await response.json();
        if(!portalHasRole('staff')||portalAuth.generation!==generation||portalAuth.session?.user?.id!==userId)return false;
        if(!Array.isArray(rows))throw new Error('Invalid template response.');
        for(const row of rows)if(!latest.has(row.template_key)||latest.get(row.template_key).revision<row.revision)latest.set(row.template_key,row);
        if(rows.length<200)break;
      }
      labelTemplatesState.rows=[...latest.values()].sort((a,b)=>a.name.localeCompare(b.name));labelTemplatesState.loaded=true;return true;
    }catch(error){labelTemplatesState.loaded=false;return false;}
    finally{labelTemplatesState.loading=null;}
  })();return labelTemplatesState.loading;
}
function configureLabelPayloadTemplate(payload){
  const template=payload.template;if(!template)return;
  const width=Number(template.width_mm),height=Number(template.height_mm);
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<40||height<25||width>200||height>250){payload.template=null;return;}
  const id=labelTemplateMediaId(width,height);
  if(id==='custom'){
    LABEL_MEDIA.template={name:`${width}×${height} mm`,width:`${width}mm`,height:`${height}mm`,width_mm:width,height_mm:height,small:height<=32,page:'otr-label-output'};
    payload.media_id='template';
  }else payload.media_id=id;
}
function renderLabelPrintControls(){
  const wrap=document.getElementById('labelPrintControls');if(!wrap||!currentLabelPayload)return;
  const rows=labelTemplatesState.rows.filter(row=>row.label_type===currentLabelPayload.type);
  wrap.innerHTML=`<div class="label-output-controls"><div><label for="labelCopies">Label copies</label><input id="labelCopies" type="number" min="1" max="20" step="1" value="${labelCopyCount()}" onchange="changeLabelCopies(this.value)" /></div>
    <div><label for="labelTemplateSelect">Template</label><select id="labelTemplateSelect" onchange="selectLabelTemplate(this.value)"><option value="">Standard ${currentLabelPayload.type==='bin'?'bin':'part'} label</option>${rows.map(row=>`<option value="${escapeHtml(row.id)}">${escapeHtml(row.name)} · v${row.revision}</option>`).join('')}</select></div></div>
    <div class="actions">${currentLabelPayload.just_created&&currentLabelPayload.type==='part'?`<button id="barcodeAddAnotherPart" class="primary" type="button" onclick="barcodeCreatePart('',true)">Add Another Part</button>`:''}<button class="secondary" type="button" onclick="downloadCurrentLabel()">Download SVG</button><button class="secondary" type="button" onclick="shareCurrentLabel()">Share Label</button><button class="secondary" type="button" onclick="openLabelTemplates()">Edit Templates</button></div>
    <p class="small">Print opens your device’s printer controls. Choose matching stock at 100% / actual size and keep printer copies at 1; this job already includes all label copies. Bluetooth printing requires a compatible printer connection.</p><p id="labelOutputStatus" class="small" role="status"></p>`;
  document.getElementById('labelTemplateSelect').value=currentLabelPayload.template?.id||'';
  if(portalHasRole('staff')&&!labelTemplatesState.loaded&&!labelTemplatesState.loading){
    const payload=currentLabelPayload;loadLabelTemplates().then(ok=>{if(ok&&currentLabelPayload===payload&&document.getElementById('labelPrint').classList.contains('active'))renderLabelPrintControls();});
  }
}
function selectLabelTemplate(id){
  if(!currentLabelPayload)return;
  const template=labelTemplatesState.rows.find(row=>row.id===id&&row.label_type===currentLabelPayload.type);
  currentLabelPayload.template=template||null;
  if(!template)currentLabelPayload.media_id=currentLabelPayload.type==='bin'?'inch4x6':'inch2x1';
  renderLabelPreview();
}
function labelSvgText(text,x,y,size,weight=400){return `<text x="${x}" y="${y}" font-family="Arial,Helvetica,sans-serif" font-size="${size}" font-weight="${weight}" fill="#000">${escapeHtml(text)}</text>`;}
function labelSvgLines(text,limit,max=3){
  const words=String(text||'').split(/\s+/),lines=[];let line='';
  for(const word of words){if((line+' '+word).trim().length>limit&&line){lines.push(line);line=word;}else line=(line+' '+word).trim();}
  if(line)lines.push(line);return lines.slice(0,max).map((line,index)=>line.slice(0,limit)+(index===max-1&&lines.length>max?'…':''));
}
function currentLabelSvg(){
  if(!currentLabelPayload)throw new Error('Open a label first.');
  const payload=currentLabelPayload,media=LABEL_MEDIA[labelMediaFor(payload)],width=media.width_mm,height=media.height_mm;
  const config={...labelTemplateDefaultConfig(),...payload.template?.config},part=payload.type==='part';
  const record=part?payload.item:payload.bin,code=part?record.tag_id:record.bin_code;
  if(!code)throw new Error('Save the label identity before exporting.');
  const small=height<=40,margin=2,qrSize=small?Math.min(height-4,19):Math.min(height*.42,width*.4,40),qrX=width-margin-qrSize,qrY=height-qrSize-margin;
  const title=String(part?record.item_name:record.name||record.system||'Bin').toUpperCase();
  const qr=qrcode(0,'M');qr.addData(code);qr.make();
  const qrMarkup=qr.createSvgTag({cellSize:1,margin:4,scalable:true}).replace(/<svg\b[^>]*>/,`<svg x="${qrX}" y="${qrY}" width="${qrSize}" height="${qrSize}" viewBox="0 0 ${qr.getModuleCount()+8} ${qr.getModuleCount()+8}">`);
  const body=[];const available=qrX-margin-1;
  body.push(labelSvgText(config.heading||(part?'OTR PART':'OPEN THROTTLE RACING'),margin,small?4:7,small?1.8:3,700));
  if(small){
    const primary=part?title:code,nameSize=2.8*config.font_scale;
    labelSvgLines(primary,Math.max(7,Math.floor(available/(nameSize*.55))),part?3:1).forEach((line,index)=>body.push(labelSvgText(line,margin,8+index*3.2,nameSize,700)));
    const detail=part?[config.show_condition?record.condition:'',config.show_part_number?record.part_number:'',config.show_category?record.category:'',config.footer].filter(Boolean).join(' • '):title;
    body.push(labelSvgText(String(detail).toUpperCase().slice(0,Math.max(8,Math.floor(available/1.05))),margin,height-9,1.9,700));
    if(config.show_location)body.push(labelSvgText(part?inventoryItemBinDisplayLabel(record):binCartLocationLabel(record),margin,height-6,2.2,700));
    body.push(labelSvgText(part?String(code).slice(-8):code,margin,height-2.5,2.2,700));
  }else{
    if(!part)body.push(labelSvgText(code,margin,23,Math.min(11*config.font_scale,(width-4)/Math.max(6,String(code).length*.65)),700));
    const titleSize=6*config.font_scale;
    const lines=labelSvgLines(title,Math.max(12,Math.floor((width-4)/(titleSize*.55))),3);
    const titleStart=part?20:35;
    lines.forEach((line,index)=>body.push(labelSvgText(line,margin,titleStart+index*titleSize*1.2,titleSize,700)));
    let cursor=Math.max(titleStart+lines.length*titleSize*1.2+5,qrY+5);
    const meta=[];
    if(config.show_location)meta.push(part?inventoryItemLocationLabel(record):binCartLocationLabel(record));
    if(part)meta.push([config.show_condition?record.condition:'',config.show_part_number?record.part_number:'',config.show_category?record.category:''].filter(Boolean).join(' • '));
    else if(record.description)meta.push(record.description);
    if(config.footer)meta.push(config.footer);
    for(const text of meta.filter(Boolean)){if(cursor>height-9)break;body.push(labelSvgText(String(text).slice(0,Math.max(8,Math.floor(available/1.7))),margin,cursor,3,700));cursor+=6;}
    const codeSize=Math.min(3,available/(Math.max(8,String(code).length)*.6));
    body.push(labelSvgText(String(code),margin,height-3,codeSize,700));
  }
  body.push(qrMarkup);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fff"/>${body.join('')}</svg>`;
}

function labelExportFile(){
  const svg=currentLabelSvg(),payload=currentLabelPayload;
  const code=payload.type==='bin'?payload.bin.bin_code:payload.item.tag_id;
  return new File([svg],`${String(code).replace(/[^A-Za-z0-9_-]/g,'-')}.svg`,{type:'image/svg+xml'});
}
function downloadCurrentLabel(){
  try{
    const file=labelExportFile(),url=URL.createObjectURL(file),link=document.createElement('a');link.href=url;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
    document.getElementById('labelOutputStatus').textContent='One label artwork downloaded. Use Print for the selected number of copies; Save as PDF is available in supported print dialogs.';
  }catch(error){document.getElementById('labelOutputStatus').textContent=error.message;}
}
async function shareCurrentLabel(){
  try{
    const file=labelExportFile();if(!navigator.canShare?.({files:[file]})){downloadCurrentLabel();return;}
    await navigator.share({files:[file],title:'OTR inventory label'});
  }catch(error){if(error.name!=='AbortError')document.getElementById('labelOutputStatus').textContent='Sharing is unavailable on this device. Download the label or use Print.';}
}
async function openLabelTemplates(){
  if(!portalHasRole('staff')){requestPortalSignIn({action:'openLabelTemplates',args:[],required:'staff'});return;}
  showScreen('labelTemplates');renderLabelTemplateEditor();
  const loaded=await loadLabelTemplates(true);renderLabelTemplateEditor();
  if(!loaded)document.getElementById('templateSaveStatus').textContent='Shared templates are unavailable. Standard labels still work. Check your connection or contact an Admin.';
}
function renderLabelTemplateEditor(){
  const wrap=document.getElementById('labelTemplatesWrap');if(!wrap)return;
  const template=labelTemplatesState.pending||labelTemplatesState.editing,config={...labelTemplateDefaultConfig(),...template?.config};
  wrap.innerHTML=`<div class="card"><h2>Label Templates</h2><p>Save a reusable layout for inventory or support items. Names and scan codes always come from the selected record.</p>
    <label for="templateExisting">Saved template</label><select id="templateExisting" onchange="editLabelTemplate(this.value)"><option value="">New template</option>${labelTemplatesState.rows.map(row=>`<option value="${escapeHtml(row.template_key)}">${escapeHtml(row.name)} · v${row.revision}</option>`).join('')}</select>
    <form id="labelTemplateForm" onsubmit="saveLabelTemplate(event)"><div class="label-template-grid">
    <div><label for="templateName">Template name</label><input id="templateName" maxlength="80" required value="${escapeHtml(template?.name||'')}" /></div>
    <div><label for="templateType">Record type</label><select id="templateType" onchange="changeTemplateRecordType()"><option value="part">Part / asset</option><option value="bin">Bin</option></select></div>
    <div><label for="templateMedia">Label stock</label><select id="templateMedia" onchange="changeTemplateMedia(this.value)">${Object.entries(LABEL_MEDIA).filter(([id])=>id!=='template').map(([id,m])=>`<option value="${id}">${escapeHtml(m.name)}</option>`).join('')}<option value="custom">Custom size in mm</option></select></div>
    <div><label for="templateFontScale">Name size</label><select id="templateFontScale"><option value="0.85">Compact</option><option value="1">Standard</option><option value="1.15">Large</option></select></div>
    <div><label for="templateWidth">Width (mm)</label><input id="templateWidth" type="number" min="40" max="200" step="0.1" required value="${template?.width_mm||50.8}" /></div>
    <div><label for="templateHeight">Height (mm)</label><input id="templateHeight" type="number" min="25" max="250" step="0.1" required value="${template?.height_mm||25.4}" /></div>
    <div><label for="templateHeading">Heading</label><input id="templateHeading" maxlength="48" value="${escapeHtml(config.heading)}" placeholder="OTR PART / SUPPORT" /></div>
    <div><label for="templateFooter">Footer</label><input id="templateFooter" maxlength="80" value="${escapeHtml(config.footer)}" /></div></div>
    <fieldset><legend>Optional fields</legend>${[['Location / bin','show_location','templateShowLocation'],['Condition','show_condition','templateShowCondition'],['Part number','show_part_number','templateShowPartNumber'],['Category','show_category','templateShowCategory']].map(([name,key,id])=>`<label class="checkrow"><input id="${id}" type="checkbox" ${config[key]?'checked':''} />${name}</label>`).join('')}</fieldset>
    <p class="small">Each save creates a new shared version. Barcode identity and scan margins are fixed. Smaller labels show fewer fields; confirm readability on your printer before a large run.</p>
    <div class="actions"><button class="primary" type="submit" id="templateSaveButton">Save Template</button><button class="secondary" type="button" onclick="previewLabelTemplate()">Preview on Current Record</button></div><p id="templateSaveStatus" role="status" class="small"></p></form></div>`;
  document.getElementById('templateExisting').value=template?.template_key||'';
  document.getElementById('templateType').value=template?.label_type||'part';
  document.getElementById('templateFontScale').value=String(config.font_scale);
  document.getElementById('templateMedia').value=labelTemplateMediaId(Number(template?.width_mm||50.8),Number(template?.height_mm||25.4));
  changeTemplateMedia(document.getElementById('templateMedia').value,false);
  updateTemplateFieldVisibility();
  if(labelTemplatesState.pending)freezeLabelTemplateForm();
}
function editLabelTemplate(key){if(labelTemplatesState.busy)return;labelTemplatesState.pending=null;labelTemplatesState.editing=labelTemplatesState.rows.find(row=>row.template_key===key)||null;renderLabelTemplateEditor();}
function changeTemplateMedia(id,update=true){
  const dimensions=labelTemplateDimensions(id);for(const name of ['Width','Height'])document.getElementById('template'+name).readOnly=Boolean(dimensions);
  if(dimensions&&update){document.getElementById('templateWidth').value=dimensions.width_mm;document.getElementById('templateHeight').value=dimensions.height_mm;}
}
function updateTemplateFieldVisibility(){
  const part=document.getElementById('templateType').value==='part';
  for(const id of ['templateShowCondition','templateShowPartNumber','templateShowCategory'])document.getElementById(id).closest('label').classList.toggle('hidden',!part);
}
function changeTemplateRecordType(){
  if(document.getElementById('templateType').value==='bin'&&document.getElementById('templateMedia').value==='inch2x1'){document.getElementById('templateMedia').value='inch4x6';changeTemplateMedia('inch4x6');}
  updateTemplateFieldVisibility();
}
function readLabelTemplateForm(){
  const form=document.getElementById('labelTemplateForm');if(!form.reportValidity())return null;
  const config={...labelTemplateDefaultConfig(),heading:document.getElementById('templateHeading').value.trim(),footer:document.getElementById('templateFooter').value.trim(),font_scale:Number(document.getElementById('templateFontScale').value)};
  for(const [field,key] of [['templateShowLocation','show_location'],['templateShowCondition','show_condition'],['templateShowPartNumber','show_part_number'],['templateShowCategory','show_category']])config[key]=document.getElementById(field).checked;
  const name=document.getElementById('templateName').value.trim(),label_type=document.getElementById('templateType').value,width_mm=Number(document.getElementById('templateWidth').value),height_mm=Number(document.getElementById('templateHeight').value);
  if(!name||width_mm<40||width_mm>200||height_mm<25||height_mm>250){document.getElementById('templateSaveStatus').textContent='Enter a name and a size from 40–200 mm wide and 25–250 mm high.';return null;}
  return {name,label_type,width_mm,height_mm,config};
}
function freezeLabelTemplateForm(){document.querySelectorAll('#labelTemplateForm input,#labelTemplateForm select,#templateExisting').forEach(node=>node.disabled=true);}
async function saveLabelTemplate(event){
  event?.preventDefault();if(labelTemplatesState.busy||!portalHasRole('staff'))return;
  const values=labelTemplatesState.pending||readLabelTemplateForm();if(!values)return;
  const operation=labelTemplatesState.pending||{...values,key:labelTemplatesState.editing?.template_key||inventoryOperationId(),expected:labelTemplatesState.editing?.revision||0,request:inventoryOperationId()};
  const generation=portalAuth.generation,userId=portalAuth.session?.user?.id;
  labelTemplatesState.pending=operation;labelTemplatesState.busy=true;document.getElementById('templateSaveButton').disabled=true;
  const status=document.getElementById('templateSaveStatus');status.textContent='Saving shared template…';
  try{
    const response=await portalFetch(`${SUPABASE_URL}/rest/v1/rpc/save_label_template`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({p_template_key:operation.key,p_expected_revision:operation.expected,p_request_id:operation.request,p_name:operation.name,p_label_type:operation.label_type,p_width_mm:operation.width_mm,p_height_mm:operation.height_mm,p_config:operation.config})});
    if(!response.ok){if(response.status<500)labelTemplatesState.pending=null;throw new Error(response.status===409?'This template changed. Reload it before saving.':response.status>=500?'The template save could not be confirmed.':'Template save was rejected. Check your account access or contact an Admin.');}
    const saved=await response.json();if(!portalHasRole('staff')||portalAuth.generation!==generation||portalAuth.session?.user?.id!==userId)throw new Error('The account changed before the template was confirmed.');labelTemplatesState.pending=null;labelTemplatesState.editing=saved;await loadLabelTemplates(true);renderLabelTemplateEditor();document.getElementById('templateSaveStatus').textContent=`Saved shared template version ${saved.revision}.`;
  }catch(error){status.textContent=error.message+(labelTemplatesState.pending?' Save again to retry the same version.':'');if(labelTemplatesState.pending)freezeLabelTemplateForm();}
  finally{labelTemplatesState.busy=false;const button=document.getElementById('templateSaveButton');if(button)button.disabled=false;}
}
function previewLabelTemplate(){
  const values=readLabelTemplateForm();if(!values)return;
  const record=values.label_type==='bin'?currentInventoryBin:currentInventoryItem;
  if(!record){document.getElementById('templateSaveStatus').textContent=`Open a ${values.label_type} first, then return here to preview its label.`;return;}
  if(values.label_type==='part'&&!record.tag_id){document.getElementById('templateSaveStatus').textContent='Prepare the part’s tag first so its saved barcode can be previewed.';return;}
  currentLabelPayload={type:values.label_type,...(values.label_type==='bin'?{bin:record}:{item:record}),copies:values.label_type==='bin'?4:1,template:values};renderLabelPreview();showScreen('labelPrint');
}
function clearLabelTemplateState(){
  labelTemplatesState.rows=[];labelTemplatesState.loaded=false;labelTemplatesState.editing=null;labelTemplatesState.pending=null;
  document.getElementById('labelTemplatesWrap')?.replaceChildren();document.getElementById('labelPrintControls')?.replaceChildren();
  if(currentLabelPayload?.template){currentLabelPayload=null;document.getElementById('labelPrintCanvas')?.replaceChildren();}
}
