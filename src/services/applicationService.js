const { ApplicationRepository, PendingApplicationRepository } = require("../repositories");
const { v4: uuidv4 } = require("uuid");
const EmailService = require("./emailService");
const { applicationReceived, applicationStatusUpdate, adminNewApplicationNotification } = require("./emailTemplates");
const config = require("../config");
const pricing = require("../config/pricing");
const NotificationService = require("./notificationService");
const WhopService = require("./whopService");

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fs = require("fs");
const path = require("path");

const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];
const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/jpg"];

function isImageFile(filename, mimetype) {
  const ext = path.extname(filename || "").toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext) || IMAGE_MIME_TYPES.includes(mimetype);
}

function isPdfFile(filename, mimetype) {
  const ext = path.extname(filename || "").toLowerCase();
  return ext === ".pdf" || mimetype === "application/pdf";
}

function buildPdfAttachment(filePath, originalName) {
  const fileBuffer = fs.readFileSync(filePath);
  const base64Content = fileBuffer.toString("base64");
  return {
    content: base64Content,
    type: "application/pdf",
    disposition: "attachment",
    filename: originalName || path.basename(filePath),
  };
}

function generateApplicantId() {
  const num = Math.floor(10000 + Math.random() * 90000);
  return `ALGS-${num}`;
}

function generateReferenceNumber() {
  return `EVA-${uuidv4().toString().slice(0, 8).toUpperCase()}`;
}

/**
 * Generates `count` mutually-unique applicant IDs, none of which collide
 * with each other or with any ID already stored on either the orders
 * table (applications.applicant_id) or the per-applicant table
 * (applicants.applicant_id).
 */
async function generateUniqueApplicantIds(count) {
  const generated = new Set();
  while (generated.size < count) {
    const candidate = generateApplicantId();
    if (generated.has(candidate)) continue;
    const [orderMatch, personMatch] = await Promise.all([
      ApplicationRepository.findByApplicantId(candidate),
      ApplicationRepository.findApplicantByApplicantId(candidate),
    ]);
    if (orderMatch || personMatch) continue;
    generated.add(candidate);
  }
  return Array.from(generated);
}

const VALID_STATUSES = ["inprogress", "pending", "accepted", "approved", "rejected"];

const REQUIRED_APPLICANT_FIELDS = [
  "firstName", "lastName", "email", "phone", "dateOfBirth", "gender",
  "countryOfBirth", "nationality", "passportNumber", "passportIssueDate", "passportExpiryDate",
];

async function validateApplicationInput({ applicants, processingType, confirmInfo, privacyNotice }) {
  if (!applicants || !Array.isArray(applicants) || applicants.length === 0) {
    throw { status: 400, message: "applicants array is required and must not be empty" };
  }
  if (applicants.length > 20) {
    throw { status: 400, message: "Too many applicants" };
  }
  for (const [index, applicant] of applicants.entries()) {
    for (const field of REQUIRED_APPLICANT_FIELDS) {
      if (!applicant || typeof applicant[field] !== "string" || !applicant[field].trim()) {
        throw { status: 400, message: `Applicant ${index + 1}: ${field} is required` };
      }
    }
    if (!/^\S+@\S+\.\S+$/.test(applicant.email)) {
      throw { status: 400, message: `Applicant ${index + 1}: invalid email address` };
    }
  }
  if (!confirmInfo || !privacyNotice) {
    throw { status: 400, message: "You must confirm the information and accept the privacy notice" };
  }
  // Will throw if processingType is invalid
  await pricing.getPackage(processingType);
}

