// Sends MakeTurn email through Resend. Needs RESEND_API_KEY and MAKETURN_FROM_EMAIL (a verified sending domain).
// With either missing, fail explicitly. Sign-in codes and message contents must never enter logs.
async function sendEmail({ to, subject, text }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAKETURN_FROM_EMAIL;
  if (!key || !from) {
    throw Object.assign(new Error('Email is not configured'), { code: 'EMAIL_NOT_CONFIGURED' });
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject, text }),
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status}`);
}

module.exports = { sendEmail };
