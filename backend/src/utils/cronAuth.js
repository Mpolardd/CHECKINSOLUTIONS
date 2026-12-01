const crypto = require('crypto');
const jwt = require('jsonwebtoken');

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Authorises a scheduled-job request. Accepts the CRON_SECRET (as Vercel sends it,
 * `Authorization: Bearer <secret>`, or as `x-cron-secret`) or an ADMIN/SUPER_ADMIN
 * access token. With no CRON_SECRET configured, only admin tokens are accepted.
 */
function isCronAuthorized(req) {
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const cronSecret = process.env.CRON_SECRET;

  if (cronSecret) {
    if (safeEqual(req.headers['x-cron-secret'] || '', cronSecret)) return true;
    if (bearer && safeEqual(bearer, cronSecret)) return true;
  }

  const jwtSecret = process.env.JWT_ACCESS_SECRET;
  if (bearer && jwtSecret) {
    try {
      const decoded = jwt.verify(bearer, jwtSecret);
      return decoded.role === 'SUPER_ADMIN' || decoded.role === 'ADMIN';
    } catch {
      return false;
    }
  }
  return false;
}

module.exports = { isCronAuthorized };
