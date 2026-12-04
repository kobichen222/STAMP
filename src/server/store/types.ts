import type { Order, OrderStatus } from '../orders/types';

export interface ListOptions {
  status?: OrderStatus[];
  q?: string;
  limit?: number;
}

/** Personal one-time discount code (e.g. the 7% next-order reward). */
export interface RewardCoupon {
  code: string;
  pct: number;
  orderId: string;
  phone?: string;
  email?: string;
  createdAt: string;
  usedAt?: string;
  usedOrderId?: string;
}

export interface DeletedOrder {
  order: Order;
  deletedAt: string;
  by: string;
}

export interface OrderStore {
  findByIdempotencyKey(key: string): Promise<Order | null>;
  getOrder(id: string): Promise<Order | null>;
  listOrders(opts?: ListOptions): Promise<Order[]>;
  saveOrder(order: Order): Promise<void>;
  /** Move an order to the recycle bin (restorable). */
  deleteOrder(id: string, by: string): Promise<void>;
  listDeleted(limit?: number): Promise<DeletedOrder[]>;
  restoreDeleted(id: string): Promise<Order | null>;
  purgeDeleted(id: string): Promise<void>;
  putFile(path: string, data: Uint8Array | string, contentType: string): Promise<void>;
  getFile(path: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  getCoupon(code: string): Promise<RewardCoupon | null>;
  saveCoupon(c: RewardCoupon): Promise<void>;
}
