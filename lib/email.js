// Sends MakeTurn email through Resend. Needs RESEND_API_KEY and MAKETURN_FROM_EMAIL (a verified sending domain).
// With either missing: production throws EMAIL_NOT_CONFIGURED; elsewhere the message is logged, so the sign-in
// code can be read from the console.
async function sendEmail({ to, subject, text }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAKETURN_FROM_EMAIL;
  if (!key || !from) {
    if (process.env.NODE_ENV === 'production') throw Object.assign(new Error('Email is not configured'), { code: 'EMAIL_NOT_CONFIGURED' });
    console.log(`[email not configured] to=${to} subject=${subject}\n${text}`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject, text }),
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status}`);
}

module.exports = { sendEmail };
