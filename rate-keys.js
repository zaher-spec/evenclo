// rate-keys.js
// Rate-limit keys for people inside a venue. A hall's guest wifi puts every
// phone behind one address, so a per-IP limit there is a limit on the whole
// hall: the 41st connection request or the 121st hunt start of the morning was
// refused for everybody. These key a limit on the person instead, and fall
// back to the IP only when the request names nobody.
//
// The credential is hashed: the rate-limit table must never hold a session
// token or a ticket code.

import { createHash } from 'crypto';
import { readAttendeeToken, personalLinkToken } from './attendee-auth.js';
import { readExhibitorToken } from './exhibitor-auth.js';
import { clientIp } from './bot-protection.js';

const h = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 32);

// Who the request says it is, or null. A signed session (attendee or stand
// staff) is verified here, so it cannot be forged into a fresh bucket. The
// personal ?t= link is not verified until the route looks it up, so it only
// counts where `link` is on — routes that refuse an unknown link anyway, where
// a made-up one buys a 401, not a free bucket.
export function personKey(req, { link = true } = {}) {
  const a = readAttendeeToken(req);
  if (a && a.type === 'attendee' && a.sub) return 'a:' + h(a.sub);
  if (req.exhibitorUser?.id) return 'x:' + h(req.exhibitorUser.id);
  const x = readExhibitorToken(req);
  if (x && x.sub) return 'x:' + h(x.sub);
  const t = link ? personalLinkToken(req) : null;
  return t ? 't:' + h(t) : null;
}

// keyFn for rateLimitMiddleware on a route that requires a signed-in person.
export const perPerson = (req) => personKey(req) || clientIp(req);
// keyFn for a public route: only a verified session moves a caller off the IP.
export const perSession = (req) => personKey(req, { link: false }) || clientIp(req);
