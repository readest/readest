import Stripe from 'stripe';
import { UserPlan } from '@/types/quota';
import { GiftTier } from '@/types/gift';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { PaymentStatus, StripePaymentData, StripeProductMetadata } from '@/types/payment';
import { updateUserStorage } from '../storage';
import { resolveUserPlan } from '../entitlements';
import { activateGiftCard, revokeGiftCardForPayment } from '../gift/server';

let stripe: Stripe | null;

export const getStripe = () => {
  if (!stripe) {
    const stripeSecretKey =
      process.env.NODE_ENV === 'production'
        ? process.env['STRIPE_SECRET_KEY']
        : process.env['STRIPE_SECRET_KEY_DEV'];
    stripe = new Stripe(stripeSecretKey!, {
      httpClient: Stripe.createFetchHttpClient(),
    });
  }
  return stripe;
};

// A user can hold several subscriptions at once (e.g. right after upgrading
// Plus -> Pro, before the old Plus subscription is cancelled). Rank the plans
// so we can always reflect the highest one on the account.
const PLAN_RANK: Record<UserPlan, number> = {
  free: 0,
  purchase: 0,
  plus: 1,
  pro: 2,
};

const getSubscriptionPlan = (subscription: Stripe.Subscription): UserPlan => {
  const product = subscription.items.data[0]?.price.product as
    | (Stripe.Product & { metadata: StripeProductMetadata })
    | undefined;
  return product?.metadata?.plan || 'free';
};

// Switching plans bills the difference at once. Paid by bank debit (ACH), that
// payment stays `processing` for days and Stripe marks the subscription
// `past_due` until it clears, while a new subscription paid the same way is
// `active` from the start. Keep the plan while the payment is in flight;
// `invoice.paid` or `invoice.payment_failed` resolves it again once it settles.
const isLatestPaymentProcessing = async (stripe: Stripe, sub: Stripe.Subscription) => {
  const invoice = sub.latest_invoice;
  if (!invoice || typeof invoice === 'string') return false;
  const intents = (invoice.payments?.data ?? [])
    .filter((p) => p.status === 'open')
    .flatMap((p) => p.payment.payment_intent ?? []);
  const statuses = await Promise.all(
    intents.map(async (pi) =>
      typeof pi === 'string' ? (await stripe.paymentIntents.retrieve(pi)).status : pi.status,
    ),
  );
  return statuses.includes('processing');
};

const isEntitledSubscription = async (stripe: Stripe, sub: Stripe.Subscription) =>
  ['active', 'trialing'].includes(sub.status) ||
  (sub.status === 'past_due' && (await isLatestPaymentProcessing(stripe, sub)));

/**
 * Resolve the highest plan among a customer's currently active (or trialing)
 * Stripe subscriptions, counting a past_due one whose payment is still
 * processing. Returns `'free'` when none are entitled. This keeps the
 * `plans` table correct regardless of the order in which subscription webhooks
 * arrive when multiple subscriptions overlap.
 */
export const getHighestActivePlan = async (
  stripe: Stripe,
  customerId: string,
): Promise<UserPlan> => {
  const { data: subscriptions } = await stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 100,
    expand: ['data.latest_invoice.payments'],
  });
  const entitled = await Promise.all(
    subscriptions.map((sub) => isEntitledSubscription(stripe, sub)),
  );
  const activeSubscriptions = subscriptions.filter((_, i) => entitled[i]);
  const plans = await Promise.all(
    activeSubscriptions.map(async (sub) => {
      const detailed = await stripe.subscriptions.retrieve(sub.id, {
        expand: ['items.data.price.product'],
      });
      return getSubscriptionPlan(detailed);
    }),
  );
  return plans.reduce<UserPlan>(
    (highest, plan) => (PLAN_RANK[plan] > PLAN_RANK[highest] ? plan : highest),
    'free',
  );
};

