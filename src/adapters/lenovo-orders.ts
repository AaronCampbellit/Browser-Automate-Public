import { array, digest, identifier, object, quantity, sourceDate, text } from '../model.ts';
import { requireThat } from '../errors.ts';
import { trackingLink } from '../tracking.ts';
import type { Config } from '../config.ts';

// Read only accepted observations. Project fields explicitly rather than returning
// the encrypted document, account binding, configuration or session material.
export function lenovoOrders(value: unknown, config: Config) {
  const saved = object(value), scope = object(saved.scope), coverage = object(saved.coverage);
  requireThat(saved.schemaVersion === 'lenovo_orders.v1' && coverage.complete === true);
  requireThat(saved.accountBinding === digest(['lenovo_pro_us', config.customerId]), 'account_mismatch');
  requireThat(scope.kind === 'placed_date' && scope.days === 90 && scope.timezone === config.timezone);
  const dateFrom = sourceDate(scope.dateFrom), dateTo = sourceDate(scope.dateTo);
  requireThat(dateFrom && dateTo && dateFrom <= dateTo);
  const startedAt = text(saved.startedAt)!, finishedAt = text(saved.finishedAt)!;
  requireThat(Number.isFinite(Date.parse(startedAt)) && Date.parse(finishedAt) >= Date.parse(startedAt));
  const orders = array(saved.orders, config.maxOrders).map(value => {
    const order = object(value), placedDate = sourceDate(order.placedDate);
    requireThat(placedDate && placedDate >= dateFrom && placedDate <= dateTo);
    const lines = array(order.lines).map(value => {
      const line = object(value), status = object(line.status);
      requireThat(['item', 'component', 'split'].includes(String(line.relation)));
      const shipments = line.shipments == null ? null : array(line.shipments).map(value => {
        const shipment = object(value), carrier = text(shipment.carrier, true), trackingNumber = text(shipment.trackingNumber, true);
        const link = shipment.trackingLink == null ? null : object(shipment.trackingLink);
        // Reapply the reviewed carrier policy before exposing a clickable URL.
        const safeLink = trackingLink(link?.url, trackingNumber, carrier);
        requireThat(shipment.delayed == null || typeof shipment.delayed === 'boolean');
        return {
          sourceDeliveryNumber: text(shipment.sourceDeliveryNumber, true), carrier, trackingNumber,
          trackingLink: safeLink, quantity: quantity(shipment.quantity, true),
          estimatedArrivalDate: sourceDate(shipment.estimatedArrivalDate), estimatedArrivalLabel: text(shipment.estimatedArrivalLabel, true),
          arrivalYearMissing: shipment.arrivalYearMissing === true, deliveredDate: sourceDate(shipment.deliveredDate), delayed: shipment.delayed ?? null
        };
      });
      return {
        key: text(line.key)!, parentKey: text(line.parentKey, true), relation: String(line.relation),
        sourceItemId: identifier(line.sourceItemId), itemNo: identifier(line.itemNo), lineNo: identifier(line.lineNo),
        partNumber: text(line.partNumber)!, description: text(line.description, false, 2000)!, quantity: quantity(line.quantity)!,
        shippedQuantity: quantity(line.shippedQuantity, true), cancelledQuantity: quantity(line.cancelledQuantity, true),
        status: { code: text(status.code, true), label: text(status.label, true) },
        estimatedDeliveryDate: sourceDate(line.estimatedDeliveryDate), estimatedShipDate: sourceDate(line.estimatedShipDate),
        carrierReportedDate: sourceDate(line.carrierReportedDate), shipments
      };
    });
    return { orderId: identifier(order.orderId), orderNumber: identifier(order.orderNumber), placedDate, sourceStatus: identifier(order.sourceStatus), lines };
  });
  requireThat(coverage.ordersCollected === orders.length && new Set(orders.map(o => o.orderId)).size === orders.length, 'incomplete_scope');
  return { schemaVersion: 'lenovo_orders.v1', startedAt, finishedAt, complete: true,
    scope: { kind: 'placed_date', dateFrom, dateTo, days: 90, timezone: config.timezone }, orders };
}
