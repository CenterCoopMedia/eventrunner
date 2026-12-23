### Fixed

- A record opened again right after its editor closed keeps its fields enabled
  and gets its editing hold. Before, the end of the earlier hold could lock the
  fields for a moment, or leave the record with no hold (#2534).
