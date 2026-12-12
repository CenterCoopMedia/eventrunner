### Fixed

- A visitor whose network blocks the database now keeps the content the site was published with. Before, the home page could say "This site has no content yet", and other pages lost their text, speakers and images. A page now empties only when the server confirms the content was unpublished (#1878).
