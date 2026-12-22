import { Link } from 'react-router';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { quietActionClass } from './controlClasses.js';

export default function AdminEntryLink({ account }) {
  const { eventConfig } = useEventConfig();
  const { text } = usePublicLanguage();
  const views = account?.views ?? [];
  if (isReadOnlyDemo(eventConfig) || views.length < 2 || !views.some((view) => view.id === 'admin')) return null;
  return <Link to="/admin" className={`${quietActionClass} mt-sm`}>{text('Manage event', 'Administrar el evento')}</Link>;
}
