// Four directories, four compositions, one token system.
//
// Speakers is a shelf of portraits, attendees is an index, sponsors is a
// tiered wall, and updates is a feed on a spine. None of them is a card,
// and each one is the shape its reading job needs.
//
// Two of the four have no counterpart in the committed snapshot: attendee
// profiles and updates both arrive over a live listener. So the attendee
// index draws the seeded speaker records as index rows, and the feed draws
// three seeded pages as dated entries. The copy is real snapshot copy in
// both, and each figure says which records it drew.
import { Link } from 'react-router';
import SectionHead from '../../../components/editorial/SectionHead.jsx';
import SpecimenLabel from '../../../components/editorial/SpecimenLabel.jsx';
import Tag from '../../../components/editorial/Tag.jsx';
import SponsorWall from '../../../components/SponsorWall.jsx';
import { groupByLetter } from '../../Attendees.jsx';
import AssetImage from '../../../components/media/AssetImage.jsx';
import Avatar from '../../../components/editorial/Avatar.jsx';
import AvatarArt from '../../../components/editorial/AvatarArt.jsx';
import { profilePhotoUrl } from '../../../components/media/ProfilePhoto.jsx';
import Figure from '../Figure.jsx';
import SpecimenSection from '../SpecimenSection.jsx';
import { speakers } from '@generated/speakersData.js';
import { organizationsData } from '@generated/organizationsData.js';
import { pagesData } from '@generated/pagesData.js';
import { siteContent } from '@generated/siteContent.js';

const SHELF = speakers.slice(0, 3);
// Use the directory's grouping rule with the current fictional names.
const INDEX_GROUPS = groupByLetter(SHELF);

const FEED_SOURCES = Object.freeze([
  Object.freeze({
    pageId: 'guidelines',
    contentKey: 'guidelines_deadlines__bio',
    date: '2026-10-02',
    dayLabel: '2 October',
    pinned: true,
  }),
  Object.freeze({
    pageId: 'city_guide',
    contentKey: 'city_guide_around__streetcar',
    date: '2026-10-09',
    dayLabel: '9 October',
    pinned: false,
  }),
  Object.freeze({
    pageId: 'travel',
    contentKey: 'city_guide_around__rideshare',
    date: '2026-10-16',
    dayLabel: '16 October',
    pinned: false,
  }),
]);

const pageLabel = (id) => {
  const page = pagesData.find((entry) => entry.id === id);
  return page?.title || page?.label || id;
};

const feedEntries = FEED_SOURCES.map((source) => ({
  id: source.pageId,
  title: pageLabel(source.pageId),
  date: source.date,
  dayLabel: source.dayLabel,
  pinned: source.pinned,
  body: siteContent[source.contentKey]?.text ?? '',
}));

