// The printed programme (design brief §2.1; visual stories, part 2).
//
// Two halves, and both are needed. What is IN the handout is markup, so it
// is rendered here; whether it is the only view on paper is a property of
// the stylesheet, so that half is asserted against index.css. jsdom applies
// no CSS, which is why one test cannot do both.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import SchedulePrint from './SchedulePrint.jsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const indexCss = fs.readFileSync(path.resolve(here, '..', 'index.css'), 'utf8');
const printCss = fs.readFileSync(path.resolve(here, 'schedulePrint.css'), 'utf8');

const EVENT = {
  timezone: 'America/Chicago',
  days: [
    { id: 'day-1', label: 'Day one', date: '2026-10-15', startTime: '09:00', endTime: '17:00' },
    { id: 'day-2', label: 'Day two', date: '2026-10-16', startTime: '09:00', endTime: '17:00' },
  ],
};
const COLUMNS = [
  { letter: 'A', name: 'Practice' },
  { letter: 'B', name: 'Sustainability' },
];
const SESSIONS = new Map([
  [
    'day-1',
    [
      {
        id: 'workshop',
        dayId: 'day-1',
        startTime: '10:30',
        endTime: '12:00',
        title: '[Fixture] Audience workshop',
        location: 'Room B',
        track: 'B',
        visible: true,
      },
      {
        id: 'clinic',
        dayId: 'day-1',
        startTime: '11:00',
        endTime: '12:00',
        title: '[Fixture] Survey clinic',
        location: 'Room B',
        track: 'B',
        parentId: 'workshop',
        visible: true,
      },
    ],
  ],
  [
    'day-2',
    [
      {
        id: 'plenary',
        dayId: 'day-2',
        startTime: '09:30',
        endTime: '10:15',
        title: '[Fixture] Closing plenary',
        location: 'Main hall',
        visible: true,
      },
    ],
  ],
]);

function renderPrint() {
  return render(
    <SchedulePrint
      days={EVENT.days}
      sessionsByDay={SESSIONS}
      columns={COLUMNS}
      eventConfig={EVENT}
    />,
  );
}

describe('the printed programme', () => {
  it('prints every day of the event, not the one on screen', () => {
    renderPrint();
    expect(screen.getByRole('heading', { name: /day one/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /day two/i })).toBeInTheDocument();
    expect(screen.getByText('[Fixture] Closing plenary')).toBeInTheDocument();
  });

  it('names every line by its letter and its name', () => {
    renderPrint();
    expect(screen.getByText(/B · Sustainability · Room B/)).toBeInTheDocument();
  });

  it('lists a calling point under its service, and says what it is part of', () => {
    const { container } = renderPrint();
    const calls = container.querySelector('.schedule-print__calls');
    expect(within(calls).getByText('[Fixture] Survey clinic', { exact: false })).toBeInTheDocument();
    expect(calls).toHaveTextContent('(part of [Fixture] Audience workshop)');
  });

  it('prints the room of a calling point that is not in the room of its service', () => {
    const [workshop, clinic] = SESSIONS.get('day-1');
    const calls = (child) => {
      const { container, unmount } = render(
        <SchedulePrint days={[EVENT.days[0]]} sessionsByDay={new Map([['day-1', [workshop, child]]])}
          columns={COLUMNS} eventConfig={EVENT} />,
      );
      const words = container.querySelector('.schedule-print__calls').textContent;
      unmount();
      return words;
    };
    expect(calls({ ...clinic, location: 'Room D' })).toContain('(part of [Fixture] Audience workshop) · Room D');
    // The same room is on the line above it already.
    expect(calls(clinic)).not.toContain('Room B');
  });

  it('says on paper that a session or a calling point is cancelled', () => {
    const [workshop, clinic] = SESSIONS.get('day-1');
    const { container } = render(
      <SchedulePrint
        days={[EVENT.days[0]]}
        sessionsByDay={new Map([['day-1', [{ ...workshop, cancelled: true }, { ...clinic, cancelled: true }]]])}
        columns={COLUMNS}
        eventConfig={EVENT}
      />,
    );
    expect(container.querySelector('.schedule-print__title')).toHaveTextContent('Cancelled: [Fixture] Audience workshop');
    expect(container.querySelector('.schedule-print__calls')).toHaveTextContent('Cancelled: [Fixture] Survey clinic');
  });

  it('carries the times a reader needs, and no control at all', () => {
    const { container } = renderPrint();
    expect(container.querySelector('.schedule-print__time').textContent).toBe('10:30 AM–12:00 PM');
    expect(container.querySelectorAll('button, a, input')).toHaveLength(0);
  });

  it('says so where a day has nothing on it yet', () => {
    render(
      <SchedulePrint
        days={EVENT.days}
        sessionsByDay={new Map()}
        columns={COLUMNS}
        eventConfig={EVENT}
      />,
    );
    expect(screen.getAllByText(/no sessions are announced for this day/i)).toHaveLength(2);
  });

  it('sets that line in the column the titles are in, not in the time column', () => {
    // A row is `--schedule-time-width 1fr`, and the time column is 7rem, so
    // a bare sentence in a row wraps over three ragged lines under the day
    // head with the rest of the sheet empty beside it. The line takes the
    // second cell, where every session title sits.
    const { container } = render(
      <SchedulePrint
        days={[EVENT.days[0]]}
        sessionsByDay={new Map()}
        columns={COLUMNS}
        eventConfig={EVENT}
      />,
    );
    const row = container.querySelector('.schedule-print__row');
    expect(row.children).toHaveLength(2);
    expect(row.children[0].textContent).toBe('');
    expect(row.children[1].textContent).toMatch(/no sessions are announced for this day/i);
  });
});

describe('the print stylesheet', () => {
  const printBlock = indexCss.slice(indexCss.indexOf('@media print')) + printCss;

  it('keeps the handout out of the page, and out of the reading order', () => {
    // `display: none` outside print media is what stops a screen reader
    // meeting every session twice.
    expect(indexCss).toMatch(/\.schedule-print \{\n {2}display: none;\n\}/);
  });

  it('swaps the two views rather than hiding the controls of one', () => {
    // In the first stylesheet: a served snapshot prints before scripts load.
    const firstPrint = indexCss.slice(indexCss.indexOf('@media print'));
    expect(firstPrint).toMatch(/\.schedule-screen \{\s*display: none;/);
    expect(firstPrint).toMatch(/\.schedule-print \{\s*display: block;/);
  });

  it('prints no control', () => {
    expect(printBlock).toMatch(/\.no-print,\s*\n\s*nav,\s*\n\s*footer,\s*\n\s*\.skip-link \{/);
  });

  it('prints at full contrast', () => {
    // Support lines that sit in the secondary ink on screen print in the
    // primary one: paper has no backlight.
    expect(printBlock).toContain('color: rgb(var(--color-text-primary-rgb));');
    expect(printBlock).not.toContain('--color-text-secondary-rgb');
  });

  it('asks the active preset for its register, and never names a theme', () => {
    // Type roles and rule tokens only. A rule that named a preset would be
    // a second design rather than the same handout in six registers.
    expect(printBlock).toMatch(/font-family: var\(--font-heading\)/);
    expect(printBlock).toMatch(/font-family: var\(--font-data\)/);
    expect(printBlock).not.toMatch(/data-theme/);
  });

  it('never breaks an entry across two sheets', () => {
    expect(printBlock).toContain('break-inside: avoid;');
  });
});
