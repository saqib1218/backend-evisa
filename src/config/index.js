require("dotenv").config();

module.exports = {
  port: process.env.PORT || 5000,
  nodeEnv: process.env.NODE_ENV || "development",
  isProduction: process.env.NODE_ENV === "production",
  db: {
    host: process.env.DB_HOST || "localhost",
    port: process.env.DB_PORT || 5432,
    name: process.env.DB_NAME || "evisa_db",
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "postgres",
  },
  jwt: {
    secret: process.env.JWT_SECRET || "fallback-secret",
    expiresIn: process.env.JWT_EXPIRES_IN || "15m",
    refreshSecret: process.env.JWT_REFRESH_SECRET || "fallback-refresh-secret",
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  },
  cors: {
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(",").map((s) => s.trim())
      : "*",
  },
  cookie: {
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
  },
  smtp: {
    host: process.env.SMTP_HOST || "",
    port: parseInt(process.env.SMTP_PORT || "587", 10),
    secure: process.env.SMTP_SECURE === "true",
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || "",
    fromEmail: process.env.SMTP_FROM_EMAIL || "",
    fromName: process.env.SMTP_FROM_NAME || "",
    replyTo: process.env.SMTP_REPLY_TO || "",
    adminNotifyEmail: process.env.ADMIN_NOTIFY_EMAIL || "",
  },
  appUrl: process.env.APP_URL || "http://localhost:5000",
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:3000",
  paymentBypass: process.env.PAYMENT_BYPASS === "true",
  whop: {
    apiKey: process.env.WHOP_API_KEY || "",
    accountId: process.env.WHOP_ACCOUNT_ID || "",
    webhookSecret: process.env.WHOP_WEBHOOK_SECRET || "",
    apiUrl: (process.env.WHOP_API_URL ||
      (process.env.WHOP_ENVIRONMENT === "production"
        ? "https://api.whop.com/api/v1"
        : "https://sandbox-api.whop.com/api/v1")).replace(/\/+$/, ""),
    apiVersionDate: process.env.WHOP_API_VERSION_DATE || "2026-08-21-1",
    currency: (process.env.WHOP_CURRENCY || "usd").toLowerCase(),
  },
};
