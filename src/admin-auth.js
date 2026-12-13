// Remembered admin logins. You log in once with the admin password (the DJ_KEY, which the crew
// keep in a shared Apple Keychain group, so it autofills), and that device stays logged in for
// 90 days, pushed back on every visit. The same login makes you admin in chat, no /auth needed.
// Changing the DJ_KEY logs every device out (that's how you remove someone).
const crypto = require('crypto');

const COOKIE = 'dlxr_admin_s';
const KEEP_MS = 90 * 864e5;

function createAdminAuth({ DJ_KEY }) {
  const secret = crypto.createHash('sha256').update('dlxr-admin-session:' + DJ_KEY).digest();
  const sign = s => crypto.createHmac('sha256', secret).update(s).digest('base64url');

  // Cookie = "<expiry>.<signature>"
  function loggedIn(cookieHeader) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookieHeader || '');
    if (!m) return false;
    const [exp, sig] = decodeURIComponent(m[1]).split('.');
    const want = Buffer.from(sign(exp)), got = Buffer.from(sig || '');
    return want.length === got.length && crypto.timingSafeEqual(want, got) && Date.now() < Number(exp);
  }
  const secure = req => !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(req.hostname);
  function logIn(req, res) {
    const exp = String(Date.now() + KEEP_MS);
    res.cookie(COOKIE, `${exp}.${sign(exp)}`, { httpOnly: true, secure: secure(req), sameSite: 'lax', path: '/', maxAge: KEEP_MS });
  }

  function routes(app) {
    app.get('/api/admin/me', (req, res) => {
      if (!loggedIn(req.headers.cookie)) return res.status(401).json({ error: 'not logged in' });
      logIn(req, res); // rolling: every visit keeps you in for another 90 days
      res.json({ ok: true });
    });
    app.post('/api/admin/logout', (req, res) => { res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true }); });
  }

  return { loggedIn, logIn, routes };
}

module.exports = { createAdminAuth };
