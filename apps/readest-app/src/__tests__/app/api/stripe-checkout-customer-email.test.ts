// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Checkout shows the Stripe customer's email and doesn't let the buyer edit it.
// The customer is created once and reused, and an access token keeps the email
// it was issued with until it expires, so neither follows an account email
// change. Here the account is already on the new address and the token isn't.

const stripeCustomers = new Map<string, { email?: string }>();
let savedCustomerId: string | undefined;
let emailShownAtCheckout: string | undefined;

vi.mock('@/libs/payment/stripe/server', () => ({
  getStripe: () => ({
    customers: {
      create: async ({ email }: { email?: string }) => {
        stripeCustomers.set('cus_new', { email });
        return { id: 'cus_new' };
      },
      update: async (id: string, params: { email?: string }) => {
        await Promise.resolve();
        stripeCustomers.set(id, { ...stripeCustomers.get(id), ...params });
      },
    },
    checkout: {
      sessions: {
        create: async ({ customer }: { customer: string }) => {
          emailShownAtCheckout = stripeCustomers.get(customer)?.email;
          return { id: 'cs_test_1', url: null, client_secret: 'cs_test_1_secret' };
        },
      },
    },
  }),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({
    user: { id: 'caller-id', email: 'old@example.com' },
    token: 'tok',
  }),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: { id, email: 'new@example.com' } } }),
      },
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: savedCustomerId ? { stripe_customer_id: savedCustomerId } : null,
          }),
        }),
      }),
      insert: async () => ({ error: null }),
    }),
  }),
}));

import { POST } from '@/app/api/stripe/checkout/route';

const openCheckout = () =>
  POST(
    new NextRequest('https://web.readest.com/api/stripe/checkout', {
      method: 'POST',
      headers: { authorization: 'Bearer caller', origin: 'https://web.readest.com' },
      body: JSON.stringify({ priceId: 'price_1', planType: 'purchase' }),
    }),
  );

beforeEach(() => {
  stripeCustomers.clear();
  savedCustomerId = undefined;
  emailShownAtCheckout = undefined;
});

describe('POST /api/stripe/checkout — customer email', () => {
  it('shows the current account email on a customer saved with the old one', async () => {
    savedCustomerId = 'cus_1';
    stripeCustomers.set('cus_1', { email: 'old@example.com' });

    const res = await openCheckout();

    expect(res.status).toBe(200);
    expect(emailShownAtCheckout).toBe('new@example.com');
  });

  it('shows the current account email at the first checkout', async () => {
    const res = await openCheckout();

    expect(res.status).toBe(200);
    expect(emailShownAtCheckout).toBe('new@example.com');
  });
});
