// The review pages' own imports. The bundler writes the file list of each
// page it can open into the file that opens it, and these two pages use
// about 60 files, so the list stays out of every visitor's first download.
export const loadSpecimen = () => import('./Specimen.jsx');
export const loadAdminSpecimen = () => import('./AdminSpecimen.jsx');
