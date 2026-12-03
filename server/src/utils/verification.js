import crypto from 'crypto';

export const CODE_TTL_MINUTES = 10;
export const MAX_ATTEMPTS = 5;

export const makeCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
export const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

// No SMS or e-mail provider is wired into this project yet. Until one is
// configured the code is written to the server log, and outside production
// it is also returned to the client so the flow can be tested end to end.
// In production without a provider the flow is refused instead of faked.
export function deliveryMode() {
  if (process.env.VERIFICATION_PROVIDER) return 'provider';
  return process.env.NODE_ENV === 'production' ? 'unavailable' : 'development';
}

export async function deliverCode(field, target, code) {
  const channel = field === 'phone' ? 'SMS' : 'e-mail';
  console.log(`[verification] ${channel} code for ${target}: ${code}`);
  return { channel };
}
