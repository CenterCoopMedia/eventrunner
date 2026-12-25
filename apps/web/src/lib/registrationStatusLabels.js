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

export const REQUEST_ARRIVED = [
  'Your request to attend arrived. You get an email when the organizers approve it.',
  'Recibimos tu solicitud para asistir. Te llegará un correo cuando el equipo organizador la apruebe.',
];

/**
 * Whether the organizers still have to approve this account, on a site where
 * people register with one (`registersHere`, from takesSiteRegistrations).
 * Speakers and the site team stay 'pending' and wait for no approval.
 */
export function waitsForApproval(profile, attendeeAccess, registersHere) {
  return registersHere && profile?.registrationStatus === 'pending' && !attendeeAccess && profile.role !== 'site_team';
}
