import { CONFIRMATIONS, METRICS, type Metric } from '@abos/contracts';
import { deriveToken } from '@abos/security';
import type { WorkerConfig } from './config.js';
import type { DomainEventJob } from './relay.js';

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function render(
  to: string,
  subject: string,
  greeting: string,
  paragraphs: string[],
  action?: { label: string; url: string },
): Email {
  const text = [
    greeting,
    '',
    ...paragraphs.flatMap((p) => [p, '']),
    ...(action ? [`${action.label}: ${action.url}`, ''] : []),
    'ABOS',
  ]
    .join('\n')
    .trim();
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#0f172a;max-width:560px;margin:24px auto;line-height:1.5">
<p>${escape(greeting)}</p>
${paragraphs.map((p) => `<p>${escape(p)}</p>`).join('\n')}
${
  action
    ? `<p><a href="${escape(action.url)}" style="display:inline-block;background:#0e7490;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${escape(action.label)}</a></p>
<p style="font-size:13px;color:#475569">Or open this link: ${escape(action.url)}</p>`
    : ''
}
<p style="font-size:13px;color:#475569">ABOS</p>
</body></html>`;
  return { to, subject, text, html };
}

/** Integer minor units as money ("PHP 1,250.00"). */
function money(minor: number, currency: string): string {
  return `${currency} ${(minor / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * The email for an event, or null if the event sends none. Links carry a token re-derived from the
 * record id (see @abos/security), so no secret ever travels through the outbox or the queue.
 */
export function emailFor(event: DomainEventJob, config: WorkerConfig): Email | null {
  const p = event.payload as Record<string, string>;
  const web = config.WEB_ADMIN_URL.replace(/\/$/, '');
  const link = (path: string, purpose: 'email_verification' | 'password_reset' | 'invitation', id: string) =>
    `${web}${path}?token=${encodeURIComponent(deriveToken(config.TOKEN_SECRET, purpose, id))}`;

  switch (event.type) {
    case 'user.registered':
    case 'user.verification_requested':
      return render(
        p.email!,
        'Confirm your email address',
        `Hello ${p.name},`,
        ['Confirm your email address to finish setting up your ABOS account. The link works for 24 hours.'],
        { label: 'Confirm email', url: link('/verify-email', 'email_verification', p.tokenId!) },
      );
    case 'user.registration_existing':
      return render(
        p.email!,
        'You already have an ABOS account',
        `Hello ${p.name},`,
        [
          'Someone tried to create an ABOS account with this email address, which already has one.',
          'If it was you, sign in instead, or reset your password if you have forgotten it. If it was not you, you can ignore this email.',
        ],
        { label: 'Sign in', url: `${web}/sign-in` },
      );
    case 'user.password_reset_requested':
      return render(
        p.email!,
        'Reset your password',
        `Hello ${p.name},`,
        [
          'We received a request to reset your ABOS password. The link works for one hour.',
          'If you did not ask for this, ignore this email; your password stays the same.',
        ],
        { label: 'Choose a new password', url: link('/reset-password', 'password_reset', p.tokenId!) },
      );
    case 'user.password_changed':
      return render(p.email!, 'Your password was changed', `Hello ${p.name},`, [
        'The password for your ABOS account was just changed, and your other sessions were signed out.',
        'If this was not you, reset your password now and contact your administrator.',
      ]);
    case 'invitation.created':
      return render(
        p.email!,
        `You're invited to ${p.tenantName} on ABOS`,
        'Hello,',
        [
          `${p.inviterName} invited you to join ${p.tenantName} on ABOS.`,
          `Sign in or create an account with this email address to accept. The invitation expires on ${new Date(p.expiresAt!).toUTCString()}.`,
        ],
        { label: 'Accept invitation', url: link('/invite', 'invitation', p.invitationId!) },
      );
    case 'wholesale_buyer.invited': {
      const store = config.STOREFRONT_URL.replace(/\/$/, '');
      const token = deriveToken(
        config.TOKEN_SECRET,
        'buyer_invitation',
        `${p.buyerId}:${new Date(p.expiresAt!).toISOString()}`,
      );
      return render(
        p.email!,
        `${p.shopName}: order online for ${p.business}`,
        'Hello,',
        [
          `${p.inviterName} at ${p.shopName} invited you to order online for ${p.business}, at its wholesale prices.`,
          `Sign in or create an account with this email address to accept. The invitation expires on ${new Date(p.expiresAt!).toUTCString()}.`,
        ],
        { label: 'Accept invitation', url: `${store}/invite/${encodeURIComponent(token)}` },
      );
    }
    case 'order.updated': {
      const store = config.STOREFRONT_URL.replace(/\/$/, '');
      const url = `${store}/${p.slug}/orders/${p.orderId}`;
      const shop = p.shopName!;
      const total = money(Number(event.payload.total), p.currency!);
      const view = { label: 'View your order', url };
      const confirmed = event.payload.confirmed === true;
      const next =
        p.fulfilment === 'pickup'
          ? 'We will email you when it is ready for pickup.'
          : 'We will email you when it is on its way.';
      switch (p.status) {
        case 'submitted':
          return render(
            p.email!,
            `${shop}: order ${p.number} sent`,
            `Hello ${p.name},`,
            [
              `${shop} has your wholesale order ${p.number} (${total}).`,
              'The shop checks what it can supply and confirms the order; we will email you then.',
            ],
            view,
          );
        case 'awaiting_payment':
          if (!confirmed) return null;
          return render(
            p.email!,
            `${shop}: order ${p.number} confirmed, ready to pay`,
            `Hello ${p.name},`,
            [
              `${shop} confirmed your order ${p.number}. The total is ${total}.`,
              'Open the order to pay online. It is held for you until the date shown there.',
            ],
            view,
          );
        case 'placed':
          if (confirmed)
            return render(
              p.email!,
              `${shop}: order ${p.number} confirmed`,
              `Hello ${p.name},`,
              [
                `${shop} confirmed your order ${p.number} (${total}${p.paymentMode === 'account' ? ', to be charged to your account' : ''}).`,
                next,
              ],
              view,
            );
          return render(
            p.email!,
            `${shop}: order ${p.number} received`,
            `Hello ${p.name},`,
            [
              `${shop} has your order ${p.number} (${total}${p.paymentStatus === 'paid' ? ', paid' : ''}).`,
              next,
            ],
            view,
          );
        case 'ready':
          if (p.fulfilment !== 'pickup') return null;
          return render(
            p.email!,
            `${shop}: order ${p.number} is ready for pickup`,
            `Hello ${p.name},`,
            [
              `Your order ${p.number} is ready at ${shop}.`,
              p.paymentStatus === 'paid'
                ? 'It is paid; bring your order number.'
                : p.paymentMode === 'account'
                  ? 'It will be charged to your account; bring your order number.'
                  : `Please pay ${total} at pickup.`,
            ],
            view,
          );
        case 'dispatched':
          return render(
            p.email!,
            `${shop}: order ${p.number} is on its way`,
            `Hello ${p.name},`,
            [`${shop} has sent out your order ${p.number}.`],
            view,
          );
        case 'cancelled':
          return render(
            p.email!,
            `${shop}: order ${p.number} cancelled`,
            `Hello ${p.name},`,
            [
              `Your order ${p.number} was cancelled${p.reason ? `: ${p.reason}` : '.'}`,
              p.paymentStatus === 'refunded'
                ? `Your payment of ${total} is being refunded to the method you paid with.`
                : 'Nothing was charged.',
            ],
            view,
          );
        case 'expired':
          return render(
            p.email!,
            `${shop}: order ${p.number} expired`,
            `Hello ${p.name},`,
            [
              `Your order ${p.number} was not paid or picked up in time, so it was closed and its items released.`,
              'If a payment went through after this, the shop will refund it.',
            ],
            view,
          );
        default:
          return null;
      }
    }
    case 'device_alert.opened':
      return deviceAlertEmail(event.payload, web);
    case 'device_command.failed':
      return commandFailedEmail(event.payload, web);
    default:
      return null;
  }
}

const COMMAND_FAILURES: Record<string, string> = {
  no_ack: 'the device did not answer',
  expired: 'it could not be delivered before it expired',
};

/**
 * An automatic command (the leak rule) that did not take effect (Milestone 12b, ADR-042): the device
 * refused it, did not answer, or never received it. Sent to each person who handles alerts at the branch.
 */
function commandFailedEmail(p: Record<string, unknown>, web: string): Email | null {
  const email = typeof p.email === 'string' ? p.email : null;
  if (!email) return null;
  const tank = typeof p.tankCode === 'string' ? `tank ${p.tankCode}` : 'a tank';
  const device = typeof p.deviceName === 'string' ? p.deviceName : 'a device';
  const output = typeof p.outputName === 'string' ? p.outputName : 'an output';
  const reason =
    typeof p.reason === 'string' ? (COMMAND_FAILURES[p.reason] ?? `the device said: ${p.reason}`) : null;
  const why =
    p.status === 'rejected'
      ? `the device refused it${reason && p.reason ? ` (${String(p.reason)})` : ''}`
      : (reason ?? 'it did not complete');
  return render(
    email,
    `Automatic switch-off failed: ${output} on ${tank}`,
    `Hello ${String(p.name ?? '')},`,
    [
      `The leak rule at ${String(p.shopName ?? '')} tried to switch off ${output} on ${device} (${tank}), but ${why}.`,
      'Treat the pump as still running: switch it off at the tank if it is safe to do so.',
    ],
    {
      label: p.alertId ? 'Open the alert' : 'Open the device',
      url: p.alertId ? `${web}/devices/alerts/${String(p.alertId)}` : `${web}/devices/${String(p.deviceId)}`,
    },
  );
}

/** A confirmed device alert (Milestone 12a, ADR-041), to each person who handles alerts at the branch. */
function deviceAlertEmail(p: Record<string, unknown>, web: string): Email | null {
  const email = typeof p.email === 'string' ? p.email : null;
  if (!email) return null;
  const tank = typeof p.tankCode === 'string' ? `tank ${p.tankCode}` : 'a tank';
  const device = typeof p.deviceName === 'string' ? p.deviceName : 'a device';
  const shop = String(p.shopName ?? '');
  const action = { label: 'Open the alert', url: `${web}/devices/alerts/${String(p.alertId)}` };
  const greeting = `Hello ${String(p.name ?? '')},`;
  if (p.kind === 'no_data')
    return render(
      email,
      `No data from ${device} on ${tank}`,
      greeting,
      [
        `${device} on ${tank} at ${shop} has sent no readings within its interval. Missing data is not treated as normal: check the device, its power and its network.`,
      ],
      action,
    );
  const metric = typeof p.metric === 'string' && p.metric in METRICS ? (p.metric as Metric) : null;
  if (!metric) return null;
  const info = METRICS[metric];
  const confirmed = (
    CONFIRMATIONS[p.confirmation as keyof typeof CONFIRMATIONS] ?? String(p.confirmation)
  ).toLowerCase();
  if (p.kind === 'leak')
    return render(
      email,
      `Leak detected at ${tank}`,
      greeting,
      [
        `${device} reports a leak at ${tank} (${shop}), confirmed by: ${confirmed}.`,
        ...(typeof p.pumpsOff === 'number' && p.pumpsOff > 0
          ? [
              `The tank's leak rule sent a switch-off to ${p.pumpsOff} pump${p.pumpsOff === 1 ? '' : 's'}. The device page shows whether each one answered; switch them back on yourself once the tank is safe.`,
            ]
          : []),
        'Check the tank and its equipment now, then record what you did on the alert.',
      ],
      action,
    );
  const fmt = (v: unknown) => (v === null || v === undefined ? '—' : `${Number(v)} ${info.unit}`);
  const hasRange = p.rangeMin !== null || p.rangeMax !== null;
  const low = p.direction === 'low';
  return render(
    email,
    `${info.name} ${low ? 'low' : 'high'} at ${tank}`,
    greeting,
    [
      `${info.name} at ${tank} (${shop}) is ${fmt(p.value)}, ${low ? 'below' : 'above'} its range${hasRange ? ` (${fmt(p.rangeMin)} to ${fmt(p.rangeMax)})` : ''}, reported by ${device}.`,
      `Confirmed by: ${confirmed}.${p.unverifiedSensor === true ? ' The sensor is not calibrated or is past its calibration date, so check the value with a test kit.' : ''}`,
      'Check the tank, then record the corrective action on the alert.',
    ],
    action,
  );
}
