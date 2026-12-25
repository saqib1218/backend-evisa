const up = async (db) => {
  await db.query(`
    ALTER TABLE pending_applications
      ADD COLUMN IF NOT EXISTS whop_checkout_id VARCHAR(255);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_applications_whop_checkout
      ON pending_applications(whop_checkout_id) WHERE whop_checkout_id IS NOT NULL;
  `);

  await db.query(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS whop_payment_id VARCHAR(255);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_whop_payment
      ON payments(whop_payment_id) WHERE whop_payment_id IS NOT NULL;
  `);

  console.log("017 migration: Whop checkout/payment columns added");
};

const down = async (db) => {
  await db.query(`
    DROP INDEX IF EXISTS idx_payments_whop_payment;
    ALTER TABLE payments DROP COLUMN IF EXISTS whop_payment_id;

    DROP INDEX IF EXISTS idx_pending_applications_whop_checkout;
    ALTER TABLE pending_applications DROP COLUMN IF EXISTS whop_checkout_id;
  `);

  console.log("017 migration: rolled back (Whop columns removed)");
};

module.exports = { up, down };
