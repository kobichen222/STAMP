import { describe, expect, it } from 'vitest';
import { compareOrders } from '@/server/store/order-compare';

const doc = () => ({
  id: 'ORD-1',
  createdAt: '2026-11-01T08:00:00.000Z',
  total: 100,
  urgent: false,
  items: [{ id: '1', unitPrice: 33.335, design: { elements: [{ text: 'א' }], nested: { a: null } } }],
  notificationsSent: ['a', 'b', 'a'],
  audit: [{ at: '2026-11-01T08:00:00.000Z', action: 'created' }],
});

describe('compareOrders', () => {
  it('a document equals its own copy', () => {
    expect(compareOrders(doc(), doc())).toEqual([]);
  });

  it('ignores version, deletedAt, deletedBy and items[].rev on the table side', () => {
    const t = { ...doc(), version: 7, deletedAt: '2026-11-02T00:00:00.000Z', deletedBy: 'x', items: [{ ...doc().items[0], rev: 3 }] };
    expect(compareOrders(doc(), t)).toEqual([]);
  });

  it('an absent key equals null, and urgent:false equals absent', () => {
    const t: Record<string, unknown> = { ...doc(), couponCode: null };
    delete t.urgent;
    expect(compareOrders(doc(), t)).toEqual([]);
    expect(compareOrders({ ...doc(), urgent: true }, t)).toEqual([{ path: 'urgent', data: true, tables: null }]);
  });

  it('compares timestamps as instants', () => {
    const t = { ...doc(), createdAt: '2026-11-01T10:00:00+02:00' };
    expect(compareOrders(doc(), t)).toEqual([]);
    expect(compareOrders(doc(), { ...doc(), createdAt: '2026-11-01T08:00:01.000Z' })).toHaveLength(1);
  });

  it('money has a tolerance of 0.005', () => {
    const t = doc();
    t.items[0].unitPrice = 33.34;
    expect(compareOrders(doc(), t)).toEqual([]);
    t.items[0].unitPrice = 33.35;
    expect(compareOrders(doc(), t)).toEqual([{ path: 'items[0].unitPrice', data: 33.335, tables: 33.35 }]);
  });

  it('notificationsSent compares as a set', () => {
    expect(compareOrders(doc(), { ...doc(), notificationsSent: ['b', 'a'] })).toEqual([]);
    expect(compareOrders(doc(), { ...doc(), notificationsSent: ['a'] })).toHaveLength(1);
  });

  it('the design is compared strictly, deep inside', () => {
    const t = doc();
    t.items[0].design.elements[0].text = 'ב';
    expect(compareOrders(doc(), t)).toEqual([{ path: 'items[0].design.elements[0].text', data: 'א', tables: 'ב' }]);
    const u = doc();
    u.items[0].design.elements.push({ text: 'ג' });
    expect(compareOrders(doc(), u)[0].path).toBe('items[0].design.elements');
  });

  it('a type change is a difference ("45" is not 45)', () => {
    expect(compareOrders({ total: '45' }, { total: 45 })).toHaveLength(1);
  });

  it('skips the unmapped paths', () => {
    const d = { ...doc(), oldField: 'x', items: [{ ...doc().items[0], legacy: 1 }] };
    expect(compareOrders(d, doc(), ['oldField', 'items[0].legacy'])).toEqual([]);
    expect(compareOrders(d, doc())).toHaveLength(2);
  });

  it('stops at the limit', () => {
    const a = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
    expect(compareOrders(a, {})).toHaveLength(50);
    expect(compareOrders(a, {}, [], 10)).toHaveLength(10);
  });
});
