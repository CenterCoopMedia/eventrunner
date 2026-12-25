import { ticketing } from '@generated/eventConfig.js';

// Owner-facing copy for the four §3.4 statuses. Neutral about the reason:
// the account owner is told what is true and what happens next, never why a
// decision went the way it did. [English, Spanish].
export const REGISTRATION_STATUS_LABELS = {
  pending: ['Registration under review', 'Inscripción en revisión'],
  ticketed: ['Ticket confirmed', 'Entrada confirmada'],
  approved: ['Registration approved', 'Inscripción aprobada'],
  revoked: ['Registration not active', 'Inscripción no activa'],
};

export const NO_TICKET_LABEL = ['No ticket on this account yet', 'Esta cuenta todavía no tiene entrada'];

/**
 * Whether the account waits for a ticket and not for an approval: a new
 * account on a site that sells tickets through Stripe (issue 2798). Speakers
 * have access without a ticket, and the site team needs none.
 */
export function waitsForTicket(profile, attendeeAccess) {
  return ticketing?.provider === 'stripe' && profile?.registrationStatus === 'pending'
    && !attendeeAccess && profile.role !== 'site_team';
}
