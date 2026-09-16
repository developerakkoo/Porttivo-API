require('dotenv').config();

const getPublicApiBaseUrl = () => {
  const raw =
    process.env.PUBLIC_API_BASE_URL ||
    process.env.APP_BASE_URL ||
    process.env.SERVER_URL ||
    process.env.API_BASE_URL ||
    process.env.BACKEND_URL ||
    ''

  const normalized = String(raw).trim().replace(/\/+$/, '')
  if (normalized) {
    return normalized
  }

  if (
    process.env.NODE_ENV === 'development' ||
    String(process.env.CASHFREE_USE_LOCAL_URL || '').trim().toLowerCase() === 'true'
  ) {
    return ''
  }

  return 'https://api.port.porttivo.com'
}

const publicApiBaseUrl = getPublicApiBaseUrl()
const buildApiUrl = (path) => {
  if (publicApiBaseUrl) {
    return `${publicApiBaseUrl}${path}`
  }

  return `http://localhost:${process.env.PORT || 3000}${path}`
}

module.exports = {
  port: process.env.PORT || 3000,
  /** Engine.IO path; must match Flutter `SOCKET_IO_PATH` / nginx when using a subpath (e.g. `/api/socket.io`). */
  socketIoPath: process.env.SOCKET_IO_PATH || '/socket.io',
  mongodbUri: process.env.MONGODB_URI || '',
  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  watiApiEndpoint: process.env.WATI_API_ENDPOINT || 'https://live-mt-server.wati.io/10105134',
  watiBearerToken: process.env.WATI_BEARER_TOKEN || '',
  watiDefaultCountryCode: process.env.WATI_DEFAULT_COUNTRY_CODE || '91',
  watiBroadcastPrefix: process.env.WATI_BROADCAST_PREFIX || 'porttivo',
  surepassRcFullUrl: process.env.SUREPASS_RC_FULL_URL || 'https://sandbox.surepass.app/api/v1/rc/rc-full',
  surepassApiToken: process.env.SUREPASS_API_TOKEN || '',
  surepassRequestTimeoutMs: Number(process.env.SUREPASS_REQUEST_TIMEOUT_MS || 10000),
  rechargeKitRcVerifyUrl: process.env.RECHARGEKIT_RC_VERIFY_URL || 'https://verify.rechargkit.biz/validation/rcAdvanceVerify',
  rechargeKitAuthToken: process.env.RECHARGEKIT_AUTH_TOKEN || '',
  rechargeKitRequestTimeoutMs: Number(process.env.RECHARGEKIT_REQUEST_TIMEOUT_MS || 10000),
  payuMode: process.env.PAYU_MODE || 'sandbox',
  payuKey: process.env.PAYU_KEY || '',
  payuSalt: process.env.PAYU_SALT || '',
  payuClientId: process.env.PAYU_CLIENT_ID || '',
  payuClientSecret: process.env.PAYU_CLIENT_SECRET || '',
  payuCheckoutUrl:
    process.env.PAYU_CHECKOUT_URL ||
    (process.env.PAYU_MODE === 'production'
      ? 'https://secure.payu.in/_payment'
      : 'https://test.payu.in/_payment'),
  payuSuccessUrl:
    process.env.PAYU_SUCCESS_URL ||
    buildApiUrl('/api/payments/payu/webhook'),
  payuFailureUrl:
    process.env.PAYU_FAILURE_URL ||
    buildApiUrl('/api/payments/payu/webhook'),
  payuWebhookUrl:
    process.env.PAYU_WEBHOOK_URL ||
    buildApiUrl('/api/payments/payu/webhook'),
  payuPaymentLinksUrl: process.env.PAYU_PAYMENT_LINKS_URL || '',
  paymentScreenPayuSuccessUrl:
    process.env.PAYMENT_SCREEN_PAYU_SUCCESS_URL ||
    buildApiUrl('/api/payments/payu/webhook'),
  paymentScreenPayuFailureUrl:
    process.env.PAYMENT_SCREEN_PAYU_FAILURE_URL ||
    buildApiUrl('/api/payments/payu/webhook'),
  paymentScreenPayuWebhookUrl:
    process.env.PAYMENT_SCREEN_PAYU_WEBHOOK_URL ||
    buildApiUrl('/api/payments/payu/webhook'),
  cashfreeMode: process.env.CASHFREE_MODE || 'sandbox',
  cashfreeClientId: process.env.CASHFREE_CLIENT_ID || '',
  cashfreeClientSecret: process.env.CASHFREE_CLIENT_SECRET || '',
  cashfreeWebhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || process.env.CASHFREE_CLIENT_SECRET || '',
  cashfreeApiVersion: process.env.CASHFREE_API_VERSION || '2023-08-01',
  cashfreeWebhookStrictValidation:
    String(process.env.CASHFREE_WEBHOOK_STRICT_VALIDATION || '').trim().toLowerCase() === 'true',
  cashfreeApiBaseUrl:
    process.env.CASHFREE_API_BASE_URL ||
    (process.env.CASHFREE_MODE === 'production'
      ? 'https://api.cashfree.com/pg'
      : 'https://sandbox.cashfree.com/pg'),
  cashfreePayoutMode: process.env.CASHFREE_PAYOUT_MODE || process.env.CASHFREE_MODE || 'sandbox',
  cashfreePayoutClientId: process.env.CASHFREE_PAYOUT_CLIENT_ID || '',
  cashfreePayoutClientSecret: process.env.CASHFREE_PAYOUT_CLIENT_SECRET || '',
  cashfreePayoutWebhookSecret:
    process.env.CASHFREE_PAYOUT_WEBHOOK_SECRET ||
    process.env.CASHFREE_WEBHOOK_SECRET ||
    '',
  cashfreePayoutApiBaseUrl:
    process.env.CASHFREE_PAYOUT_API_BASE_URL ||
    (process.env.CASHFREE_PAYOUT_MODE === 'production'
      ? 'https://api.cashfree.com/payout'
      : 'https://sandbox.cashfree.com/payout'),
  cashfreePayoutWebhookStrictValidation:
    String(process.env.CASHFREE_PAYOUT_WEBHOOK_STRICT_VALIDATION || '').trim().toLowerCase() === 'true',
  cashfreePayoutWebhookUrl:
    process.env.CASHFREE_PAYOUT_WEBHOOK_URL ||
    buildApiUrl('/api/payouts/cashfree/webhook'),
  cashfreePayoutBankEncryptionSecret:
    process.env.CASHFREE_PAYOUT_ENCRYPTION_KEY ||
    process.env.CASHFREE_PAYOUT_BANK_ENCRYPTION_SECRET ||
    process.env.CASHFREE_CLIENT_SECRET ||
    '',
  cashfreeCheckoutUrl:
    process.env.CASHFREE_CHECKOUT_URL ||
    (process.env.CASHFREE_MODE === 'production'
      ? 'https://payments.cashfree.com/checkout'
      : 'https://sandbox.cashfree.com/checkout'),
  cashfreeReturnUrl:
    process.env.CASHFREE_RETURN_URL ||
    buildApiUrl('/api/payments/cashfree/return'),
  cashfreeWebhookUrl:
    process.env.CASHFREE_WEBHOOK_URL ||
    buildApiUrl('/api/payments/cashfree/webhook'),
  razorpayMode: process.env.RAZORPAY_MODE || 'production',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  razorpayApiBaseUrl:
    process.env.RAZORPAY_API_BASE_URL || 'https://api.razorpay.com/v1',
  razorpayCheckoutUrl:
    process.env.RAZORPAY_CHECKOUT_URL ||
    'https://checkout.razorpay.com/v1/checkout.js',
  razorpayWebhookUrl:
    process.env.RAZORPAY_WEBHOOK_URL ||
    buildApiUrl('/api/payments/razorpay/webhook'),
  razorpayPaymentLinkWebhookUrl:
    process.env.RAZORPAY_PAYMENT_LINK_WEBHOOK_URL ||
    buildApiUrl('/api/razorpay-payment-links/razorpay/webhook'),
  marketplaceRazorpayWebhookUrl:
    process.env.MARKETPLACE_RAZORPAY_WEBHOOK_URL ||
    buildApiUrl('/api/marketplace-payments/razorpay/webhook'),
  razorpayPayoutMode: process.env.RAZORPAY_PAYOUT_MODE || process.env.RAZORPAY_MODE || 'production',
  razorpayPayoutKeyId:
    process.env.RAZORPAY_PAYOUT_KEY_ID || process.env.RAZORPAY_KEY_ID || '',
  razorpayPayoutKeySecret:
    process.env.RAZORPAY_PAYOUT_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET || '',
  razorpayPayoutWebhookSecret:
    process.env.RAZORPAY_PAYOUT_WEBHOOK_SECRET ||
    '',
  razorpayPayoutApiBaseUrl:
    process.env.RAZORPAY_PAYOUT_API_BASE_URL || 'https://api.razorpay.com/v1',
  razorpayPayoutAccountNumber:
    process.env.RAZORPAY_PAYOUT_ACCOUNT_NUMBER ||
    process.env.RAZORPAY_ACCOUNT_NUMBER ||
    '',
  razorpayPayoutMode: process.env.RAZORPAY_PAYOUT_MODE || process.env.RAZORPAY_MODE || 'production',
  razorpayPayoutKeyId:
    process.env.RAZORPAY_PAYOUT_KEY_ID || process.env.RAZORPAY_KEY_ID || '',
  razorpayPayoutKeySecret:
    process.env.RAZORPAY_PAYOUT_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET || '',
  razorpayPayoutWebhookSecret:
    process.env.RAZORPAY_PAYOUT_WEBHOOK_SECRET ||
    '',
  razorpayPayoutApiBaseUrl:
    process.env.RAZORPAY_PAYOUT_API_BASE_URL || 'https://api.razorpay.com/v1',
  razorpayPayoutAccountNumber:
    process.env.RAZORPAY_PAYOUT_ACCOUNT_NUMBER ||
    process.env.RAZORPAY_ACCOUNT_NUMBER ||
    '',
  razorpayPayoutWebhookUrl:
    process.env.RAZORPAY_PAYOUT_WEBHOOK_URL ||
    buildApiUrl('/api/payouts/razorpay/webhook'),
  // Firebase Cloud Messaging (push). Provide EITHER a path to the service
  // account JSON, OR the raw JSON string. If neither is set, push is disabled
  // (the server still boots and notifications fall back to in-app + socket).
  firebaseServiceAccountPath:
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    './src/config/firebase-service-account.json',
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  msg91AuthKey: process.env.MSG91_AUTH_KEY || '',
  msg91TemplateId: process.env.MSG91_OTP_TEMPLATE_ID || '',
  msg91ApiBaseUrl: process.env.MSG91_API_BASE_URL || 'https://control.msg91.com/api/v5/otp',
  msg91DefaultCountryCode: process.env.MSG91_DEFAULT_COUNTRY_CODE || '91',
  msg91EnableTestOtp: String(process.env.MSG91_ENABLE_TEST_OTP || '').trim().toLowerCase() === 'true',
  msg91TestOtp: process.env.MSG91_TEST_OTP || '1234',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
};
