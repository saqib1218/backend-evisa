const { ApplicationService } = require("../services");

const PaymentGatewayController = {
  async createCheckoutSession(req, res, next) {
    try {
      const { applicants, processingType, confirmInfo, privacyNotice, paymentConsent } = req.body;

      const result = await ApplicationService.createPendingApplication({
        applicants,
        processingType,
        confirmInfo,
        privacyNotice,
        paymentConsent,
      });

      res.status(200).json({ url: result.url });
    } catch (err) {
      next(err);
    }
  },

  async getPaymentStatus(req, res, next) {
    try {
      const { sessionId } = req.params;
      const result = await ApplicationService.getPaymentStatus(sessionId, req.query.paymentId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  async submitDocuments(req, res, next) {
    try {
      const { sessionId, documents } = req.body;
      const result = await ApplicationService.submitApplicantDocuments({ sessionId, documents });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
};

module.exports = PaymentGatewayController;
