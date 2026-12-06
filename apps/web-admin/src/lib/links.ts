import type { Movement } from '@abos/contracts';

/** The page of the document behind a stock movement. */
export function sourceHref(type: Movement['sourceType'], id: string): string {
  switch (type) {
    case 'stock_adjustment':
      return `/inventory/adjustments/${id}`;
    case 'stock_count':
      return `/inventory/counts/${id}`;
    case 'stock_transfer':
      return `/inventory/transfers/${id}`;
    case 'goods_receipt':
      return `/procurement/receipts/${id}`;
    case 'purchase_return':
      return `/procurement/returns/${id}`;
    case 'sale':
      return `/pos/sales/${id}`;
    case 'sale_return':
      return `/pos/returns/${id}`;
    case 'livestock_treatment':
      return `/care/treatments/${id}`;
    case 'fry_feeding':
      return `/breeding/batches/${id}`;
    case 'service_job':
      return `/services/jobs/${id}`;
  }
}
