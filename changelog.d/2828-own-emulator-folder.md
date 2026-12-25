### Fixed

- Local emulator runs keep their files in `~/.cache/firebase/emulators-eventrunner`, so work on
  another project with a different `firebase-tools` version no longer causes a new download of
  about 130 MB at every switch (#2828).
