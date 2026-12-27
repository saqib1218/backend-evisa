const crypto = require("crypto");
const config = require("../config");

const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

if (!config.whop.apiKey) {
  console.warn("WHOP_API_KEY not configured. Whop payments will not work.");
}
if (!config.whop.accountId) {
  console.warn("WHOP_ACCOUNT_ID not configured. Whop payments will not work.");
}

function ensureConfigured() {
  if (!config.whop.apiKey || !config.whop.accountId) {
    throw { status: 500, message: "Payment provider is not configured" };
  }
}

async function whopRequest(method, path, body) {
  ensureConfigured();

  const res = await fetch(`${config.whop.apiUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.whop.apiKey}`,
      "Api-Version-Date": config.whop.apiVersionDate,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!res.ok) {
    const err = new Error(`Whop API ${method} ${path} failed with ${res.status}: ${data?.error?.message || data?.message || text}`);
    err.status = res.status;
    err.response = data;
    throw err;
  }

  return data;
}

const WhopService = {
  /**
   * Creates a Whop checkout configuration with an inline one-time variant
   * priced dynamically, and returns the configuration (including `id` and
   * `purchase_url`).
   */
  async createCheckoutConfiguration({ pendingApplicationId, amount, currency, description, customerEmail }) {
    return whopRequest("POST", "/checkout_configurations", {
      account_id: config.whop.accountId,
      variant: {
        title: description || "eVisa ETA Application Fee",
        billing_type: "one_time",
        initial_price: amount,
        currency: currency.toLowerCase(),
      },
      metadata: { pendingApplicationId },
      redirect_url: `${config.frontendUrl}/payment/success?session_id=${pendingApplicationId}`,
    });
  },

  async retrievePayment(paymentId) {
    return whopRequest("GET", `/payments/${encodeURIComponent(paymentId)}`);
  },

  /**
   * Finds a paid payment by the pendingApplicationId we attached as metadata
   * when creating the checkout configuration. Used as a fallback when the
   * webhook hasn't arrived yet.
   */
  async findPaymentByMetadata(pendingApplicationId, checkoutConfigurationId) {
    const res = await whopRequest(
      "GET",
      `/payments?account_id=${encodeURIComponent(config.whop.accountId)}&status=paid`
    );
    const payments = Array.isArray(res) ? res : res?.data || res?.payments || [];
    return (
      payments.find(
        (p) =>
          p?.metadata?.pendingApplicationId === pendingApplicationId ||
          (checkoutConfigurationId && p?.checkout_configuration_id === checkoutConfigurationId)
      ) || null
    );
  },

  /**
   * Verifies a Whop webhook using the Standard Webhooks scheme:
   * HMAC-SHA256 over `{webhook-id}.{webhook-timestamp}.{rawBody}` keyed by
   * the UTF-8 bytes of the whole `ws_...` secret, base64-encoded, sent as
   * `v1,<signature>` in the webhook-signature header.
   * Throws if the signature or timestamp is invalid.
   */
  verifyWebhookSignature(rawBody, webhookId, timestamp, signatureHeader) {
    if (!config.whop.webhookSecret) {
      throw new Error("Webhook signing secret is not configured");
    }
    if (!webhookId || !timestamp || !signatureHeader) {
      throw new Error("Missing Whop webhook headers");
    }

    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts * 1000) > WEBHOOK_TOLERANCE_MS) {
      throw new Error("Webhook timestamp outside tolerance");
    }

    const payload = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
    const signedContent = `${webhookId}.${timestamp}.${payload}`;
    const expected = crypto
      .createHmac("sha256", config.whop.webhookSecret)
      .update(signedContent, "utf8")
      .digest("base64");

    const valid = signatureHeader
      .split(" ")
      .map((part) => part.trim())
      .filter(Boolean)
      .some((part) => {
        const sig = part.startsWith("v1,") ? part.slice(3) : part;
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expected);
        return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
      });

    if (!valid) {
      throw new Error("Invalid Whop webhook signature");
    }
  },
};

module.exports = WhopService;
