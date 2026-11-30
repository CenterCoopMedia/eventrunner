### Changed

- Start each deployed function with only the code module that defines it, instead of every
  backend module, so a function's first request after it scales to zero has less to load
  (#1152). Your Tickets loads 668 modules instead of 941 before it answers.
