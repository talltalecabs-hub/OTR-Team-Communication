// Shared crew resources and recommendations. No drafts, files or signed URLs
// are persisted on the device. Supabase and its Staff/Admin policies own data.
const teamLibrary={tab:'resources',resources:[],posts:[],comments:[],thread:null,replyTo:null,busy:false,loading:false,generation:0,resourceDraft:null,postDraft:null,commentDraft:null,ready:false,moreResources:false,morePosts:false,moreComments:false};
const libraryBucket='otr-team-library';
const libraryMaxFileSize=50*1024*1024;
const libraryAllowedTypes=new Set(['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf','text/plain','text/csv','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation','video/mp4','video/webm','video/quicktime','audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg']);
function libraryClearState(){
  teamLibrary.generation++;teamLibrary.resources=[];teamLibrary.posts=[];teamLibrary.comments=[];teamLibrary.thread=null;teamLibrary.replyTo=null;
  teamLibrary.resourceDraft=null;teamLibrary.postDraft=null;teamLibrary.commentDraft=null;teamLibrary.busy=false;teamLibrary.loading=false;teamLibrary.ready=false;
  document.getElementById('teamLibraryWrap')?.replaceChildren();
}
function libraryAllowed(){
  if(portalHasRole('staff'))return true;
  requestPortalSignIn({action:'openTeamLibrary',args:[teamLibrary.tab],required:'staff'});return false;
}
function libraryCurrent(generation){return generation===teamLibrary.generation&&portalHasRole('staff');}
function libraryStatus(message,error=false){
  const status=document.getElementById('libraryStatus');if(status){status.textContent=message;status.classList.toggle('library-error',error);}
}
function libraryDate(value){const date=new Date(value);return Number.isNaN(date.getTime())?'':date.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});}
function libraryCanEdit(row){return row.created_by===portalAuth.session?.user?.id||portalAuth.role==='admin';}
function librarySafeLink(value){
  try{const url=new URL(String(value));return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
function libraryFileName(value){return String(value).normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g,'_').slice(-140).replace(/^\.+/,'')||'resource';}
function libraryFileType(file){
  if(!/\.(jpe?g|png|webp|gif|heic|heif|pdf|txt|csv|docx|xlsx|pptx|mp4|webm|mov|mp3|m4a|wav|ogg)$/i.test(file.name))return '';
  if(file.type)return file.type;
  const ext=file.name.split('.').pop().toLowerCase();
  return {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',heic:'image/heic',heif:'image/heif',pdf:'application/pdf',txt:'text/plain',csv:'text/csv',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',mp3:'audio/mpeg',m4a:'audio/mp4',wav:'audio/wav',ogg:'audio/ogg'}[ext]||'';
}
function libraryBytes(size){return size>=1024*1024?`${(size/(1024*1024)).toFixed(1)} MB`:`${Math.ceil(size/1024)} KB`;}
async function libraryRequest(path,options={}){
  const response=await portalFetch(`${SUPABASE_URL}/${path}`,{cache:'no-store',...options,headers:{'Content-Type':'application/json',...options.headers}});
  const value=await response.json().catch(()=>null);
  if(!response.ok){const error=new Error(value?.message||value?.error||'The Library request could not be confirmed.');error.status=response.status;throw error;}
  return value;
}
async function libraryInsert(table,payload){
  try{
    const rows=await libraryRequest(`rest/v1/${table}`,{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(payload)});
    if(!Array.isArray(rows)||rows.length!==1)throw new Error('The saved entry could not be confirmed.');return rows[0];
  }catch(error){
    if(error.status!==409)throw error;
    const rows=await libraryRequest(`rest/v1/${table}?select=*&id=eq.${encodeURIComponent(payload.id)}`);
    const row=rows?.[0];
    if(!row||row.created_by!==portalAuth.session?.user?.id||Object.entries(payload).some(([key,value])=>JSON.stringify(row[key])!==JSON.stringify(value)))throw new Error('This request ID was already used. Refresh the Library before retrying.');
    return row;
  }
}
async function libraryPatch(table,row,changes){
  const rows=await libraryRequest(`rest/v1/${table}?id=eq.${encodeURIComponent(row.id)}&revision=eq.${row.revision}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(changes)});
  if(!Array.isArray(rows)||rows.length!==1){
    const current=await libraryRequest(`rest/v1/${table}?select=*&id=eq.${encodeURIComponent(row.id)}`);
    if(current?.length===1&&libraryCanEdit(current[0])&&Object.entries(changes).every(([key,value])=>JSON.stringify(current[0][key])===JSON.stringify(value)))return current[0];
    throw new Error('This entry changed on another device. Refresh to review its current version.');
  }
  return rows[0];
}
async function openTeamLibrary(tab='resources'){
  teamLibrary.tab=tab==='recommendations'?'recommendations':'resources';
  if(!libraryAllowed())return;
  showScreen('teamLibrary');libraryRender();await libraryRefresh();
}
async function libraryRefresh(){
  if(!libraryAllowed()||teamLibrary.loading||teamLibrary.busy)return;
  const generation=teamLibrary.generation;teamLibrary.loading=true;libraryBusy(true);libraryStatus('Loading shared Library…');
  try{
    const [resources,posts]=await Promise.all([
      libraryRequest('rest/v1/team_library_resources?select=*&order=created_at.desc&limit=100'),
      libraryRequest('rest/v1/team_library_posts?select=*&archived=eq.false&order=created_at.desc&limit=100')
    ]);
    if(!libraryCurrent(generation))return;
    if(!Array.isArray(resources)||!Array.isArray(posts))throw new Error('The Library returned an invalid response.');
    teamLibrary.resources=resources;teamLibrary.posts=posts;teamLibrary.moreResources=resources.length===100;teamLibrary.morePosts=posts.length===100;teamLibrary.ready=true;
    if(teamLibrary.thread){teamLibrary.thread=posts.find(row=>row.id===teamLibrary.thread.id)||null;if(teamLibrary.thread)await libraryLoadComments(teamLibrary.thread.id,generation);}
    if(libraryCurrent(generation)){libraryRender();libraryStatus('Shared with signed-in team members.');}
  }catch(error){if(libraryCurrent(generation))libraryStatus('Library unavailable. Check your connection and refresh, or ask an Admin to check Library access.',true);}
  finally{if(generation===teamLibrary.generation){teamLibrary.loading=false;libraryBusy(false);}}
}
function librarySwitchTab(tab){
  if(teamLibrary.busy)return;
  teamLibrary.tab=tab==='recommendations'?'recommendations':'resources';libraryRender();
}
function libraryRender(){
  const wrap=document.getElementById('teamLibraryWrap');if(!wrap||!portalHasRole('staff'))return;
  wrap.innerHTML=`<div class="library-shell"><div class="hero"><div class="eyebrow">TEAM LIBRARY</div><h2 class="sectiontitle">Useful things, shared.</h2><p>Resources, media and recommendations for the OTR crew.</p></div>
    <div class="library-toolbar"><div class="library-tabs" role="tablist" aria-label="Library sections"><button id="libraryResourcesTab" type="button" role="tab" aria-selected="${teamLibrary.tab==='resources'}" data-library-tab="resources">Resources</button><button id="libraryRecommendationsTab" type="button" role="tab" aria-selected="${teamLibrary.tab==='recommendations'}" data-library-tab="recommendations">Recommendations</button></div><button id="libraryRefreshButton" class="secondary" type="button" data-library-action="refresh">Refresh</button></div>
    <p id="libraryStatus" class="library-status" role="status" aria-live="polite">${teamLibrary.ready?'Shared with signed-in team members.':'Loading shared Library…'}</p>
    ${teamLibrary.tab==='resources'?libraryResourcesHtml():libraryRecommendationsHtml()}</div>`;
  wrap.onclick=libraryHandleClick;wrap.onsubmit=libraryHandleSubmit;wrap.onchange=libraryHandleChange;
  wrap.onkeydown=event=>{if(event.target.getAttribute('role')!=='tab'||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tab=event.key==='Home'?'resources':event.key==='End'?'recommendations':teamLibrary.tab==='resources'?'recommendations':'resources';librarySwitchTab(tab);document.getElementById(tab==='resources'?'libraryResourcesTab':'libraryRecommendationsTab')?.focus();};
}
function libraryResourcesHtml(){
  const resources=teamLibrary.resources.filter(row=>row.status==='ready');
  const incomplete=teamLibrary.resources.filter(row=>libraryCanEdit(row)&&(row.status==='pending'||row.kind==='file'&&row.status==='archived'&&!row.file_deleted));
  return `<details class="card library-compose"><summary>Add a resource</summary><form id="libraryResourceForm"><label for="libraryResourceTitle">Title</label><input id="libraryResourceTitle" required maxlength="160" autocomplete="off"><label for="libraryResourceDescription">Notes</label><textarea id="libraryResourceDescription" maxlength="4000" rows="3"></textarea><label for="libraryResourceKind">Resource type</label><select id="libraryResourceKind"><option value="file">Upload a file</option><option value="link">Share a web link</option></select><div id="libraryFileFields"><label for="libraryResourceFile">File</label><input id="libraryResourceFile" type="file" required accept=".jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.pdf,.txt,.csv,.docx,.xlsx,.pptx,.mp4,.webm,.mov,.mp3,.m4a,.wav,.ogg"><p class="small">Photos, documents, audio or video; up to 50 MB. Larger media can be shared as a link.</p></div><div id="libraryLinkFields" hidden><label for="libraryResourceLink">HTTPS link</label><input id="libraryResourceLink" type="url" disabled maxlength="2000" placeholder="https://"></div><button id="librarySaveResource" class="primary" type="submit">Share Resource</button><p id="libraryResourceSaveStatus" class="small" role="status"></p></form></details>
    <div id="libraryResourcesList" class="library-resource-grid">${resources.length?resources.map(libraryResourceHtml).join(''):'<div class="card library-empty">No resources shared yet. Add a document, photo, video or useful link.</div>'}</div>
    ${teamLibrary.moreResources?'<button class="secondary" type="button" data-library-action="more-resources">Load older resources</button>':''}
    ${incomplete.length?`<details class="card library-incomplete"><summary>Uploads needing attention (${incomplete.length})</summary><p class="small">Pending uploads are visible only to their owner and Admins. Retry publishing a completed upload or remove it and add it again.</p>${incomplete.map(row=>`<div class="library-incomplete-row"><strong>${escapeHtml(row.title)}</strong><span>${row.status==='pending'?'Upload not published':'File cleanup pending'}</span><div class="actions">${row.status==='pending'?`<button class="secondary" type="button" data-library-action="publish" data-library-id="${escapeHtml(row.id)}">Publish Completed Upload</button>`:''}<button class="danger" type="button" data-library-action="remove-resource" data-library-id="${escapeHtml(row.id)}">${row.status==='pending'?'Remove Upload':'Retry File Cleanup'}</button></div></div>`).join('')}</details>`:''}`;
}
function libraryResourceHtml(row){
  const link=row.kind==='link'?librarySafeLink(row.link_url):null;
  return `<article class="card library-resource"><div class="library-resource-type">${row.kind==='file'?escapeHtml((row.mime_type||'file').split('/')[0]):'WEB LINK'}</div><h3>${escapeHtml(row.title)}</h3>${row.description?`<p class="library-body">${escapeHtml(row.description)}</p>`:''}<p class="small">${escapeHtml(row.author_name||'Team member')} · ${libraryDate(row.created_at)}${row.kind==='file'?` · ${libraryBytes(row.file_size||0)}`:''}</p><div class="actions">${row.kind==='link'?(link?`<a class="secondary library-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Open Link ↗</a>`:'<span>Link unavailable</span>'):`<button type="button" class="primary" data-library-action="download" data-library-id="${escapeHtml(row.id)}">Download</button>`}${libraryCanEdit(row)?`<button type="button" class="secondary" data-library-action="edit-resource" data-library-id="${escapeHtml(row.id)}">Edit</button><button type="button" class="danger" data-library-action="remove-resource" data-library-id="${escapeHtml(row.id)}">Remove</button>`:''}</div><div data-library-download="${escapeHtml(row.id)}"></div></article>`;
}
function libraryRecommendationsHtml(){
  if(teamLibrary.thread)return libraryThreadHtml();
  return `<details class="card library-compose"><summary>Recommend something</summary><form id="libraryPostForm"><label for="libraryPostTitle">Recommendation</label><input id="libraryPostTitle" required maxlength="160" autocomplete="off"><label for="libraryPostBody">Why it would help the team</label><textarea id="libraryPostBody" required maxlength="6000" rows="5"></textarea><button id="librarySavePost" class="primary" type="submit">Post Recommendation</button><p id="libraryPostSaveStatus" class="small" role="status"></p></form></details><div id="libraryPostsList" class="library-posts">${teamLibrary.posts.filter(row=>!row.archived).map(row=>`<article class="card library-post"><h3><button class="library-post-title" type="button" data-library-action="open-thread" data-library-id="${escapeHtml(row.id)}">${escapeHtml(row.title)}</button></h3><p class="library-body">${escapeHtml(row.body)}</p><p class="small">${escapeHtml(row.author_name||'Team member')} · ${libraryDate(row.created_at)}</p><button type="button" class="secondary" data-library-action="open-thread" data-library-id="${escapeHtml(row.id)}">Open Discussion →</button></article>`).join('')||'<div class="card library-empty">Have a useful tool, book, method or idea? Start a recommendation for the crew.</div>'}</div>${teamLibrary.morePosts?'<button class="secondary" type="button" data-library-action="more-posts">Load older recommendations</button>':''}`;
}
function libraryThreadHtml(){
  const post=teamLibrary.thread;
  return `<button type="button" class="secondary" data-library-action="close-thread">← Recommendations</button><article id="libraryThread" class="card library-thread"><h3>${escapeHtml(post.title)}</h3><p class="library-body">${escapeHtml(post.body)}</p><p class="small">${escapeHtml(post.author_name||'Team member')} · ${libraryDate(post.created_at)}</p>${libraryCanEdit(post)?`<div class="actions"><button type="button" class="secondary" data-library-action="edit-post" data-library-id="${escapeHtml(post.id)}">Edit Recommendation</button><button type="button" class="danger" data-library-action="remove-post" data-library-id="${escapeHtml(post.id)}">Remove Recommendation</button></div>`:''}</article><div id="libraryComments" class="library-comments">${teamLibrary.comments.filter(row=>!row.archived).map(row=>{const parent=teamLibrary.comments.find(comment=>comment.id===row.parent_id);return `<article class="card library-comment">${row.parent_id?`<p class="small library-reply-context">↳ Reply to ${escapeHtml(parent?.author_name||'an earlier comment')}</p>`:''}<p class="library-body">${escapeHtml(row.body)}</p><p class="small">${escapeHtml(row.author_name||'Team member')} · ${libraryDate(row.created_at)}</p><div class="actions"><button class="secondary" type="button" data-library-action="reply" data-library-id="${escapeHtml(row.id)}">Reply</button>${libraryCanEdit(row)?`<button class="secondary" type="button" data-library-action="edit-comment" data-library-id="${escapeHtml(row.id)}">Edit</button><button class="danger" type="button" data-library-action="remove-comment" data-library-id="${escapeHtml(row.id)}">Remove</button>`:''}</div></article>`;}).join('')||'<p class="small">No comments yet.</p>'}</div>${teamLibrary.moreComments?'<button class="secondary" type="button" data-library-action="more-comments">Load earlier comments</button>':''}<form id="libraryCommentForm" class="card library-compose"><label for="libraryCommentBody">${teamLibrary.replyTo?'Reply to comment':'Add to the discussion'}</label>${teamLibrary.replyTo?'<button type="button" class="secondary" data-library-action="cancel-reply">Cancel reply</button>':''}<textarea id="libraryCommentBody" required maxlength="4000" rows="4"></textarea><button id="librarySaveComment" class="primary" type="submit">Post Comment</button><p id="libraryCommentSaveStatus" class="small" role="status"></p></form>`;
}
function libraryHandleChange(event){
  if(event.target.id==='libraryResourceKind'){
    const isLink=event.target.value==='link';document.getElementById('libraryFileFields').hidden=isLink;document.getElementById('libraryLinkFields').hidden=!isLink;
    document.getElementById('libraryResourceLink').required=isLink;document.getElementById('libraryResourceLink').disabled=!isLink;document.getElementById('libraryResourceFile').required=!isLink;document.getElementById('libraryResourceFile').disabled=isLink;
  }
}
function libraryHandleSubmit(event){
  if(event.target.id==='libraryResourceForm')libraryCreateResource(event);
  else if(event.target.id==='libraryPostForm')libraryCreatePost(event);
  else if(event.target.id==='libraryCommentForm')libraryCreateComment(event);
  else if(event.target.id==='libraryEditForm')librarySaveEdit(event);
}
function libraryHandleClick(event){
  const tab=event.target.closest('[data-library-tab]');if(tab){librarySwitchTab(tab.dataset.libraryTab);return;}
  const button=event.target.closest('[data-library-action]');if(!button||teamLibrary.busy)return;
  const id=button.dataset.libraryId,action=button.dataset.libraryAction;
  if(action==='refresh')libraryRefresh();
  else if(action==='more-resources')libraryLoadMore('resources');
  else if(action==='more-posts')libraryLoadMore('posts');
  else if(action==='more-comments')libraryLoadOlderComments();
  else if(action==='download')libraryDownloadResource(id);
  else if(action==='publish')libraryPublishUpload(id);
  else if(action==='remove-resource')libraryRemoveResource(id);
  else if(action==='open-thread')libraryOpenThread(id);
  else if(action==='close-thread'){teamLibrary.thread=null;teamLibrary.comments=[];teamLibrary.replyTo=null;libraryRender();}
  else if(action==='reply'){teamLibrary.replyTo=id;libraryRender();document.getElementById('libraryCommentBody')?.focus();}
  else if(action==='cancel-reply'){teamLibrary.replyTo=null;libraryRender();}
  else if(action==='remove-post')libraryRemoveDiscussion('posts',id);
  else if(action==='remove-comment')libraryRemoveDiscussion('comments',id);
  else if(action==='edit-resource')libraryOpenEdit('resources',id);
  else if(action==='edit-post')libraryOpenEdit('posts',id);
  else if(action==='edit-comment')libraryOpenEdit('comments',id);
  else if(action==='cancel-edit')libraryRender();
}
function libraryBusy(value){
  teamLibrary.busy=value;
  document.querySelectorAll('#teamLibraryWrap button,#teamLibraryWrap input,#teamLibraryWrap textarea,#teamLibraryWrap select').forEach(node=>{node.disabled=value;});
  if(!value&&document.getElementById('libraryResourceKind'))libraryHandleChange({target:document.getElementById('libraryResourceKind')});
}
async function libraryCreateResource(event){
  event?.preventDefault();if(!libraryAllowed()||teamLibrary.busy)return;
  const form=document.getElementById('libraryResourceForm');if(!form?.reportValidity())return;
  const title=document.getElementById('libraryResourceTitle').value.trim(),description=document.getElementById('libraryResourceDescription').value.trim(),kind=document.getElementById('libraryResourceKind').value;
  const file=document.getElementById('libraryResourceFile').files[0];const link=librarySafeLink(document.getElementById('libraryResourceLink').value.trim());
  const status=document.getElementById('libraryResourceSaveStatus');
  if(!title){status.textContent='Enter a resource title.';return;}
  if(!['file','link'].includes(kind)){status.textContent='Choose a resource type.';return;}
  if(kind==='link'&&!link){status.textContent='Use a complete HTTPS link without embedded account credentials.';return;}
  if(kind==='file'&&(!file||!libraryAllowedTypes.has(libraryFileType(file))||file.size<1||file.size>libraryMaxFileSize)){status.textContent='Choose a supported file up to 50 MB. HTML, SVG and executable files are not accepted.';return;}
  const fingerprint=JSON.stringify([title,description,kind,kind==='link'?link:null,kind==='file'?[file.name,file.size,libraryFileType(file),file.lastModified]:null]);
  if(teamLibrary.resourceDraft?.fingerprint!==fingerprint){const id=crypto.randomUUID();teamLibrary.resourceDraft={fingerprint,payload:{id,title,description,kind,...(kind==='link'?{link_url:link}:{storage_path:`${id}/${libraryFileName(file.name)}`,original_filename:file.name.slice(-160),mime_type:libraryFileType(file),file_size:file.size})},row:null};}
  const draft=teamLibrary.resourceDraft,generation=teamLibrary.generation;libraryBusy(true);status.textContent=kind==='file'?'Uploading and publishing…':'Sharing link…';
  try{
    draft.row=draft.row||await libraryInsert('team_library_resources',draft.payload);
    if(!libraryCurrent(generation))return;
    if(kind==='file'&&draft.row.status==='pending'){
      const upload=await portalFetch(`${SUPABASE_URL}/storage/v1/object/${libraryBucket}/${draft.payload.storage_path}`,{method:'POST',headers:{'Content-Type':libraryFileType(file),'x-upsert':'false'},body:file});
      if(!upload.ok){const details=await upload.json().catch(()=>null);if(upload.status!==409&&!(upload.status===400&&['Duplicate','ResourceAlreadyExists'].includes(details?.error)))throw new Error(details?.message||'The upload was not confirmed. Retry to continue the same upload.');}
      if(!libraryCurrent(generation))return;
      draft.row=await libraryPatch('team_library_resources',draft.row,{status:'ready'});
    }
    if(!libraryCurrent(generation))return;
    teamLibrary.resources=[draft.row,...teamLibrary.resources.filter(row=>row.id!==draft.row.id)];teamLibrary.resourceDraft=null;libraryBusy(false);libraryRender();await libraryRefresh();libraryStatus('Resource shared with the team.');
  }catch(error){if(libraryCurrent(generation))status.textContent=`${error.message} Your entry is retained here for retry. Pending uploads can also be reviewed after Refresh.`;}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryCreatePost(event){
  event?.preventDefault();if(!libraryAllowed()||teamLibrary.busy)return;
  const form=document.getElementById('libraryPostForm');if(!form?.reportValidity())return;
  const title=document.getElementById('libraryPostTitle').value.trim(),body=document.getElementById('libraryPostBody').value.trim(),status=document.getElementById('libraryPostSaveStatus');
  if(!title||!body){status.textContent='Enter a title and recommendation.';return;}
  const fingerprint=JSON.stringify([title,body]);if(teamLibrary.postDraft?.fingerprint!==fingerprint)teamLibrary.postDraft={fingerprint,payload:{id:crypto.randomUUID(),title,body}};
  const generation=teamLibrary.generation;libraryBusy(true);status.textContent='Posting…';
  try{const saved=await libraryInsert('team_library_posts',teamLibrary.postDraft.payload);if(!libraryCurrent(generation))return;teamLibrary.posts=[saved,...teamLibrary.posts.filter(row=>row.id!==saved.id)];teamLibrary.postDraft=null;libraryBusy(false);libraryRender();await libraryRefresh();libraryStatus('Recommendation shared.');}
  catch(error){if(libraryCurrent(generation))status.textContent=`${error.message} Retry to confirm the same post.`;}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryLoadComments(id,generation=teamLibrary.generation){
  const comments=await libraryRequest(`rest/v1/team_library_comments?select=*&post_id=eq.${encodeURIComponent(id)}&order=created_at.desc&limit=100`);
  if(!Array.isArray(comments))throw new Error('The discussion could not be loaded.');
  if(libraryCurrent(generation)&&teamLibrary.thread?.id===id){teamLibrary.comments=comments.sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));teamLibrary.moreComments=comments.length===100;}
}
async function libraryOpenThread(id){
  if(!libraryAllowed()||teamLibrary.busy)return;
  const post=teamLibrary.posts.find(row=>row.id===id&&!row.archived);if(!post)return;
  const generation=teamLibrary.generation;teamLibrary.thread=post;teamLibrary.comments=[];teamLibrary.replyTo=null;libraryRender();libraryBusy(true);libraryStatus('Loading discussion…');
  try{await libraryLoadComments(id,generation);if(libraryCurrent(generation)&&teamLibrary.thread?.id===id){libraryRender();libraryStatus('Shared with signed-in team members.');}}
  catch(error){if(libraryCurrent(generation))libraryStatus(error.message,true);}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryCreateComment(event){
  event?.preventDefault();if(!libraryAllowed()||teamLibrary.busy||!teamLibrary.thread)return;
  const form=document.getElementById('libraryCommentForm');if(!form?.reportValidity())return;
  const body=document.getElementById('libraryCommentBody').value.trim(),post_id=teamLibrary.thread.id,parent_id=teamLibrary.replyTo||null,status=document.getElementById('libraryCommentSaveStatus');
  if(!body){status.textContent='Enter a comment.';return;}
  const fingerprint=JSON.stringify([post_id,parent_id,body]);if(teamLibrary.commentDraft?.fingerprint!==fingerprint)teamLibrary.commentDraft={fingerprint,payload:{id:crypto.randomUUID(),post_id,parent_id,body}};
  const generation=teamLibrary.generation;libraryBusy(true);status.textContent='Posting…';
  try{const saved=await libraryInsert('team_library_comments',teamLibrary.commentDraft.payload);if(!libraryCurrent(generation))return;teamLibrary.comments=[...teamLibrary.comments.filter(row=>row.id!==saved.id),saved];teamLibrary.commentDraft=null;teamLibrary.replyTo=null;libraryRender();await libraryLoadComments(post_id,generation);if(libraryCurrent(generation)){libraryRender();libraryStatus('Comment posted.');}}
  catch(error){if(libraryCurrent(generation))status.textContent=`${error.message} Retry to confirm the same comment.`;}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryDownloadResource(id){
  if(!libraryAllowed())return;const row=teamLibrary.resources.find(resource=>resource.id===id&&resource.status==='ready'&&resource.kind==='file');if(!row)return;
  const generation=teamLibrary.generation;libraryStatus('Preparing a private download…');
  try{
    const result=await libraryRequest(`storage/v1/object/sign/${libraryBucket}/${row.storage_path}`,{method:'POST',body:JSON.stringify({expiresIn:60})});
    if(!libraryCurrent(generation))return;
    const raw=result?.signedURL||result?.signedUrl;if(typeof raw!=='string')throw new Error('The download link was not returned.');
    const url=new URL(raw.startsWith('/object/')?`${SUPABASE_URL}/storage/v1${raw}`:raw,SUPABASE_URL);
    if(url.origin!==new URL(SUPABASE_URL).origin||!url.pathname.startsWith(`/storage/v1/object/sign/${libraryBucket}/`))throw new Error('The download link was not recognized.');
    url.searchParams.set('download',row.original_filename||libraryFileName(row.title));
    const target=[...document.querySelectorAll('[data-library-download]')].find(node=>node.dataset.libraryDownload===id);if(!target)return;
    const link=document.createElement('a');link.href=url.href;link.className='library-download-link';link.textContent='Download ready — tap here if it did not start';link.target='_blank';link.rel='noopener noreferrer';link.download=row.original_filename||row.title;target.replaceChildren(link);link.click();libraryStatus('Private download link is valid for one minute.');
    setTimeout(()=>{if(libraryCurrent(generation)&&link.isConnected){link.removeAttribute('href');link.textContent='Download link expired. Choose Download again.';}},60000);
  }catch(error){if(libraryCurrent(generation))libraryStatus(error.message,true);}
}
async function libraryPublishUpload(id){
  if(!libraryAllowed()||teamLibrary.busy)return;const row=teamLibrary.resources.find(resource=>resource.id===id&&resource.status==='pending');if(!row||!libraryCanEdit(row))return;
  const generation=teamLibrary.generation;libraryBusy(true);libraryStatus('Checking the uploaded file…');
  try{await libraryPatch('team_library_resources',row,{status:'ready'});if(libraryCurrent(generation)){libraryBusy(false);await libraryRefresh();libraryStatus('Upload published.');}}
  catch(error){if(libraryCurrent(generation))libraryStatus(`${error.message} If the file did not finish uploading, remove this entry and add the file again.`,true);}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryRemoveResource(id){
  if(!libraryAllowed()||teamLibrary.busy)return;let row=teamLibrary.resources.find(resource=>resource.id===id);if(!row||!libraryCanEdit(row))return;
  if(row.status!=='archived'&&!confirm(`Remove “${row.title}” from the team Library?`))return;
  const generation=teamLibrary.generation;libraryBusy(true);libraryStatus('Removing resource…');
  try{
    if(row.status!=='archived')row=await libraryPatch('team_library_resources',row,{status:'archived'});
    if(!libraryCurrent(generation))return;
    if(row.kind==='file'&&!row.file_deleted){
      await libraryRequest(`storage/v1/object/${libraryBucket}`,{method:'DELETE',body:JSON.stringify({prefixes:[row.storage_path]})});
      if(!libraryCurrent(generation))return;
      row=await libraryPatch('team_library_resources',row,{file_deleted:true});
    }
    if(libraryCurrent(generation)){libraryBusy(false);await libraryRefresh();libraryStatus('Resource removed.');}
  }catch(error){if(libraryCurrent(generation)){libraryBusy(false);await libraryRefresh();libraryStatus(`${error.message} Use Uploads needing attention to retry file cleanup.`,true);}}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryRemoveDiscussion(type,id){
  if(!libraryAllowed()||teamLibrary.busy||!['posts','comments'].includes(type))return;
  const row=teamLibrary[type].find(entry=>entry.id===id);if(!row||!libraryCanEdit(row)||!confirm(`Remove this ${type==='posts'?'recommendation and its discussion':'comment'}?`))return;
  const generation=teamLibrary.generation;libraryBusy(true);
  try{await libraryPatch(`team_library_${type}`,row,{archived:true});if(!libraryCurrent(generation))return;if(type==='posts'){teamLibrary.thread=null;teamLibrary.comments=[];}else if(teamLibrary.thread)await libraryLoadComments(teamLibrary.thread.id,generation);libraryBusy(false);await libraryRefresh();}
  catch(error){if(libraryCurrent(generation))libraryStatus(error.message,true);}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
function libraryOpenEdit(type,id){
  if(!libraryAllowed()||teamLibrary.busy||!['resources','posts','comments'].includes(type))return;
  const row=teamLibrary[type].find(entry=>entry.id===id);if(!row||!libraryCanEdit(row))return;
  const form=document.createElement('form');form.id='libraryEditForm';form.className='card library-compose';form.dataset.libraryType=type;form.dataset.libraryId=id;form.dataset.libraryRevision=row.revision;
  form.innerHTML=`<h3>Edit ${type==='resources'?'Resource':type==='posts'?'Recommendation':'Comment'}</h3>${type!=='comments'?`<label for="libraryEditTitle">Title</label><input id="libraryEditTitle" required maxlength="160" value="${escapeHtml(row.title)}">`:''}<label for="libraryEditBody">${type==='resources'?'Notes':'Text'}</label><textarea id="libraryEditBody" ${type!=='resources'?'required':''} maxlength="${type==='posts'?6000:4000}" rows="5">${escapeHtml(type==='resources'?row.description:row.body)}</textarea><div class="actions"><button class="primary" type="submit">Save Changes</button><button class="secondary" type="button" data-library-action="cancel-edit">Cancel</button></div><p id="libraryEditStatus" role="status" class="small"></p>`;
  document.getElementById('teamLibraryWrap').replaceChildren(form);document.getElementById(type==='comments'?'libraryEditBody':'libraryEditTitle')?.focus();
}
async function librarySaveEdit(event){
  event?.preventDefault();if(!libraryAllowed()||teamLibrary.busy)return;
  const form=document.getElementById('libraryEditForm');if(!form?.reportValidity())return;
  const type=form.dataset.libraryType;if(!['resources','posts','comments'].includes(type))return;
  const row=teamLibrary[type].find(entry=>entry.id===form.dataset.libraryId);if(!row||!libraryCanEdit(row))return;
  const body=document.getElementById('libraryEditBody').value.trim();const changes=type==='resources'?{title:document.getElementById('libraryEditTitle').value.trim(),description:body}:type==='posts'?{title:document.getElementById('libraryEditTitle').value.trim(),body}:{body};
  if(type!=='resources'&&!body)return;
  const generation=teamLibrary.generation;libraryBusy(true);
  try{const saved=await libraryPatch(`team_library_${type}`,{...row,revision:Number(form.dataset.libraryRevision)},changes);if(!libraryCurrent(generation))return;teamLibrary[type]=teamLibrary[type].map(entry=>entry.id===saved.id?saved:entry);if(teamLibrary.thread?.id===saved.id)teamLibrary.thread=saved;libraryRender();libraryStatus('Changes saved.');}
  catch(error){if(libraryCurrent(generation))document.getElementById('libraryEditStatus').textContent=error.message;}
  finally{if(generation===teamLibrary.generation)libraryBusy(false);}
}
async function libraryLoadMore(type){
  if(!libraryAllowed()||teamLibrary.loading||teamLibrary.busy||!['resources','posts'].includes(type))return;
  const generation=teamLibrary.generation;teamLibrary.loading=true;libraryBusy(true);libraryStatus('Loading older entries…');
  try{const rows=await libraryRequest(`rest/v1/team_library_${type}?select=*${type==='posts'?'&archived=eq.false':''}&order=created_at.desc&limit=100&offset=${teamLibrary[type].length}`);if(!Array.isArray(rows))throw new Error('Entries could not be loaded.');if(libraryCurrent(generation)){const merged=new Map(teamLibrary[type].map(row=>[row.id,row]));rows.forEach(row=>merged.set(row.id,row));teamLibrary[type]=[...merged.values()];teamLibrary[type==='resources'?'moreResources':'morePosts']=rows.length===100;libraryRender();}}
  catch(error){if(libraryCurrent(generation))libraryStatus(error.message,true);}
  finally{if(generation===teamLibrary.generation){teamLibrary.loading=false;libraryBusy(false);}}
}

async function libraryLoadOlderComments(){
  if(!libraryAllowed()||teamLibrary.loading||teamLibrary.busy||!teamLibrary.thread)return;
  const generation=teamLibrary.generation,id=teamLibrary.thread.id;teamLibrary.loading=true;libraryBusy(true);libraryStatus('Loading earlier comments…');
  try{const rows=await libraryRequest(`rest/v1/team_library_comments?select=*&post_id=eq.${encodeURIComponent(id)}&order=created_at.desc&limit=100&offset=${teamLibrary.comments.length}`);if(!Array.isArray(rows))throw new Error('Comments could not be loaded.');if(libraryCurrent(generation)&&teamLibrary.thread?.id===id){const merged=new Map(teamLibrary.comments.map(row=>[row.id,row]));rows.forEach(row=>merged.set(row.id,row));teamLibrary.comments=[...merged.values()].sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));teamLibrary.moreComments=rows.length===100;libraryRender();}}
  catch(error){if(libraryCurrent(generation))libraryStatus(error.message,true);}
  finally{if(generation===teamLibrary.generation){teamLibrary.loading=false;libraryBusy(false);}}
}
