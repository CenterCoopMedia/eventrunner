### Fixed

- A busy control that is still working after ten seconds shows "Still saving…" (or "Waiting…" in a narrow control) on one line, inside the width it already holds, so it no longer grows by a line and moves the page at 320 px. A screen reader still hears the full words once: "Still saving the session. This is taking longer than usual." (#618)
- A CSV import of complimentary tickets keeps its batch count on the confirm button and states it in a progress line under the dialog body, which a screen reader hears as each batch starts. A batch that has not moved for ten seconds adds "The count has not changed for ten seconds. You can keep waiting.", the same words the publish run and the announcement send use. (#618)
