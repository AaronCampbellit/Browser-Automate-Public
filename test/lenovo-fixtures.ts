import { parseConfig } from '../src/config.ts';
import { digest } from '../src/model.ts';
import type { Snapshot } from '../src/collector.ts';

export const lenovoFixtureConfig = parseConfig({schema:1,customerId:'invented-lenovo-customer',timezone:'America/Chicago'});
export const lenovoFixtureSession = () => ({schema:1,capturedAt:new Date().toISOString(),baseline:{customerId:lenovoFixtureConfig.customerId},locale:'en-US',timezone:'America/Chicago',storageState:{cookies:[],origins:[]},sessionStorage:{origin:'https://account.lenovo.com',values:{}}});
export function lenovoFixtureSnapshot(count=21): Snapshot {
  const at=new Date().toISOString();
  return {
    schemaVersion:'lenovo_orders.v1',connectorVersion:'0.3.0',origin:'live_private',accountBinding:digest(['lenovo_pro_us',lenovoFixtureConfig.customerId]),runId:crypto.randomUUID(),startedAt:at,finishedAt:at,
    scope:{kind:'placed_date',dateFrom:'2026-07-30',dateTo:'2026-10-27',days:90,timezone:'America/Chicago'},coverage:{complete:true,ordersListed:count,ordersCollected:count,listPages:1,listPasses:2},
    orders:Array.from({length:count},(_,i)=>({orderId:`900719925474099${100+i}`,orderNumber:`ORDER-${String(i).padStart(3,'0')}`,placedDate:'2026-10-20',sourceStatus:'50',linkedTrackingInformation:[],lines:[{
      key:`line-${i}`,parentKey:null,relation:'item',sourceItemId:`900719925474099${200+i}`,itemNo:'10',lineNo:'10',partNumber:`PART-${i}`,description:i===0?'<script>invented product</script>':'Invented computer',quantity:'2.125',shippedQuantity:null,cancelledQuantity:'0',status:{code:'20',label:'In progress'},physicalProduct:null,digitalProduct:null,
      estimatedDeliveryDate:'2026-10-29',estimatedShipDate:'2026-10-27',carrierReportedDate:null,
      shipments:[{key:`shipment-${i}`,sourceDeliveryNumber:`DELIVERY-${i}`,carrier:'UPS',trackingNumber:'1Z999AA10123456784',trackingLink:{status:'available',carrier:'UPS',url:'https://wwwapps.ups.com/WebTracking/track?track=yes&trackNums=1Z999AA10123456784'},quantity:'1',estimatedArrivalDate:null,estimatedArrivalLabel:'Get it by Thu. Oct 29',arrivalYearMissing:true,deliveredDate:null,delayed:null}]
    },...(i===0?[{key:'component-0',parentKey:'line-0',relation:'component' as const,sourceItemId:'30',itemNo:'30',lineNo:'30',partNumber:'SUPPORT',description:'Invented support service',quantity:'1',shippedQuantity:null,cancelledQuantity:null,status:{code:'60',label:'Fulfilled'},physicalProduct:null,digitalProduct:null,estimatedDeliveryDate:null,estimatedShipDate:null,carrierReportedDate:null,shipments:[]}]:[])]}))
  };
}
