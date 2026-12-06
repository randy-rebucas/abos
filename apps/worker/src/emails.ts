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
    case 'order.updated': {
      const store = config.STOREFRONT_URL.replace(/\/$/, '');
      const url = `${store}/${p.slug}/orders/${p.orderId}`;
      const shop = p.shopName!;
      const total = money(Number(event.payload.total), p.currency!);
      const view = { label: 'View your order', url };
      switch (p.status) {
        case 'placed':
          return render(
            p.email!,
            `${shop}: order ${p.number} received`,
            `Hello ${p.name},`,
            [
              `${shop} has your order ${p.number} (${total}${p.paymentStatus === 'paid' ? ', paid' : ''}).`,
              p.fulfilment === 'pickup'
                ? 'We will email you when it is ready for pickup.'
                : 'We will email you when it is on its way.',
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
    default:
      return null;
  }
}
