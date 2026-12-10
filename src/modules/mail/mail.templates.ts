/** Minimal, inline-styled email bodies. Every one has a plain-text version. */

const BRAND = 'Wedding Card';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(heading: string, bodyHtml: string): string {
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#fbf8f3;font-family:Georgia,serif;color:#3a2a2a">
  <table role="presentation" width="100%" style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #eadfd2;border-radius:12px">
    <tr><td style="padding:32px">
      <p style="margin:0 0 8px;font-size:14px;letter-spacing:2px;text-transform:uppercase;color:#9a7b3f">${BRAND}</p>
      <h1 style="margin:0 0 16px;font-size:26px;color:#7a2333">${heading}</h1>
      ${bodyHtml}
    </td></tr>
  </table>
</body></html>`;
}

function button(link: string, label: string): string {
  return `<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#7a2333;color:#fff;text-decoration:none;border-radius:8px;font-family:Arial,sans-serif">${label}</a></p>
<p style="font-size:13px;color:#7a6a6a;font-family:Arial,sans-serif">Or paste this link into your browser:<br>${escapeHtml(link)}</p>`;
}

export function verifyEmailEmail(name: string, link: string) {
  const safeName = escapeHtml(name);
  return {
    subject: `Confirm your email for ${BRAND}`,
    html: layout(
      'Confirm your email',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, please confirm your email address to finish setting up your account. The link is valid for 24 hours.</p>${button(link, 'Confirm email')}`,
    ),
    text: `Hi ${name},\n\nConfirm your email address (valid for 24 hours):\n${link}\n\nIf you didn't create an account, you can ignore this email.`,
  };
}

export function passwordResetEmail(name: string, link: string) {
  const safeName = escapeHtml(name);
  return {
    subject: `Reset your ${BRAND} password`,
    html: layout(
      'Reset your password',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, we received a request to reset your password. The link is valid for 1 hour. If you didn't ask for this, you can ignore this email.</p>${button(link, 'Choose a new password')}`,
    ),
    text: `Hi ${name},\n\nReset your password (valid for 1 hour):\n${link}\n\nIf you didn't request this, you can ignore this email.`,
  };
}

export function refundNoticeEmail(
  name: string,
  refund: { templateName: string; amountInPaise: number; refundId: string },
) {
  const amount = formatInr(refund.amountInPaise);
  const safeName = escapeHtml(name);
  const safeTemplate = escapeHtml(refund.templateName);
  return {
    subject: `Refund of ${amount} on its way`,
    html: layout(
      'Your refund is on its way',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, we've refunded <strong>${amount}</strong> for the <strong>${safeTemplate}</strong> design to your original payment method. It usually reaches your account within 5 to 7 working days.</p>
<p style="font-family:Arial,sans-serif;line-height:1.5">As our refund policy describes, the invitation made with this design has been removed from your account.</p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#7a6a6a">Refund reference: ${escapeHtml(refund.refundId)}</p>`,
    ),
    text: `Hi ${name},

We've refunded ${amount} for the ${refund.templateName} design to your original payment method. It usually reaches your account within 5 to 7 working days.

As our refund policy describes, the invitation made with this design has been removed from your account.

Refund reference: ${refund.refundId}`,
  };
}

function formatInr(amountInPaise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(amountInPaise / 100);
}

export function orderConfirmationEmail(
  name: string,
  order: {
    templateName: string;
    amountInPaise: number;
    paymentId: string;
    link: string;
    receiptLink: string;
  },
) {
  const amount = formatInr(order.amountInPaise);
  const safeName = escapeHtml(name);
  const safeTemplate = escapeHtml(order.templateName);
  return {
    subject: `Payment received: your ${order.templateName} invitation is ready`,
    html: layout(
      'Thank you! Your invitation is ready',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, we've received your payment of <strong>${amount}</strong> for the <strong>${safeTemplate}</strong> design. Your invitation is ready for you to personalise.</p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#7a6a6a">Payment reference: ${escapeHtml(order.paymentId)}. <a href="${escapeHtml(order.receiptLink)}" style="color:#7a2333">View your receipt</a></p>${button(order.link, 'Personalise your invitation')}`,
    ),
    text: `Hi ${name},

We've received your payment of ${amount} for the ${order.templateName} design. Your invitation is ready to personalise:
${order.link}

Payment reference: ${order.paymentId}
Your receipt: ${order.receiptLink}`,
  };
}

