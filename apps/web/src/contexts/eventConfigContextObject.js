// The event config context object on its own, so a leaf that only reads the
// theme (Motif.jsx) does not import the provider and its build snapshot.
// EventConfigContext.jsx provides it and re-exports it as its default.
import { createContext } from 'react';

const EventConfigContext = createContext(null);

export default EventConfigContext;
