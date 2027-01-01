// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Checkout shows the Stripe customer's email and doesn't let the buyer edit it.
// The customer is created once and reused, so after an account email change it
// has to be brought up to date before the session is created.

const stripeCustomers = new Map<string, { email?: string }>();
let emailShownAtCheckout: string | undefined;

vi.mock('@/libs/payment/stripe/server', () => ({
  getStripe: () => ({
    customers: {
      update: async (id: string, params: { email?: string }) => {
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
    user: { id: 'caller-id', email: 'new@example.com' },
    token: 'tok',
  }),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ single: async () => ({ data: { stripe_customer_id: 'cus_1' } }) }),
      }),
    }),
  }),
}));

import { POST } from '@/app/api/stripe/checkout/route';

beforeEach(() => {
  stripeCustomers.clear();
  emailShownAtCheckout = undefined;
});

describe('POST /api/stripe/checkout — customer email', () => {
  it('shows the current account email after the account email was changed', async () => {
    stripeCustomers.set('cus_1', { email: 'old@example.com' });

    const res = await POST(
      new NextRequest('https://web.readest.com/api/stripe/checkout', {
        method: 'POST',
        headers: { authorization: 'Bearer caller', origin: 'https://web.readest.com' },
        body: JSON.stringify({ priceId: 'price_1', planType: 'purchase' }),
      }),
    );

    expect(res.status).toBe(200);
    expect(emailShownAtCheckout).toBe('new@example.com');
  });
});
