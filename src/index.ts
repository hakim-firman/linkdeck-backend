import type { Core } from '@strapi/strapi';

const CHECKOUT_PERMISSION_ACTION =
  'api::subscription.subscription.createCheckout';

export default {
  register() {},

  async bootstrap({ strapi }: { strapi: Core.Strapi }) {
    const role = await strapi.db
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'authenticated' } });

    if (!role) return;

    const existing = await strapi.db
      .query('plugin::users-permissions.permission')
      .findOne({
        where: { action: CHECKOUT_PERMISSION_ACTION, role: role.id },
      });

    if (!existing) {
      await strapi.db.query('plugin::users-permissions.permission').create({
        data: {
          action: CHECKOUT_PERMISSION_ACTION,
          role: role.id,
        },
      });
    }
  },
};
