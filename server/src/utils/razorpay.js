import crypto from 'crypto';

// Thin Razorpay client. Keys come from the environment only.
export const razorpayKeys = () => ({
  keyId: process.env.RAZORPAY_KEY_ID || '',
  secret: process.env.RAZORPAY_KEY_SECRET || ''
});
export const onlineEnabled = () => Boolean(razorpayKeys().keyId && razorpayKeys().secret);

async function call(method, path, body) {
  const { keyId, secret } = razorpayKeys();
  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}`
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.description || `Gateway error ${response.status}`);
    error.gateway = true;
    throw error;
  }
  return data;
}

export const createOrder = (payload) => call('POST', '/orders', payload);
export const fetchPayment = (id) => call('GET', `/payments/${encodeURIComponent(id)}`);
export const fetchOrderPayments = async (orderId) =>
  (await call('GET', `/orders/${encodeURIComponent(orderId)}/payments`)).items || [];

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function validCheckoutSignature(orderId, paymentId, signature) {
  const expected = crypto.createHmac('sha256', razorpayKeys().secret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqual(expected, signature);
}

export function validWebhookSignature(rawBody, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
  if (!secret || !rawBody) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEqual(expected, signature);
}
