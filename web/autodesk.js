export function autodeskCollectionUI({escape:e,time,table,pageSlice,viewState}) {
  const poolId=p=>JSON.stringify([p.poolType,p.poolKey]);
  function section(snapshot,hasResult) {
    return `<h3>Autodesk users and licenses</h3>${snapshot?`<p class="muted">${e(snapshot.teamName)} · ${e(snapshot.users.length)} users · ${e(snapshot.products.length)} license/service pools · ${e(snapshot.users.reduce((n,u)=>n+u.assignments.length,0))} assignment records. Verified ${e(time(snapshot.finishedAt))}. Stored observations may be stale.</p><label>Find users or products<input id="autodesk-search" type="search" autocomplete="off" placeholder="Name, email, role, product or pool key" value="${e(viewState().search)}"></label><div id="autodesk-results"></div>`:`<p class="muted">${hasResult?'Loading stored users and licenses…':'Upload and verify an Autodesk Manage session to collect this team’s users, assignments and license pools.'}</p>`}`;
  }
  function render(snapshot) {
    const target=document.getElementById('autodesk-results');if(!target||!snapshot)return;
    const term=viewState().search.trim().toLowerCase(),products=new Map(snapshot.products.map(p=>[poolId(p),p]));
    const label=a=>{const p=products.get(poolId(a));return p?(p.productName||p.productCode):`Unlisted pool: ${a.poolKey}`;};
    const users=snapshot.users.filter(u=>!term||[u.firstName,u.lastName,`${u.firstName} ${u.lastName}`,u.email,u.role,u.id,...u.assignments.flatMap(a=>[a.poolKey,label(a)])].some(v=>String(v).toLowerCase().includes(term)));
    const userPage=pageSlice('autodesk-users',users,25);
    const licenses=snapshot.products.filter(p=>!term||[p.poolKey,p.productCode,p.productName??''].some(v=>v.toLowerCase().includes(term))),productPage=pageSlice('autodesk-products',licenses,20);
    const userTable=table(['Name','Email','Role','Guest','Directory synced','Product assignments'],userPage.rows.map(u=>[
      e(`${u.firstName} ${u.lastName}`.trim()||'—'),e(u.email),e(u.role),u.guest?'Yes':'No',u.synced===null?'Unknown':u.synced?'Yes':'No',
      u.assignments.length?`<ul>${u.assignments.map(a=>`<li>${e(label(a))} <span class="muted">(${e(a.source)}${a.groupId?`, group ${e(a.groupId)}`:''})</span></li>`).join('')}</ul>`:'None reported'
    ]));
    const productTable=table(['Product','Code','Pool type','Purchased seats','Assigned seats','Subscriptions'],productPage.rows.map(p=>[
      e(p.productName??'Unknown'),e(p.productCode),e(p.poolType),e(p.purchased??'Unknown'),e(p.assigned??'Unknown'),
      `<details><summary>${e(p.subscriptions.length)} subscriptions</summary>${table(['Subscription ID','Seats','Starts','Ends','Hard end','Disabled'],p.subscriptions.map(s=>[s.id,s.seats??'Unknown',s.startDate??'Unknown',s.endDate??'Unknown',s.hardEndDate??'Unknown',s.disabled===null?'Unknown':s.disabled?'Yes':'No'].map(e)))}</details>`
    ]));
    target.innerHTML=`<h4>Users and assignments</h4>${userTable}${userPage.pager}<h4>License and service pools</h4><p class="muted">Seat counts come from Autodesk. Service pools may have no seat quantity. Subscription dates retain their source meaning.</p>${productTable}${productPage.pager}${snapshot.unlistedAssignmentPools.length?`<h4>Assignments without matching license details</h4><p class="muted">Autodesk returned these assignment pools on user records but omitted them from the team’s pool response. Their assignments are retained; product names and seat quantities are unavailable.</p>${table(['Pool key','Type','Users'],snapshot.unlistedAssignmentPools.map(p=>[e(p.poolKey),e(p.poolType),e(snapshot.users.filter(u=>u.assignments.some(a=>poolId(a)===poolId(p))).length)]))}`:''}`;
  }
  return {section,render};
}