export function emailChangeEmail(name: string, newEmail: string, link: string) {
  const safeName = escapeHtml(name);
  return {
    subject: `Confirm your new email for ${BRAND}`,
    html: layout(
      'Confirm your new email',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, please confirm that <strong>${escapeHtml(newEmail)}</strong> is your new email address for ${BRAND}. Until you do, your account keeps its current address. The link is valid for 24 hours.</p>${button(link, 'Confirm new email')}`,
    ),
    text: `Hi ${name},\n\nConfirm ${newEmail} as your new email address for ${BRAND} (valid for 24 hours):\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
  };
}

export function emailChangedNoticeEmail(name: string, newEmail: string) {
  const safeName = escapeHtml(name);
  return {
    subject: `Your ${BRAND} email address was changed`,
    html: layout(
      'Your email address was changed',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, the email address of your ${BRAND} account is now <strong>${escapeHtml(newEmail)}</strong>. From now on, sign in with that address.</p>
<p style="font-family:Arial,sans-serif;line-height:1.5">If you didn't make this change, reply to this email straight away so we can secure your account.</p>`,
    ),
    text: `Hi ${name},\n\nThe email address of your ${BRAND} account is now ${newEmail}. From now on, sign in with that address.\n\nIf you didn't make this change, reply to this email straight away so we can secure your account.`,
  };
}

export function passwordChangedEmail(name: string) {
  const safeName = escapeHtml(name);
  return {
    subject: `Your ${BRAND} password was changed`,
    html: layout(
      'Your password was changed',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, the password of your ${BRAND} account was just changed, and your other devices were signed out.</p>
<p style="font-family:Arial,sans-serif;line-height:1.5">If you didn't do this, use "Forgot password" on the sign-in page to choose a new one, and reply to this email so we can help.</p>`,
    ),
    text: `Hi ${name},\n\nThe password of your ${BRAND} account was just changed, and your other devices were signed out.\n\nIf you didn't do this, use "Forgot password" on the sign-in page to choose a new one, and reply to this email so we can help.`,
  };
}

/** Customer text in a subject line: no line breaks, at most 80 characters. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80);

/** "your invitation" / "your 2 invitations" */
const invitationsPhrase = (n: number) =>
  n === 1 ? 'your published invitation' : `your ${n} published invitations`;

export function accountSuspendedEmail(
  name: string,
  reason: string,
  linksTakenOffline = 0,
) {
  const safeName = escapeHtml(name);
  const links =
    linksTakenOffline > 0
      ? `We've also taken ${invitationsPhrase(linksTakenOffline)} offline: guests who open the link see that it isn't available.`
      : null;
  return {
    subject: `Your ${BRAND} account has been suspended`,
    html: layout(
      'Your account has been suspended',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, our team has suspended your ${BRAND} account, so you can't sign in for now.</p>
<p style="font-family:Arial,sans-serif;line-height:1.5"><strong>Reason:</strong> ${escapeHtml(reason)}</p>
${links ? `<p style="font-family:Arial,sans-serif;line-height:1.5">${links}</p>\n` : ''}<p style="font-family:Arial,sans-serif;line-height:1.5">If you think this is a mistake, reply to this email and we'll look into it.</p>`,
    ),
    text: `Hi ${name},\n\nOur team has suspended your ${BRAND} account, so you can't sign in for now.\n\nReason: ${reason}\n\n${links ? `${links}\n\n` : ''}If you think this is a mistake, reply to this email and we'll look into it.`,
  };
}

export function accountReactivatedEmail(
  name: string,
  signInLink: string,
  linksRestored = 0,
) {
  const safeName = escapeHtml(name);
  const links =
    linksRestored > 0
      ? ` ${linksRestored === 1 ? 'Your invitation is' : 'Your invitations are'} back online at the same link.`
      : '';
  return {
    subject: `Your ${BRAND} account is active again`,
    html: layout(
      'Your account is active again',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, your ${BRAND} account is no longer suspended. You can sign in again.${links}</p>${button(signInLink, 'Sign in')}`,
    ),
    text: `Hi ${name},\n\nYour ${BRAND} account is no longer suspended. You can sign in again:\n${signInLink}${links ? `\n\n${links.trim()}` : ''}`,
  };
}

export function invitationDisabledEmail(
  name: string,
  invitation: { title: string; url: string },
  note: string,
  dashboardLink: string,
) {
  const safeName = escapeHtml(name);
  return {
    subject: `Your invitation "${oneLine(invitation.title)}" has been taken offline`,
    html: layout(
      'Your invitation has been taken offline',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, our team has taken your invitation <strong>${escapeHtml(invitation.title)}</strong> offline. Guests who open ${escapeHtml(invitation.url)} now see that it isn't available.</p>
<p style="font-family:Arial,sans-serif;line-height:1.5"><strong>Why:</strong> ${escapeHtml(note)}</p>
<p style="font-family:Arial,sans-serif;line-height:1.5">You can still edit it, but you can't publish it or change its link until we put it back online. If you think this is a mistake, or once you've fixed the problem, reply to this email.</p>${button(dashboardLink, 'Open your invitations')}`,
    ),
    text: `Hi ${name},\n\nOur team has taken your invitation "${invitation.title}" offline. Guests who open ${invitation.url} now see that it isn't available.\n\nWhy: ${note}\n\nYou can still edit it, but you can't publish it or change its link until we put it back online. If you think this is a mistake, or once you've fixed the problem, reply to this email.\n\n${dashboardLink}`,
  };
}

export function invitationEnabledEmail(
  name: string,
  invitation: { title: string; url: string; live: boolean },
) {
  const safeName = escapeHtml(name);
  const where = invitation.live
    ? `Guests can open it again at ${invitation.url}.`
    : 'You can publish it again whenever you like.';
  return {
    subject: `Your invitation "${oneLine(invitation.title)}" is back online`,
    html: layout(
      'Your invitation is back online',
      `<p style="font-family:Arial,sans-serif;line-height:1.5">Hi ${safeName}, our team has put your invitation <strong>${escapeHtml(invitation.title)}</strong> back online. ${escapeHtml(where)}</p>`,
    ),
    text: `Hi ${name},\n\nOur team has put your invitation "${invitation.title}" back online. ${where}`,
  };
}
