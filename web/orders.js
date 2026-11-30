export function orderCollectionUI({escape,time,table,pageSlice,viewState}) {
  const fact = value => escape(value ?? 'Unknown');
  // Supplier calendar dates stay literal, with no browser timezone conversion.
  const facts = rows => `<dl class="order-facts">${rows.map(([label,value])=>`<div><dt>${escape(label)}</dt><dd>${fact(value)}</dd></div>`).join('')}</dl>`;
  function section(snapshot,hasResult) {
    return `<h3>Orders</h3><p class="muted">${snapshot?`Last complete collection: ${escape(time(snapshot.finishedAt))}. ${snapshot.orders.length} orders · ${snapshot.orders.reduce((n,o)=>n+o.lines.length,0)} line items. Placed ${escape(snapshot.scope.dateFrom)} through ${escape(snapshot.scope.dateTo)} (${escape(snapshot.scope.timezone)}).` : hasResult?'Loading stored orders…':'No accepted order collection yet. Connect a session and complete verification to collect orders.'}</p>${snapshot?`<p class="muted">Dates and shipment updates are reported by Lenovo. Expand an order and its items to see details. Unknown dates remain unknown; carrier tracking opens separately.</p><label for="order-search">Find an order or item</label><input id="order-search" type="search" placeholder="Order number, product, description, status or tracking number" autocomplete="off" value="${escape(viewState().search)}"><div id="order-results"></div>`:''}`;
  }
  function lineDetails(line) {
    const state=viewState(),kind={item:'Item',component:'Component',split:'Split item'}[line.relation]??line.relation;
    const shipments=line.shipments===null?'<p class="muted">Shipment information is unknown.</p>':!line.shipments.length?'<p class="muted">No shipment records provided by Lenovo.</p>':table(['Carrier','Tracking','Quantity','Estimated arrival','Delivered','Delayed','Delivery number'],line.shipments.map(s=>[
      fact(s.carrier),s.trackingLink.status==='available'?`<a href="${escape(s.trackingLink.url)}" target="_blank" rel="noopener noreferrer">${escape(s.trackingNumber)} · UPS tracking</a>`:fact(s.trackingNumber),fact(s.quantity),
      escape(s.estimatedArrivalDate??(s.estimatedArrivalLabel?`${s.estimatedArrivalLabel}${s.arrivalYearMissing?' (year not supplied)':''}`:'Unknown')),fact(s.deliveredDate),s.delayed===null?'Unknown':s.delayed?'Yes':'No',fact(s.sourceDeliveryNumber)
    ]));
    return `<details class="order-line" data-order-line="${escape(line.key)}" ${state.openLines.has(line.key)?'open':''}><summary><span>${escape(line.partNumber)} · ${escape(line.description)}</span><span class="muted">${escape(kind)} · Quantity ${escape(line.quantity)}</span></summary>${facts([
      ['Line',line.lineNo],['Parent line',line.parentKey?line.parentLineNo??'Unknown': 'None'],['Status',line.status.label??line.status.code],['Ordered quantity',line.quantity],['Shipped quantity',line.shippedQuantity],['Cancelled quantity',line.cancelledQuantity],
      ['Estimated ship date',line.estimatedShipDate],['Estimated delivery date',line.estimatedDeliveryDate],['Carrier-reported date (meaning unverified)',line.carrierReportedDate]
    ])}<h4>Shipment records</h4>${shipments}</details>`;
  }
  function render(snapshot) {
    const target=document.getElementById('order-results');if(!target||!snapshot)return;
    const state=viewState(),term=state.search.trim().toLowerCase();
    const orders=snapshot.orders.filter(o=>!term||[o.orderNumber,o.orderId,o.sourceStatus,o.placedDate,...o.lines.flatMap(l=>[l.partNumber,l.description,l.status.label,l.status.code,...(l.shipments??[]).flatMap(s=>[s.trackingNumber,s.carrier,s.sourceDeliveryNumber])])].some(v=>typeof v==='string'&&v.toLowerCase().includes(term)))
      .sort((a,b)=>b.placedDate.localeCompare(a.placedDate)||a.orderNumber.localeCompare(b.orderNumber));
    const page=pageSlice('orders',orders,20);
    target.innerHTML=(orders.length?table(['Order number','Placed date','Order status code','Items and shipments'],page.rows.map(o=>[
      escape(o.orderNumber),escape(o.placedDate),escape(o.sourceStatus),`<details class="order-details" data-order-id="${escape(o.orderId)}" ${state.openOrders.has(o.orderId)?'open':''}><summary>View ${o.lines.length} line items</summary>${o.lines.map(l=>lineDetails({...l,parentLineNo:o.lines.find(parent=>parent.key===l.parentKey)?.lineNo})).join('')}</details>`
    ])):`<p class="empty">${snapshot.orders.length?'No matching orders.':'No orders in this collection’s date range.'}</p>`)+page.pager;
    const orderTable=target.querySelector(':scope > .tablewrap > table');
    if(orderTable){
      orderTable.classList.add('order-table');
      for(const row of orderTable.tBodies[0].rows)for(const [i,cell]of [...row.cells].entries())cell.dataset.label=['Order number','Placed date','Order status code','Items and shipments'][i];
    }
  }
  const scrollKey = element => element.closest('[data-order-line]')?.dataset.orderLine??'orders';
  function captureScroll(){return new Map([...document.querySelectorAll('#order-results .tablewrap')].map(el=>[scrollKey(el),[el.scrollLeft,el.scrollTop]]));}
  function restoreScroll(saved){for(const el of document.querySelectorAll('#order-results .tablewrap')){const value=saved.get(scrollKey(el));if(value){el.scrollLeft=value[0];el.scrollTop=value[1];}}}
  return {section,render,captureScroll,restoreScroll};
}
