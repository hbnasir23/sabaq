import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const SESSION_DAYS = 7;

// Who may open the register:
//   admin   - holds ADMIN_TOKEN; sees everything and approves teachers
//   teacher - signed up, approved by an admin, signs in with email + password
// Teacher sessions are stateless signed tokens, but every request re-reads the teacher's
// status, so rejecting a teacher locks them out at once.
export function createAuth({ db, config }) {
  const secret = config.sessionSecret || createHash('sha256').update(`sabaq-session:${config.adminToken}`).digest();

  function sign(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `t.${body}.${mac(body)}`;
  }
  function mac(body) {
    return createHmac('sha256', secret).update(body).digest('base64url');
  }
  function verify(token) {
    const [prefix, body, sig] = token.split('.');
    if (prefix !== 't' || !body || !sig || !safeEqual(sig, mac(body))) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString());
      return typeof p.sub === 'number' && p.exp > Date.now() ? p : null;
    } catch {
      return null;
    }
  }

  return {
    // -> { role: 'admin' } | { role: 'teacher', id, name, email } | null
    async identify(req) {
      const header = req.get('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!token) return null;
      if (safeEqual(token, config.adminToken)) return { role: 'admin', name: 'Admin' };
      const p = verify(token);
      if (!p) return null;
      const { rows } = await db.query("SELECT id, name, email FROM teachers WHERE id = $1 AND status = 'approved'", [p.sub]);
      return rows.length ? { role: 'teacher', ...rows[0] } : null;
    },
    issue(teacherId) {
      return sign({ sub: teacherId, exp: Date.now() + SESSION_DAYS * 86_400_000 });
    },
    hashPassword,
    checkPassword,
  };
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const got = await scrypt(password, Buffer.from(salt, 'base64url'), 32);
  return timingSafeEqual(got, Buffer.from(hash, 'base64url'));
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
