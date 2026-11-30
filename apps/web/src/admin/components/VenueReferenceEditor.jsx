import { useMemo, useRef, useState } from 'react';
import { MAX_CREDIT_LENGTH } from 'shared/imageCaption';
import { REPLACED_IMAGE_NOTE, replacesStoredImage } from '../imageReplacement.js';
import { MEDIA_LIBRARY_PREFIXES, isMediaLibraryPath, resolveVenueMap, storageObjectPath } from 'shared/venue';
import VenueMap, { useVenueMapImage } from '../../components/VenueMap.jsx';
import {
  Panel,
  SelectField,
  TextField,
  dangerButtonClass,
  secondaryButtonClass,
} from './formControls.jsx';
import ImagePicker from './media/ImagePicker.jsx';
import { ImagePlacementFields, ImagePlacementPreview } from './media/ImagePlacementEditor.jsx';

const PLACE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMPTY_REFERENCES = Object.freeze([]);
const EMPTY_MAP = Object.freeze({ image: '', alt: '', markers: EMPTY_REFERENCES });

/**
 * The map fields after the picture changes. Library alt text fills alt;
 * clearing the picture clears everything that belonged to it. A different
 * picture's caption and credit are settled at save (imageReplacement.js).
 */
export function mapImagePatch(image, libraryAlt) {
  if (!image) return { image: '', alt: '', markers: [], caption: '', credit: '', captionMode: '', captionAlign: '' };
  return libraryAlt ? { image, alt: libraryAlt } : { image };
}

/**
 * A place that kept its old id while it collided can take those references
 * once its current id belongs to no other row. Two places waiting on the
 * same old id stay put.
 */
function collectReleasedRefs(nextPlaces, movements, markers) {
  const idCount = new Map();
  nextPlaces.forEach((entry) => {
    if (!entry.id) return;
    idCount.set(entry.id, (idCount.get(entry.id) ?? 0) + 1);
  });
  const waiting = new Map();
  const ready = [];
  nextPlaces.forEach((entry) => {
    if (entry.persisted || !entry.refId || !entry.id || entry.refId === entry.id) return;
    if (idCount.get(entry.id) !== 1 || idCount.has(entry.refId)) return;
    waiting.set(entry.refId, (waiting.get(entry.refId) ?? 0) + 1);
    ready.push(entry);
  });
  const moves = ready.filter((entry) => waiting.get(entry.refId) === 1);
  if (moves.length === 0) return null;
  const nextIdFor = (id) => {
    const match = moves.find((entry) => entry.refId === id);
    return match ? match.id : id;
  };
  const released = {
    places: nextPlaces.map((entry) => (
      moves.includes(entry) ? { ...entry, refId: entry.id } : entry
    )),
  };
  if (movements.some((movement) => moves.some((entry) => (
    movement.from === entry.refId || movement.to === entry.refId
  )))) {
    released.movements = movements.map((movement) => ({
      ...movement,
      from: nextIdFor(movement.from),
      to: nextIdFor(movement.to),
    }));
  }
  if (markers.some((marker) => moves.some((entry) => marker.placeId === entry.refId))) {
    released.markers = markers.map((marker) => ({
      ...marker,
      placeId: nextIdFor(marker.placeId),
    }));
  }
  return released;
}

// `persisted`, `idTouched`, and `refId` are the form's own flags, never
// stored: venueReferencesPayload sends id, name, and floor only. A new
// place's id follows its name until `idTouched` says somebody typed in the id
// field. `refId` is the last nonempty id the place had: the id its movements
// and markers point at while the id field is empty for a moment.
export const blankPlace = () => ({
  id: '',
  name: '',
  floor: '',
  persisted: false,
  idTouched: false,
  refId: '',
});
export const blankMovement = () => ({
  from: '',
  to: '',
  walkingMinutes: '0',
  accessibleRoute: '',
});
export const blankMarker = () => ({ placeId: '', x: '50', y: '50' });

export function placeIdFromName(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
}

/** A stored number as a form string; '' for one that was never recorded. */
const numberField = (value) =>
  value === undefined || value === null || value === '' ? '' : String(value);