export default function DirectoriesSection({ folio }) {
  return (
    <SpecimenSection
      id="specimen-directories"
      title="Directories"
      folio={folio}
      standfirst="Four lists, four compositions. Reading each of them is a different job, so none of them shares one shape."
    >
      <Figure
        name="Speaker shelf"
        file="pages/Speakers.jsx"
        contract="specimen-label"
        note="A real portrait leads at a size a face survives. When only some speakers have a picture, the live page sets the initials of the others in the same frame. When none has one, it draws no frames."
      >
        <ul className="portrait-shelf grid gap-x-lg sm:grid-cols-2 lg:grid-cols-3">
          {SHELF.map((speaker) => (
            <li
              key={speaker.id}
              className="portrait-shelf__plate"
            >
              {speaker.headshotPath ? (
                <div className="portrait-shelf__frame">
                  <AssetImage path={speaker.headshotPath} alt="" className="speaker-photo h-full w-full object-cover" />
                </div>
              ) : null}
              <div className="mt-xs">
                <h3 className="font-heading text-h3 font-semibold text-text-primary">
                  {speaker.displayName}
                </h3>
                <SpecimenLabel
                  className="mt-2xs"
                  fields={[
                    { key: 'Role', value: speaker.jobTitle },
                    { key: 'At', value: speaker.organization },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      </Figure>

      <Figure
        name="Avatar"
        file="components/editorial/Avatar.jsx"
        contract="avatar"
        note="A person's picture, or their initial where there is none, in the three sizes a surface asks for. Square on the brand radius, never a circle; the initial in the heading face on the alternate ground. The attendee index and profile draw it through ProfilePhoto."
      >
        <ul className="flex flex-wrap items-end gap-lg">
          {['lg', 'md', 'sm'].map((size) => (
            <li key={size} className="flex items-end gap-sm">
              <Avatar size={size} src={profilePhotoUrl(SHELF[0]?.headshotPath)} name={SHELF[0]?.displayName ?? 'Speaker'} />
              <Avatar size={size} src={null} name={SHELF[1]?.displayName ?? 'Speaker'} />
            </li>
          ))}
        </ul>
      </Figure>

      <Figure
        name="Drawn face"
        file="components/editorial/AvatarArt.jsx"
        contract={null}
        note="What a site can show in place of the initial (Branding, People without a photo): a face from the vendored Winkfold blocks or doodles pack, picked by name and painted in the theme's accents. A photo always wins. It moves only when the site turns on motion and the reader has not asked for less."
      >
        <ul className="flex flex-wrap items-end gap-lg">
          {['blocks', 'doodles'].map((pack) => (
            <li key={pack} className="flex items-end gap-sm">
              {SHELF.map((speaker) => (
                <span key={speaker.id} aria-hidden="true" className="avatar avatar--md">
                  <AvatarArt pack={pack} name={speaker.displayName} />
                </span>
              ))}
            </li>
          ))}
        </ul>
      </Figure>

      <Figure
        name="Attendee index"
        file="pages/Attendees.jsx"
        contract={null}
        note="One compact line per person under a standing letter head. Drawn here from the three seeded speaker records, because attendee profiles reach the page over a live listener. Every seeded name opens with the demo marker, so all three file under the # head, which is what a name this alphabet does not cover gets."
      >
        <div className="attendee-index">
          {INDEX_GROUPS.map((group) => (
            <section key={group.letter}>
              <SectionHead
                className="attendee-index__letter"
                variant="folio"
                level={3}
                id={`specimen-attendee-letter-${group.letter}`}
                title={group.letter}
                rule="hairline"
                folio={group.members.length === 1 ? '1 person' : `${group.members.length} people`}
              />
              <ul>
                {group.members.map((person) => (
                  <li
                    key={person.id}
                    className="attendee-index__entry flex flex-wrap items-baseline gap-x-sm gap-y-3xs"
                  >
                    <h4 className="font-heading text-body font-semibold text-text-primary">
                      {person.displayName}
                    </h4>
                    <span className="min-w-0 font-data text-caption text-text-secondary">
                      {[person.jobTitle, person.organization].filter(Boolean).join(' · ')}
                    </span>
                    <ul className="flex flex-wrap gap-2xs">
                      <li>
                        <Tag>Speaker</Tag>
                      </li>
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Figure>

      <Figure
        name="Sponsor wall"
        file="components/SponsorWall.jsx"
        contract="logo-wall"
        note="The mark size carries the tier's weight, and standing comes from the operator's own ordering."
      >
        <SponsorWall
          organizations={organizationsData}
          arrangement="grid"
          level={3}
          idPrefix="specimen-tier"
        />
      </Figure>

      <Figure
        name="Updates feed"
        file="pages/Updates.jsx"
        contract={null}
        note="A hairline spine down the leading edge with a tick per entry. Drawn here from three seeded pages, because updates reach the page over a live listener."
      >
        <div className="update-feed">
          <SectionHead
            variant="folio"
            level={3}
            id="specimen-update-run"
            title="October 2026"
            rule="hairline"
          />
          <ul className="mt-sm">
            {feedEntries.map((entry) => (
              <li key={entry.id} className="update-feed__entry">
                <div className="flex flex-wrap items-baseline gap-x-sm gap-y-2xs">
                  <h4 className="font-heading text-h3 font-semibold text-text-primary">
                    <Link to="/specimen" className="hover:underline">
                      {entry.title}
                    </Link>
                  </h4>
                  {entry.pinned ? <Tag>Pinned</Tag> : null}
                </div>
                <p className="mt-3xs font-mono text-caption text-text-secondary">
                  <time dateTime={entry.date}>{entry.dayLabel}</time>
                </p>
                {entry.body ? (
                  <p className="mt-xs text-body text-text-secondary text-pretty">
                    {entry.body}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </Figure>
    </SpecimenSection>
  );
}
