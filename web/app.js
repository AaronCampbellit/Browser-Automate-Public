import { navigationUI } from './navigation.js';
import { randomUUID } from './uuid.js';
import { actionsUI } from './actions.js';
import { integrationsUI } from './integrations.js';
import { authenticationUI } from './auth.js';
import { sessionManagerUI } from './sessions.js';
import { orderCollectionUI } from './orders.js';
import { bluebeamCollectionUI } from './bluebeam.js';
import { autodeskCollectionUI } from './autodesk.js';
const $ = id => document.getElementById(id);
let csrf='', role='', overview=null, selected=null, detail=null, busy=false, inventory=null;
let uploadTarget=null;
let refreshGeneration=0;
let workspace='sessions';
let navigation=null,initialSelection=true;
const sections=[['overview','Overview'],['actions','Actions'],['collections','Collections'],['sessions','Sessions'],['access','Access tests'],['logs','Logs'],['settings','Settings']];
const views=new Map();
function viewState(){if(!views.has(selected))views.set(selected,{section:'overview',log:'jobs',search:'',pages:{},openJobs:new Set(),openOrders:new Set(),openLines:new Set()});return views.get(selected);}
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const human = value => String(value ?? 'unknown').replaceAll('_',' ');
const time = value => value ? new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}) : 'Unknown';
const orderUI=orderCollectionUI({escape,time,table,pageSlice,viewState});
const bluebeamUI=bluebeamCollectionUI({escape,time,table,pageSlice,viewState});
const autodeskUI=autodeskCollectionUI({escape,time,table,pageSlice,viewState});
const age = value => value ? `${Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000))}m ago` : 'Never';
const remaining = value => { if (!value) return 'Unknown'; const m=Math.ceil((new Date(value).getTime()-Date.now())/60000); return m<=0 ? 'Recorded deadline passed' : `${m}m remaining`; };
function notify(message) { $('notice').textContent=message; $('notice').hidden=false; }
async function request(path, data) {
  const response=await fetch(path,{method:data ? 'POST' : 'GET',headers:data ? {'Content-Type':'application/json','X-CSRF-Token':csrf} : {},body:data ? JSON.stringify(data) : undefined});
  const result=await response.json();
  if (!response.ok) { if(response.status===401) showLogin(); throw new Error(human(result.error)); } return result;
}
const actionUI=actionsUI({request,escape,time,human,notify,refresh});
const authUI=authenticationUI({request,escape,human,time,table,notify,refresh,onSelect:()=>{selected=null;detail=null;inventory=null;refreshGeneration++;$('detail').hidden=true;}});
const sessionUI=sessionManagerUI({request,escape,human,time,table,notify,refresh,openRuntime,onNavigate:()=>navigation?.render()});
const integrationUI=integrationsUI({request,escape,time,human,table,notify,refresh,onEdit:()=>{refreshGeneration++;}});
function selectWorkspace(){
  $('runtime-workspace').hidden=workspace!=='runtimes';
  $('session-manager').hidden=!['sessions','connections'].includes(workspace);
  $('integrations').hidden=workspace!=='integrations';
  for(const [id,view]of [['nav-runtimes','runtimes'],['nav-sessions','sessions'],['nav-integrations','integrations'],['nav-connections','connections']])$(id).setAttribute('aria-pressed',String(workspace===view));
  refreshGeneration++;navigation?.render();
}
function openWorkspace(view){workspace=view;if(view==='runtimes'){selected=null;detail=null;inventory=null;}selectWorkspace();void refresh(true);}
async function openSession(id,section='overview'){
  workspace='sessions';selectWorkspace();if(id)await sessionUI.select(id,section);else await refresh(true);
}
async function openRuntime(id){
  authUI.clearSelection();workspace='runtimes';selected=id;viewState().section='overview';detail=null;inventory=null;
  const state=sessionUI.state(),owners=state.data?.owners??[],owner=owners.find(o=>o.kind+':'+o.id===state.selected);
  const keepOwner=owner&&(owner.kind==='runtime'?owner.id===id:owners.some(o=>o.id===id&&o.recovery?.id===owner.id));
  const match=!keepOwner&&owners.find(o=>o.kind==='runtime'&&o.id===id);
  selectWorkspace();render();
  // One refresh owns this navigation; a selected shared login remains the parent.
  if(match)await sessionUI.select('runtime:'+id);else await refresh(true);
}
for(const [id,view]of [['nav-runtimes','runtimes'],['nav-sessions','sessions'],['nav-integrations','integrations']])$(id).addEventListener('click',()=>{openWorkspace(view);navigation.closeRails();});
navigation=navigationUI({sessionUI,escape,human,getState:()=>({workspace,overview,selected,section:selected?viewState().section:'overview'}),openRuntime,openSession,openWorkspace,selectSection:async section=>{viewState().section=section;renderDetail();await refresh(true);}});
function showLogin() { $('worker').hidden=true;$('connection').textContent='Private control plane';integrationUI.reset();actionUI.reset();authUI.reset();sessionUI.reset();workspace='sessions';initialSelection=true;selectWorkspace(); $('login').hidden=false; $('dashboard').hidden=true; $('logout').hidden=true; csrf='';uploadTarget=null;views.clear();selected=null;detail=null;inventory=null;refreshGeneration++; }
function showDashboard() { $('worker').hidden=false;selectWorkspace(); $('dashboard').dataset.role=role; $('login').hidden=true; $('dashboard').hidden=false; $('logout').hidden=false; }
function table(headers,rows) { return rows.length ? `<div class="tablewrap"><table><thead><tr>${headers.map(v=>`<th>${escape(v)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="empty">No records yet.</p>'; }
function runtimeStatus(r){
  if(!r.adapter_version)return {label:'Adapter pending',message:'A maintained adapter is required before this runtime can connect.'};
  if(!r.configured)return {label:'Setup required',message:'Configure the expected account before uploading a session.'};
  if(r.effective_health==='needs_login')return {label:'Needs login',message:'Sign in and upload a fresh session to verify account access.'};
  if(!r.current_session&&r.active_jobs)return {label:'Verifying session',message:'Account access is being checked before the session can be accepted.'};
  if(!r.current_session)return {label:'Session not connected',message:r.has_result?'Stored collection data is available. This runtime needs a verified login session before collection can run.':'Upload a session to verify account access and connect this runtime.'};
  if(r.stale&&['healthy','expiring'].includes(r.effective_health))return {label:'Stale verification',message:'The last verified read is more than 15 minutes old. Check access before enabling scheduled collection.'};
  if(r.effective_health==='unknown')return {label:'Verification needed',message:'A fresh authenticated read is needed to establish session health.'};
  return {label:human(r.effective_health),good:r.effective_health==='healthy',message:r.desired_state==='paused'?`Scheduled collection is paused. Session upkeep is ${r.maintenance_enabled?'enabled':'paused'}. Stored collection data remains available.`:r.effective_health==='degraded'?'The latest read failed. Inspect Logs for the reason; the last accepted collection is retained.':'Session health is based on the latest complete authenticated read.'};
}
function pageSlice(key,rows,size=20){
  const state=viewState(),last=Math.max(0,Math.ceil(rows.length/size)-1),page=Math.max(0,Math.min(state.pages[key]??0,last));state.pages[key]=page;
  const start=page*size;
  return {rows:rows.slice(start,start+size),pager:`<div class="pagination" data-pagination="${key}"><span role="status">${rows.length?`${start+1}–${Math.min(start+size,rows.length)} of ${rows.length.toLocaleString()}`:'0 records'}</span><div><button data-page="${key}" data-step="-1" aria-label="Previous ${key} page" ${page===0?'disabled':''}>Previous</button><button data-page="${key}" data-step="1" aria-label="Next ${key} page" ${page===last?'disabled':''}>Next</button></div></div>`};
}
function pagedTable(key,headers,rows){const p=pageSlice(key,rows);return table(headers,p.rows)+p.pager;}
function jobOutcome(j){
  if(!j.result)return j.reason?escape(human(j.reason)):'—';
  const s=j.result,parts=j.reason?[human(j.reason)]:[];
  if(s.complete===true)parts.push('Complete read');
  for(const [key,label]of [['deviceCount','devices'],['orderCount','orders'],['lineCount','lines']])if(Number.isSafeInteger(s[key]))parts.push(`${s[key]} ${label}`);
  if(s.stage)parts.push(human(s.stage));
  const state=viewState();
  return `${escape(parts.join(' · ')||'Result available')}<details class="job-result" data-job-result="${escape(j.id)}" ${state.openJobs.has(j.id)?'open':''}><summary>Result details</summary><pre>${escape(JSON.stringify(s,null,2))}</pre></details>`;
}
function organizeDetail(r){
  const root=$('detail').querySelector('.details'),state=viewState();
  const nav=document.createElement('div');nav.className='section-tabs';nav.setAttribute('role','tablist');nav.setAttribute('aria-label','Runtime sections');
  const runtimeSections=['bluebeam','autodesk','lenovo'].includes(r.site)?sections:sections.filter(([key])=>key!=='actions');
  nav.innerHTML=runtimeSections.map(([key,label])=>`<button id="runtime-tab-${key}" role="tab" aria-selected="${state.section===key}" aria-controls="runtime-panel-${key}" tabindex="${state.section===key?'0':'-1'}" data-section="${key}">${label}</button>`).join('');
  const panels=new Map(runtimeSections.map(([key])=>{const panel=document.createElement('section');panel.id='runtime-panel-'+key;panel.className='runtime-panel';panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby','runtime-tab-'+key);panel.hidden=state.section!==key;return[key,panel];}));
  const overview=panels.get('overview'),clocks=root.querySelector(':scope > .clocks');
  overview.innerHTML=`<h3>Runtime overview</h3><p class="muted">${escape(runtimeStatus(r).message)}</p><dl class="overview-facts">${[['Dispatch',human(r.desired_state)],['Session upkeep',r.maintenance_enabled?'Enabled':'Paused'],['Login session',r.current_session?'Accepted session':'Not connected'],['Collection history',r.has_result?'Available in Collections':'No accepted collection'],['Renewal',r.renewal_capability==='native_refresh'?'Native refresh available':r.renewal_capability==='validated'?'Qualified':'Not qualified']].map(([key,value])=>`<div><dt>${key}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
  if(clocks)overview.append(clocks);
  overview.insertAdjacentHTML('beforeend',authUI.product(r,detail.authentication));
  const settings=panels.get('settings');
  settings.innerHTML=`<h3>Runtime settings</h3><dl class="overview-facts"><div><dt>Adapter</dt><dd>${escape(r.adapter_version??'Pending')}</dd></div><div><dt>Account setup</dt><dd>${r.configured?'Configured; account binding is fixed':'Configuration required'}</dd></div></dl><p class="muted">Collection scheduling and retention are managed in Collections. Session upkeep is managed in the session Policy page.</p><button data-section="collections">Open collection settings</button>`;
  const setup=root.querySelector('#organization-form');if(setup)settings.prepend(setup);
  // The context rail owns navigation; guidance belongs to the insights page.
  for(const node of [...root.children]){if(node.tagName==='H3')break;if(node.matches('p.muted'))overview.append(node);}
  const logPanels=new Map();
  const destinations={'Devices':'collections','Orders':'collections','Autodesk users and licenses':'collections','Bluebeam users and licenses':'collections','Scripted actions':'actions','Unattended access tests':'access','Session versions':'sessions','Recent jobs':'jobs','Incidents':'incidents','Audit trail':'audit'};
  for(const heading of [...root.querySelectorAll(':scope > h3')]){
    const key=destinations[heading.textContent];if(!key)continue;
    const target=panels.get(key)??document.createElement('section');
    if(!panels.has(key)){target.id='runtime-log-'+key;target.setAttribute('role','tabpanel');target.setAttribute('aria-labelledby','runtime-log-tab-'+key);target.hidden=state.log!==key;logPanels.set(key,target);}
    let node=heading;
    while(node){const next=node.nextElementSibling;target.append(node);if(!next||next.tagName==='H3')break;node=next;}
  }
  if(!['lenovo','threatlocker','rocketcyber','infocyte','autodesk','bluebeam'].includes(r.site)){
    const reads=detail.jobs.filter(j=>j.state==='succeeded'&&j.result?.complete===true);
    panels.get('collections').innerHTML=`<h3>Recent collections</h3><p class="muted">Complete authenticated reads from this runtime. Failed reads preserve the last accepted collection.</p>${pagedTable('collections',['Workflow','Finished','Result'],reads.map(j=>[escape(human(j.kind)),escape(time(j.finished_at)),jobOutcome(j)]))}`;
  }
  const collectionControls=document.createElement('div'),history=detail.collectionHistory;
  collectionControls.className='collection-controls';
  collectionControls.innerHTML=`<div class="stats session-insight-stats">${[['Saved collections',history?.retainedCount??'—'],['Collection interval',r.health_interval_seconds/60+' min'],['Retention limit',r.collection_retention_limit??'Unknown']].map(([label,value])=>`<div class="stat"><span>${escape(label)}</span><b>${escape(value)}</b></div>`).join('')}</div><h3>Collection history</h3><p class="muted">Every ${escape(r.health_interval_seconds/60)} minutes · ${r.next_check_at?'Next scheduled run: '+escape(time(r.next_check_at)):'Scheduled collection '+escape(human(r.desired_state))}</p>
    ${history?(history.collections.length?table(['Collection','Finished','Data changed','Records','Export'],history.collections.map(c=>[escape(c.sequence),escape(time(c.finishedAt)),c.changed?'Yes':'No',escape(Object.entries(c.recordCounts).map(([k,v])=>`${v} ${k}`).join(' · ')),`<a href="/api/runtimes/${encodeURIComponent(r.id)}/collections/${encodeURIComponent(c.id)}?download=1" download>Download JSON</a>`])):'<div class="tablewrap collection-empty-table"><table><thead><tr><th>Collection</th><th>Finished</th><th>Data changed</th><th>Records</th><th>Export</th></tr></thead></table><div class="collection-empty"><p>No accepted collections yet</p><span>Connect and verify this session to start collecting.</span></div></div>')+`<div class="pagination"><button data-collection-newer ${(state.collectionCursors?.length??0)?'':'disabled'}>Newer collections</button><button data-collection-older="${escape(history.nextCursor??'')}" ${history.nextCursor?'':'disabled'}>Older collections</button></div>`:'<p class="muted">Open Collections to load saved exports.</p>'}
    <details class="collection-policy" ${state.collectionPolicyOpen?'open':''}><summary>Collection policy</summary>
    ${role==='admin'?`<form id="collection-schedule-form" class="setup-form"><label>Collection interval (minutes)<input name="interval" type="number" min="5" max="1440" step="1" value="${escape(state.collectionIntervalDraft??r.health_interval_seconds/60)}" required></label><button ${busy?'disabled':''}>Save collection schedule</button></form>`:''}
    <p class="muted">Session upkeep is scheduled separately and can also update collection data after a complete read. Failed reads preserve accepted history.</p>
    ${Number.isInteger(r.collection_retention_limit)?`<p>${history?escape(history.retainedCount)+' saved · ':''}Keeping the latest ${escape(r.collection_retention_limit)} collections.</p>
    ${role==='admin'?`<form id="collection-retention-form" class="setup-form"><label>Collections to keep<input name="limit" type="number" min="1" max="10000" step="1" value="${escape(state.collectionRetentionDraft??r.collection_retention_limit)}" required></label><p class="muted">New successful collections replace the oldest at this limit. Saving a lower limit removes older collections and their downloads.</p><button ${busy?'disabled':''}>Save collection limit</button></form>`:''}`:''}
    </details>`;
  panels.get('collections').prepend(collectionControls);
  const logs=panels.get('logs');logs.innerHTML=`<div class="section-tabs log-tabs" role="tablist" aria-label="Log types">${[['jobs','Jobs',detail.jobs.length],['incidents','Incidents',detail.incidents.length],['audit','Audit trail',detail.events.length]].map(([key,label,count])=>`<button id="runtime-log-tab-${key}" role="tab" aria-selected="${state.log===key}" aria-controls="runtime-log-${key}" tabindex="${state.log===key?'0':'-1'}" data-log="${key}">${label} <span class="tab-count">${count}</span></button>`).join('')}</div>`;
  for(const panel of logPanels.values())logs.append(panel);
  root.append(nav,...panels.values());
}
function reconnectStatus(r) {
  const event=detail.events.find(e=>['session_reconnect_requested','authentication_recovery_verifying'].includes(e.kind));
  const job=event&&detail.jobs.find(j=>j.id===event.job_id);
  if(!job)return '';
  const viaShared=event.kind==='authentication_recovery_verifying';
  const connected=job.state==='succeeded'&&!r.stale&&r.session_state==='verified'&&['healthy','expiring'].includes(r.effective_health);
  const messages={queued:viaShared?'KaseyaOne recovery completed. Full product verification queued.':'Session uploaded. Reconnect queued.',running:'Reconnecting: checking sign-in and account access…',succeeded:connected?(viaShared?'Connected. Recovered product session fully verified and accepted.':'Connected. Uploaded session verified and accepted.'):'Last upload verified successfully. Check the runtime status for current access.',failed:`Reconnect failed: ${human(job.reason)}. ${r.current_session?'The previous accepted session was preserved.':'Sign in again and upload a fresh session.'}`,cancelled:'Reconnect cancelled. Upload again or verify the candidate to retry.'};
  return `<p id="session-reconnect-status" class="status ${connected?'good':''}" role="status">${escape(messages[job.state]??'Checking uploaded session…')}</p>`;
}
function observationStatus(r) {
  if(r.source_state!=='available')return 'Report unavailable';
  if(r.report_overdue)return 'Report overdue';
  if((r.first_auth_failure_at && r.phase==='stopped')||r.phase==='authentication_required')return 'Needs login';
  if(r.report_status==='stopped')return 'Test runner stopped';
  return human(r.phase);
}
function observationCard(r) {
  return `<article class="card ${selected===r.id?'selected':''}" tabindex="0" role="button" data-runtime="${r.id}" aria-label="Open ${escape(r.label)}"><div class="cardtop"><h3>${escape(r.label)}</h3><span class="badge">test</span></div><span class="status">${escape(observationStatus(r))}</span><dl>${[
    ['Mode','Observed test'],['Last authenticated',r.last_authenticated_at?age(r.last_authenticated_at):'Unknown'],['Report updated',r.report_updated_at?age(r.report_updated_at):'Unknown'],['Renewal','Not qualified'],['Run report',human(r.report_status)]
  ].map(([k,v])=>`<div><dt>${escape(k)}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl><div class="cardbottom"><span>Read-only progress</span><span>Inspect test →</span></div></article>`;
}
function renderObservation(r) {
  $('detail').innerHTML=`<div class="details"><div class="detailheading"><div><p class="eyebrow">TEST / ${escape(r.site)}</p><h2>${escape(r.label)}</h2></div><span class="badge">Observed test</span></div>
  <p class="muted">Progress from an external test runner. Reading this dashboard does not contact the site. Reported phases are observations, not a live runner heartbeat. These tests do not enable Main dispatch or qualify automatic renewal.</p>
  <p class="status">${escape(observationStatus(r))}</p><div class="clocks">${[
    ['Last authenticated access',time(r.last_authenticated_at)],['First confirmed auth failure',time(r.first_auth_failure_at)],['Report updated',time(r.report_updated_at)],['Test hard stop',time(r.hard_deadline)],['Original cookie deadline',time(r.original_cookie_deadline)],['Absolute login expiry','Unknown']
  ].map(([k,v])=>`<div class="clock"><span>${escape(k)}</span>${escape(v)}</div>`).join('')}</div>
  <p class="muted">Authenticated access is historical evidence; it does not establish current login validity or complete account verification. Cookie deadlines and test checkpoints are separate from server-side login expiry.</p>
  <h3>Recorded checkpoints</h3>${table(['Checkpoint','Scheduled time','Clock'],r.checkpoints.map(c=>[escape(c.label),escape(time(c.at)),escape(remaining(c.at))]))}
  <h3>Recent test results</h3>${table(['Phase','Outcome','Finished'],r.events.map(e=>[escape(human(e.phase)),escape(human(e.outcome)),escape(time(e.at))]))}</div>`;
}
function render() {
  const data=overview.runtimes, visible=data.filter(r=>r.tier==='main'||$('show-tests').checked);
  $('runtime-heading').textContent=$('show-tests').checked?'Main and test runtimes':'Main runtimes';
  $('test-count').textContent=`(${data.filter(r=>r.tier==='test').length})`;
  $('connection').textContent=`${overview.actor} · ${role} · Private access`;
  $('worker').innerHTML=`<strong>${overview.worker.online ? '● Worker online' : '○ Worker offline'}</strong>Last heartbeat ${escape(age(overview.worker.last_heartbeat))}`;
  $('worker-mobile').textContent=`Worker ${overview.worker.online?'online':'offline'} · Last heartbeat ${age(overview.worker.last_heartbeat)}`;
  const stats=[['Main runtimes',data.filter(r=>r.tier==='main').length],['Fresh & verified',data.filter(r=>!r.stale&&['healthy','expiring'].includes(r.effective_health)).length],['Active jobs',data.reduce((n,r)=>n+r.active_jobs,0)],['Access tests passed',data.filter(r=>r.continuity?.status==='passed').length]];
  $('stats').innerHTML=stats.map(([label,n])=>`<div class="stat"><span>${label}</span><b>${n}</b></div>`).join('');
  $('runtimes').innerHTML=visible.map(r=>r.observation?observationCard(r):`<article class="card ${selected===r.id?'selected':''}" tabindex="0" role="button" data-runtime="${r.id}" aria-label="Open ${escape(r.label)}"><div class="cardtop"><h3>${escape(r.label)}</h3><span class="badge">${r.tier}</span></div><span class="status ${runtimeStatus(r).good?'good':''}">${escape(runtimeStatus(r).label)}</span><dl>${[
    ['Dispatch',human(r.desired_state)],['Last verified',age(r.last_verified_at)],['Auth expiry',remaining(r.expires_at)],['Access test',r.continuity?`${human(r.continuity.status)} · ${r.continuity.target_hours}h`:'Not tested'],['Next health check',r.next_check_at?time(r.next_check_at):'Not scheduled']
  ].map(([k,v])=>`<div><dt>${escape(k)}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl><div class="cardbottom"><span>${r.active_jobs} active jobs</span><span>Inspect runtime →</span></div></article>`).join('');
  $('updated').textContent=`Updated ${time(overview.serverTime)} · ${Intl.DateTimeFormat().resolvedOptions().timeZone} · polls every 5s`;
  authUI.render();renderDetail();sessionUI.render();if(workspace==='integrations')integrationUI.render();navigation.render();
}
function renderDetail() {
  if(uploadTarget)return;
  const focusedTab=document.activeElement?.closest('#detail [role="tab"]')?.id;
  const r=overview.runtimes.find(r=>r.id===selected); $('detail').hidden=!r||!detail; if(!r||!detail){$('detail').replaceChildren();return;}
  if(r.observation){renderObservation(detail);return;}
  const orderScroll=r.site==='lenovo'?orderUI.captureScroll():null;
  const operator=role!=='viewer', admin=role==='admin';
  const devicesSite=['threatlocker','rocketcyber','infocyte'].includes(r.site), rocket=r.site==='rocketcyber',edr=r.site==='infocyte';
  const bluebeam=r.site==='bluebeam',autodesk=r.site==='autodesk',setup=(devicesSite||autodesk||bluebeam)&&!r.configured;
  const candidateExpired=detail.sessions.some(s=>s.state==='candidate'&&s.expires_at&&new Date(s.expires_at)<=new Date());
  const guidance=setup?'Configure the expected account before uploading a session.':!r.adapter_version?'Session upload and reconnect will be available when this site has an accepted adapter.':r.effective_health==='needs_login'||(!r.current_session&&candidateExpired)?'A fresh sign-in is required. Upload a session to reconnect automatically.':!r.current_session?runtimeStatus(r).message:devicesSite?'Complete device inventory for the configured account. Scheduled reads become available after verification. Device actions are unavailable.':'Collection is available after fresh verification. Automatic renewal is not qualified.';
  const eligible=operator&&r.desired_state==='enabled'&&r.current_session&&r.session_state==='verified'&&r.effective_health!=='needs_login'&&!r.active_jobs;
  const candidate=detail.sessions.find(s=>s.state==='candidate'&&(!s.expires_at||new Date(s.expires_at)>new Date()));
  const controls=[['collect','Collect now',eligible],['health','Check health',eligible],['verify','Verify candidate',operator&&candidate&&r.desired_state!=='disabled'&&!r.active_jobs],['renew','Renew now',eligible&&['validated','native_refresh'].includes(r.renewal_capability)],['enabled','Enable',admin&&r.current_session&&!r.stale&&r.session_state==='verified'&&r.effective_health!=='needs_login'&&r.desired_state!=='enabled'],['paused','Pause',admin&&r.desired_state==='enabled']];
  $('detail').innerHTML=`<div class="details"><div class="detailheading"><div><p class="eyebrow">RUNTIME / ${escape(r.site)}</p><h2>${escape(r.label)}</h2></div><span class="badge">${escape(r.adapter_version??'Adapter pending')}</span></div><p class="muted">${escape(guidance)}</p><div class="actions">${controls.map(([action,label,enabled])=>`<button data-action="${action}" ${enabled&&!busy?'':'disabled'}>${label}</button>`).join('')}${admin?`<button id="upload-session-button" type="button" ${r.adapter_version&&r.configured&&r.desired_state!=='disabled'&&!r.active_jobs&&!busy?'':'disabled'}>Upload session</button><input id="session-file" type="file" accept="application/json,.json" hidden ${r.adapter_version&&r.configured&&r.desired_state!=='disabled'&&!r.active_jobs&&!busy?'':'disabled'}>`:''}${admin&&r.current_session?'<button class="danger" data-action="revoke">Revoke accepted session</button>':''}</div><p class="muted">Upload a JSON session export to reconnect automatically. Extra captured domains are filtered automatically. The runtime checks account access before accepting the session. Scheduled collection keeps its current setting.</p>${reconnectStatus(r)}
  <div class="clocks">${[...(['autodesk','bluebeam'].includes(r.site)?[['Access token deadline',time(r.clocks?.accessToken?.expiresAt)]]:[]),['Provider deadline',time(r.expires_at)],['Last verified',time(r.last_verified_at)],['Next health check',r.next_check_at?time(r.next_check_at):'Not scheduled'],['Next renewal',r.next_renewal_at?time(r.next_renewal_at):'Not scheduled']].map(([a,b])=>`<div class="clock"><span>${escape(a)}</span>${escape(b)}</div>`).join('')}</div>
  ${setup&&admin?`<form id="organization-form" class="setup-form">${autodesk?'<label>Expected Autodesk team name<input name="teamName" required maxlength="200" autocomplete="off"></label><label>Expected team ID<input name="teamId" required pattern="[1-9][0-9]{0,14}" autocomplete="off"></label><p class="muted">Verify the team name independently. The binding is fixed after setup.</p>':edr?'<label>Expected EDR origin<input name="edrOrigin" type="url" placeholder="https://your-tenant.infocyte.com" required autocomplete="off"></label><label>Expected user email<input name="edrEmail" type="email" required autocomplete="off"></label>':rocket?'<label>Expected account ID<input name="accountId" required pattern="[1-9][0-9]{0,14}" autocomplete="off"></label><label>Table user ID<input name="tableUserId" required pattern="[1-9][0-9]{0,14}" autocomplete="off"></label><p class="muted">Use accountId and userId from the Devices page URL. The account binding cannot be changed here after setup.</p>':'<label>Expected organization name<input name="organizationName" required maxlength="200" autocomplete="off"></label><label>Expected organization ID<input name="organizationId" required pattern="[0-9a-f-]{36}" autocomplete="off"></label><p class="muted">Use the organization identity from your administrative records. This binding cannot be changed here after setup.</p>'}<button type="submit" ${busy?'disabled':''}>${rocket?'Save account':'Save organization'}</button></form>`:''}
  ${devicesSite?`<h3>Devices</h3><p class="muted">${inventory?.snapshot?`Last complete inventory: ${escape(time(inventory.snapshot.finishedAt))}. ${escape(inventory.snapshot.devices.length)} devices. Stored observations may be stale.`:r.has_result?'Loading stored inventory…':'No verified inventory yet. Configure the account, import a session and verify it.'}</p>${inventory?.snapshot?`<label>Find a device<input id="device-search" type="search" placeholder="Hostname, organization, IP or exact device ID" autocomplete="off" value="${escape(viewState().search)}"></label><div id="device-results"></div>`:''}`:''}
  ${r.site==='lenovo'?orderUI.section(inventory?.snapshot,r.has_result):''}
  ${autodesk?autodeskUI.section(inventory?.snapshot,r.has_result):''}
  ${bluebeam?bluebeamUI.section(inventory?.snapshot,r.has_result):''}
  ${actionUI.section(r,admin)}
  <h3>Unattended access tests</h3><p class="muted">Success means complete authenticated reads throughout the chosen duration without another session import. Five-minute checks save the site's updated session state. Cookie dates do not have to change. A test pauses this runtime when it ends; Pause also stops the test.</p>
  ${admin?`<div class="actions">${[24,72,168].map(hours=>`<button data-action="continuity-${hours}" ${r.desired_state==='paused'&&r.current_session&&!r.stale&&r.effective_health==='healthy'&&r.session_state==='verified'&&!r.active_jobs&&!busy?'':'disabled'}>Test ${hours===168?'7 days':hours+' hours'}</button>`).join('')}</div>`:''}
  ${table(['Target','State','Started','Target read after','Last authenticated','Successful reads','Largest verified gap','Outcome'],(detail.trials??[]).map(t=>[escape(t.target_hours+' hours'),escape(human(t.status)),escape(time(t.started_at)),escape(time(t.target_at)),escape(time(t.last_success_at)),escape(t.successful_checks),escape(Math.ceil(t.max_gap_seconds)+'s'),escape(t.reason?human(t.reason):'In progress')]))}
  <p class="muted">Explicit renewal workflow: ${escape(human(r.renewal_capability))}. Long-term access and renewal mechanism are tracked separately. A passed test covers only its measured duration.</p>
  <h3>Session versions</h3>${pagedTable('sessions',['Version','State','Imported','Verified','Provider expiry','Clocks'],detail.sessions.map(s=>[escape(s.version),escape(human(s.state)),escape(time(s.imported_at)),escape(time(s.verified_at)),escape(time(s.expires_at)),Object.entries(s.clocks).filter(([,v])=>v&&typeof v==='object'&&'expiresAt'in v).map(([k,v])=>`${escape(k)}: ${escape(time(v.expiresAt))}`).join('<br>')]))}
  <h3>Recent jobs</h3>${pagedTable('jobs',['Workflow','State','Queued','Job deadline','Lease until','Outcome',''],detail.jobs.map(j=>[escape(j.kind),escape(j.state),escape(time(j.queued_at)),escape(time(j.deadline_at)),escape(time(j.lease_until)),jobOutcome(j),operator&&['queued','running'].includes(j.state)?`<button data-cancel="${j.id}">Cancel</button>`:'']))}
  <h3>Incidents</h3>${pagedTable('incidents',['Reason','Opened','Status',''],detail.incidents.map(i=>[escape(human(i.reason)),escape(time(i.opened_at)),escape(i.resolved_at?'Resolved':i.acknowledged_at?'Acknowledged':'Open'),operator&&!i.acknowledged_at&&!i.resolved_at?`<button data-ack="${i.id}">Acknowledge</button>`:'']))}
  <h3>Audit trail</h3>${pagedTable('audit',['Event','Actor','Reason','Time'],detail.events.map(e=>[escape(human(e.kind)),escape(e.actor),escape(e.reason?human(e.reason):'—'),escape(time(e.at))]))}</div>`;
  organizeDetail(r);
  renderDevices();
  if(bluebeam)bluebeamUI.render(inventory?.snapshot);
  if(autodesk)autodeskUI.render(inventory?.snapshot);
  if(r.site==='lenovo'){orderUI.render(inventory?.snapshot);orderUI.restoreScroll(orderScroll);}
  navigation?.render();
  if(focusedTab)$(focusedTab)?.focus({preventScroll:true});
}
function renderDevices(){
  const target=$('device-results');if(!target)return;
  const term=viewState().search.trim().toLowerCase();
  const rocket=inventory?.snapshot?.kind==='rocketcyber_inventory',edr=inventory?.snapshot?.kind==='infocyte_inventory';
  const rows=(inventory?.snapshot?.devices??[]).filter(d=>!term||[d.hostname,d.organizationName,d.ipv4Address,d.macAddress].some(v=>typeof v==='string'&&v.toLowerCase().includes(term))||d.id.toLowerCase()===term);
  const page=pageSlice('devices',rows,25);
  target.innerHTML=(edr?table(['Hostname','Device ID','Organization','Organization ID','Location ID','Status','IP','OS','Agent','Last seen','Authorized'],page.rows.map(d=>[d.hostname,d.id,d.organizationName,d.organizationId,d.locationId,d.status,d.ipv4Address,d.operatingSystem,d.agentVersion,time(d.lastSeen),d.authorized===null?'Unknown':d.authorized?'Yes':'No'].map(v=>escape(v??'—')))):rocket?table(['Hostname','Device ID','Organization','Organization ID','Status','IP','MAC','OS','Platform','Family','Version','Edition','Architecture','Build','Release','Agent','Last seen','Created','Comments'],page.rows.map(d=>[d.hostname,d.id,d.organizationName,d.organizationId,d.status,d.ipv4Address,d.macAddress,d.operatingSystem,d.platform,d.family,d.version,d.edition,d.architecture,d.build,d.release,d.agentVersion,time(d.lastSeen),time(d.createdAt),d.comments].map(v=>escape(v??'—')))):table(['Hostname','Device ID','Group','OS','Agent','Mode','Last check-in','Maintenance end'],page.rows.map(d=>[d.hostname,d.id,d.group,d.operatingSystem,d.agentVersion,d.mode,time(d.lastCheckin),time(d.maintenanceEnd)].map(escape))))+page.pager;
}
$('detail').addEventListener('input',event=>{if(event.target.id==='bluebeam-search'){viewState().search=event.target.value;for(const key of ['bluebeam-users','bluebeam-licenses','bluebeam-renewals'])viewState().pages[key]=0;bluebeamUI.render(inventory?.snapshot);return;}if(event.target.id==='autodesk-search'){viewState().search=event.target.value;viewState().pages['autodesk-users']=0;viewState().pages['autodesk-products']=0;autodeskUI.render(inventory?.snapshot);return;}if(['device-search','order-search'].includes(event.target.id)){const state=viewState();state.search=event.target.value;state.pages[event.target.id==='order-search'?'orders':'devices']=0;if(event.target.id==='order-search')orderUI.render(inventory?.snapshot);else renderDevices();}});
$('detail').addEventListener('toggle',event=>{if(event.target.isConnected&&event.target.dataset.jobResult){const open=viewState().openJobs;event.target.open?open.add(event.target.dataset.jobResult):open.delete(event.target.dataset.jobResult);}},true);
$('detail').addEventListener('toggle',event=>{if(!event.target.isConnected)return;for(const [key,set]of [['orderId','openOrders'],['orderLine','openLines']]){const id=event.target.dataset[key];if(id){const open=viewState()[set];event.target.open?open.add(id):open.delete(id);}}},true);
$('detail').addEventListener('submit',async event=>{
  if(event.target.id==='auth-link-form'){event.preventDefault();await authUI.link(selected,new FormData(event.target).get('connectionId'));return;}
  if(event.target.id!=='organization-form')return;event.preventDefault();if(busy)return;
  const form=new FormData(event.target);
  const rocket=overview.runtimes.find(r=>r.id===selected)?.site==='rocketcyber';
  const edr=overview.runtimes.find(r=>r.id===selected)?.site==='infocyte';
  const autodesk=overview.runtimes.find(r=>r.id===selected)?.site==='autodesk';
  const input=autodesk?{teamId:String(form.get('teamId')).trim(),teamName:String(form.get('teamName')).trim()}:edr?{origin:String(form.get('edrOrigin')).trim(),userEmail:String(form.get('edrEmail')).trim()}:rocket?{accountId:String(form.get('accountId')).trim(),tableUserId:String(form.get('tableUserId')).trim()}:{organizationId:String(form.get('organizationId')).trim(),organizationName:String(form.get('organizationName')).trim()};
  try{busy=true;await request(`/api/runtimes/${selected}/configure`,input);notify('Account configured. Upload a session to reconnect.');}
  catch(error){notify(error.message);}finally{busy=false;await refresh(true);}
});
function editingForm(){return !!document.activeElement?.matches('#collection-schedule-form input, #collection-retention-form input, #integrations input, #integrations select, #organization-form input, #action-create-user input, #action-device-search input, #action-device-search select, #device-search, #order-search, #autodesk-search, #bluebeam-search, #auth-create-form input, #auth-link-form select, #session-manager input, #session-manager select');}
for(const type of ['input','change'])$('detail').addEventListener(type,event=>{if(event.target.closest('#organization-form, #auth-link-form'))refreshGeneration++;});
async function refresh(force=false) {
  if(!csrf||busy||uploadTarget||actionUI.isBusy()||authUI.isBusy()||sessionUI.isBusy()||integrationUI.isBusy()||(!force&&editingForm()))return;
  const generation=++refreshGeneration,runtimeId=selected,section=selected?viewState().section:null;
  try {
    const [nextOverview]=await Promise.all([request('/api/runtimes'),authUI.load(),sessionUI.load(),workspace==='integrations'?integrationUI.load():Promise.resolve()]);let nextDetail=null,nextInventory=null;
    if(runtimeId){const r=nextOverview.runtimes.find(r=>r.id===runtimeId);nextDetail=r?await request(`/api/${r.observation?'observations':'runtimes'}/${runtimeId}`):null;nextInventory=['lenovo','threatlocker','rocketcyber','infocyte','autodesk','bluebeam'].includes(r?.site)&&!r.observation&&section==='collections'?await request(`/api/runtimes/${runtimeId}/${r.site==='lenovo'?'orders':'inventory'}`):null;}
    if(!nextOverview.runtimes.find(r=>r.id===runtimeId)?.observation&&['bluebeam','autodesk','lenovo'].includes(nextOverview.runtimes.find(r=>r.id===runtimeId)?.site))await actionUI.load(runtimeId);
    if(nextDetail&&section==='collections'&&!nextOverview.runtimes.find(r=>r.id===runtimeId)?.observation)nextDetail.collectionHistory=await request(`/api/runtimes/${runtimeId}/collections${viewState().collectionCursor?'?before='+encodeURIComponent(viewState().collectionCursor):''}`);
    if(nextDetail&&!nextOverview.runtimes.find(r=>r.id===runtimeId)?.observation)nextDetail.authentication=(await request(`/api/runtimes/${runtimeId}/authentication`)).connection;
    if(busy||uploadTarget||actionUI.isBusy()||authUI.isBusy()||sessionUI.isBusy()||integrationUI.isBusy()||editingForm())return;
    if(generation!==refreshGeneration||selected!==runtimeId||(selected&&viewState().section!==section))return;
    overview=nextOverview;detail=nextDetail;inventory=nextInventory;
    if(initialSelection){initialSelection=false;const first=sessionUI.state().data?.owners[0];if(first&&workspace==='sessions'){await sessionUI.select(first.kind+':'+first.id);return;}}
    render();$('connection').title='Status request succeeded';
  }
  catch(error){$('connection').textContent='Status unavailable · displayed data is stale';notify(error.message);}
}
$('login-form').addEventListener('submit',async event=>{event.preventDefault();try{const result=await request('/api/login',{token:$('token').value});$('token').value='';csrf=result.csrf;role=result.role;$('notice').hidden=true;showDashboard();await refresh();}catch(error){notify(error.message);}});
$('logout').addEventListener('click',async()=>{try{await request('/api/logout',{});showLogin();}catch(error){notify(error.message);}});
 $('detail').addEventListener('submit',async event=>{
  if(event.target.id!=='collection-schedule-form')return;event.preventDefault();
  const runtimeId=selected,intervalSeconds=Number(new FormData(event.target).get('interval'))*60;
  try{busy=true;await request(`/api/runtimes/${runtimeId}/schedule`,{intervalSeconds});views.get(runtimeId).collectionIntervalDraft=null;notify('Collection schedule saved.');}catch(error){notify(error.message);}finally{busy=false;await refresh(true);}
 });
 $('detail').addEventListener('input',event=>{if(event.target.closest('#collection-schedule-form')){viewState().collectionIntervalDraft=event.target.value;refreshGeneration++;}});
 $('detail').addEventListener('submit',async event=>{
  if(event.target.id!=='collection-retention-form')return;event.preventDefault();
  const runtimeId=selected,limit=Number(new FormData(event.target).get('limit'));
  try{busy=true;await request(`/api/runtimes/${runtimeId}/collection-retention`,{limit});const state=views.get(runtimeId);state.collectionRetentionDraft=null;state.collectionCursor=null;state.collectionCursors=[];notify('Collection limit saved.');}catch(error){notify(error.message);}finally{busy=false;await refresh(true);}
 });
 $('detail').addEventListener('input',event=>{if(event.target.closest('#collection-retention-form')){viewState().collectionRetentionDraft=event.target.value;refreshGeneration++;}});
 $('detail').addEventListener('click',async event=>{
  const older=event.target.closest('[data-collection-older]'),newer=event.target.closest('[data-collection-newer]');if(!older&&!newer||older?.disabled||newer?.disabled)return;
  const state=viewState();state.collectionCursors??=[];
  if(older){state.collectionCursors.push(state.collectionCursor??null);state.collectionCursor=older.dataset.collectionOlder;}else state.collectionCursor=state.collectionCursors.pop()??null;
  await refresh(true);
 });
$('show-tests').addEventListener('change',()=>{if(!$('show-tests').checked&&overview.runtimes.find(r=>r.id===selected)?.tier==='test'){selected=null;detail=null;}render();});
$('runtimes').addEventListener('click',async event=>{const card=event.target.closest('[data-runtime]');if(!card)return;await openRuntime(card.dataset.runtime);});
$('runtimes').addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.target.closest('[data-runtime]')?.click();}});
$('detail').addEventListener('click',async event=>{
  if(event.target.closest('[data-product-reconnect]')){await authUI.recover(selected);return;}
  const section=event.target.closest('[data-section]');
  if(section){viewState().section=section.dataset.section;renderDetail();if(section.dataset.section==='collections')await refresh(true);return;}
  const log=event.target.closest('[data-log]');if(log){viewState().log=log.dataset.log;renderDetail();return;}
  const paging=event.target.closest('[data-page]');
  if(paging&&!paging.disabled){const state=viewState(),key=paging.dataset.page;state.pages[key]=(state.pages[key]??0)+Number(paging.dataset.step);if(key==='devices')renderDevices();else if(key.startsWith('bluebeam-'))bluebeamUI.render(inventory?.snapshot);else if(key.startsWith('autodesk-'))autodeskUI.render(inventory?.snapshot);else if(key==='orders')orderUI.render(inventory?.snapshot);else renderDetail();return;}
  if(event.target.closest('#upload-session-button')){if(!busy&&!$('upload-session-button').disabled){uploadTarget=selected;$('session-file').click();}return;}
  const button=event.target.closest('button');if(!button||button.disabled||busy||(!button.dataset.action&&!button.dataset.cancel&&!button.dataset.ack))return;
  const r=overview.runtimes.find(r=>r.id===selected), action=button.dataset.action;
  try {
    busy=true;renderDetail();
    if(button.dataset.cancel)await request(`/api/runtimes/${selected}/cancel`,{jobId:button.dataset.cancel});
    else if(button.dataset.ack)await request(`/api/runtimes/${selected}/acknowledge`,{incidentId:button.dataset.ack});
    else if(['enabled','paused'].includes(action))await request(`/api/runtimes/${selected}/state`,{state:action});
    else if(action?.startsWith('continuity-'))await request(`/api/runtimes/${selected}/continuity`,{hours:Number(action.slice(11))});
    else if(action==='revoke'){if(!confirm('Revoke the accepted session and pause this runtime?'))return;await request(`/api/runtimes/${selected}/revoke`,{sessionId:r.current_session});}
    else {const candidate=detail.sessions.find(s=>s.state==='candidate'&&(!s.expires_at||new Date(s.expires_at)>new Date()));await request(`/api/runtimes/${selected}/jobs`,{kind:action,idempotencyKey:randomUUID(),...(action==='verify'?{candidateId:candidate.id}:{})});}
    notify('Request accepted. Status will update as work completes.');
  }catch(error){notify(error.message);}finally{busy=false;await refresh();}
});
$('detail').addEventListener('keydown',event=>{
  const tab=event.target.closest('[role="tab"]');if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
  const tabs=[...tab.closest('[role="tablist"]').querySelectorAll(':scope > [role="tab"]')],index=tabs.indexOf(tab);
  const next=event.key==='Home'?tabs[0]:event.key==='End'?tabs.at(-1):tabs[(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length];
  event.preventDefault();next.click();$(next.id)?.focus({preventScroll:true});
});
$('detail').addEventListener('toggle',event=>{if(event.target.matches('.collection-policy')&&event.target.isConnected)viewState().collectionPolicyOpen=event.target.open;},true);
$('detail').addEventListener('cancel',event=>{if(event.target.id==='session-file')uploadTarget=null;},true);
$('detail').addEventListener('change',async event=>{
  if(event.target.id!=='session-file'||!event.target.files[0]||busy)return;
  const file=event.target.files[0],runtimeId=uploadTarget??selected;uploadTarget=null;event.target.value='';
  if(file.size>10*1024*1024){notify('Session file exceeds 10 MiB.');return;}
  try{busy=true;renderDetail();notify('Uploading session…');const session=JSON.parse(await file.text());
    if(session?.format==='scrapeyy-session-encrypted')throw new Error('Use a plaintext JSON session export for GUI upload.');
    await request(`/api/runtimes/${runtimeId}/session-upload`,{session,idempotencyKey:randomUUID()});notify('Session uploaded. Reconnecting automatically…');
  }catch(error){notify(error instanceof SyntaxError?'Invalid JSON session file.':error.message);}finally{busy=false;await refresh();}
});
try{const me=await request('/api/me');csrf=me.csrf;role=me.role;showDashboard();await refresh();}catch{showLogin();}
setInterval(()=>{void refresh();},5000);
