const TOKEN_KEY = 'sabaq.adminToken';

export const getToken = () => localStorage.getItem(TOKEN_KEY) ?? '';
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(path, init = {}) {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}`, ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ApiError(res.status, body.message ?? body.error ?? `HTTP ${res.status}`);
    err.code = body.error;
    throw err;
  }
  return body;
}

export const api = {
  ready: () => request('/readyz'),
  stats: () => request('/api/stats'),
  learners: (offset = 0) => request(`/api/learners?limit=25&offset=${offset}`),
  learner: (id) => request(`/api/learners/${id}`),
  questions: () => request('/api/questions'),
  evals: () => request('/api/evals/latest'),
  me: () => request('/api/me'),
  help: () => request('/api/help'),
  teachers: () => request('/api/teachers'),
  decide: (id, decision) => request(`/api/teachers/${id}/${decision}`, { method: 'POST' }),
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  signup: (name, email, password) => request('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name, email, password }) }),
  simulate: (from, text) => request('/dev/simulate', { method: 'POST', body: JSON.stringify({ from, text }) }),
};
