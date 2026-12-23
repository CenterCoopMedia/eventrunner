### Fixed

- On a bad signal, a session material and the "Recover existing checkout"
  button end after 20 seconds with no answer and can be used again. They
  waited without end. A slow file still finishes while its bytes arrive.
- A material opened with an old sign-in and no signal says that the server
  could not be reached, in English and Spanish. It showed a technical error
  text (#2433).
