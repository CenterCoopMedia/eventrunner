import { useEffect, useRef, useState } from 'react';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import TicketDocuments from '../components/TicketDocuments.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { takeMyTicketsRead, useInitialMyTicketsRead } from '../components/MyTicketsRoute.jsx';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import { registrationEnded } from '../lib/registrationAvailability.js';
import { REQUEST_ARRIVED, waitsForApproval, waitsForTicket } from '../lib/registrationStatusLabels.js';
import { takesSiteRegistrations, useRegistrationLink } from '../lib/useRegistrationLink.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { useRouteSignIn } from '../lib/routeResult.js';
import { ticketingRequest } from '../lib/ticketingCommerce.js';
import { saveTickets, useSavedTickets } from '../lib/savedTickets.js';
import { refusalWords } from '../lib/ticketingSpanish.js';

// The day is there only when it is not today.
function savedTime(at, language) {
  const today = new Date(at).toDateString() === new Date().toDateString();
  return new Date(at).toLocaleString(language, { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
}

/** The way to the ticket sale, for a person who needs a ticket while there is a sale. */
function TicketSaleLink() {
  const { text } = usePublicLanguage();
  const { profile, attendeeAccess } = useProfile();
  const sale = useRegistrationLink();
  return sale?.url === '/tickets' && waitsForTicket(profile, attendeeAccess)
    ? <Link to="/tickets" className={primaryActionClass}>{text('Get tickets', 'Obtén entradas')}</Link> : null;
}

/** The page without a ticket. Where an account is how people register, a ticket is not what is missing. */
function NoTickets({ registersHere }) {
  const { text } = usePublicLanguage();
  const { profile, attendeeAccess } = useProfile();
  let title = ['No tickets found for this account', 'No encontramos entradas en esta cuenta'];
  let detail = [
    'Use the email assigned by the purchaser. If you have an order reference, you can check it through the ticket claim form.',
    'Usa el correo que indicó la persona que compró la entrada. Si tienes un número de pedido, puedes comprobarlo en el formulario para reclamar entradas.',
  ];
  if (waitsForApproval(profile, attendeeAccess, registersHere)) {
    title = ['Waiting for approval', 'En espera de aprobación'];
    detail = REQUEST_ARRIVED;
  } else if (registersHere && profile?.registrationStatus === 'approved') {
    title = ['You are registered', 'Ya tienes tu inscripción'];
    detail = [
      'You registered with your account, so there is no ticket to show. If you have an order reference, you can claim that ticket.',
      'Te inscribiste con tu cuenta, así que no hay ninguna entrada que mostrar. Si tienes un número de pedido, puedes reclamar esa entrada.',
    ];
  }
  return (
    <section className="space-y-sm">
      <h2 className="font-heading text-h2">{text(...title)}</h2>
      <p>{text(...detail)}</p>
      <div className="flex flex-wrap gap-sm">
        <TicketSaleLink />
        <Link to="/ticket/claim" className={secondaryActionClass}>{text('Claim an existing ticket', 'Reclamar una entrada')}</Link>
      </div>
    </section>
  );
}

export default function MyTickets() {
  const { text, language } = usePublicLanguage();
  useDocumentTitle(text('Your tickets', 'Tus entradas'));
  const { user } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const { status: profileStatus, profileUnanswered } = useProfile();
  const registersHere = takesSiteRegistrations(eventConfig, features);
  const demo = isReadOnlyDemo(eventConfig);
  const initialRead = useInitialMyTicketsRead();
  const [read, setLoaded] = useState(null);
  // Tickets read earlier in this tab show at once. At a door the new read can take long, or never end.
  const saved = useSavedTickets(user?.uid);
  const loaded = read?.uid === user?.uid && read ? read : saved;
  const [failure, setFailure] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const requestController = useRef(null);
  const paging = useRef(false);
  const tickets = loaded && user && loaded.uid === user.uid ? loaded.tickets : null;
  // With tickets to show, a read that got no answer is said beside their time.
  const noAnswer = Boolean(tickets?.length && failure?.uid === user.uid && failure.noAnswer);
  const error = failure && user && failure.uid === user.uid && !noAnswer ? text(...failure.words) : null;
  const loadingTickets = !tickets && !error;
  const loadingRegistration = registersHere && tickets?.length === 0
    && profileStatus === 'pending-account' && !profileUnanswered;
  const loadingPage = loadingTickets || loadingRegistration;
  // The first update of saved tickets goes on quietly. It can stall, so Refresh stays ready to start again.
  const updating = busy && !(saved && !read && refresh === 0);

  useEffect(() => {
    if (demo || !user?.emailVerified) return undefined;
    const { controller, result } = takeMyTicketsRead(initialRead, user);
    requestController.current = controller;
    paging.current = false;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    result.then((page) => {
      if (!controller.signal.aborted) setLoaded(saveTickets(user.uid, page));
    }).catch((err) => {
      if (!controller.signal.aborted) setFailure({ uid: user.uid, words: refusalWords(err), noAnswer: err?.code === 'network' });
    }).finally(() => { if (!controller.signal.aborted) { busyRef.current = false; setBusy(false); } });
    return () => requestController.current?.abort();
  }, [user, demo, refresh, initialRead]);

  async function loadMore(retrying = false) {
    if ((busyRef.current && !retrying) || !user?.emailVerified || loaded?.uid !== user.uid || !loaded.nextCursor) return;
    if (retrying) requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    paging.current = true;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await ticketingRequest('ticketingMyTickets', { user, body: { cursor: loaded.nextCursor }, signal: controller.signal });
      if (!controller.signal.aborted) setLoaded(saveTickets(user.uid, { tickets: [...loaded.tickets, ...result.tickets], nextCursor: result.nextCursor }));
    } catch (err) {
      if (!controller.signal.aborted) setFailure({ uid: user.uid, words: refusalWords(err) });
    } finally {
      if (!controller.signal.aborted) { busyRef.current = false; setBusy(false); }
    }
  }

  function retryTickets() {
    if (!busyRef.current) return;
    if (paging.current) void loadMore(true);
    else setRefresh((value) => value + 1);
  }

  // An unverified account ends on a link to sign-in (SignInPanel says so for a signed-out reader).
  useRouteSignIn(!demo && Boolean(user) && !user.emailVerified, text('Sign in with an emailed code to verify your ticket email.', 'Inicia sesión con un código enviado por correo para verificar el correo de tu entrada.'));
  const heading = <h1 className="font-heading text-h1 font-semibold">{text('Your tickets', 'Tus entradas')}</h1>;
  if (demo) return <article className="space-y-md">{heading}<p>{text('This event demo does not issue tickets.', 'Esta demostración no emite entradas.')}</p></article>;
  if (!user) return <article className="space-y-md">{heading}<p>{text('Sign in with the verified email assigned to your ticket.', 'Inicia sesión con el correo verificado de tu entrada.')}</p><SignInPanel /></article>;
  if (!user.emailVerified) return <article className="space-y-md">{heading}<p>{text('Sign in with an emailed code to verify your ticket email.', 'Inicia sesión con un código enviado por correo para verificar el correo de tu entrada.')}</p><Link to="/signin" className={secondaryActionClass}>{text('Open sign-in', 'Ir a iniciar sesión')}</Link></article>;
  return <article className="ticket-print-page min-w-0 space-y-lg text-body text-text-primary">
    {heading}
    {error ? <p role="alert" className="text-danger">{error}</p> : null}
    <LoadingState
      active={loadingPage || updating}
      pageLoad={loadingPage}
      label={loadingTickets ? text('Loading your tickets…', 'Cargando tus entradas…')
        : loadingRegistration ? text('Checking your registration…', 'Comprobando tu inscripción…')
          : text('Updating your tickets…', 'Actualizando tus entradas…')}
      completion={!error && tickets ? (tickets.length ? text('Your tickets are ready.', 'Tus entradas están listas.')
        : registersHere ? text('Your registration status is ready.', 'El estado de tu inscripción está listo.')
          : text('You have no tickets for this account.', 'No tienes entradas en esta cuenta.')) : ''}
      rows={0}
      recover
      onRetry={retryTickets}
    />
    <section aria-label={text('Tickets', 'Tus entradas')} aria-busy={busy || loadingPage} className="space-y-lg">
    {tickets?.length ? <TicketDocuments tickets={tickets} eventName={eventConfig.name} timezone={eventConfig.timezone} days={eventConfig.days} over={registrationEnded(eventConfig, new Date())} underPageTitle /> : tickets && !loadingRegistration ? <NoTickets registersHere={registersHere} /> : null}
    {loaded && user && loaded.uid === user.uid && loaded.nextCursor ? <button type="button" className={`${secondaryActionClass} no-print`} aria-busy={busy} aria-disabled={busy} onClick={() => loadMore()}>{busy ? text('Loading tickets…', 'Cargando entradas…') : text('Load more tickets', 'Cargar más entradas')}</button> : null}
    {tickets?.length ? <p role={noAnswer ? 'alert' : undefined} className="no-print text-text-secondary">{text(`Saved at ${savedTime(loaded.at, language)}.`, `Guardado: ${savedTime(loaded.at, language)}.`)}{noAnswer ? text(' No connection.', ' Sin conexión.') : null}</p> : null}
    </section>
    {/* Not under the first wait: the tickets would push it down the page. */}
    {loadingPage ? null : <div className="space-y-sm no-print">
      {tickets?.length ? <p>{text('These tickets have been claimed by your verified account. Claim an assigned ticket with its order reference to add it here. Purchaser payment details remain private.', 'Tu cuenta verificada reclamó estas entradas. Para agregar otra entrada asignada a ti, reclámala con su número de pedido. Los datos de pago de quien compró son privados.')}</p> : null}
      <button type="button" className={secondaryActionClass} aria-busy={updating} aria-disabled={updating} onClick={() => { if (!updating) setRefresh((value) => value + 1); }}>{updating ? text('Refreshing tickets…', 'Actualizando entradas…') : text('Refresh tickets', 'Actualizar entradas')}</button>
    </div>}
  </article>;
}
