### Fixed

- Bold text on iPhone now starts in the measured fallback face before the web
  font arrives. Safari on iOS matched none of the bold fallback faces, so most
  bold text first drew 11% to 39% wider and then narrowed when the web font
  loaded (#630).
