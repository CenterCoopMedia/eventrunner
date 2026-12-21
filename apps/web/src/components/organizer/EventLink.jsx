import { PublicLink } from '../PublicLink.jsx';

/** An event's own page here, or its page elsewhere in the same tab. */
export default function EventLink({ event, children, ...props }) {
  return event.path
    ? <PublicLink to={event.path} {...props}>{children}</PublicLink>
    : <a href={event.linkUrl} rel="noreferrer" {...props}>{children}</a>;
}
