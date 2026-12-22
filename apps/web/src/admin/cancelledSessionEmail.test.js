import { describe, expect, it } from 'vitest';
import { draftProblems } from './components/AnnouncementEmailComposer.jsx';
import { cancelledSessionEmail } from './cancelledSessionEmail.js';

const EVENT = { timezone: 'America/Chicago', days: [{ id: 'd1', label: 'Friday', date: '2026-10-16' }] };
const row = { id: 's1', live: {
  title: 'Maps clinic', description: 'Bring a map.', dayId: 'd1', startTime: '09:00', endTime: '10:00', location: 'Room 2', cancelled: true,
  translations: { es: { title: 'Clínica de mapas', description: 'Trae un mapa.' } },
} };
const URL = 'https://events.example.org/schedule/s1';

describe('cancelledSessionEmail', () => {
  it('names the session, its time and its room, and is ready to preview', () => {
    const draft = cancelledSessionEmail(row, EVENT, URL);
    expect(draft.subject).toBe('Cancelled: Maps clinic');
    expect(draft.message).toMatch(/^“Maps clinic” \(Friday, 9:00.*10:00 AM CDT, Room 2\) is cancelled/);
    expect(draft.linkUrl).toBe(URL);
    expect(draft).not.toHaveProperty('spanishSubject');
    expect(draftProblems(draft)).toEqual({});
  });

  it('adds the Spanish version on a bilingual site', () => {
    const draft = cancelledSessionEmail(row, { ...EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } }, URL);
    expect(draft.spanishSubject).toBe('Cancelada: Clínica de mapas');
    expect(draft.spanishMessage).toContain('está cancelada');
    expect(draftProblems(draft)).toEqual({});
  });
});
