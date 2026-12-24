### Changed

- A deploy reads the site's Cloud Run CPU limit first. When the limit leaves room for visitors, it updates the functions in three groups and shares one build in each, which takes about a third of the time. When the limit is too low or cannot be read, it updates 10 functions at a time as before, and the log says so (#1532).
