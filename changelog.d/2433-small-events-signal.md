### Fixed

- A small event opened with no signal says that it could not be loaded, and
  opens when the signal is back. It said that the event is not available.
- A small events site ends a request for its events after 20 seconds with no
  answer and tries again by itself. It waited without end (#2433).
