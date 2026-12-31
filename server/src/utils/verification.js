import crypto from 'crypto';

export const CODE_TTL_MINUTES = 10;
export const MAX_ATTEMPTS = 5;

export const makeCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
export const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

// No SMS or e-mail provider is wired into this project yet. A provider is
// connected by registering a sender with setVerificationSender(); until then:
// - outside production the code is written to the server log and returned to
//   the client, so the flow can be tested end to end;
// - in production the flow is refused (503) instead of faked.
// VERIFICATION_PROVIDER alone no longer counts as a provider: it used to make
// the flow "succeed" while the real code was only written to the server log.
let sender = null;

/** Registers the function that delivers a code: (channel, target, text) => Promise. */
export function setVerificationSender(fn) {
  sender = typeof fn === 'function' ? fn : null;
}

export function deliveryMode() {
  if (sender) return 'provider';
  return process.env.NODE_ENV === 'production' || process.env.VERIFICATION_PROVIDER ? 'unavailable' : 'development';
}

const mask = (target) => String(target || '').replace(/^(.{2}).*(.{2})$/, '$1***$2');

export async function deliverCode(field, target, code) {
  const channel = field === 'phone' ? 'SMS' : 'e-mail';
  if (sender) {
    // The code goes only to the provider; the log never contains it.
    await sender(channel, target, `Your verification code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes.`);
    console.log(`[verification] ${channel} code sent to ${mask(target)}`);
    return { channel };
  }
  if (deliveryMode() !== 'development') throw Object.assign(new Error('Verification service is not configured'), { status: 503 });
  console.log(`[verification] ${channel} code for ${target}: ${code}`);
  return { channel };
}
