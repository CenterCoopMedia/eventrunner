### Fixed

- Ask each ticket holder the photo consent and attendee directory questions after they claim the ticket. Stripe checkout no longer asks the buyer, because a buyer cannot answer them for somebody else. A person who claims a ticket after registration closes or the event starts is not asked (#2779).
- Ask the holder the photo consent or attendee directory question when staff turn it on after the holder answered the others. A staff correction or an import does not count as asking the holder, and does not reopen a ticket that the holder finished (#2779).
- Keep the "Complete your registration" card, and the ticket's step, open while a saved ticket still lacks a required answer (#2779).
- Let an attendee save their answers after staff rename or remove a choice they picked, with a note under the question (#2779).
