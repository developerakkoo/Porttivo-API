require('dotenv').config();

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
  surepassApiToken: process.env.SUREPASS_API_TOKEN || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJmcmVzaCI6ZmFsc2UsImlhdCI6MTc4MDkxMzI3NywianRpIjoiMDI0MjI4MTItZDkwNi00ZmNiLWEwNDEtYTFiMWE2YTU5ZTFmIiwidHlwZSI6ImFjY2VzcyIsImlkZW50aXR5IjoiZGV2LmZpbmFuY2VfMTQ4NTYxQHN1cmVwYXNzLmlvIiwibmJmIjoxNzgwOTEzMjc3LCJleHAiOjE3ODM1MDUyNzcsImVtYWlsIjoiZmluYW5jZV8xNDg1NjFAc3VyZXBhc3MuaW8iLCJ0ZW5hbnRfaWQiOiJtYWluIiwidXNlcl9jbGFpbXMiOnsic2NvcGVzIjpbInVzZXIiXX19.h21Zd8pbRV_XRftQ4bL0PsLkN5sH9kdMjlq25DuAg90',
  surepassRequestTimeoutMs: Number(process.env.SUREPASS_REQUEST_TIMEOUT_MS || 10000),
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
    `http://localhost:${process.env.PORT || 3000}/api/marketplace-payments/payu/webhook`,
  payuFailureUrl:
    process.env.PAYU_FAILURE_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/marketplace-payments/payu/webhook`,
  payuWebhookUrl:
    process.env.PAYU_WEBHOOK_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/marketplace-payments/payu/webhook`,
  payuPaymentLinksUrl: process.env.PAYU_PAYMENT_LINKS_URL || '',
  paymentScreenPayuSuccessUrl:
    process.env.PAYMENT_SCREEN_PAYU_SUCCESS_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/payments/payu/webhook`,
  paymentScreenPayuFailureUrl:
    process.env.PAYMENT_SCREEN_PAYU_FAILURE_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/payments/payu/webhook`,
  paymentScreenPayuWebhookUrl:
    process.env.PAYMENT_SCREEN_PAYU_WEBHOOK_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/payments/payu/webhook`,
  cashfreeMode: process.env.CASHFREE_MODE || 'sandbox',
  cashfreeClientId: process.env.CASHFREE_CLIENT_ID || '',
  cashfreeClientSecret: process.env.CASHFREE_CLIENT_SECRET || 'cfsk_ma_test_9bcfa79b624f3de0e0e7699c5eb37bd1_6cf1ef64',
  cashfreeWebhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || process.env.CASHFREE_CLIENT_SECRET || '',
  cashfreeApiVersion: process.env.CASHFREE_API_VERSION || '2023-08-01',
  cashfreeApiBaseUrl:
    process.env.CASHFREE_API_BASE_URL ||
    (process.env.CASHFREE_MODE === 'production'
      ? 'https://api.cashfree.com/pg'
      : 'https://sandbox.cashfree.com/pg'),
  cashfreeCheckoutUrl:
    process.env.CASHFREE_CHECKOUT_URL ||
    (process.env.CASHFREE_MODE === 'production'
      ? 'https://payments.cashfree.com/checkout'
      : 'https://sandbox.cashfree.com/checkout'),
  cashfreeReturnUrl:
    process.env.CASHFREE_RETURN_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/payments/cashfree/webhook`,
  cashfreeWebhookUrl:
    process.env.CASHFREE_WEBHOOK_URL ||
    `http://localhost:${process.env.PORT || 3000}/api/payments/cashfree/webhook`,
};
