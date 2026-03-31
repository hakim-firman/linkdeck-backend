/**
 * subscription controller — core REST + Stripe checkout & webhook
 */

import type { Core } from '@strapi/strapi';
import { factories } from '@strapi/strapi';
import type Stripe from 'stripe';
import { getStripe } from '../../../lib/stripe';
import * as stripeSync from '../services/stripe-sync';

const UNPARSED = Symbol.for('unparsedBody');

export default factories.createCoreController(
  'api::subscription.subscription',
  ({ strapi }: { strapi: Core.Strapi }) => ({
    async createCheckout(ctx) {
      const user = ctx.state.user;
      if (!user) {
        return ctx.unauthorized();
      }

      const priceId = process.env.STRIPE_PRICE_ID;
      if (!priceId) {
        return ctx.badRequest('STRIPE_PRICE_ID is not configured');
      }

      const body = ctx.request.body as {
        successUrl?: string;
        cancelUrl?: string;
      } | null;

      const successUrl =
        (body?.successUrl && String(body.successUrl).trim()) ||
        process.env.STRIPE_CHECKOUT_SUCCESS_URL;
      const cancelUrl =
        (body?.cancelUrl && String(body.cancelUrl).trim()) ||
        process.env.STRIPE_CHECKOUT_CANCEL_URL;

      if (!successUrl || !cancelUrl) {
        return ctx.badRequest(
          'Provide successUrl and cancelUrl in the JSON body, or set STRIPE_CHECKOUT_SUCCESS_URL and STRIPE_CHECKOUT_CANCEL_URL in Strapi .env'
        );
      }

      if (!successUrl.includes('{CHECKOUT_SESSION_ID}')) {
        return ctx.badRequest(
          'successUrl must include the literal substring {CHECKOUT_SESSION_ID} (Stripe replaces it after checkout)'
        );
      }

      const stripe = getStripe();

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference_id: String(user.id),
        metadata: {
          strapi_user_id: String(user.id),
        },
        subscription_data: {
          metadata: {
            strapi_user_id: String(user.id),
          },
        },
      });

      return { url: session.url };
    },

    async stripeWebhook(ctx) {
      const stripe = getStripe();
      const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
      if (!webhookSecret) {
        return ctx.badRequest('STRIPE_WEBHOOK_SECRET is not configured');
      }

      const signature = ctx.request.headers['stripe-signature'];
      if (!signature || typeof signature !== 'string') {
        return ctx.badRequest('Missing stripe-signature header');
      }
      const unparsed = (ctx.request.body as Record<symbol, string | Buffer | undefined>)[
        UNPARSED
      ];
      const rawPayload =
        typeof unparsed === 'string' || Buffer.isBuffer(unparsed)
          ? unparsed
          : null;
      if (rawPayload === null) {
        strapi.log.error(
          'Stripe webhook: unparsed body missing. Set includeUnparsed: true on strapi::body in config/middlewares.ts'
        );
        return ctx.badRequest('Invalid body');
      }

      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(
          rawPayload,
          signature,
          webhookSecret
        );
      } catch (err) {
        strapi.log.error('Stripe webhook signature verification failed', err);
        return ctx.badRequest('Webhook signature verification failed');
      }

      try {
        switch (event.type) {
          case 'checkout.session.completed': {
            const session = event.data.object as Stripe.Checkout.Session;
            await stripeSync.handleCheckoutSessionCompleted(strapi, session);
            break;
          }
          case 'customer.subscription.updated':
          case 'customer.subscription.created': {
            const sub = event.data.object as Stripe.Subscription;
            await stripeSync.syncSubscription(strapi, sub);
            break;
          }
          case 'customer.subscription.deleted': {
            const sub = event.data.object as Stripe.Subscription;
            await stripeSync.removeSubscription(strapi, sub);
            break;
          }
          default:
            break;
        }
      } catch (e) {
        strapi.log.error('Stripe webhook handler error', e);
        throw e;
      }

      ctx.status = 200;
      return { received: true };
    },
  })
);
