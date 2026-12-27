import type { OrderStatus } from '../lib/types';
import { getStatusStyle, getUserStatusStyle } from '../lib/utils';

export function OrderStatusLabel({ status }: { status: OrderStatus }) {
  const s = getStatusStyle(status);
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium rounded border whitespace-nowrap ${s.bg} ${s.text}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${s.dot}`} aria-hidden="true" />
      {status}
    </span>
  );
}

export function UserStatusLabel({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 text-xs font-medium rounded border whitespace-nowrap ${getUserStatusStyle(status)}`}>
      {status}
    </span>
  );
}