export const createOrUpdateSubscription = async (
  userId: string,
  customerId: string,
  subscriptionId: string,
) => {
  const stripe = getStripe();
  const supabase = createSupabaseAdminClient();

  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const subscriptionItem = subscription.items.data[0]!;
  const priceId = subscriptionItem.price.id;

  try {
    const { data: existingSubscription } = await supabase
      .from('subscriptions')
      .select('*')
      .eq('stripe_subscription_id', subscriptionId)
      .single();

    const period_start = new Date(subscriptionItem.current_period_start * 1000).toISOString();
    const period_end = new Date(subscriptionItem.current_period_end * 1000).toISOString();
    if (existingSubscription) {
      await supabase
        .from('subscriptions')
        .update({
          status: subscription.status,
          current_period_start: period_start,
          current_period_end: period_end,
        })
        .eq('id', existingSubscription.id);
    } else {
      await supabase.from('subscriptions').insert({
        user_id: userId,
        stripe_customer_id: customerId,
        stripe_subscription_id: subscriptionId,
        stripe_price_id: priceId,
        status: subscription.status,
        current_period_start: period_start,
        current_period_end: period_end,
        created_at: new Date().toISOString(),
      });
    }
  } catch (error) {
    console.error('Error checking existing subscription:', error);
  }

  // Across every provider, not just Stripe: this user may also hold a Google
  // Play or App Store subscription that must not be cancelled out from here.
  const plan = await resolveUserPlan(userId, { stripeCustomerId: customerId });
  await supabase
    .from('plans')
    .update({
      plan,
      status: subscription.status,
    })
    .eq('id', userId);
};

export const COMPLETED_PAYMENT_STATUSES: PaymentStatus[] = ['completed', 'succeeded'];

export const createOrUpdatePayment = async (
  userId: string,
  customerId: string,
  checkoutSessionId: string,
) => {
  const stripe = getStripe();
  const supabase = createSupabaseAdminClient();

  const session = await stripe.checkout.sessions.retrieve(checkoutSessionId, {
    expand: ['line_items.data.price.product', 'payment_intent.latest_charge'],
  });

  if (!session.payment_intent) {
    throw new Error('No payment intent in checkout session');
  }

  const paymentIntent = session.payment_intent as Stripe.PaymentIntent;
  // A refunded intent stays `succeeded`; the refund is only on the charge.
  // Without this, re-running this for a refunded session restores the
  // entitlement.
  const refunded = (paymentIntent.latest_charge as Stripe.Charge | null)?.refunded;
  const status: PaymentStatus = refunded ? 'refunded' : (paymentIntent.status as PaymentStatus);
  const lineItem = session.line_items?.data[0];
  const product = lineItem?.price?.product as Stripe.Product & {
    metadata: { plan: UserPlan; storageGB: string; gift?: GiftTier };
  };
  const productMetadata = product?.metadata;

  try {
    const paymentData: Partial<StripePaymentData> = {
      user_id: userId,
      provider: 'stripe',
      stripe_customer_id: customerId,
      stripe_checkout_id: checkoutSessionId,
      stripe_payment_intent_id: paymentIntent.id,
      amount: paymentIntent.amount,
      currency: paymentIntent.currency,
      status,
      payment_method: paymentIntent.payment_method as string | null,
      product_id: product?.id,
      storage_gb: productMetadata?.storageGB ? parseInt(productMetadata.storageGB) : 0,
      metadata: product?.metadata,
    };

    const { error } = await supabase.from('payments').upsert(paymentData, {
      onConflict: 'stripe_payment_intent_id',
      ignoreDuplicates: false,
    });

    if (error) {
      throw error;
    }
    await updateUserStorage(userId);

    // A gift card follows its payment: active only while it is paid for. The
    // webhook and `/api/stripe/check` both land here, and activation is
    // idempotent on the payment intent.
    const gift = productMetadata?.gift;
    if (gift === 'plus' || gift === 'pro') {
      if (refunded) {
        await revokeGiftCardForPayment('stripe_payment_intent_id', paymentIntent.id);
      } else if (COMPLETED_PAYMENT_STATUSES.includes(status)) {
        await activateGiftCard({
          buyerId: userId,
          tier: gift,
          provider: 'stripe',
          column: 'stripe_payment_intent_id',
          paymentRef: paymentIntent.id,
          giftCardId: session.metadata?.['giftCardId'],
        });
      }
    }
  } catch (error) {
    console.error('Error creating or updating payment:', error);
    throw error;
  }
};