export function normalizeVenueReferences(venue) {
  const map = venue?.map && typeof venue.map === 'object' && !Array.isArray(venue.map)
    ? venue.map
    : null;
  return {
    map: {
      image: map?.image ?? '',
      alt: map?.alt ?? '',
      ...(map?.caption ? { caption: map.caption } : {}),
      ...(map?.credit ? { credit: map.credit } : {}),
      ...(map?.captionMode ? { captionMode: map.captionMode } : {}),
      ...(map?.captionAlign ? { captionAlign: map.captionAlign } : {}),
      ...(map?.descriptionOverride ? { descriptionOverride: map.descriptionOverride } : {}),
      markers: Array.isArray(map?.markers)
        ? map.markers.map((marker) => ({
            placeId: marker?.placeId ?? '',
            x: numberField(marker?.x),
            y: numberField(marker?.y),
          }))
        : [],
    },
    places: Array.isArray(venue?.places)
      ? venue.places.map((place) => ({
          id: place?.id ?? '',
          name: place?.name ?? '',
          floor: place?.floor ?? '',
          persisted: true,
        }))
      : [],
    movements: Array.isArray(venue?.movements)
      ? venue.movements.map((movement) => ({
          from: movement?.from ?? '',
          to: movement?.to ?? '',
          walkingMinutes:
            movement?.walkingMinutes === undefined || movement?.walkingMinutes === null
              ? ''
              : String(movement.walkingMinutes),
          accessibleRoute: movement?.accessibleRoute ?? '',
        }))
      : [],
  };
}

const optional = (value) => {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
};

/**
 * A typed coordinate as a number, or `null` for one nobody typed.
 *
 * NOT `Number('')`, WHICH IS 0. Zero is the left or top edge of the picture
 * — a real answer an operator can mean — so coercing an empty field to it
 * silently places a marker in a corner and calls that the operator's
 * decision. `null` is refused by the shared validator, and submit refuses it
 * before that, so a blank stays a blank all the way down.
 */
