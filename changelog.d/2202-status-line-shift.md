### Fixed

- Three admin pages no longer move their content when their data arrives on a
  slow connection (#2202). Each sentence in a page header's status line starts
  its own line, so a count that replaces a loading line cannot change the
  line count. Access holds its count's line while the list loads.
- Unpublished changes shows its header buttons at once, unavailable until the
  changes are counted. Publish all stays, unavailable, when nothing is waiting.
- The loading blocks on Unpublished changes and Change requests are at least
  as tall as the page's empty state, so an empty result moves nothing below.
