export function integrationsUI({request,escape:e,time:t,human:h,table,notify,refresh,onEdit}){
 const root=document.getElementById('integrations');
 let data=null,events=[],hooks=[],tokens=[],types=[],defaults=[],grants=[],actionCatalog=[],busy=false,selected=null,deliveries=null,secret=null,tokenDraft=null,webhookDraft=null;
 const permissionLabels={'collections:read':'Read collections','events:read':'Read integration events','status:read':'View runtime health','schedules:write':'Change collection schedules','runtimes:write':'Create runtime configurations','actions:read':'View action previews and results','actions:write':'Run runtime actions'};
 let tokenState='active',tokenPages=[null],tokenPage=0,tokenNext=null,tokenCounts={total:0,active:0,revoked:0,expired:0};
 const readDefaults=['collections:read','events:read','status:read'];
 const openSetup=new Set();
 function reset(){tokenState='active';tokenPages=[null];tokenPage=0;tokenNext=null;data=null;events=[];hooks=[];tokens=[];actionCatalog=[];selected=null;deliveries=null;secret=null;tokenDraft=null;webhookDraft=null;openSetup.clear();root.innerHTML='';}
 async function load(){
  data=await request('/api/integrations/status');
  const feed=await request('/api/integrations/events?recent=1&limit=50');events=feed.events;
  if(data.canManage){const [w,k]=await Promise.all([request('/api/integrations/webhooks'),request('/api/integrations/tokens?'+new URLSearchParams({state:tokenState,...(tokenPages[tokenPage]?{before:tokenPages[tokenPage]}:{})}))]);hooks=w.webhooks;types=w.eventTypes;defaults=w.defaultEvents;tokens=k.tokens;tokenNext=k.nextCursor;tokenCounts=k.counts;grants=k.permissions;actionCatalog=k.actionCatalog??[];}
  if(selected&&data.canManage)deliveries=await request(`/api/integrations/webhooks/${selected}/deliveries`);
 }
 function owners(){return '<option value="*" selected>All owners in this tenant</option>'+data.owners.map(o=>`<option value="${e(o.id)}">${e(o.label)} (${e(o.kind)})</option>`).join('');}
 function scope(form){const values=form.getAll('ownerIds');return values.includes('*')?null:values;}
 function captureTokenDraft(){
  const form=root.querySelector('#integration-token-form');if(!form)return;const values=new FormData(form);
  tokenDraft={label:values.get('label'),ownerIds:values.getAll('ownerIds'),expiresInDays:values.get('expiresInDays'),permissions:values.getAll('permissions'),actionWorkflows:values.getAll('actionWorkflows')};
 }
 function restoreTokenDraft(){
  const form=root.querySelector('#integration-token-form');if(!form||!tokenDraft)return;
  form.elements.label.value=tokenDraft.label;form.elements.expiresInDays.value=tokenDraft.expiresInDays;
  for(const option of form.elements.ownerIds.options)option.selected=tokenDraft.ownerIds.includes(option.value);
  for(const name of ['permissions','actionWorkflows'])for(const input of form.querySelectorAll('[name='+name+']'))input.checked=tokenDraft[name].includes(input.value);
 }
 function captureWebhookDraft(){
  const form=root.querySelector('#integration-webhook-form');if(!form)return;const values=new FormData(form);
  webhookDraft={label:values.get('label'),url:values.get('url'),ownerIds:values.getAll('ownerIds'),eventTypes:values.getAll('eventTypes')};
 }
 function restoreWebhookDraft(){
  const form=root.querySelector('#integration-webhook-form');if(!form||!webhookDraft)return;
  form.elements.label.value=webhookDraft.label;form.elements.url.value=webhookDraft.url;
  for(const option of form.elements.ownerIds.options)option.selected=webhookDraft.ownerIds.includes(option.value);
  for(const input of form.querySelectorAll('[name=eventTypes]'))input.checked=webhookDraft.eventTypes.includes(input.value);
 }
 function syncTokenControls(){
  const form=root.querySelector('#integration-token-form');if(!form)return;
  const owners=form.querySelector('[name=ownerIds]'),specific=[...owners.selectedOptions].some(o=>o.value!=='*');
  if(specific)owners.querySelector('[value="*"]').selected=false;
  const allOwners=[...owners.selectedOptions].some(o=>o.value==='*'),creation=form.querySelector('[name=permissions][value="runtimes:write"]');
  if(creation){creation.disabled=!allOwners;if(!allOwners)creation.checked=false;}
  const workflows=form.querySelector('#integration-action-workflows');
  if(workflows){const enabled=!!form.querySelector('[name=permissions][value="actions:read"]:checked, [name=permissions][value="actions:write"]:checked');workflows.hidden=!enabled;workflows.disabled=!enabled;}
 }
 function render(){
  if(!data)return;
  root.innerHTML=`<div class="toolbar"><div><h2>Integrations</h2><p class="muted">Export collections, run approved runtime actions, and connect data changes, failures and recovery to your other tools.</p></div></div>
   ${secret?`<section class="integration-secret" role="status"><h3>${e(secret.label)}</h3><p>Copy this value now. It is shown only when created.</p><pre>${e(secret.value)}</pre><button data-secret-copy>Copy value</button> <button data-secret-dismiss>Dismiss</button></section>`:''}
   <section aria-labelledby="session-alert-settings-title"><h3 id="session-alert-settings-title">Session failure alerts</h3><p role="status">External failure alerts cover ${data.owners.filter(o=>o.notifications?.configured).length} of ${data.owners.length} owners. ${data.owners.some(o=>!o.notifications?.configured)?'Not fully configured. Portal incidents and the event feed remain available.':'Failure and recovery subscriptions are configured. Check delivery history for receiver errors.'}</p><p class="muted">Webhook delivery is optional. You can leave this unconfigured until you have an HTTPS receiver. Configure the destination, choose which sessions to include, and enable or disable saved webhooks below.</p>${data.canManage?`<button type="button" data-configure-session-alerts ${busy?'disabled':''}>Configure webhook alerts</button>`:'<p class="muted">A tenant administrator can configure webhook alerts.</p>'}</section>
   <h3>Runtime and session health</h3><p class="muted">Worker ${data.worker.available?'available':'unavailable'} · last heartbeat ${e(t(data.worker.lastHeartbeatAt))}</p>
   ${table(['Owner','Health','Open incidents','Last collection','Next collection'],data.owners.map(o=>[e(o.label),e(o.verificationStale&&o.health==='healthy'?'Stale verification':h(o.health)),e(o.openIncidents),e(o.kind==='runtime'?t(o.lastCollectionAt):'—'),e(o.kind==='runtime'?o.nextCollectionAt?t(o.nextCollectionAt):'Paused':'Session upkeep')]))}
   ${data.canManage?`<div class="integration-setup"><details id="integration-add-webhook" ${openSetup.has('integration-add-webhook')?'open':''}><summary>Add webhook</summary><form id="integration-webhook-form" class="setup-form">
    <label>Name<input name="label" required maxlength="80" autocomplete="off"></label><label>Webhook URL<input name="url" type="url" required placeholder="https://middleware.example/events" autocomplete="off"></label>
    <label>Owners<select name="ownerIds" multiple size="5" required>${owners()}</select></label>
    <fieldset><legend>Events</legend><p class="muted">Data changes are selected by default. Failures and recovery are independent of data changes.</p><div class="integration-checks">${types.map(type=>`<label><input type="checkbox" name="eventTypes" value="${e(type)}" ${defaults.includes(type)?'checked':''}>${e(type)}</label>`).join('')}</div></fieldset>
    <button ${busy?'disabled':''}>Create webhook</button></form></details>
    <details id="integration-add-token" ${openSetup.has('integration-add-token')?'open':''}><summary>Create API credential</summary><form id="integration-token-form" class="setup-form"><label>Name<input name="label" required maxlength="80" autocomplete="off"></label>
    <label>Owners<select name="ownerIds" multiple size="5" required>${owners()}</select></label>
    <label>Expires after (days)<input name="expiresInDays" type="number" min="1" max="365" value="90" required></label>
    <fieldset><legend>Permissions</legend><p class="muted">For Autodesk or Bluebeam user creation, enable View action previews and results and Run runtime actions, then select the allowed action below.</p>${grants.map(g=>`<label class="toggle"><input type="checkbox" name="permissions" value="${e(g)}" ${g==='runtimes:write'?'aria-describedby="runtime-creation-help"':''} ${readDefaults.includes(g)?'checked':''}>${e(permissionLabels[g]??g)}</label>`).join('')}<p id="runtime-creation-help" class="muted">Create runtime configurations adds runtime entries and requires All owners in this tenant. It is unavailable when specific owners are selected.</p></fieldset>
    ${actionCatalog.length?`<fieldset id="integration-action-workflows" hidden disabled><legend>Allowed actions</legend><p class="muted">Select the actions this credential can use for the selected owners. Running an action requires a preview followed by confirmation.</p>${actionCatalog.map(a=>`<label class="toggle"><input type="checkbox" name="actionWorkflows" value="${e(a.id)}">${e(a.label)}</label>`).join('')}</fieldset>`:''}
    <button ${busy?'disabled':''}>Create credential</button></form></details></div>
   <h3>Webhooks</h3>${table(['Name','Destination','Events','Delivery',''],hooks.map(w=>[e(w.label),e(w.destination),`<details><summary>${w.eventTypes.length} event types</summary>${w.eventTypes.map(e).join('<br>')}</details>`,e(`${w.pendingDeliveries} pending · ${w.failedDeliveries} failed`),`<button data-hook-toggle="${e(w.id)}" ${busy?'disabled':''}>${w.enabled?'Disable':'Enable'}</button> <button data-hook-deliveries="${e(w.id)}">Delivery history</button>`]))}
   ${selected&&deliveries?`<h3>Webhook delivery history</h3><p>${e(hooks.find(w=>w.id===selected)?.label)}</p>${table(['Event','State','Attempts','Result',''],deliveries.deliveries.map(d=>[e(d.type),e(h(d.state)),`<details><summary>${d.attemptCount} attempts</summary>${d.attempts.map(a=>e(`${a.attempt}: ${t(a.startedAt)} · ${a.status??h(a.error??'Sending')}`)).join('<br>')}</details>`,e(d.lastError?h(d.lastError):d.lastStatus??'Pending'),['failed','delivered'].includes(d.state)?`<button data-delivery-resend="${e(d.id)}" ${busy?'disabled':''}>Resend</button>`:'']))}<p class="muted">Showing the latest 50 deliveries. The API supports older history.</p>`:''}
   <h3>API credentials</h3><p class="muted">${e(tokenCounts.active)} active · ${e(tokenCounts.revoked)} revoked · ${e(tokenCounts.expired)} expired · ${e(tokenCounts.total)} total</p><label>Show credentials <select id="token-state" ${busy?'disabled':''}>${['active','revoked','expired','all'].map(state=>`<option value="${state}" ${state===tokenState?'selected':''}>${e(h(state))}</option>`).join('')}</select></label>${table(['Name','Permissions','Allowed actions','Scope','Expires',''],tokens.map(k=>[e(k.label),k.permissions.map(g=>e(permissionLabels[g]??g)).join('<br>'),k.actionWorkflows?.length?k.actionWorkflows.map(id=>e(actionCatalog.find(a=>a.id===id)?.label??id)).join('<br>'):'None',e(k.ownerIds?`${k.ownerIds.length} owners`:'All tenant owners'),e(t(k.expiresAt)),k.status==='revoked'?'Revoked':k.status==='expired'?'Expired':`<button data-token-revoke="${e(k.id)}" ${busy?'disabled':''}>Revoke</button>`]))}<p><button data-token-page="previous" ${busy||tokenPage===0?'disabled':''}>Previous credentials</button> Page ${tokenPage+1} <button data-token-page="next" ${busy||!tokenNext?'disabled':''}>More credentials</button></p>`:'<p class="muted">A tenant administrator can configure webhooks and API credentials.</p>'}
   <h3>Recent integration events</h3>${table(['Time','Owner','Event','Details'],events.map(v=>[e(t(v.createdAt)),e(v.owner.label),e(v.type),`<details><summary>Event details</summary><pre>${e(JSON.stringify(v,null,2))}</pre></details>`]))}
   <p class="muted">The API event feed supports recovery after missed notifications. Stored collections remain available after a failed run.</p>`;
  restoreTokenDraft();restoreWebhookDraft();syncTokenControls();
 }
 async function execute(fn,message){if(busy)return;busy=true;try{await fn();notify(message);}catch(error){notify(error.message);}finally{busy=false;await refresh(true);}}
 const edited=event=>{if(event.type==='change'&&event.target.id==='token-state'){tokenState=event.target.value;tokenPages=[null];tokenPage=0;void execute(async()=>{},'Credential filter updated.');return;}onEdit();syncTokenControls();if(event.target.closest('#integration-token-form'))captureTokenDraft();if(event.target.closest('#integration-webhook-form'))captureWebhookDraft();};
 root.addEventListener('input',edited);root.addEventListener('change',edited);
 root.addEventListener('toggle',event=>{if(event.target.isConnected&&event.target.id.startsWith('integration-add-'))event.target.open?openSetup.add(event.target.id):openSetup.delete(event.target.id);},true);
 root.addEventListener('submit',event=>{
  const form=event.target;if(!['integration-webhook-form','integration-token-form'].includes(form.id))return;event.preventDefault();
  if(form.id==='integration-token-form'){syncTokenControls();captureTokenDraft();}
  const values=new FormData(form),common={label:values.get('label'),ownerIds:scope(values)};
  if(form.id==='integration-token-form'&&values.getAll('permissions').some(g=>g==='actions:read'||g==='actions:write')&&!values.getAll('actionWorkflows').length){notify('Select at least one allowed action for this credential.');return;}
  if(form.id==='integration-webhook-form')void execute(async()=>{captureWebhookDraft();if(!values.getAll('eventTypes').length)throw new Error('Select at least one event for this webhook.');const result=await request('/api/integrations/webhooks',{...common,url:values.get('url'),eventTypes:values.getAll('eventTypes')});webhookDraft=null;secret={label:'Webhook signing secret',value:result.secret};},'Webhook created. Copy the signing secret.');
  else void execute(async()=>{const result=await request('/api/integrations/tokens',{...common,permissions:values.getAll('permissions'),...(actionCatalog.length?{actionWorkflows:values.getAll('actionWorkflows')}:{}),expiresInDays:Number(values.get('expiresInDays'))});tokenDraft=null;tokenState='active';tokenPages=[null];tokenPage=0;secret={label:'API credential',value:result.token};},'API credential created. Copy it before dismissing.');
 });
 root.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-configure-session-alerts')){if(busy)return;onEdit();captureWebhookDraft();webhookDraft={label:webhookDraft?.label||'Session failure alerts',url:webhookDraft?.url||'',ownerIds:webhookDraft?.ownerIds?.length?webhookDraft.ownerIds:['*'],eventTypes:defaults.filter(type=>type!=='collection.changed')};openSetup.add('integration-add-webhook');render();root.querySelector('#integration-webhook-form [name=url]')?.focus();return;}
  if(button.dataset.tokenPage){if(busy||button.disabled)return;if(button.dataset.tokenPage==='next'&&tokenNext){tokenPages[++tokenPage]=tokenNext;}else if(button.dataset.tokenPage==='previous'&&tokenPage>0)tokenPage--;void execute(async()=>{},'Credential history loaded.');return;}
  if(button.hasAttribute('data-secret-dismiss')){secret=null;render();return;}
  if(button.hasAttribute('data-secret-copy')){void navigator.clipboard.writeText(secret?.value??'').then(()=>notify('Value copied.')).catch(()=>notify('Select and copy the displayed value.'));return;}
  if(button.dataset.hookDeliveries){selected=button.dataset.hookDeliveries;void execute(async()=>{deliveries=await request(`/api/integrations/webhooks/${selected}/deliveries`);},'Delivery history loaded.');return;}
  if(button.dataset.hookToggle){const hook=hooks.find(w=>w.id===button.dataset.hookToggle);void execute(()=>request(`/api/integrations/webhooks/${hook.id}`,{enabled:!hook.enabled}),hook.enabled?'Webhook disabled.':'Webhook enabled.');return;}
  if(button.dataset.tokenRevoke){void execute(()=>request(`/api/integrations/tokens/${button.dataset.tokenRevoke}/revoke`,{}),'API credential revoked.');return;}
  if(button.dataset.deliveryResend)void execute(()=>request(`/api/integrations/deliveries/${button.dataset.deliveryResend}/resend`,{}),'Webhook queued for resend.');
 });
 return {load,render,reset,isBusy:()=>busy};
}
