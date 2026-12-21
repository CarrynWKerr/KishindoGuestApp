const RESERVATIONS_EMAIL = 'reservations@kishindowild.com';

export class NotificationDeliveryError extends Error {}

export async function sendGuestEditNotification(env, {
  nbid,
  suite,
  isComplete,
  submitted = false,
  updatedAt,
  staffUrl
}) {
  const apiKey = env.RESEND_API_KEY;
  const from = env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) {
    throw new NotificationDeliveryError('Resend is not configured.');
  }

  const bookingLabel = String(nbid).replace(/[\r\n]/g, ' ').slice(0, 100);
  const suiteLabel = String(suite).replace(/[\r\n]/g, ' ').slice(0, 100);
  let response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from,
        to: [RESERVATIONS_EMAIL],
        subject: `Guest form updated — NBID ${bookingLabel} — ${suiteLabel}`,
        text: [
          'A guest saved changes to their Kishindo pre-arrival form.',
          `Booking: NBID ${bookingLabel}`,
          `Suite: ${suiteLabel}`,
          `Form status: ${submitted ? (isComplete?'Submitted — Complete':'Submitted — Partial (information outstanding)') : (isComplete?'Complete (saved)':'In progress')}`,
          `Saved at: ${updatedAt}`,
          `Staff portal: ${staffUrl}`
        ].join('\n')
      })
    });
  } catch {
    throw new NotificationDeliveryError('Resend could not be reached.');
  }

  if (!response.ok) {
    throw new NotificationDeliveryError(`Resend rejected the notification (${response.status}).`);
  }
}
