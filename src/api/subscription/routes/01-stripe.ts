export default {
  routes: [
    {
      method: 'POST',
      path: '/subscriptions/stripe/webhook',
      handler: 'subscription.stripeWebhook',
      config: {
        auth: false,
      },
    },
    {
      method: 'POST',
      path: '/subscriptions/checkout',
      handler: 'subscription.createCheckout',
    },
  ],
};
