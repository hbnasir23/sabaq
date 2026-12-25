import { Router } from 'express';
import { z } from 'zod';

// Public sign-up / sign-in for teachers. New accounts wait for an admin's approval.
const signupBody = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(200),
});
const loginBody = z.object({
  email: z.string().trim().toLowerCase().max(200),
  password: z.string().min(1).max(200),
});

// A real hash of a random password, so unknown emails take as long as known ones.
let dummyHash;

export function authRouter({ db, auth }) {
  const r = Router();

  r.post('/signup', async (req, res) => {
    const p = signupBody.safeParse(req.body);
    if (!p.success) {
      const field = p.error.issues[0]?.path[0];
      const msg = { name: 'Please enter your name.', email: 'Please enter a valid email.', password: 'Password needs at least 8 characters.' }[field];
      return res.status(400).json({ error: msg ?? 'Please check the form.' });
    }
    const { name, email, password } = p.data;
    const { rows } = await db.query(
      'INSERT INTO teachers (name, email, pass_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id',
      [name, email, await auth.hashPassword(password)],
    );
    if (!rows.length) return res.status(409).json({ error: 'That email already has an account. Try signing in.' });
    res.status(201).json({ status: 'pending' });
  });

  r.post('/login', async (req, res) => {
    const p = loginBody.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: 'Enter your email and password.' });
    const { rows } = await db.query('SELECT id, name, pass_hash, status FROM teachers WHERE email = $1', [p.data.email]);
    const t = rows[0];
    dummyHash ??= await auth.hashPassword(Math.random().toString(36));
    const ok = await auth.checkPassword(p.data.password, t?.pass_hash ?? dummyHash);
    if (!t || !ok) return res.status(401).json({ error: 'Wrong email or password.' });
    if (t.status === 'pending') return res.status(403).json({ error: 'pending', message: 'Your account is waiting for an admin to approve it. You can sign in once you are approved.' });
    if (t.status === 'rejected') return res.status(403).json({ error: 'rejected', message: 'Your request to join this register was not approved.' });
    res.json({ token: auth.issue(t.id), name: t.name });
  });

  return r;
}
