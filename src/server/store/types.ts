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

/**
 * Files and personal coupons. Orders are not here: they are read and written only through `orders.ts`
 * (a coupon is redeemed inside insertOrder and issued inside issueReward).
 */
export interface OrderStore {
  putFile(path: string, data: Uint8Array | string, contentType: string): Promise<void>;
  getFile(path: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  getCoupon(code: string): Promise<RewardCoupon | null>;
}
