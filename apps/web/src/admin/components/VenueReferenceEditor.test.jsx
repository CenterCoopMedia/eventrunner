vi.mock('../../lib/firebaseSettings.js', async (importOriginal) => ({ ...await importOriginal(), storageBucketName: 'demo.appspot.com', storageDownloadOrigin: 'https://firebasestorage.example' }));
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Credential-free: the image picker resolves a thumbnail through
// Storage, and nothing here needs a bucket.
vi.mock('../../firebase.js', () => ({
  app: {}, auth: {}, db: {}, storage: {},
  appCheckEnabled: false,
  appCheckHeaders: async () => ({}),
}));

import VenueReferenceEditor, {
  normalizeVenueReferences,
  placeIdFromName,
  validateVenueMap,
  validateVenueReferences,
  venueReferencesPayload,
  mapImagePatch,
} from './VenueReferenceEditor.jsx';

describe('venue reference helpers', () => {
  it('generates a valid starting id and keeps stored ids marked as persisted', () => {
    expect(placeIdFromName('Main Hall — East')).toBe('main-hall-east');
    expect(
      normalizeVenueReferences({ places: [{ id: 'main-hall', name: 'Renamed hall' }] }).places[0],
    ).toMatchObject({ id: 'main-hall', persisted: true });
  });

  it('matches the shared place and movement validation before save', () => {
    const venue = {
      places: [
        { id: 'Main Hall', name: '', floor: '' },
        { id: 'studio', name: 'Studio', floor: '' },
      ],
      movements: [
        { from: 'studio', to: 'studio', walkingMinutes: '121', accessibleRoute: '' },
      ],
    };
    const errors = validateVenueReferences(venue);
    expect(errors.get('venue.places[0].id')).toMatch(/lowercase/);
    expect(errors.get('venue.places[0].name')).toMatch(/place name/);
    expect(errors.get('venue.movements[0].to')).toMatch(/different/);
    expect(errors.get('venue.movements[0].walkingMinutes')).toMatch(/0 to 120/);
  });

  it('rejects duplicate routes and accepts the reverse route', () => {
    const errors = validateVenueReferences({
      places: [
        { id: 'main-hall', name: 'Main hall' },
        { id: 'studio', name: 'Studio' },
      ],
      movements: [
        { from: 'main-hall', to: 'studio', walkingMinutes: '2' },
        { from: 'studio', to: 'main-hall', walkingMinutes: '3' },
        { from: 'main-hall', to: 'studio', walkingMinutes: '4' },
      ],
    });
    expect(errors.has('venue.movements[1].to')).toBe(false);
    expect(errors.get('venue.movements[2].to')).toMatch(/already recorded/);
  });

  it('rejects blank walking minutes before payload conversion', () => {
    const errors = validateVenueReferences({
      places: [
        { id: 'main-hall', name: 'Main hall' },
        { id: 'studio', name: 'Studio' },
      ],
      movements: [
        { from: 'main-hall', to: 'studio', walkingMinutes: '', accessibleRoute: '' },
      ],
    });
    expect(errors.get('venue.movements[0].walkingMinutes')).toMatch(/whole number/);
  });

  it('sends only the stored place fields, never the form’s own flags', () => {
    expect(
      venueReferencesPayload({
        places: [
          { id: 'hall-a', name: 'Hall A', floor: '', persisted: false, idTouched: true },
        ],
        movements: [],
      }).places,
    ).toEqual([{ id: 'hall-a', name: 'Hall A', floor: null }]);
  });

  it('sends a blank walking-minutes field as null rather than calling it zero', () => {
    // #227: Number('') is 0, and 0 is a real answer an operator can mean
    // ("across the corridor"). The local validator already refuses to save
    // while the field is blank (see the test above) — this locks the
    // payload itself to the same rule, so a blank never reaches the server
    // disguised as a real zero.
    expect(
      venueReferencesPayload({
        places: [{ id: 'main-hall', name: 'Main hall', floor: '' }],
        movements: [
          { from: 'main-hall', to: 'studio', walkingMinutes: '', accessibleRoute: '' },
        ],
      }).movements[0].walkingMinutes,
    ).toBeNull();
    expect(
      venueReferencesPayload({
        places: [{ id: 'main-hall', name: 'Main hall', floor: '' }],
        movements: [
          { from: 'main-hall', to: 'studio', walkingMinutes: '   ', accessibleRoute: '' },
        ],
      }).movements[0].walkingMinutes,
    ).toBeNull();
  });

  it('sends zero walking minutes and null optional strings', () => {
    expect(
      venueReferencesPayload({
        places: [{ id: 'main-hall', name: 'Main hall', floor: '' }],
        movements: [
          { from: 'main-hall', to: 'studio', walkingMinutes: '0', accessibleRoute: '' },
        ],
      }),
    ).toEqual({
      places: [{ id: 'main-hall', name: 'Main hall', floor: null }],
      movements: [
        { from: 'main-hall', to: 'studio', walkingMinutes: 0, accessibleRoute: null },
      ],
      // No image chosen is no map, and null is the server's "clear this".
      map: null,
    });
  });
});

