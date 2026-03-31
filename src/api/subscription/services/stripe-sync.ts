import type { Core } from '@strapi/strapi';
import type Stripe from 'stripe';
import { getStripe } from '../../../lib/stripe';

export type SubscriptionStatusAttr =
  | 'active'
  | 'canceled'
  | 'past_due'
  | 'trialing';

function mapStripeStatus(status: Stripe.Subscription.Status): SubscriptionStatusAttr {
  switch (status) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'past_due':
      return 'past_due';
    case 'canceled':
      return 'canceled';
    case 'unpaid':
    case 'paused':
      return 'past_due';
    case 'incomplete':
    case 'incomplete_expired':
      return 'past_due';
    default:
      return 'past_due';
  }
}

function getCustomerId(sub: Stripe.Subscription): string {
  const c = sub.customer;
  if (typeof c === 'string') return c;
  return c.id;
}

async function getUserDocumentId(strapi: Core.Strapi, userId: number) {
  const user = await strapi.db.query('plugin::users-permissions.user').findOne({
    where: { id: userId },
  });
  return user?.documentId ?? null;
}

async function setUserTier(strapi: Core.Strapi, userId: number, tier: 'free' | 'pro') {
  const documentId = await getUserDocumentId(strapi, userId);
  if (!documentId) return;
  await strapi.documents('plugin::users-permissions.user').update({
    documentId,
    data: { tier },
  });
}

export async function syncSubscription(strapi: Core.Strapi, sub: Stripe.Subscription) {
  const stripe = getStripe();
  const full = await stripe.subscriptions.retrieve(sub.id);
  const firstItem = full.items.data[0];
  const periodStart = firstItem
    ? new Date(firstItem.current_period_start * 1000)
    : new Date(full.start_date * 1000);
  const periodEnd = firstItem
    ? new Date(firstItem.current_period_end * 1000)
    : new Date(full.start_date * 1000);

  const meta = full.metadata?.strapi_user_id;
  if (!meta) {
    strapi.log.warn('Stripe subscription missing metadata strapi_user_id');
    return;
  }
  const userId = parseInt(meta, 10);
  if (Number.isNaN(userId)) {
    strapi.log.warn('Invalid strapi_user_id in subscription metadata');
    return;
  }

  const stripeCustomerId = getCustomerId(full);
  const mappedStatus = mapStripeStatus(full.status);
  const isPro = mappedStatus === 'active' || mappedStatus === 'trialing';

  const ownerDocumentId = await getUserDocumentId(strapi, userId);
  if (!ownerDocumentId) {
    strapi.log.warn(`No Strapi user for id ${userId}`);
    return;
  }

  const existing = await strapi.documents('api::subscription.subscription').findFirst({
    filters: {
      stripe_subscription_id: { $eq: full.id },
    },
  });

  const payload = {
    stripe_customer_id: stripeCustomerId,
    stripe_subscription_id: full.id,
    subscription_status: mappedStatus,
    current_period_start: periodStart,
    current_period_end: periodEnd,
    owner: { documentId: ownerDocumentId },
  };

  if (existing) {
    await strapi.documents('api::subscription.subscription').update({
      documentId: existing.documentId,
      data: payload,
      status: 'published',
    });
  } else {
    await strapi.documents('api::subscription.subscription').create({
      data: payload,
      status: 'published',
    });
  }

  await setUserTier(strapi, userId, isPro ? 'pro' : 'free');
}

export async function removeSubscription(strapi: Core.Strapi, sub: Stripe.Subscription) {
  const meta = sub.metadata?.strapi_user_id;
  const userId = meta ? parseInt(meta, 10) : NaN;

  const existing = await strapi.documents('api::subscription.subscription').findFirst({
    filters: {
      stripe_subscription_id: { $eq: sub.id },
    },
  });

  if (existing) {
    await strapi.documents('api::subscription.subscription').update({
      documentId: existing.documentId,
      data: {
        subscription_status: 'canceled',
      },
      status: 'published',
    });
  }

  if (!Number.isNaN(userId)) {
    await setUserTier(strapi, userId, 'free');
  }
}

export async function handleCheckoutSessionCompleted(
  strapi: Core.Strapi,
  session: Stripe.Checkout.Session
) {
  const stripe = getStripe();
  const subId =
    typeof session.subscription === 'string'
      ? session.subscription
      : session.subscription?.id;

  if (!subId) return;

  const stripeSub = await stripe.subscriptions.retrieve(subId);
  await syncSubscription(strapi, stripeSub);
}
