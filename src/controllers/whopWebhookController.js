const WhopService = require("../services/whopService");
const { ApplicationService } = require("../services");

const WhopWebhookController = {
  async handleWebhook(req, res) {
    const webhookId = req.headers["webhook-id"];
    const timestamp = req.headers["webhook-timestamp"];
    const signature = req.headers["webhook-signature"];

    try {
      // req.body must be the raw, unparsed request body (Buffer) for
      // signature verification to succeed.
      WhopService.verifyWebhookSignature(req.body, webhookId, timestamp, signature);
    } catch (err) {
      console.error("Whop webhook signature verification failed:", err.message);
      return res.status(400).json({ error: "Invalid signature" });
    }

    let event;
    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch {
      return res.status(400).json({ error: "Invalid payload" });
    }

    const paymentId = event?.data?.id;
    if (!paymentId) {
      return res.status(200).json({ received: true });
    }

    try {
      switch (event.type) {
        case "payment.succeeded": {
          // Never trust the webhook payload for status/amount — fetch the
          // payment from Whop and verify it.
          const payment = await WhopService.retrievePayment(paymentId);
          await ApplicationService.confirmWhopPayment(payment);
          break;
        }
        default:
          // Unhandled event types are acknowledged but ignored
          break;
      }

      return res.status(200).json({ received: true });
    } catch (err) {
      console.error(`Whop webhook: error processing event ${event.type}:`, err.message);
      // Return 500 so Whop retries; the pending-record claim prevents
      // duplicate side effects on retry.
      return res.status(500).json({ error: "Failed to process event" });
    }
  },
};

module.exports = WhopWebhookController;
