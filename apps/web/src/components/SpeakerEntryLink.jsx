// The way from the attendee dashboard to the speaker dashboard, in the first
// screen on a phone, where the account menu is two levels down.
import { PublicLink as Link } from './PublicLink.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useOwnSpeaker } from '../lib/useOwnSpeaker.js';
import { secondaryActionClass } from './controlClasses.js';

export default function SpeakerEntryLink({ account }) {
  const { text } = usePublicLanguage();
  const { speakerId } = useOwnSpeaker();
  const label = text('Speaker dashboard', 'Panel de ponente');
  if (account?.views?.some((view) => view.id === 'speaker')) return <Link to="/speaker/dashboard" className={secondaryActionClass}>{label}</Link>;
  // The link's place, until the site knows whether this speaker is confirmed.
  return speakerId && !account?.settled ? <span aria-hidden="true" className={`${secondaryActionClass} invisible`}>{label}</span> : null;
}
