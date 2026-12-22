// Media tab: the cut file — the media library (issue #24; admin story part 2
// "the cut file"). A print shop's cabinet of engravings, not a photo
// gallery: MediaLibrary and its modals live in ../components/media/, which
// is where the whole engravings-cabinet idiom (file name and size,
// thumbnail as evidence) is drawn.
//
// Two drawers, kept apart because they answer different questions —
// `cms-images/` is what goes inside pages and posts, `branding/` is the
// event's identity (§7.2 logo slots). A single mixed grid would make
// "which of these 40 files is the logo?" a guessing game, and the folder is
// already part of every object path.
import { useState } from 'react';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import MediaLibrary from '../components/media/MediaLibrary.jsx';
import AdminPageHeader from '../components/adminChrome.jsx';
import '../components/recordList.css';

const FOLDERS = [
  {
    id: 'cms-images',
    label: 'Page images',
    hint: 'Images used inside pages, posts, and sessions.',
  },
  {
    id: 'branding',
    label: 'Branding',
    hint: 'Logos, favicons, and social sharing images.',
  },
];

export default function AdminMedia() {
  const organization = useEventConfig().features.events === true;
  const [folder, setFolder] = useState(FOLDERS[0]);

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Media"
        description="Upload images and see where they are used."
      />

      <div role="group" aria-label="Media folders" className="admin-chipset self-start">
        {FOLDERS.map((entry) => (
          <button key={entry.id} type="button" aria-pressed={entry.id === folder.id} onClick={() => setFolder(entry)}>
            {entry.label}
          </button>
        ))}
      </div>

      <p className="text-admin-sm text-admin-ink-secondary">{organization && folder.id === 'cms-images' ? 'Images used inside pages, posts, and events.' : folder.hint}</p>
      <MediaLibrary key={folder.id} folder={folder.id} />
    </div>
  );
}
