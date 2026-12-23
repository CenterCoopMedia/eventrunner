import AssetImage from './media/AssetImage.jsx';

/**
 * The organizations that run the conference with its operator (#2389): a
 * public credit in the footer, apart from the sponsors. Each logo has a fixed
 * box, so a logo that loads late moves nothing. No list, no block.
 */
export default function FooterCoOrganizers({ coOrganizers, text, linkClass }) {
  const hosts = Array.isArray(coOrganizers) ? coOrganizers.filter((host) => host?.name) : [];
  if (hosts.length === 0) return null;
  return (
    <section aria-labelledby="footer-co-organizers" className="mt-md">
      <h2 id="footer-co-organizers" className="font-data text-caption text-text-secondary">{text('Organized with', 'Organizado con')}</h2>
      <ul className="footer-co-organizers">
        {hosts.map((host, index) => {
          const body = (
            <>
              {host.logo ? <AssetImage path={host.logo} decorative className="footer-co-organizers__logo" sizes="8rem" /> : null}
              <span className="footer-co-organizers__name">{host.name}</span>
            </>
          );
          return (
            <li key={`${host.name}-${index}`}>
              {host.website ? <a href={host.website} rel="noreferrer" className={linkClass}>{body}</a> : <span>{body}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
