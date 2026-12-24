import { describe, expect, it } from 'vitest';
import { sessionTypeIcon, sessionFormatWord, sessionTypeLabel, sessionTypeSlots } from './sessionTypes.js';

describe('sessionTypeLabel', () => {
  it('raises the first letter of an all-lowercase format', () => {
    expect(sessionTypeLabel('lightning talk')).toBe('Lightning talk');
  });

  it('keeps a format the organizer cased themselves', () => {
    expect(sessionTypeLabel('iOS workshop')).toBe('iOS workshop');
    expect(sessionTypeLabel('Panel')).toBe('Panel');
  });

  it('says the everyday words in Spanish, and no other', () => {
    expect(sessionTypeLabel('break', 'es')).toBe('Pausa');
    expect(sessionTypeLabel('Workshop', 'es')).toBe('Taller');
    expect(sessionTypeLabel('data workshop', 'es')).toBe('Data workshop');
    // Two choices in the schedule's filter never read the same.
    expect(sessionTypeLabel('check-in', 'es')).not.toBe(sessionTypeLabel('registration', 'es'));
    expect(sessionFormatWord('break', 'es')).toBe('Pausa');
    expect(sessionFormatWord('iOS workshop', 'es')).toBe('iOS workshop');
    expect(sessionFormatWord('break', 'en')).toBe('break');
  });

  it('says nothing for a missing format', () => {
    expect(sessionTypeLabel(undefined)).toBe('');
    expect(sessionTypeLabel('')).toBe('');
  });
});

describe('sessionTypeIcon', () => {
  it('matches whole words and falls back to a plain session', () => {
    expect(sessionTypeIcon('Opening keynote')).toBe('keynote');
    expect(sessionTypeIcon('Lightning talks')).toBe('lightning');
    expect(sessionTypeIcon('Paneling demo')).toBe('session');
  });
});

describe('sessionTypeSlots', () => {
  it('gives each format a slot in order of first appearance', () => {
    const slots = sessionTypeSlots(['panel', 'break', 'panel']);
    expect(slots.get('panel')).toBe(1);
    expect(slots.get('break')).toBe(2);
  });
});
