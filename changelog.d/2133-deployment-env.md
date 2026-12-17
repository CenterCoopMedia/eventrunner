### Fixed

- The footer Contact form and the feedback form send their message on a deployed site again. A production build could drop every build setting those forms read, so they showed "could not confirm" and sent nothing. Error reporting, field vitals and the attendee feed now read the same settings in the same way (#2133, #2099).
