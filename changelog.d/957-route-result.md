### Fixed

- A page that waits for sign-in or its own data after its code loads now continues the navigation's wait instead of starting a new one (#957).
- Each public page says its result once when it finishes loading after a noticeable wait, for example "Finished loading schedule." It says it only when the page shows its content, never for a failure, a refusal, a sign-in panel or a missing page, and says nothing for a load under 300 ms. Pages with their own ready words, such as sign-in and your tickets, keep them (#957).
- A route whose code was already loaded and that showed no wait no longer lends its navigation time to a wait started later (#957).
- On the pitch form and the order status page, Try again and Check again during a long wait start a fresh wait (#957).