const ApplicationService = {
  async create({ userId, applicants, processingType, confirmInfo, privacyNotice, payment }) {
    // Generate unique applicant_id (retry on collision)
    let applicantId = generateApplicantId();
    let existing = await ApplicationRepository.findByApplicantId(applicantId);
    let attempts = 0;
    while (existing && attempts < 5) {
      applicantId = generateApplicantId();
      existing = await ApplicationRepository.findByApplicantId(applicantId);
      attempts++;
    }

    const referenceNumber = generateReferenceNumber();

    // Every applicant on this order gets their own unique, trackable ID
    const personIds = await generateUniqueApplicantIds(applicants.length);
    const applicantsWithIds = applicants.map((a, idx) => ({ ...a, applicantId: personIds[idx] }));

    const application = await ApplicationRepository.create({
      userId,
      applicantId,
      referenceNumber,
      processingType: processingType || "standard",
      confirmInfo: confirmInfo || false,
      privacyNotice: privacyNotice || false,
      applicants: applicantsWithIds,
      payment,
    });

    // Send confirmation email to EVERY applicant (best-effort, must not fail the request)
    for (const applicantData of applicantsWithIds) {
      try {
        if (applicantData?.email) {
          const fullName = `${applicantData.firstName || ""} ${applicantData.lastName || ""}`.trim() || "Applicant";
          const html = applicationReceived({
            fullName,
            applicantId: applicantData.applicantId,
          });
          await EmailService.sendEmail({
            to: applicantData.email,
            subject: "Evisa ETA - Application Received",
            html,
          });
        }
      } catch (emailErr) {
        console.error("Failed to send application confirmation email to", applicantData?.email, ":", emailErr.message);
      }
    }

    // Create notification for admin (best-effort)
    try {
      const primaryApplicant = applicants[0];
      const fullName = `${primaryApplicant?.firstName || ""} ${primaryApplicant?.lastName || ""}`.trim() || "Applicant";
      await NotificationService.create({
        type: "application_submitted",
        title: "New Application Received",
        message: `${fullName} submitted application ${application.applicant_id}`,
        applicationId: application.id,
        applicantId: application.applicant_id,
      });
    } catch (notifErr) {
      console.error("Failed to create notification:", notifErr.message);
    }

    return application;
  },

  async getByReferenceNumber(referenceNumber) {
    const application = await ApplicationRepository.findByReferenceNumber(referenceNumber);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    return application;
  },

  async getByApplicantId(applicantId) {
    const application = await ApplicationRepository.findByApplicantId(applicantId);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    return application;
  },

  async trackApplication(applicantId, email) {
    const application = await ApplicationRepository.trackApplication(applicantId, email);
    if (!application) {
      throw { status: 404, message: "Application does not exist" };
    }
    return application;
  },

  async getDetails(id) {
    const application = await ApplicationRepository.findByIdWithDetails(id);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    return application;
  },

  async getByUserId(userId) {
    return ApplicationRepository.findByUserId(userId);
  },

  async getAll({ search, dateFrom, dateTo, limit, page } = {}) {
    const parsedLimit = Math.min(parseInt(limit, 10) || 10, 100);
    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    return ApplicationRepository.findAll({
      search: search || null,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      limit: parsedLimit,
      page: parsedPage,
    });
  },

  async updateStatus(id, { status, adminId, notes }) {
    const application = await ApplicationRepository.findById(id);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    if (!VALID_STATUSES.includes(status)) {
      throw { status: 400, message: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}` };
    }
    return ApplicationRepository.updateStatus(id, { status, adminId, notes });
  },

  async updateOutcome(id, { status, adminId, notes, visaDocumentUrl, visaDocumentMeta }) {
    const application = await ApplicationRepository.findById(id);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    if (!VALID_STATUSES.includes(status)) {
      throw { status: 400, message: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}` };
    }
    const updatedApplication = await ApplicationRepository.updateOutcome(id, { status, adminId, notes, visaDocumentUrl });

    const EMAIL_NOTIFIED_STATUSES = ["approved", "rejected"];

    // Send status update email (best-effort, must not fail the request)
    // Only notify the applicant on final decisions (approved/rejected).
    try {
      const details = await ApplicationRepository.findByIdWithDetails(id);
      const primaryApplicant = details?.applicants?.[0];
      if (EMAIL_NOTIFIED_STATUSES.includes(status) && primaryApplicant?.email) {
        const fullName = `${primaryApplicant.first_name || ""} ${primaryApplicant.last_name || ""}`.trim() || "Applicant";

        let imageUrl = null;
        let documentType = null;
        let documentName = null;
        let attachments = [];

        if (updatedApplication.visa_document_url) {
          const filename = visaDocumentMeta?.filename || path.basename(updatedApplication.visa_document_url);
          const originalName = visaDocumentMeta?.originalName || filename;
          const mimetype = visaDocumentMeta?.mimetype || null;

          if (isPdfFile(filename, mimetype)) {
            documentType = "pdf";
            documentName = originalName;
            const filePath = path.join(__dirname, "../../uploads", filename);
            if (fs.existsSync(filePath)) {
              attachments.push(buildPdfAttachment(filePath, originalName));
            }
          } else if (isImageFile(filename, mimetype)) {
            imageUrl = `${config.appUrl}${updatedApplication.visa_document_url}`;
          }
        }

        const html = applicationStatusUpdate({
          fullName,
          applicantId: updatedApplication.applicant_id,
          status,
          notes: notes || null,
          imageUrl,
          documentType,
          documentName,
        });
        await EmailService.sendEmail({
          to: primaryApplicant.email,
          subject: `Evisa ETA - Application ${status.charAt(0).toUpperCase() + status.slice(1)}`,
          html,
          attachments: attachments.length > 0 ? attachments : undefined,
        });
      }
    } catch (emailErr) {
      console.error("Failed to send application status update email:", emailErr.message);
    }

    return updatedApplication;
  },

  /**
   * Updates the outcome (status/notes/visa document) for a SINGLE applicant
   * within an application, independently of the other applicants on the
   * same order. Emails only that specific applicant, and re-derives the
   * order-level `applications.status` from all applicants' statuses.
   */
  async updateApplicantOutcome(applicationId, applicantId, { status, adminId, notes, visaDocumentUrl, visaDocumentMeta }) {
    const application = await ApplicationRepository.findById(applicationId);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    const applicant = await ApplicationRepository.findApplicantById(applicantId);
    if (!applicant || applicant.application_id !== applicationId) {
      throw { status: 404, message: "Applicant not found for this application" };
    }
    if (!VALID_STATUSES.includes(status)) {
      throw { status: 400, message: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}` };
    }

    const oldStatus = applicant.status;
    const updatedApplicant = await ApplicationRepository.updateApplicantOutcome(applicantId, {
      status,
      notes,
      visaDocumentUrl,
    });

    // Keep the order-level status in sync with the individual applicants
    const updatedApplication = await ApplicationRepository.syncApplicationStatusFromApplicants(applicationId);

    // Log the status change against the application, noting which applicant it was for
    try {
      const db = require("../config/database");
      await db.query(
        `INSERT INTO application_status_logs (application_id, admin_id, old_status, new_status, notes)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          applicationId,
          adminId || null,
          oldStatus,
          status,
          `[${applicant.first_name} ${applicant.last_name}] ${notes || ""}`.trim(),
        ]
      );
    } catch (logErr) {
      console.error("Failed to write applicant status log:", logErr.message);
    }

    const EMAIL_NOTIFIED_STATUSES = ["approved", "rejected"];

    // Email only this applicant (best-effort, must not fail the request)
    try {
      if (EMAIL_NOTIFIED_STATUSES.includes(status) && applicant.email) {
        const fullName = `${applicant.first_name || ""} ${applicant.last_name || ""}`.trim() || "Applicant";

        let imageUrl = null;
        let documentType = null;
        let documentName = null;
        let attachments = [];

        if (updatedApplicant.visa_document_url) {
          const filename = visaDocumentMeta?.filename || path.basename(updatedApplicant.visa_document_url);
          const originalName = visaDocumentMeta?.originalName || filename;
          const mimetype = visaDocumentMeta?.mimetype || null;

          if (isPdfFile(filename, mimetype)) {
            documentType = "pdf";
            documentName = originalName;
            const filePath = path.join(__dirname, "../../uploads", filename);
            if (fs.existsSync(filePath)) {
              attachments.push(buildPdfAttachment(filePath, originalName));
            }
          } else if (isImageFile(filename, mimetype)) {
            imageUrl = `${config.appUrl}${updatedApplicant.visa_document_url}`;
          }
        }

        const html = applicationStatusUpdate({
          fullName,
          applicantId: applicant.applicant_id,
          status,
          notes: notes || null,
          imageUrl,
          documentType,
          documentName,
        });
        await EmailService.sendEmail({
          to: applicant.email,
          subject: `Evisa ETA - Application ${status.charAt(0).toUpperCase() + status.slice(1)}`,
          html,
          attachments: attachments.length > 0 ? attachments : undefined,
        });
        await ApplicationRepository.markApplicantEmailSent(applicantId);
      }
    } catch (emailErr) {
      console.error("Failed to send applicant status update email:", emailErr.message);
    }

    return { application: updatedApplication, applicant: updatedApplicant };
  },

  async updatePaymentStatus(applicationId, { paymentStatus, transactionId }) {
    const application = await ApplicationRepository.findById(applicationId);
    if (!application) {
      throw { status: 404, message: "Application not found" };
    }
    const isPaid = Boolean(paymentStatus);
    return ApplicationRepository.updatePaymentStatus(applicationId, { paymentStatus: isPaid, transactionId });
  },

  async getDashboardStats() {
    return ApplicationRepository.getDashboardStats();
  },

  async deleteApplication(id) {
    const deleted = await ApplicationRepository.deleteById(id);
    if (!deleted) {
      throw { status: 404, message: "Application not found" };
    }
    return true;
  },

  /**
   * Step 1 of the secure payment flow: validate the application data,
   * calculate the authoritative amount on the backend (never trust the
   * frontend), store the form data as a pending record, and create a
   * Whop checkout configuration. No `applications` row is created yet.
   */
  async createPendingApplication({ applicants, processingType, confirmInfo, privacyNotice, paymentConsent }) {
    await validateApplicationInput({ applicants, processingType, confirmInfo, privacyNotice });

    const amountDetails = await pricing.calculateAmount(processingType, applicants.length);
    const currency = config.whop.currency;

    const pending = await PendingApplicationRepository.create({
      formData: { applicants, processingType, confirmInfo, privacyNotice, paymentConsent },
      amount: amountDetails.grandTotal,
      currency,
    });

    if (config.paymentBypass) {
      console.warn(`PAYMENT_BYPASS is ON: skipping Whop checkout for pending application ${pending.id}`);
      return { url: `${config.frontendUrl}/payment/success?session_id=${pending.id}`, sessionId: pending.id };
    }

    const primaryApplicant = applicants[0];

    let checkout;
    try {
      checkout = await WhopService.createCheckoutConfiguration({
        pendingApplicationId: pending.id,
        amount: amountDetails.grandTotal,
        currency,
        description: `Evisa ETA Application Fee - ${processingType} processing - ${applicants.length} applicant(s)`,
        customerEmail: primaryApplicant?.email,
      });
    } catch (err) {
      console.error("Failed to create Whop checkout configuration:", err.message);
      await PendingApplicationRepository.markStatus(pending.id, "failed");
      throw { status: 502, message: "Unable to start payment. Please try again." };
    }

    if (!checkout?.id || !checkout?.purchase_url) {
      console.error("Whop checkout response missing id/purchase_url");
      await PendingApplicationRepository.markStatus(pending.id, "failed");
      throw { status: 502, message: "Unable to start payment. Please try again." };
    }

    await PendingApplicationRepository.attachWhopCheckoutId(pending.id, checkout.id);

    return { url: checkout.purchase_url, sessionId: pending.id };
  },

  /**
   * Used by the frontend success page. Only marks a payment as paid after
   * verifying it server-side with the Whop API.
   */
  async getPaymentStatus(sessionId, paymentId) {
    if (!sessionId) {
      throw { status: 400, message: "sessionId is required" };
    }
    let pending = UUID_REGEX.test(sessionId)
      ? await PendingApplicationRepository.findById(sessionId)
      : await PendingApplicationRepository.findByWhopCheckoutId(sessionId);
    if (!pending) {
      throw { status: 404, message: "Payment session not found" };
    }

    // TEST MODE ONLY (PAYMENT_BYPASS=true): no money is taken. Sessions that
    // were created without a Whop checkout are fulfilled as if paid, running
    // the exact same application-creation + email path as a real payment.
    if (config.paymentBypass && pending.status === "pending" && !pending.whop_checkout_id) {
      await this.confirmWhopPayment({
        id: `test_${pending.id}`,
        status: "paid",
        final_amount: pending.amount,
        currency: pending.currency,
        metadata: { pendingApplicationId: pending.id },
      });
      pending = await PendingApplicationRepository.findById(pending.id);
    }

    // Fallback when the webhook hasn't arrived yet: look up the payment
    // on Whop and fulfil it if it has completed.
    if (pending.status === "pending" && pending.whop_checkout_id && /^pay_[A-Za-z0-9]+$/.test(paymentId || "")) {
      try {
        const payment = await WhopService.retrievePayment(paymentId);
        const belongsToSession =
          payment?.metadata?.pendingApplicationId === pending.id ||
          payment?.checkout_configuration_id === pending.whop_checkout_id;
        if (belongsToSession) {
          await this.confirmWhopPayment(payment);
        } else {
          console.warn(`Whop: payment ${paymentId} does not belong to pending application ${pending.id}`);
        }
        pending = await PendingApplicationRepository.findById(pending.id);
      } catch (err) {
        console.error(`Failed to retrieve Whop payment ${paymentId}:`, err.message);
      }
    }

    if (pending.status === "pending" && pending.whop_checkout_id) {
      try {
        const payment = await WhopService.findPaymentByMetadata(pending.id, pending.whop_checkout_id);
        if (payment?.status === "paid") {
          await this.confirmWhopPayment(payment);
        } else {
          console.warn(`Whop: no paid payment found with metadata for pending application ${pending.id}`);
        }
        pending = await PendingApplicationRepository.findById(pending.id);
      } catch (err) {
        console.error("Failed to verify Whop payment status:", err.message);
      }
    }

    if (pending.status === "completed" && pending.application_id) {
      const application = await ApplicationRepository.findById(pending.application_id);
      const applicantRows = await ApplicationRepository.findApplicantsByApplicationId(pending.application_id);
      return {
        status: "paid",
        testMode: config.paymentBypass,
        applicantId: application?.applicant_id,
        referenceNumber: application?.reference_number,
        applicants: applicantRows.map((a) => ({
          applicantId: a.applicant_id,
          firstName: a.first_name,
          lastName: a.last_name,
          passportImageUrl: a.passport_image_url || "",
          personalPhotoUrl: a.personal_photo_url || "",
        })),
      };
    }

    if (pending.status === "expired" || pending.status === "failed") {
      return { status: "failed" };
    }

    return { status: "pending" };
  },

  /**
   * Core webhook handler logic — the single source of truth for marking a
   * payment as PAID. Called only after the Whop webhook signature has been
   * verified (or the payment fetched directly from the Whop API). The
   * payment passed in must always come from the Whop API, never from an
   * untrusted payload.
   */
  async confirmWhopPayment(payment) {
    const pendingApplicationId = payment?.metadata?.pendingApplicationId;
    let pending = UUID_REGEX.test(pendingApplicationId || "")
      ? await PendingApplicationRepository.findById(pendingApplicationId)
      : null;
    if (!pending && payment?.checkout_configuration_id) {
      pending = await PendingApplicationRepository.findByWhopCheckoutId(payment.checkout_configuration_id);
    }
    if (!pending) {
      console.error("Whop: no pending application found for payment", payment?.id, {
        pendingApplicationId,
        checkoutConfigurationId: payment?.checkout_configuration_id,
      });
      return null;
    }

    // Already processed — idempotent no-op
    if (pending.status === "completed") {
      return ApplicationRepository.findById(pending.application_id);
    }

    // Verify payment actually succeeded
    if (payment.status !== "paid") {
      console.warn("Whop: payment not paid, status =", payment.status);
      return null;
    }

    // Verify amount + currency match what we recorded when the checkout was created
    const expectedAmount = parseFloat(pending.amount);
    // Newer Whop API versions return amounts as money objects
    // ({ amount: "50.00", currency, ... }); older ones return bare numbers.
    const toAmount = (v) => parseFloat(v && typeof v === "object" ? v.amount : v);
    const paidAmounts = [payment.final_amount, payment.total, payment.subtotal, payment.amount]
      .map(toAmount)
      .filter(Number.isFinite);
    if (!paidAmounts.some((a) => Math.abs(a - expectedAmount) <= 0.01)) {
      console.error("Whop: amount mismatch", { paymentId: payment.id, expected: expectedAmount, received: paidAmounts });
      return null;
    }
    if ((payment.currency || "").toLowerCase() !== pending.currency.toLowerCase()) {
      console.error("Whop: currency mismatch", { expected: pending.currency, received: payment.currency });
      return null;
    }

    // Atomically claim this pending record so a concurrent/duplicate delivery
    // cannot process it twice
    const claimed = await PendingApplicationRepository.claimForProcessing(pending.id);
    if (!claimed) {
      // Someone else already claimed/completed it
      const refreshed = await PendingApplicationRepository.findById(pending.id);
      return refreshed?.application_id ? ApplicationRepository.findById(refreshed.application_id) : null;
    }

    const formData = pending.form_data;
    const { applicants, processingType, confirmInfo, privacyNotice, paymentConsent } = formData;
    const amountDetails = await pricing.calculateAmount(processingType, applicants.length);

    // Generate unique applicant_id (retry on collision)
    let applicantId = generateApplicantId();
    let existing = await ApplicationRepository.findByApplicantId(applicantId);
    let attempts = 0;
    while (existing && attempts < 5) {
      applicantId = generateApplicantId();
      existing = await ApplicationRepository.findByApplicantId(applicantId);
      attempts++;
    }
    const referenceNumber = generateReferenceNumber();

    // Every applicant on this order gets their own unique, trackable ID
    const personIds = await generateUniqueApplicantIds(applicants.length);
    const applicantsWithIds = applicants.map((a, idx) => ({ ...a, applicantId: personIds[idx] }));

    let application;
    try {
      application = await ApplicationRepository.create({
        applicantId,
        referenceNumber,
        processingType,
        confirmInfo,
        privacyNotice,
        formData: paymentConsent ? { paymentConsent } : null,
        applicants: applicantsWithIds,
        payment: {
          applicantCount: applicants.length,
          processingType,
          feePerApplicant: amountDetails.feePerApplicant,
          processingFeePerApplicant: amountDetails.processingFeePerApplicant,
          feeTotal: amountDetails.feeTotal,
          processingTotal: amountDetails.processingTotal,
          grandTotal: amountDetails.grandTotal,
        },
        gatewayPayment: {
          paymentId: payment.id,
          currency: pending.currency,
        },
      });
    } catch (err) {
      // Roll the pending record back so it can be retried/investigated
      await PendingApplicationRepository.markStatus(pending.id, "failed");
      console.error("Whop: failed to create application after payment", err.message);
      throw err;
    }

    await PendingApplicationRepository.markCompleted(pending.id, application.id);

    // Send confirmation email to EVERY applicant (idempotency guarded via confirmation_email_sent)
    try {
      let anySent = false;
      for (const applicantData of applicantsWithIds) {
        if (!applicantData?.email) continue;
        const fullName = `${applicantData.firstName || ""} ${applicantData.lastName || ""}`.trim() || "Applicant";
        const html = applicationReceived({
          fullName,
          applicantId: applicantData.applicantId,
          referenceNumber: application.reference_number,
          amountPaid: amountDetails.grandTotal,
          currency: pending.currency,
        });
        const result = await EmailService.sendEmail({
          to: applicantData.email,
          subject: "Evisa ETA - Application Received & Payment Confirmed",
          html,
        });
        if (result.success) anySent = true;
      }
      if (anySent) {
        await ApplicationRepository.markConfirmationEmailSent(application.id);
      }
    } catch (emailErr) {
      console.error("Failed to send application confirmation email:", emailErr.message);
    }

    // Notify admin of new submission (best-effort)
    try {
      const adminEmail = config.smtp.adminNotifyEmail || config.smtp.replyTo;
      if (adminEmail) {
        const primaryApplicant = applicants[0];
        const fullName = `${primaryApplicant?.firstName || ""} ${primaryApplicant?.lastName || ""}`.trim() || "Applicant";
        const html = adminNewApplicationNotification({
          fullName,
          applicantId: application.applicant_id,
          referenceNumber: application.reference_number,
          amountPaid: amountDetails.grandTotal,
          currency: pending.currency,
          processingType,
          applicantCount: applicants.length,
        });
        await EmailService.sendEmail({
          to: adminEmail,
          subject: `New Evisa ETA Application Submitted - ${application.reference_number}`,
          html,
        });
      }
    } catch (emailErr) {
      console.error("Failed to send admin new application notification email:", emailErr.message);
    }

    // Create notification for admin (best-effort)
    try {
      const primaryApplicant = applicants[0];
      const fullName = `${primaryApplicant?.firstName || ""} ${primaryApplicant?.lastName || ""}`.trim() || "Applicant";
      await NotificationService.create({
        type: "application_submitted",
        title: "New Application Received",
        message: `${fullName} submitted application ${application.applicant_id}`,
        applicationId: application.id,
        applicantId: application.applicant_id,
      });
    } catch (notifErr) {
      console.error("Failed to create notification:", notifErr.message);
    }

    return application;
  },

  /**
   * Post-payment document collection: attaches passport image, personal photo
   * and consent flags to each applicant row. Only usable once the payment
   * session has completed (application exists).
   */
  async submitApplicantDocuments({ sessionId, documents }) {
    if (!sessionId) {
      throw { status: 400, message: "sessionId is required" };
    }
    if (!documents || !Array.isArray(documents) || documents.length === 0) {
      throw { status: 400, message: "documents array is required" };
    }

    let pending = UUID_REGEX.test(sessionId)
      ? await PendingApplicationRepository.findById(sessionId)
      : await PendingApplicationRepository.findByWhopCheckoutId(sessionId);

    // Same fallback as getPaymentStatus — webhook may not have arrived yet
    if (pending && pending.status === "pending" && pending.whop_checkout_id) {
      try {
        const payment = await WhopService.findPaymentByMetadata(pending.id, pending.whop_checkout_id);
        if (payment?.status === "paid") {
          await this.confirmWhopPayment(payment);
        }
        pending = await PendingApplicationRepository.findById(pending.id);
      } catch (err) {
        console.error("Failed to verify Whop payment status:", err.message);
      }
    }

    if (!pending || pending.status !== "completed" || !pending.application_id) {
      throw { status: 400, message: "Documents can only be uploaded after payment is confirmed" };
    }

    const applicantRows = await ApplicationRepository.findApplicantsByApplicationId(pending.application_id);
    if (documents.length !== applicantRows.length) {
      throw { status: 400, message: `Expected ${applicantRows.length} document set(s), received ${documents.length}` };
    }

    const rowsByApplicantId = new Map(applicantRows.map((r) => [r.applicant_id, r]));
    const seen = new Set();
    const MAX_IMAGE_CHARS = 12 * 1024 * 1024; // ~9MB binary as base64

    for (const doc of documents) {
      const row = rowsByApplicantId.get(doc?.applicantId);
      if (!row) {
        throw { status: 400, message: `Unknown applicant: ${doc?.applicantId}` };
      }
      if (seen.has(doc.applicantId)) {
        throw { status: 400, message: `Duplicate document set for ${doc.applicantId}` };
      }
      seen.add(doc.applicantId);

      const passportImage = typeof doc.passportImageUrl === "string" ? doc.passportImageUrl : "";
      const personalPhoto = typeof doc.personalPhotoUrl === "string" ? doc.personalPhotoUrl : "";

      if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(passportImage)) {
        throw { status: 400, message: `Passport image for ${row.first_name} must be a valid image` };
      }
      if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(personalPhoto)) {
        throw { status: 400, message: `Photo for ${row.first_name} must be a valid image` };
      }
      if (passportImage.length > MAX_IMAGE_CHARS || personalPhoto.length > MAX_IMAGE_CHARS) {
        throw { status: 400, message: "Images are too large. Please upload smaller files." };
      }
      if (!doc.imageConsent || !doc.photoConsent) {
        throw { status: 400, message: `Consent is required for ${row.first_name} ${row.last_name}` };
      }
    }

    for (const doc of documents) {
      await ApplicationRepository.updateApplicantDocuments(pending.application_id, doc.applicantId, {
        passportImageUrl: doc.passportImageUrl,
        personalPhotoUrl: doc.personalPhotoUrl,
        imageConsent: true,
        photoConsent: true,
      });
    }

    return { success: true };
  },

  async expirePendingApplication(payment) {
    const pendingApplicationId = payment?.metadata?.pendingApplicationId;
    if (!pendingApplicationId) return;
    const pending = await PendingApplicationRepository.findById(pendingApplicationId);
    if (!pending || pending.status !== "pending") return;
    await PendingApplicationRepository.markStatus(pending.id, "expired");
  },
};

module.exports = ApplicationService;
