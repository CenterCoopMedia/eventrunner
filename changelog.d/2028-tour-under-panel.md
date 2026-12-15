### Fixed

- The admin tour is hidden while a side panel or another modal is open over
  it, so a first visit that opens a record from a direct link never shows tour
  controls that cannot be used. The tour keeps its step, is back when the
  modal closes, and takes the focus back when the modal was opened from it
  (#2028).