function coordinate(value) {
  const raw = String(value ?? '').trim();
  if (raw === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A typed walking-minutes value as a number, or `null` for one nobody typed.
 *
 * Same reasoning as `coordinate` above (#227): `Number('')` is `0`, and `0`
 * minutes is a real, recorded answer — "across the corridor" — so a blank
 * field must never resolve to it. The local validator already refuses to
 * save while this field is blank; this is what keeps the payload itself
 * honest even so, rather than trusting every caller to check first.
 */
function wholeMinutes(value) {
  const raw = String(value ?? '').trim();
  if (raw === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The map, or null.
 *
 * No image is no map, and null is the server's "clear this" — so an operator
 * who clears the picker removes the stored map rather than leaving a record
 * of an image that is no longer there.
 */
function venueMapPayload(map) {
  const image = String(map?.image ?? '').trim();
  if (!image) return null;
  return {
    image,
    alt: String(map?.alt ?? '').trim(),
    ...(map.caption !== undefined ? { caption: map.caption.trim() || null } : {}),
    ...(map.credit !== undefined ? { credit: map.credit.trim() || null } : {}),
    ...(map.captionMode !== undefined ? { captionMode: map.captionMode === '' ? null : map.captionMode } : {}),
    ...(map.captionAlign !== undefined ? { captionAlign: map.captionAlign === '' ? null : map.captionAlign } : {}),
    ...(map.descriptionOverride ? { descriptionOverride: map.descriptionOverride } : {}),
    markers: (map?.markers ?? []).map((marker) => ({
      placeId: marker.placeId,
      x: coordinate(marker.x),
      y: coordinate(marker.y),
    })),
  };
}

export function venueReferencesPayload(venue) {
  return {
    map: venueMapPayload(venue?.map),
    places: (venue?.places ?? []).map((place) => ({
      id: String(place.id ?? '').trim(),
      name: String(place.name ?? '').trim(),
      floor: optional(place.floor),
    })),
    movements: (venue?.movements ?? []).map((movement) => ({
      from: movement.from,
      to: movement.to,
      walkingMinutes: wholeMinutes(movement.walkingMinutes),
      accessibleRoute: optional(movement.accessibleRoute),
    })),
  };
}

export function validateVenueReferences(venue) {
  const errors = new Map();
  const ids = new Set();
  for (const [index, place] of (venue?.places ?? []).entries()) {
    const idField = `venue.places[${index}].id`;
    const nameField = `venue.places[${index}].name`;
    const id = String(place.id ?? '').trim();
    if (!PLACE_ID_RE.test(id)) {
      errors.set(idField, 'Use lowercase letters, digits, and single hyphens.');
    } else if (ids.has(id)) {
      errors.set(idField, `Place id “${id}” is already used.`);
    } else {
      ids.add(id);
    }
    if (!String(place.name ?? '').trim()) errors.set(nameField, 'Enter a place name.');
  }

  const pairs = new Set();
  for (const [index, movement] of (venue?.movements ?? []).entries()) {
    const at = `venue.movements[${index}]`;
    if (!ids.has(movement.from)) errors.set(`${at}.from`, 'Select a defined place.');
    if (!ids.has(movement.to)) errors.set(`${at}.to`, 'Select a defined place.');
    if (movement.from && movement.from === movement.to) {
      errors.set(`${at}.to`, 'Choose a different destination.');
    }
    const pair = `${movement.from}\u0000${movement.to}`;
    if (movement.from && movement.to) {
      if (pairs.has(pair)) errors.set(`${at}.to`, 'This one-way route is already recorded.');
      pairs.add(pair);
    }
    const rawMinutes = String(movement.walkingMinutes ?? '').trim();
    const minutes = Number(rawMinutes);
    if (!/^\d+$/.test(rawMinutes) || !Number.isInteger(minutes) || minutes < 0 || minutes > 120) {
      errors.set(`${at}.walkingMinutes`, 'Enter a whole number from 0 to 120.');
    }
  }
  return errors;
}

/**
 * The map's own problems, SEPARATE FROM validateVenueReferences ABOVE.
 *
 * Two validators because they are used at two different moments, and issue
 * #219 is why. The places and the movements above are checked AS THEY ARE
 * TYPED, so a field states its problem while the person is still in it. The
 * map's fields are checked at SUBMIT instead, because until a save is
 * attempted there is nothing to argue with.
 *
 * Neither one disables the save control — a dead button tells nobody which
 * field stopped them. Both refuse in the same place, AdminEventSettings's
 * submit: the offending field is marked, focus moves to the first of them,
 * and nothing is sent.
 *
 * Nothing is checked until an image is chosen, because until then there is
 * no map to be wrong about.
 *
 * @param {object} venue the form's venue slice
 * @returns {Map<string, string>} field path → message
 */
export function validateVenueMap(venue) {
  const errors = new Map();
  const map = venue?.map;
  if (!String(map?.image ?? '').trim()) return errors;

  const ids = new Set(
    (venue?.places ?? []).map((place) => String(place.id ?? '').trim()).filter(Boolean),
  );

  // The picker's path stays editable as text, so a URL can be typed into it
  // — and a URL cannot be resolved against the bucket.
  const path = storageObjectPath(map.image);
  if (!path || !isMediaLibraryPath(path)) {
    errors.set(
      'venue.map.image',
      `Choose an image from the media library. The path starts with ${MEDIA_LIBRARY_PREFIXES.join(' or ')}.`,
    );
  }
  if (!String(map.alt ?? '').trim()) {
    errors.set('venue.map.alt', 'Enter alt text saying what the map shows.');
  }
  const marked = new Set();
  for (const [index, marker] of (map.markers ?? []).entries()) {
    const at = `venue.map.markers[${index}]`;
    if (!ids.has(marker.placeId)) {
      errors.set(`${at}.placeId`, 'Select a defined place.');
    } else if (marked.has(marker.placeId)) {
      errors.set(`${at}.placeId`, 'This room is already marked on the map.');
    } else {
      marked.add(marker.placeId);
    }
    for (const axis of ['x', 'y']) {
      const value = coordinate(marker[axis]);
      if (value === null || value < 0 || value > 100) {
        errors.set(`${at}.${axis}`, 'Enter a number from 0 to 100.');
      }
    }
  }
  return errors;
}

function afterRender(callback) {
  setTimeout(callback, 0);
}

export default function VenueReferenceEditor({ venue, onChange, errorFor, placeUsage, storedMapImage = '' }) {
  const [notice, setNotice] = useState('');
  const addPlaceRef = useRef(null);
  const addMovementRef = useRef(null);
  const addMarkerRef = useRef(null);
  const placeRemoveRefs = useRef([]);
  const movementRemoveRefs = useRef([]);
  const markerRemoveRefs = useRef([]);
  const places = venue.places ?? EMPTY_REFERENCES;
  const movements = venue.movements ?? EMPTY_REFERENCES;
  const map = venue.map ?? EMPTY_MAP;
  const previewMap = resolveVenueMap({ venue: { map: venueMapPayload(map), places } });
  const previewImage = useVenueMapImage(previewMap);
  const markers = map.markers ?? EMPTY_REFERENCES;
  const options = useMemo(
    () => [
      { value: '', label: 'Select a place' },
      ...places.map((place) => ({
        value: place.id,
        label: place.name ? `${place.name} (${place.id || 'no id'})` : place.id || 'Unnamed place',
      })),
    ],
    [places],
  );

  /**
   * Change one place. When an UNSAVED place's id moves, every movement and
   * marker that already picked it moves too, in the same change: the id is
   * the only thing they store, so left alone they would point at nothing.
   * A saved place's id is left to the rule the server enforces instead.
   *
   * The references follow the place's last nonempty id (`refId`), not the
   * id as it stands. Clearing a name or an id before typing its replacement
   * empties the id for a moment; the references wait on the old id and move
   * when the next one arrives. Nothing moves from an id another row also
   * carries, and nothing moves onto an id another row already carries.
   * Either way there is no one place the references mean. A colliding id
   * does not become `refId`. The held references move when this row gets a
   * unique id, or when another row leaves so this id is the only one.
   */
  const changePlace = (index, patch) => {
    const place = places[index];
    const nextId = patch.id;
    const idChanges = !place.persisted && typeof nextId === 'string' && nextId !== place.id;
    const refId = place.refId || place.id;
    const sameIdAs = (id) => places.some(
      (other, otherIndex) => otherIndex !== index && other.id === id,
    );
    const next = { ...place, ...patch };
    if (idChanges) next.refId = sameIdAs(nextId) ? refId : (nextId || refId);
    const change = {
      places: places.map((entry, placeIndex) => (placeIndex === index ? next : entry)),
    };
    const idMoves = idChanges
      && refId
      && nextId
      && nextId !== refId
      && !sameIdAs(refId)
      && !sameIdAs(nextId);
    if (idMoves) {
      const follow = (id) => (id === refId ? nextId : id);
      if (movements.some((movement) => movement.from === refId || movement.to === refId)) {
        change.movements = movements.map((movement) => ({
          ...movement,
          from: follow(movement.from),
          to: follow(movement.to),
        }));
      }
      if (markers.some((marker) => marker.placeId === refId)) {
        change.map = {
          ...map,
          markers: markers.map((marker) => ({ ...marker, placeId: follow(marker.placeId) })),
        };
      }
    }
    const released = collectReleasedRefs(
      change.places,
      change.movements ?? movements,
      change.map ? change.map.markers : markers,
    );
    if (released) {
      change.places = released.places;
      if (released.movements) change.movements = released.movements;
      if (released.markers) change.map = { ...(change.map ?? map), markers: released.markers };
    }
    onChange(change);
  };
  const changeMovement = (index, patch) =>
    onChange({
      movements: movements.map((movement, movementIndex) =>
        movementIndex === index ? { ...movement, ...patch } : movement,
      ),
    });

  const removePlace = (index) => {
    const place = places[index];
    const uses = placeUsage.get(place.id) ?? [];
    if (uses.length > 0) return;
    const removedMovements = movements.filter(
      (movement) => movement.from === place.id || movement.to === place.id,
    ).length;
    const nextPlaces = places.filter((_, placeIndex) => placeIndex !== index);
    const nextMovements = movements.filter(
      (movement) => movement.from !== place.id && movement.to !== place.id,
    );
    const nextMarkers = markers.filter((marker) => marker.placeId !== place.id);
    const released = collectReleasedRefs(nextPlaces, nextMovements, nextMarkers);
    onChange({
      places: released ? released.places : nextPlaces,
      movements: released && released.movements ? released.movements : nextMovements,
      // A marker for a room that is going leaves a coordinate pointing at
      // nothing, which the server refuses by name. It goes with the room.
      map: {
        ...map,
        markers: released && released.markers ? released.markers : nextMarkers,
      },
    });
    const removedMarker = markers.some((marker) => marker.placeId === place.id);
    const alsoGoing = [
      removedMovements > 0
        ? `${removedMovements} unsaved route${removedMovements === 1 ? '' : 's'}`
        : null,
      removedMarker ? 'its map marker' : null,
    ].filter(Boolean);
    setNotice(
      alsoGoing.length > 0
        ? `${place.name || place.id} and ${alsoGoing.join(' and ')} will be removed when you save.`
        : `${place.name || place.id} will be removed when you save.`,
    );
    afterRender(() =>
      (placeRemoveRefs.current[index]
        || placeRemoveRefs.current[index - 1]
        || addPlaceRef.current)?.focus(),
    );
  };

  const removeMovement = (index) => {
    onChange({ movements: movements.filter((_, movementIndex) => movementIndex !== index) });
    setNotice('The route will be removed when you save.');
    afterRender(() =>
      (movementRemoveRefs.current[index]
        || movementRemoveRefs.current[index - 1]
        || addMovementRef.current)?.focus(),
    );
  };

  const changeMap = (patch) => onChange({ map: { ...map, ...patch } });
  const changeMarker = (index, patch) =>
    changeMap({
      markers: markers.map((marker, markerIndex) =>
        markerIndex === index ? { ...marker, ...patch } : marker,
      ),
    });

  const removeMarker = (index) => {
    changeMap({ markers: markers.filter((_, markerIndex) => markerIndex !== index) });
    setNotice('The marker will be removed when you save.');
    afterRender(() =>
      (markerRemoveRefs.current[index]
        || markerRemoveRefs.current[index - 1]
        || addMarkerRef.current)?.focus(),
    );
  };

  return (
    <>
      {notice ? <p role="status" className="text-admin-sm text-admin-ink-secondary">{notice}</p> : null}
      <Panel help="Stable room references for sessions and transfer routes. Names and floors can change without changing an id."
        title="Places"
        description="Stable room references for sessions and transfer routes. Names and floors can change without changing an id."
        actions={
          <button
            ref={addPlaceRef}
            type="button"
            className={secondaryButtonClass}
            onClick={() => onChange({ places: [...places, blankPlace()] })}
          >
            Add place
          </button>
        }
      >
        {places.length === 0 ? (
          <p className="text-admin-sm text-admin-ink-secondary">No places configured yet.</p>
        ) : (
          <ol className="flex flex-col">
            {places.map((place, index) => {
              const uses = placeUsage.get(place.id) ?? [];
              return (
                // Keyed by position, never by the id being edited: a key
                // that changes with the value rebuilds the row on every
                // change and takes the focused field with it.
                <li
                  key={index}
                  className="mt-sm border-admin-rule-hairline border-t-admin-hairline pt-sm first:mt-0 first:border-t-0 first:pt-0"
                >
                  <div className="grid gap-sm sm:grid-cols-3">
                    <TextField help="Use the room name attendees should look for at the venue."
                      label={`Place ${index + 1} name`}
                      value={place.name}
                      onChange={(value) => {
                        const patch = { name: value };
                        // A new place's id follows its name, key by key,
                        // until somebody types in the id field. A saved
                        // place's id never moves: sessions point at it.
                        if (!place.persisted && !place.idTouched) {
                          patch.id = placeIdFromName(value);
                        }
                        changePlace(index, patch);
                      }}
                      error={errorFor(`venue.places[${index}].name`)}
                    />
                    <TextField help="Lowercase letters, digits, and single hyphens. Keep a saved id stable."
                      label={`Place ${index + 1} id`}
                      value={place.id}
                      onChange={(value) => changePlace(index, { id: value, idTouched: true })}
                      error={errorFor(`venue.places[${index}].id`) ?? errorFor('venue.places')}
                      
                      className="font-admin-data"
                    />
                    <TextField help="Enter the floor where attendees will find this room."
                      label={`Place ${index + 1} floor`}
                      value={place.floor}
                      onChange={(value) => changePlace(index, { floor: value })}
                      error={errorFor(`venue.places[${index}].floor`)}
                    />
                  </div>
                  {uses.length > 0 ? (
                    <p className="mt-xs text-admin-sm text-admin-state-caution">
                      Used by {uses.slice(0, 4).join(', ')}
                      {uses.length > 4 ? ` and ${uses.length - 4} more` : ''}. Move those sessions before removing this place.
                    </p>
                  ) : null}
                  <button
                    ref={(node) => { placeRemoveRefs.current[index] = node; }}
                    type="button"
                    className={`${dangerButtonClass} mt-sm`}
                    disabled={uses.length > 0}
                    onClick={() => removePlace(index)}
                  >
                    Remove {place.name || `place ${index + 1}`}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </Panel>

      <Panel help="One recorded, one-way route between two places. Zero minutes means across the corridor."
        title="Movements"
        description="One recorded, one-way route between two places. Zero minutes means across the corridor."
        actions={
          <button
            ref={addMovementRef}
            type="button"
            className={secondaryButtonClass}
            onClick={() => onChange({ movements: [...movements, blankMovement()] })}
          >
            Add movement
          </button>
        }
      >
        {movements.length === 0 ? (
          <p className="text-admin-sm text-admin-ink-secondary">No movements configured yet.</p>
        ) : (
          <ol className="flex flex-col">
            {movements.map((movement, index) => (
              <li
                key={index}
                className="mt-sm border-admin-rule-hairline border-t-admin-hairline pt-sm first:mt-0 first:border-t-0 first:pt-0"
              >
                <div className="grid gap-sm sm:grid-cols-2">
                  <SelectField help="Choose the room where this one-way walking route starts."
                    label={`Movement ${index + 1} from`}
                    value={movement.from}
                    onChange={(value) => changeMovement(index, { from: value })}
                    options={options}
                    error={errorFor(`venue.movements[${index}].from`)}
                  />
                  <SelectField help="Choose the room where this one-way walking route ends."
                    label={`Movement ${index + 1} to`}
                    value={movement.to}
                    onChange={(value) => changeMovement(index, { to: value })}
                    options={options}
                    error={errorFor(`venue.movements[${index}].to`)}
                  />
                  <TextField help="A whole number from 0 to 120."
                    label={`Movement ${index + 1} walking minutes`}
                    type="number"
                    min="0"
                    max="120"
                    step="1"
                    value={movement.walkingMinutes}
                    onChange={(value) => changeMovement(index, { walkingMinutes: value })}
                    error={errorFor(`venue.movements[${index}].walkingMinutes`)}
                    
                  />
                  <TextField help="Optional step-free route guidance."
                    label={`Movement ${index + 1} accessible route`}
                    value={movement.accessibleRoute}
                    onChange={(value) => changeMovement(index, { accessibleRoute: value })}
                    error={errorFor(`venue.movements[${index}].accessibleRoute`)}
                    
                  />
                </div>
                <button
                  ref={(node) => { movementRemoveRefs.current[index] = node; }}
                  type="button"
                  className={`${dangerButtonClass} mt-sm`}
                  onClick={() => removeMovement(index)}
                >
                  Remove movement {index + 1}
                </button>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      {/* THE MAP. An uploaded picture of the building, plus where the places
          above sit on it. The room list the public page prints beside the
          picture is the places list, not this one — a marker only says where
          a room already named sits, so a room is never named twice and a
          venue with no markers still publishes a readable room list. */}
      <Panel help="An uploaded map of the building. The public travel page prints the room list beside it, so a reader who cannot see the image still gets every room name."
        title="Venue map"
        description="Upload an image of the building so attendees can find their rooms. To show an interactive street map, add a Map block to the page."
        actions={
          map.image ? (
            <button
              ref={addMarkerRef}
              type="button"
              className={secondaryButtonClass}
              onClick={() => changeMap({ markers: [...markers, blankMarker()] })}
            >
              Add marker
            </button>
          ) : null
        }
      >
        <div className="flex flex-col gap-sm">
          <ImagePicker help="Choose or upload the map. Clearing this removes the map from the travel page."
            label="Map image"
            value={map.image}
            // CLEARING THE PICTURE CLEARS WHAT BELONGED TO IT. The alt text
            // describes THAT plan and the markers are coordinates on it, so
            // leaving either behind in the form means the next picture
            // chosen here publishes an unrelated plan under the old
            // sentence, with the old dots over rooms it does not show. The
            // fields stop rendering either way; this is what makes them
            // stop existing.
            onChange={(value) => changeMap(mapImagePatch(value, ''))}
            onSelectionChange={(value, libraryAlt) => changeMap(mapImagePatch(value, libraryAlt))}
            
            error={errorFor('venue.map.image')}
          />
          {map.image ? (
            <TextField hint="What the map shows, in a sentence. Required, and the map does not publish without it." help="What the map shows, in a sentence. Required, and the map does not publish without it."
              label="Map alt text"
              value={map.alt}
              onChange={(value) => changeMap({ alt: value })}
              error={errorFor('venue.map.alt')}
              
            />
          ) : null}
          {replacesStoredImage(storedMapImage, map.image) ? <p className="text-admin-sm">{REPLACED_IMAGE_NOTE}</p> : null}
          {map.image ? (
            <div className="grid gap-sm sm:grid-cols-2">
              <TextField help="Leave this blank to use the caption from the media library."
                label="Map caption (optional)"
                value={map.caption ?? ''}
                onChange={(value) => changeMap({ caption: value })}
                error={errorFor('venue.map.caption')}
              />
              <TextField help="Name the photographer or source here. Leave this blank to use the credit from the media library."
                label="Map credit (optional)"
                value={map.credit ?? ''}
                maxLength={MAX_CREDIT_LENGTH}
                onChange={(value) => changeMap({ credit: value })}
                error={errorFor('venue.map.credit')}
              />
              <ImagePlacementFields
                values={map}
                onChange={(field, value) => changeMap({ [field]: value })}
                errorFor={(field) => errorFor(`venue.map.${field}`)}
              />
            </div>
          ) : null}
          {previewImage ? (
            <ImagePlacementPreview image={{ url: map.image, alt: map.alt }}>
              <VenueMap map={previewMap} image={previewImage} />
            </ImagePlacementPreview>
          ) : null}
        </div>

        {map.image ? (
          <div className="mt-sm">
            {markers.length === 0 ? (
              <p className="text-admin-sm text-admin-ink-secondary">
                No rooms marked yet. Every place is listed beside the map either way; a marker
                also puts a numbered dot on the image.
              </p>
            ) : (
              <ol className="flex flex-col">
                {markers.map((marker, index) => (
                  <li
                    key={index}
                    className="mt-sm border-admin-rule-hairline border-t-admin-hairline pt-sm first:mt-0 first:border-t-0 first:pt-0"
                  >
                    <div className="grid gap-sm sm:grid-cols-3">
                      <SelectField help="Choose which room this marker identifies on the venue map."
                        label={`Marker ${index + 1} room`}
                        value={marker.placeId}
                        onChange={(value) => changeMarker(index, { placeId: value })}
                        options={options}
                        error={errorFor(`venue.map.markers[${index}].placeId`)}
                      />
                      {/* Typed, not dragged: a number is the coordinate a
                          keyboard can reach, and it is the stored value. */}
                      <TextField help="0 is the left edge, 100 the right."
                        label={`Marker ${index + 1} across (%)`}
                        type="number"
                        min="0"
                        max="100"
                        step="0.1"
                        value={marker.x}
                        onChange={(value) => changeMarker(index, { x: value })}
                        error={errorFor(`venue.map.markers[${index}].x`)}
                        
                      />
                      <TextField help="0 is the top edge, 100 the bottom."
                        label={`Marker ${index + 1} down (%)`}
                        type="number"
                        min="0"
                        max="100"
                        step="0.1"
                        value={marker.y}
                        onChange={(value) => changeMarker(index, { y: value })}
                        error={errorFor(`venue.map.markers[${index}].y`)}
                        
                      />
                    </div>
                    <button
                      ref={(node) => { markerRemoveRefs.current[index] = node; }}
                      type="button"
                      className={`${dangerButtonClass} mt-sm`}
                      onClick={() => removeMarker(index)}
                    >
                      Remove marker {index + 1}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : null}
      </Panel>
    </>
  );
}