describe('venue map helpers', () => {
  const PLACES = [
    { id: 'main-hall', name: 'Main hall' },
    { id: 'studio', name: 'Studio' },
  ];

  it('reads a stored map into form strings and sends it back as numbers', () => {
    const form = normalizeVenueReferences({
      places: PLACES,
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [{ placeId: 'studio', x: 12.5, y: 0 }],
      },
    });
    expect(form.map).toEqual({
      image: 'cms-images/a/plan.png',
      alt: 'A floor plan.',
      markers: [{ placeId: 'studio', x: '12.5', y: '0' }],
    });
    expect(venueReferencesPayload(form).map).toEqual({
      image: 'cms-images/a/plan.png',
      alt: 'A floor plan.',
      markers: [{ placeId: 'studio', x: 12.5, y: 0 }],
    });
  });

  it('sends a blank coordinate as null rather than calling it zero', () => {
    // Number('') is 0, and 0 is the left edge of the picture — a real answer
    // an operator can mean. A blank must never become one.
    const payload = venueReferencesPayload({
      places: PLACES,
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [{ placeId: 'studio', x: '', y: '  ' }],
      },
    });
    expect(payload.map.markers[0]).toEqual({ placeId: 'studio', x: null, y: null });
  });

  it('keeps a map caption and credit, and resets a cleared one', () => {
    const form = normalizeVenueReferences({
      map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [], caption: 'Level one', credit: 'Venue staff' },
    });
    expect(form.map).toMatchObject({ caption: 'Level one', credit: 'Venue staff' });
    expect(venueReferencesPayload(form).map).toMatchObject({ caption: 'Level one', credit: 'Venue staff' });
    form.map.credit = '  ';
    expect(venueReferencesPayload(form).map).toMatchObject({ caption: 'Level one', credit: null });
  });

  it('gives a library picture its own alt, keeps alt for a typed path, and clears it with the picture', () => {
    expect(mapImagePatch('cms-images/b/new.png', 'New plan')).toEqual({ image: 'cms-images/b/new.png', alt: 'New plan' });
    expect(mapImagePatch('cms-images/b/new.png', '')).toEqual({ image: 'cms-images/b/new.png', alt: '' });
    expect(mapImagePatch('cms-images/b/new.png')).toEqual({ image: 'cms-images/b/new.png' });
    expect(mapImagePatch('', '')).toMatchObject({ image: '', alt: '', markers: [], caption: '', credit: '' });
  });

  it('sends an explicit reset when a map caption choice returns to default', () => {
    const form = normalizeVenueReferences({
      map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [], captionMode: 'overlay', captionAlign: 'right' },
    });
    form.map.captionMode = '';
    expect(venueReferencesPayload(form).map).toMatchObject({ captionMode: null, captionAlign: 'right' });
  });

  it('keeps the map out of the errors that disable the save button', () => {
    // Issue #219: the disabled-while-invalid set does not grow. A map with
    // nothing but problems still leaves validateVenueReferences empty.
    const venue = {
      places: PLACES,
      movements: [],
      map: { image: 'https://example.org/plan.png', alt: '', markers: [{ placeId: '', x: '', y: '' }] },
    };
    expect(validateVenueReferences(venue).size).toBe(0);
    expect(validateVenueMap(venue).size).toBeGreaterThan(0);
  });

  it('asks for alt text as soon as an image is chosen', () => {
    const errors = validateVenueMap({
      places: PLACES,
      map: { image: 'cms-images/a/plan.png', alt: '  ', markers: [] },
    });
    expect(errors.get('venue.map.alt')).toMatch(/alt text/i);
    // No image is no map, so there is nothing to describe and no error.
    expect(
      validateVenueMap({ places: PLACES, map: { image: '', alt: '', markers: [] } }).size,
    ).toBe(0);
  });

  it('refuses a URL or a path outside the media library', () => {
    for (const image of ['https://example.org/plan.png', 'profile-photos/abc/photo.png']) {
      const errors = validateVenueMap({
        places: PLACES,
        map: { image, alt: 'A floor plan.', markers: [] },
      });
      expect(errors.get('venue.map.image')).toMatch(/media library/);
    }
  });

  it('refuses a marker off the places list, out of range, blank, or twice for one room', () => {
    const errors = validateVenueMap({
      places: PLACES,
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [
          { placeId: '', x: '10', y: '10' },
          { placeId: 'studio', x: '101', y: '' },
          { placeId: 'studio', x: '10', y: '10' },
        ],
      },
    });
    expect(errors.get('venue.map.markers[0].placeId')).toMatch(/defined place/);
    expect(errors.get('venue.map.markers[1].x')).toMatch(/0 to 100/);
    expect(errors.get('venue.map.markers[1].y')).toMatch(/0 to 100/);
    expect(errors.get('venue.map.markers[2].placeId')).toMatch(/already marked/);
  });
});

