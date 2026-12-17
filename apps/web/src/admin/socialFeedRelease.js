// The attendee feed's Features switch and moderation docket entry (#507,
// #789). Off unless the client's deploy environment sets
// VITE_ENABLE_SOCIAL_FEED to 'true'; the build inlines the value.
export const SOCIAL_FEED_RELEASED = import.meta.env.VITE_ENABLE_SOCIAL_FEED === 'true';
