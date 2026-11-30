import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lenovoOrders } from '../src/adapters/lenovo-orders.ts';
import { lenovoFixtureConfig as config, lenovoFixtureSnapshot } from './lenovo-fixtures.ts';

test('Lenovo order view preserves exact quantities, literal dates, components and explicit unknowns',()=>{
  const saved=lenovoFixtureSnapshot(1), result=lenovoOrders(saved,config), line=result.orders[0].lines[0];
  assert.equal(result.orders[0].orderId,'900719925474099100');assert.equal(line.quantity,'2.125');
  assert.equal(line.shippedQuantity,null);assert.equal(line.estimatedShipDate,'2026-10-27');
  assert.equal(line.shipments![0].estimatedArrivalDate,null);assert.equal(line.shipments![0].arrivalYearMissing,true);assert.equal(line.shipments![0].deliveredDate,null);
  assert.equal(result.orders[0].lines[1].relation,'component');assert.deepEqual(result.orders[0].lines[1].shipments,[]);
});
test('Lenovo order view excludes extra fields and prevents unreviewed tracking links',()=>{
  const saved=lenovoFixtureSnapshot(1), shipment=saved.orders[0].lines[0].shipments![0];
  Object.assign(saved,{secret:'must-not-expose'});Object.assign(saved.orders[0],{address:'must-not-expose'});Object.assign(shipment,{secret:'must-not-expose'});
  shipment.trackingLink.url='javascript:alert(1)';
  let view=lenovoOrders(saved,config);assert.ok(!JSON.stringify(view).includes('must-not-expose'));assert.ok(!JSON.stringify(view).includes('accountBinding'));assert.equal(view.orders[0].lines[0].shipments![0].trackingLink.url,null);
  shipment.trackingLink.url='https://wwwapps.ups.com/WebTracking/track?trackNums=OTHER123';view=lenovoOrders(saved,config);assert.equal(view.orders[0].lines[0].shipments![0].trackingLink.url,null);
});
test('Lenovo order view rejects wrong account and incomplete accepted snapshots',()=>{
  const saved=lenovoFixtureSnapshot(1);assert.throws(()=>lenovoOrders(saved,{...config,customerId:'another-account'}),/account_mismatch/);
  saved.coverage.ordersCollected=2;assert.throws(()=>lenovoOrders(saved,config),/incomplete_scope/);
});