/** The editor is controlled, so a test that adds a row has to hold the state. */
function EditorHarness({ venue: initial }) {
  const [venue, setVenue] = useState(initial);
  return (
    <VenueReferenceEditor
      venue={venue}
      onChange={(patch) => setVenue((current) => ({ ...current, ...patch }))}
      errorFor={() => undefined}
      placeUsage={new Map()}
    />
  );
}

describe('VenueReferenceEditor places panel', () => {
  const empty = { places: [], movements: [], map: { image: '', alt: '', markers: [] } };

  /** A person types one key at a time, so the name changes once per key. */
  function typeInto(field, text) {
    let typed = '';
    for (const key of text) {
      typed += key;
      fireEvent.change(field, { target: { value: typed } });
    }
  }

  it('fills a new place’s id from its whole name as it is typed', () => {
    render(<EditorHarness venue={empty} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    typeInto(screen.getByLabelText('Place 1 name'), 'Main hall');
    // Not "m": the id follows every key of the name, not only the first.
    expect(screen.getByLabelText('Place 1 id')).toHaveValue('main-hall');
  });

  it('stops following the name once the id is typed by hand', () => {
    render(<EditorHarness venue={empty} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    typeInto(screen.getByLabelText('Place 1 name'), 'Main');
    fireEvent.change(screen.getByLabelText('Place 1 id'), { target: { value: 'hall-a' } });
    typeInto(screen.getByLabelText('Place 1 name'), 'Main hall');
    expect(screen.getByLabelText('Place 1 id')).toHaveValue('hall-a');
  });

  // A row is keyed by its position, not by the value being edited. Keyed by
  // the value, the row was rebuilt on every change and the field the person
  // was in went with it, so focus fell to the page.
  it('keeps the keyboard in a place, movement, or marker field while it changes', () => {
    render(
      <EditorHarness
        venue={{
          places: [
            { id: 'main-hall', name: 'Main hall', floor: '', persisted: true },
            { id: 'studio', name: 'Studio', floor: '', persisted: true },
          ],
          movements: [{ from: '', to: '', walkingMinutes: '0', accessibleRoute: '' }],
          map: {
            image: 'cms-images/a/plan.png',
            alt: 'A floor plan.',
            markers: [{ placeId: '', x: '50', y: '50' }],
          },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    const name = screen.getByLabelText('Place 3 name');
    name.focus();
    fireEvent.change(name, { target: { value: 'L' } });
    expect(name).toHaveFocus();

    for (const label of ['Movement 1 from', 'Marker 1 room']) {
      const select = screen.getByLabelText(label);
      select.focus();
      fireEvent.change(select, { target: { value: 'studio' } });
      expect(select).toHaveFocus();
      expect(select).toHaveValue('studio');
    }
  });

  // Whether the id still follows the name is a fact the form records when
  // somebody types in the id field, not a guess from what the name slugs to.
  it('keeps an id typed by hand even when the name later slugs to it', () => {
    render(<EditorHarness venue={empty} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    typeInto(screen.getByLabelText('Place 1 id'), 'hall-a');
    typeInto(screen.getByLabelText('Place 1 name'), 'Hall A');
    expect(screen.getByLabelText('Place 1 id')).toHaveValue('hall-a');
    // The name now slugs to exactly the typed id. Editing it must not take
    // the id back.
    typeInto(screen.getByLabelText('Place 1 name'), 'Hall A east');
    expect(screen.getByLabelText('Place 1 id')).toHaveValue('hall-a');
  });

  // A movement or a marker that already picked a new place must still point
  // at it when the place's id moves with its name.
  it('moves every movement and marker reference with a new place’s id', () => {
    render(
      <EditorHarness
        venue={{
          places: [{ id: 'main-hall', name: 'Main hall', floor: '', persisted: true }],
          movements: [],
          map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [] },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    typeInto(screen.getByLabelText('Place 2 name'), 'Stage');
    expect(screen.getByLabelText('Place 2 id')).toHaveValue('stage');

    fireEvent.click(screen.getByRole('button', { name: 'Add movement' }));
    fireEvent.change(screen.getByLabelText('Movement 1 from'), { target: { value: 'main-hall' } });
    fireEvent.change(screen.getByLabelText('Movement 1 to'), { target: { value: 'stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add movement' }));
    fireEvent.change(screen.getByLabelText('Movement 2 from'), { target: { value: 'stage' } });
    fireEvent.change(screen.getByLabelText('Movement 2 to'), { target: { value: 'main-hall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add marker' }));
    fireEvent.change(screen.getByLabelText('Marker 1 room'), { target: { value: 'stage' } });

    typeInto(screen.getByLabelText('Place 2 name'), 'Stage two');
    expect(screen.getByLabelText('Place 2 id')).toHaveValue('stage-two');
    expect(screen.getByLabelText('Movement 1 from')).toHaveValue('main-hall');
    expect(screen.getByLabelText('Movement 1 to')).toHaveValue('stage-two');
    expect(screen.getByLabelText('Movement 2 from')).toHaveValue('stage-two');
    expect(screen.getByLabelText('Movement 2 to')).toHaveValue('main-hall');
    expect(screen.getByLabelText('Marker 1 room')).toHaveValue('stage-two');
  });

  // Clearing a name before typing its replacement empties the id for a
  // moment. The references must still find the place when the new name
  // arrives, rather than stay on an id that no place carries.
  it('keeps references on a new place whose name is cleared and typed again', () => {
    render(
      <EditorHarness
        venue={{
          places: [{ id: 'main-hall', name: 'Main hall', floor: '', persisted: true }],
          movements: [],
          map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [] },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    typeInto(screen.getByLabelText('Place 2 name'), 'Stage');
    fireEvent.click(screen.getByRole('button', { name: 'Add movement' }));
    fireEvent.change(screen.getByLabelText('Movement 1 from'), { target: { value: 'main-hall' } });
    fireEvent.change(screen.getByLabelText('Movement 1 to'), { target: { value: 'stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add marker' }));
    fireEvent.change(screen.getByLabelText('Marker 1 room'), { target: { value: 'stage' } });

    fireEvent.change(screen.getByLabelText('Place 2 name'), { target: { value: '' } });
    expect(screen.getByLabelText('Place 2 id')).toHaveValue('');
    typeInto(screen.getByLabelText('Place 2 name'), 'Studio');

    expect(screen.getByLabelText('Place 2 id')).toHaveValue('studio');
    expect(screen.getByLabelText('Movement 1 to')).toHaveValue('studio');
    expect(screen.getByLabelText('Marker 1 room')).toHaveValue('studio');
  });

  it('keeps references on a new place whose typed id is cleared and typed again', () => {
    render(
      <EditorHarness
        venue={{
          places: [{ id: 'main-hall', name: 'Main hall', floor: '', persisted: true }],
          movements: [],
          map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [] },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    typeInto(screen.getByLabelText('Place 2 id'), 'stage');
    fireEvent.click(screen.getByRole('button', { name: 'Add movement' }));
    fireEvent.change(screen.getByLabelText('Movement 1 from'), { target: { value: 'stage' } });
    fireEvent.change(screen.getByLabelText('Movement 1 to'), { target: { value: 'main-hall' } });

    fireEvent.change(screen.getByLabelText('Place 2 id'), { target: { value: '' } });
    typeInto(screen.getByLabelText('Place 2 id'), 'loft');

    expect(screen.getByLabelText('Movement 1 from')).toHaveValue('loft');
  });

  // A new id that another place already has is not a rename of this place.
  // The select cannot show an id that left the place list, so the test reads
  // the change itself. A later unique id still collects those references.
  it('does not retarget references onto an id another place already has', () => {
    const changes = [];
    const initial = {
      places: [
        { id: 'main-hall', name: 'Main hall', floor: '', persisted: true },
        { id: 'stage', name: 'Stage', floor: '', persisted: false, idTouched: true },
      ],
      movements: [{ from: 'stage', to: 'main-hall', walkingMinutes: '2', accessibleRoute: '' }],
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [{ placeId: 'stage', x: '10', y: '20' }],
      },
    };
    function RecordingHarness() {
      const [venue, setVenue] = useState(initial);
      return (
        <VenueReferenceEditor
          venue={venue}
          onChange={(patch) => {
            changes.push(patch);
            setVenue((current) => ({ ...current, ...patch }));
          }}
          errorFor={() => undefined}
          placeUsage={new Map()}
        />
      );
    }
    render(<RecordingHarness />);

    fireEvent.change(screen.getByLabelText('Place 2 id'), { target: { value: 'main-hall' } });
    const collided = changes[changes.length - 1];
    expect(collided.places[1]).toMatchObject({ id: 'main-hall', refId: 'stage' });
    expect(collided.movements).toBeUndefined();
    expect(collided.map).toBeUndefined();

    fireEvent.change(screen.getByLabelText('Place 2 id'), { target: { value: 'loft' } });
    const renamed = changes[changes.length - 1];
    expect(renamed.movements[0].from).toBe('loft');
    expect(renamed.movements[0].to).toBe('main-hall');
    expect(renamed.map.markers[0].placeId).toBe('loft');
  });

  // The colliding row is not the only way the id becomes unique. Renaming
  // or removing the other row must collect the references that waited.
  function mountCollidingPlaces() {
    const changes = [];
    const initial = {
      places: [
        { id: 'main-hall', name: 'Main hall', floor: '', persisted: false, idTouched: true },
        { id: 'stage', name: 'Stage', floor: '', persisted: false, idTouched: true },
        { id: 'lobby', name: 'Lobby', floor: '', persisted: true },
      ],
      movements: [{ from: 'stage', to: 'lobby', walkingMinutes: '2', accessibleRoute: '' }],
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [{ placeId: 'stage', x: '10', y: '20' }],
      },
    };
    function RecordingHarness() {
      const [venue, setVenue] = useState(initial);
      return (
        <VenueReferenceEditor
          venue={venue}
          onChange={(patch) => {
            changes.push(patch);
            setVenue((current) => ({ ...current, ...patch }));
          }}
          errorFor={() => undefined}
          placeUsage={new Map()}
        />
      );
    }
    render(<RecordingHarness />);
    fireEvent.change(screen.getByLabelText('Place 2 id'), { target: { value: 'main-hall' } });
    return changes;
  }

  it('collects held references when the other row leaves that id', () => {
    const changes = mountCollidingPlaces();
    fireEvent.change(screen.getByLabelText('Place 1 id'), { target: { value: 'atrium' } });
    const released = changes[changes.length - 1];
    expect(released.movements[0].from).toBe('main-hall');
    expect(released.movements[0].to).toBe('lobby');
    expect(released.map.markers[0].placeId).toBe('main-hall');
  });

  it('collects held references when the other row is removed', () => {
    const changes = mountCollidingPlaces();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Main hall' }));
    const released = changes[changes.length - 1];
    expect(released.movements[0].from).toBe('main-hall');
    expect(released.movements[0].to).toBe('lobby');
    expect(released.map.markers[0].placeId).toBe('main-hall');
  });

  it('never changes a saved place’s id when it is renamed', () => {
    render(
      <EditorHarness
        venue={{ ...empty, places: [{ id: 'main-hall', name: 'Main hall', floor: '', persisted: true }] }}
      />,
    );
    typeInto(screen.getByLabelText('Place 1 name'), 'Great hall');
    expect(screen.getByLabelText('Place 1 id')).toHaveValue('main-hall');
  });
});

describe('VenueReferenceEditor map panel', () => {
  const venue = {
    places: [
      { id: 'main-hall', name: 'Main hall', floor: '', persisted: true },
      { id: 'studio', name: 'Studio', floor: '', persisted: true },
    ],
    movements: [],
    map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [] },
  };

  it('adds and removes a marker, and hands focus back afterwards', async () => {
    render(<EditorHarness venue={venue} />);

    // Both controls are real buttons in the form's own tab order, which is
    // the whole keyboard path: no drag, no click-on-image step.
    const add = screen.getByRole('button', { name: 'Add marker' });
    expect(add.tagName).toBe('BUTTON');
    fireEvent.click(add);

    // The new row asks which room and where, in plain typed fields.
    const place = screen.getByLabelText('Marker 1 room');
    fireEvent.change(place, { target: { value: 'studio' } });
    fireEvent.change(screen.getByLabelText('Marker 1 across (%)'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Marker 1 down (%)'), { target: { value: '60' } });
    expect(screen.getByLabelText('Marker 1 across (%)')).toHaveValue(40);
    expect(screen.getByLabelText('Marker 1 room')).toHaveValue('studio');

    const remove = screen.getByRole('button', { name: 'Remove marker 1' });
    expect(remove.tagName).toBe('BUTTON');
    fireEvent.click(remove);

    expect(screen.queryByLabelText('Marker 1 room')).not.toBeInTheDocument();
    // Focus lands on a real control rather than on the body, and the removal
    // is announced rather than left to be noticed.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add marker' })),
    );
    expect(
      within(screen.getByRole('status')).getByText(/removed when you save/),
    ).toBeInTheDocument();
  });

  it('takes a room’s marker with it when the room is removed', () => {
    render(
      <EditorHarness
        venue={{
          ...venue,
          map: { ...venue.map, markers: [{ placeId: 'studio', x: '40', y: '60' }] },
        }}
      />,
    );
    expect(screen.getByLabelText('Marker 1 room')).toHaveValue('studio');

    fireEvent.click(screen.getByRole('button', { name: 'Remove Studio' }));

    // A marker naming a place the venue no longer defines is refused by the
    // server, so the editor cannot leave one behind for the save to hit.
    expect(screen.queryByLabelText('Marker 1 room')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('its map marker');
  });

  it('takes the alt text and the markers with the picture when it is cleared', () => {
    render(
      <EditorHarness
        venue={{
          ...venue,
          map: { ...venue.map, markers: [{ placeId: 'studio', x: '40', y: '60' }] },
        }}
      />,
    );
    expect(screen.getByLabelText('Map alt text')).toHaveValue('A floor plan.');
    expect(screen.getByLabelText('Marker 1 room')).toHaveValue('studio');

    fireEvent.click(screen.getByRole('button', { name: 'Remove map image' }));

    // Both fields are gone from the panel, which is what clearing the image
    // has always looked like \u2014 the point is that they are gone from the FORM
    // STATE too. They used to sit there unrendered and come back the moment
    // another picture was chosen: an unrelated plan, described by the old
    // sentence, with the old dots over rooms it does not show.
    expect(screen.queryByLabelText('Map alt text')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Marker 1 room')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Map image'), {
      target: { value: 'cms-images/b/other-plan.png' },
    });
    expect(screen.getByLabelText('Map alt text')).toHaveValue('');
    expect(screen.queryByLabelText('Marker 1 room')).not.toBeInTheDocument();
  });

  it('offers no marker rows until an image is chosen', () => {
    render(<EditorHarness venue={{ ...venue, map: { image: '', alt: '', markers: [] } }} />);
    expect(screen.queryByRole('button', { name: 'Add marker' })).not.toBeInTheDocument();
  });
});
