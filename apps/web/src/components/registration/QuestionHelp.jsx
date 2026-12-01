// A registration question's help text. Links written as
// [words](https://address) open in a new tab and say so; any other text,
// including a link to a non-web address, reads as written.
import { helpTextParts } from 'shared/registrationForm';
import ExternalLink from '../ExternalLink.jsx';

export default function QuestionHelp({ text }) {
  return (
    <>
      {helpTextParts(text).map((part, index) => (part.href
        ? <ExternalLink key={index} href={part.href} rel="noopener noreferrer" className="underline">{part.text}</ExternalLink>
        : part.text))}
    </>
  );
}
