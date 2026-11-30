const paths = {
  session: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 9v11"/>',
  runtime: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  overview: '<path d="M4 4v16h16M8 16v-4M12 16V8M16 16V5"/>',
  collections: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  actions: '<path d="m8 4 12 8-12 8V4Z"/>',
  sessions: '<path d="m10 13 4-4M8 15l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 9l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(0 0) scale(.96)"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16"/><rect x="7" y="4" width="3" height="4" rx="1" fill="var(--context)"/><rect x="14" y="10" width="3" height="4" rx="1" fill="var(--context)"/><rect x="8" y="16" width="3" height="4" rx="1" fill="var(--context)"/>',
  access: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  logs: '<path d="M5 3h14v18H5zM8 7h8M8 12h8M8 17h5"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
};
export const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name] ?? paths.session}</svg>`;

export function navigationUI({sessionUI, escape:e, human:h, getState, openRuntime, openSession, openWorkspace, selectSection}) {
  const $ = id => document.getElementById(id);
  // Move existing controllers' roots; their event handlers and permission checks stay intact.
  document.querySelector('header .connection').prepend($('worker'));
  $('rail-filters').append(document.querySelector('.session-filters'));
  $('rail-owners').append($('session-owners'));
  $('rail-utilities').append(document.querySelector('.workspace-nav'));
  document.querySelector('.rail-tools').prepend($('session-summary'));
  function closeRails() {
    $('dashboard').classList.remove('sessions-open', 'context-open');
    $('mobile-sessions').setAttribute('aria-expanded', 'false');
    $('mobile-context').setAttribute('aria-expanded', 'false');
  }
  for (const [button, name] of [['mobile-sessions','sessions'], ['mobile-context','context']]) {
    $(button).addEventListener('click', () => {
      const open = !$('dashboard').classList.contains(name+'-open');
      closeRails();
      $('dashboard').classList.toggle(name+'-open', open);
      $(button).setAttribute('aria-expanded', String(open));
    });
  }
  $('mobile-sessions-close').addEventListener('click',closeRails);
  document.addEventListener('keydown', event => { if(event.key==='Escape')closeRails(); });
  $('session-owners').addEventListener('click', event => {
    if(event.target.closest('[data-sm-owner]')) { openWorkspace('sessions'); closeRails(); }
  }, true);
  $('nav-connections').addEventListener('click',()=>{openWorkspace('connections');closeRails();});
  $('context-rail').addEventListener('click', async event => {
    const runtime = event.target.closest('[data-nav-runtime]');
    const section = event.target.closest('[data-nav-section]');
    const session = event.target.closest('[data-nav-session]');
    const tool = event.target.closest('[data-nav-tool]');
    if(runtime||section||session||tool)closeRails();
    if(runtime)await openRuntime(runtime.dataset.navRuntime);
    else if(section)await selectSection(section.dataset.navSection);
    else if(session)await openSession(session.dataset.navSession);
    else if(tool)await openSession(tool.dataset.owner,tool.dataset.navTool);
    render();
  });
  $('context-rail').addEventListener('keydown',event=>{
    if(!event.target.matches('[role=tab]')||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    const tabs=[...$('context-rail').querySelectorAll('[role=tab]')],i=tabs.indexOf(event.target);
    const next=event.key==='Home'?tabs[0]:event.key==='End'?tabs.at(-1):tabs[(i+(['ArrowUp','ArrowLeft'].includes(event.key)?-1:1)+tabs.length)%tabs.length];
    event.preventDefault();next.click();document.getElementById(next.id)?.focus();
  });
  $('breadcrumbs').addEventListener('click',async event=>{
    const b=event.target.closest('[data-crumb]');if(!b)return;
    closeRails();
    if(b.dataset.crumb==='runtimes')openWorkspace('runtimes');
    else if(b.dataset.crumb==='sessions')openWorkspace('sessions');
    else if(b.dataset.crumb==='session')await openSession(sessionUI.state().selected);
    else if(b.dataset.crumb==='runtime')await openRuntime(getState().selected);
  });
  function render() {
    const focused=document.activeElement?.closest('#context-rail button')?.id;
    const {workspace,overview,selected,section}=getState(),state=sessionUI.state();
    const owners=state.data?.owners??[],owner=owners.find(o=>o.kind+':'+o.id===state.selected);
    const runtime=overview?.runtimes.find(r=>r.id===selected);
    const related=owner?overview?.runtimes.filter(r=>owner.kind==='runtime'?r.id===owner.id:owners.some(o=>o.kind==='runtime'&&o.id===r.id&&o.recovery?.id===owner.id))??[]:[];
    const inRuntime=workspace==='runtimes'&&!!runtime;
    $('runtime-index').hidden=inRuntime;
    $('session-manager-detail').hidden=workspace!=='sessions'||!state.detail;
    $('connection-setup').hidden=workspace!=='connections';
    if(workspace==='connections')$('connection-setup').open=true;
    $('dashboard').classList.toggle('runtime-detail-open',inRuntime);
    const runtimeSections=[['overview','Insights'],['collections','Collections'],...(['lenovo','autodesk','bluebeam'].includes(runtime?.site)?[['actions','Actions']]:[]),['sessions','Sessions'],['access','Access tests'],['logs','Activity'],['settings','Settings']];
    let context=`<div class="context-heading"><h2>${e(owner?.label??'All sessions')}</h2><p>${e(owner?owner.current_session?h(owner.effective_health):'Not connected':'Select a session to inspect its runtimes.')}</p></div>`;
    if(inRuntime&&runtime.observation){
      context=`<div class="context-heading"><h2>${e(runtime.label)}</h2><p>Observed access test</p></div><p class="context-empty">Read-only progress from an external test runner. This report has no managed session or collection controls.</p>`;
    } else if(owner){
      context+=`<button id="context-session-insights" class="context-session ${workspace==='sessions'&&state.section==='overview'?'active':''}" data-nav-session="${e(state.selected)}" aria-current="${workspace==='sessions'&&state.section==='overview'?'page':'false'}" aria-controls="sm-panel-overview">${icon('session')}<span>Session insights</span></button><div class="context-label">Runtimes <span>${related.length}</span></div>`;
      context+=related.length?related.map(r=>`<button id="context-runtime-${e(r.id)}" class="context-runtime ${inRuntime&&selected===r.id?'current':''}" data-nav-runtime="${e(r.id)}" aria-label="Open ${e(r.label)}">${icon('runtime')}<span><strong>${e(r.label)}</strong><small><em>${e(h(r.tier))}</em> ${e(h(r.desired_state))}</small></span></button>${inRuntime&&selected===r.id&&!r.observation?`<div class="runtime-navigation" role="tablist" aria-label="Runtime sections" aria-orientation="vertical">${runtimeSections.map(([key,label])=>`<button role="tab" id="context-tab-${key}" aria-selected="${section===key}" aria-controls="runtime-panel-${key}" tabindex="${section===key?0:-1}" class="${section===key?'active':''}" data-nav-section="${key}">${icon(key)}<span>${label}</span></button>`).join('')}</div>`:''}`).join(''):'<p class="context-empty">No linked product runtimes are visible to your account.</p>';
      context+=`<div class="context-label session-tools-label">Session tools</div><div class="session-tools">${[['versions','Versions'],['recovery','Recovery'],['policy','Policy'],['observation','Observation'],['activity','Activity']].map(([key,label])=>`<button id="context-session-${key}" class="${workspace==='sessions'&&state.section===key?'active':''}" data-nav-tool="${key}" aria-current="${workspace==='sessions'&&state.section===key?'page':'false'}" aria-controls="sm-panel-${key}" data-owner="${e(state.selected)}">${icon(key==='versions'?'sessions':key==='activity'?'logs':key==='observation'?'access':'session')}<span>${label}</span></button>`).join('')}</div>`;
    } else context+='<p class="context-empty">Product sessions and shared logins appear in the Sessions column. All runtimes, including observed tests, are available in Runtimes.</p>';
    $('context-rail').innerHTML=context;
    const title=inRuntime&&runtime.observation?'Observed access test':inRuntime?(section==='overview'?'Runtime insights':runtimeSections.find(([key])=>key===section)?.[1]??'Runtime insights'):workspace==='sessions'?(state.section==='overview'?'Session insights':h(state.section)):workspace==='connections'?'Authentication connections':workspace==='integrations'?'Integrations':'All runtimes';
    $('page-title').textContent=title;
    $('page-subtitle').textContent=inRuntime?runtime.label:workspace==='sessions'?owner?.label??'Choose a session from the left.':'';
    $('breadcrumbs').innerHTML=`<button data-crumb="sessions">Sessions</button>${owner?`${icon('arrow')}<button data-crumb="session">${e(owner.label)}</button>`:''}${inRuntime?`${icon('arrow')}<button data-crumb="runtime">${e(runtime.label)}</button>${section!=='overview'?`${icon('arrow')}<span aria-current="page">${e(title)}</span>`:''}`:''}`;
    if(focused)document.getElementById(focused)?.focus({preventScroll:true});
    if(inRuntime&&runtime.observation)$('breadcrumbs').innerHTML=`<button data-crumb="runtimes">Runtimes</button>${icon('arrow')}<span aria-current="page">${e(runtime.label)}</span>`;
    if(workspace==='sessions')for(const key of ['overview','versions','recovery','policy','observation','activity'])$('sm-panel-'+key)?.setAttribute('aria-labelledby','context-session-'+(key==='overview'?'insights':key));
    // The context tabs replace the original runtime tab row, with panels named by visible tabs.
    if(inRuntime&&!runtime.observation)for(const [key]of runtimeSections)$('runtime-panel-'+key)?.setAttribute('aria-labelledby','context-tab-'+key);
  }
  return {render,closeRails};
}
