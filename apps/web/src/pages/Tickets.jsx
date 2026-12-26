// Get tickets (ADR 0008 §5) — /tickets.
//
// A stepper: Tickets → Attendees → Questions → Review, and Review's Pay
// button opens Stripe. The Questions step is in the list only when the
// registration form asks something. The step is in the query
// (`/tickets?step=attendees`), not the path, because /tickets/status and
// /tickets/mine are pages of their own.
//
// Each Next checks its own step, with the same error keys the one-page form
// used. A later step stays locked while an earlier one fails, and an address
// that names a locked step sends the buyer to the first step that needs
// work, as the pitch stepper does. Pay checks every step again.
//
// THE QUESTIONS are pinned when the page loads, so they do not shift while
// someone types. When anyone answered something, every attendee's answers
// go with the checkout, with the form revision they answered. When the server says the form changed, the
// page takes the newer live form, keeps every answer whose question is still
// asked, and returns the buyer to the Questions step. Photo consent and the
// attendee directory are not asked here: each holder answers those on
// /registration once the ticket is theirs.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { registrationClosed } from 'shared/config/lifecycle';
import { resolveRegistrationAction } from 'shared/registration';
import { ticketing } from '@generated/eventConfig.js';
import { DEFAULT_REGISTRATION_LABEL, siteRegistrationOpen } from '../lib/useRegistrationLink.js';
import { registrationEnded } from '../lib/registrationAvailability.js';
import { useEventClock } from '../hooks/useEventClock.js';
import { activeQuestions, checkAnswers, formForOthers, offeredAnswers, readRegistrationForm } from 'shared/registrationForm';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { resolveSectionBand } from 'shared/themeAppearance';
import SignInPanel from '../components/SignInPanel.jsx';
import { usePageLook } from '../components/homeLook.js';
import LoadingState from '../components/LoadingState.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { Checkbox } from '../components/forms/Choice.jsx';
import { TextField, focusFirstError } from '../components/forms/publicForm.jsx';
import { StepHeading, StepList, StepPager, resolveStep, useStepHeadingFocus } from '../components/forms/Stepper.jsx';
import PromoCodeField from '../components/tickets/PromoCodeField.jsx';
import TicketQuantity from '../components/tickets/TicketQuantity.jsx';
import TicketTypeList from '../components/tickets/TicketTypeList.jsx';
import TicketBuyBar from '../components/tickets/TicketBuyBar.jsx';
import RegistrationQuestionFields from '../components/registration/RegistrationQuestionFields.jsx';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import useLoadingStage from '../lib/useLoadingStage.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { subscribeRegistrationForm } from '../lib/registrationFormSource.js';
import { useMediaQuery, WIDE_VIEWPORT } from '../lib/viewport.js';
import { TicketingRequestError, ticketingRequest } from '../lib/ticketingCommerce.js';
import { SECURITY_CHECK } from '../lib/securityCheck.js';
import { answerWords, closedReasonWords, questionWords, refusalWords } from '../lib/ticketingSpanish.js';
import {
  forgetCheckoutAttempt, newTicketingRequestId, readCheckoutAttempt, rememberCheckoutAttempt, safeCheckoutUrl,
} from '../lib/ticketingDetails.js';
import { WHOLE_WITHOUT_CENTS, formatTicketMoney } from '../lib/ticketMoney.js';
import { EMAIL_ADDRESS_RE as EMAIL_RE } from 'shared/email';
import { withTimeLimit } from '../lib/timeLimit.js';
import { orderLimit, pressedQuantity } from '../lib/ticketQuantity.js';
import { ORDER_COMPLETE_STATUSES, emailEndingsText, emailMatchesEndings } from 'shared/ticketCommerce';
import { ticketDaysSentence } from 'shared/ticketDays';
import './toneBand.css';

// Kept as [English, Spanish] so a message on screen follows the language choice.
const EMPTY_CART = ['Choose at least one ticket.', 'Elige al menos una entrada.'];
const FORM_CHANGED_NOTE = [
  'The registration questions changed while you were buying. Check the questions below, then continue. Answers to questions that are still asked are kept.',
  'Las preguntas de inscripción cambiaron durante tu compra. Revisa las preguntas de abajo y continúa. Conservamos tus respuestas a las preguntas que siguen en el formulario.',
];
const noteClass = 'border-hairline border-rule-hairline bg-surface-alt px-sm py-xs text-caption text-text-primary';
const savedCheckoutClass = 'border-hairline border-rule-hairline bg-surface-alt p-md';

const STEPS = Object.freeze([
  { slug: 'tickets', title: ['Tickets', 'Entradas'], heading: ['Choose your tickets', 'Elige tus entradas'] },
  { slug: 'attendees', title: ['Attendees', 'Asistentes'], heading: ['Name each attendee', 'Escribe el nombre de cada asistente'] },
  { slug: 'questions', title: ['Questions', 'Preguntas'], heading: ['Answer the registration questions', 'Responde las preguntas de inscripción'] },
  { slug: 'review', title: ['Review', 'Resumen'], heading: ['Review your total', 'Revisa el total'] },
]);
const QUESTIONS_STEP = STEPS[2];
const REVIEW_STEP = STEPS[3];
const hrefFor = (step) => `/tickets?step=${step.slug}`;
const hasErrors = (found) => Object.keys(found).length > 0;
// Definite refusals: no order was created, or Stripe refused it and its seats
// went back on sale, so the saved attempt goes.
// A refused promo code is refused before any order exists (ADR 0004).
const PROMO_CODES_REFUSED = ['promo-invalid', 'promo-not-applicable', 'promo-order-limit', 'promo-exhausted'];
const NO_ORDER_CODES = ['checkout-refused', 'invalid-checkout', 'quantity-out-of-range', 'amount-out-of-range', 'amount-too-small', 'sales-closed', 'sold-out', 'ticket-unavailable', 'rate-limited', 'add-on-unavailable', 'add-on-acknowledgement-required', ...PROMO_CODES_REFUSED];
// Refusals about the chosen tickets send the buyer back to choose again.
const BACK_TO_SELECTION_CODES = ['quantity-out-of-range', 'sold-out', 'ticket-unavailable'];

/**
 * `lines.N.attendees.M.answers.<id>: reason; ...` from the server, as the
 * field errors of the attendees the request named. Only questions the form
 * asks count, so every error lands on a field the buyer can see.
 */
function answerErrorsOf(message, lines, form) {
  const asked = new Set(activeQuestions(form).map((question) => question.id));
  // The server numbers lines after sorting them by ticket type id.
  const sorted = Array.isArray(lines) ? [...lines].sort((left, right) => (left.ticketTypeId < right.ticketTypeId ? -1 : left.ticketTypeId > right.ticketTypeId ? 1 : 0)) : null;
  const errors = {};
  for (const part of String(message ?? '').split(/;\s*/)) {
    const match = /^lines\.(\d+)\.attendees\.(\d+)\.answers\.([^:\s]+):\s*(.+)$/.exec(part.trim());
    const line = match && sorted ? sorted[Number(match[1])] : null;
    if (!line || Number(match[2]) >= (line.attendees?.length ?? 0) || !asked.has(match[3])) continue;
    errors[`${line.ticketTypeId}.${match[2]}.answers.${match[3]}`] = match[4];
  }
  return hasErrors(errors) ? errors : null;
}

/** The add-ons a seat chose that its ticket type still offers, as the checkout request sends them. */
function chosenAddOns(attendee, typeId, offered) {
  return offered.filter((addOn) => addOn.ticketTypeIds.includes(typeId) && attendee.addOns?.[addOn.id]?.selected)
    // A confirmation holds the statement the buyer saw. A changed statement needs a new one.
    .map((addOn) => ({ addOn, acknowledged: Boolean(addOn.acknowledgement) && attendee.addOns[addOn.id].acknowledged === addOn.acknowledgement }));
}

/** Why an earlier order no longer stands in the way of a new one, or null while it does. */
function closedOrderWords({ status, paymentStatus }) {
  if (status === 'expired' && paymentStatus === 'expired') return ['Your earlier order expired. Nothing was charged.', 'Tu pedido anterior venció. No se cobró nada.'];
  if (status === 'failed' && paymentStatus === 'failed') return ['Your bank did not complete the payment for your earlier order. No tickets were issued.', 'Tu banco no completó el pago de tu pedido anterior. No se emitieron entradas.'];
  return null;
}

/** What a finished order says in place of the offer to continue it, or null while it is open or in review. */
function finishedOrderWords({ status, paymentStatus }) {
  if (ORDER_COMPLETE_STATUSES.includes(status) && paymentStatus === 'succeeded') return ['Your earlier order is confirmed and its tickets are issued.', 'Tu pedido anterior está confirmado y sus entradas ya se emitieron.'];
  if (status === 'refunded') return ['Your earlier order was refunded.', 'Tu pedido anterior fue reembolsado.'];
  return null;
}

const fullName = (attendee) => [attendee.firstName, attendee.lastName].map((part) => (part || '').trim()).filter(Boolean).join(' ');

export default function Tickets() {
  const { eventConfig, features, theme } = useEventConfig();
  const ticketBand = resolveSectionBand(theme) === 'tickets' ? ' tone-band' : '';
  // The early demo and ended pages wrap their body in the band only when it
  // is chosen, so a page without it keeps its markup.
  const banded = (body) => (ticketBand ? <div className={`space-y-md${ticketBand}`}>{body}</div> : body);
  const now = useEventClock();
  const look = usePageLook();
  const demo = isReadOnlyDemo(eventConfig);
  const ended = !demo && registrationClosed(eventConfig, now);
  const endedWords = registrationEnded(eventConfig, now)
    ? ['Registration has ended.', 'La inscripción terminó.'] : ['Registration has closed.', 'La inscripción cerró.'];
  const { language, text } = usePublicLanguage();
  // Messages wait in state as [English, Spanish].
  const say = (words) => (words ? text(...words) : undefined);
  useDocumentTitle(ended ? text('Tickets', 'Entradas') : text('Get tickets', 'Obtén entradas'));
  const { user, loading: authLoading, signOut } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const stepSlug = searchParams.get('step') || undefined;
  const wide = useMediaQuery(WIDE_VIEWPORT);
  // Before the error focus below: a refused step move puts focus on the
  // error, not on the heading of the step it lands on.
  const headingRef = useStepHeadingFocus(stepSlug);
  const [catalog, setCatalog] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const [formRead, setFormRead] = useState(0);
  const [quantities, setQuantities] = useState({});
  // The type whose counter was pressed last, for the spoken quantity and total.
  const [pressedTypeId, setPressedTypeId] = useState(null);
  const [attendees, setAttendees] = useState({});
  const [acceptedCatalogRevision, setAcceptedCatalogRevision] = useState(null);
  const [acceptedByUid, setAcceptedByUid] = useState(null);
  const [errors, setErrors] = useState({});
  const [requestFailure, setRequestFailure] = useState(null);
  const missingCheckout = requestFailure?.missingCheckout;
  const requestError = missingCheckout
    ? (ended
      ? text(`The saved checkout is no longer available. ${endedWords[0]} Select View your tickets to see tickets you already have.`, `La compra guardada ya no está disponible. ${endedWords[1]} Selecciona Ver tus entradas para consultar las que ya tienes.`)
      : text('The saved checkout is not available to this account. Choose your tickets again.', 'La compra guardada no está disponible en esta cuenta. Elige tus entradas de nuevo.'))
    : say(requestFailure?.words);
  // An applied code holds the preview for the cart it priced.
  const [promo, setPromo] = useState(null);
  const [promoRefusal, setPromoRefusal] = useState(null);
  // Pay waits for a running code check, so a discount shown later is the one sent.
  const [promoCode, setPromoCode] = useState('');
  const [promoError, setPromoError] = useState(null);
  const [promoCheck, setPromoCheck] = useState(null);
  const [promoUnconfirmed, setPromoUnconfirmed] = useState(false);
  const [checkoutCheck, setCheckoutCheck] = useState(null);
  const [checkoutUnconfirmed, setCheckoutUnconfirmed] = useState(false);
  // `checking` holds the page for the first read of a saved order. `finished`
  // is that order's own sentence once nothing is left to continue.
  const [saved, setSaved] = useState(null);
  // Why this account's earlier order gave way to a new one.
  const [closed, setClosed] = useState(null);
  const closedOrder = closed?.uid === user?.uid ? closed?.words : null;
  // Each new round starts a purchase with nothing left of the one before.
  const [purchaseRound, setPurchaseRound] = useState(0);
  // Stripe's page, from the moment this one starts to leave for it.
  const [paymentPage, setPaymentPage] = useState(null);
  const [passed, setPassed] = useState([]);
  // undefined until the first read; null when no form is stored.
  const [liveForm, setLiveForm] = useState(undefined);
  const [pinnedForm, setPinnedForm] = useState(undefined);
  const [formStale, setFormStale] = useState(false);
  const [formNotice, setFormNotice] = useState(null);
  const requestRef = useRef(null);
  const formRef = useRef(null);
  const errorRef = useRef(null);
  const submittingRef = useRef(null);
  const promoCheckRef = useRef(null);
  // A new account session invalidates callbacks even after A → B → A.
  const promoOwnerRef = useRef({ uid: user?.uid });
  if (promoOwnerRef.current.uid !== user?.uid) {
    promoOwnerRef.current = { uid: user?.uid };
  }
  const promoOwner = promoOwnerRef.current;
  const busy = checkoutCheck !== null;
  const { stage: checkoutStage } = useLoadingStage({ active: busy, phase: checkoutCheck, action: true, report: false });
  const checkoutStalled = busy && checkoutStage === 'prolonged';
  const checkoutUnknown = checkoutStalled || checkoutUnconfirmed;
  const promoBusy = promoCheck !== null;
  const { stage: promoStage } = useLoadingStage({ active: promoBusy, action: true, report: false });
  const promoUnknown = promoUnconfirmed || (promoBusy && promoStage === 'prolonged');
  // A refusal that moves the buyer to another step focuses its error there,
  // not the step heading. The move can commit after the error does.
  const currentSlug = useRef(stepSlug);
  currentSlug.current = stepSlug;
  const currentEnded = useRef(ended);
  currentEnded.current = ended;
  const seenSlug = useRef(stepSlug);
  const focusErrorAfterMove = useRef(false);
  const attendeeForm = pinnedForm === undefined ? liveForm : pinnedForm;
  const form = attendeeForm && formForOthers(attendeeForm);
  const asksQuestions = Boolean(form) && activeQuestions(form).length > 0;

  useEffect(() => {
    if (demo || ended) return undefined;
    const controller = new AbortController();
    setLoadError(null);
    ticketingRequest('ticketingCatalog', { query: { questions: '1' }, signal: controller.signal }).then(({ registrationForm, ...nextCatalog }) => {
      if (controller.signal.aborted) return;
      setCatalog(nextCatalog);
      // On a slow line the live read below answers seconds later. It then replaces this.
      if (registrationForm !== undefined) setLiveForm((current) => (current === undefined ? registrationForm : current));
    }).catch((err) => {
      if (!controller.signal.aborted && err?.name !== 'AbortError') setLoadError(refusalWords(err));
    });
    return () => controller.abort();
  }, [demo, ended, loadVersion]);

  // A form that cannot be read asks nothing, so it never blocks a purchase.
  useEffect(() => (demo || ended ? undefined : subscribeRegistrationForm(setLiveForm, () => setLiveForm((current) => (current === undefined ? null : current)))), [demo, ended, formRead]);

  useEffect(() => {
    if (pinnedForm === undefined && liveForm !== undefined) setPinnedForm(liveForm);
  }, [pinnedForm, liveForm]);

  // After a form-changed refusal, take the live form once it is newer.
  useEffect(() => {
    if (!formStale || liveForm === undefined) return;
    if (readRegistrationForm(liveForm).revision !== readRegistrationForm(pinnedForm).revision) {
      setPinnedForm(liveForm);
      setFormStale(false);
      setErrors((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.includes('.answers.'))));
    }
  }, [formStale, liveForm, pinnedForm]);

  useEffect(() => {
    const stored = readCheckoutAttempt(user?.uid);
    setSaved(user?.uid ? { uid: user.uid, attempt: stored, checking: Boolean(stored && user.emailVerified && !demo) } : null);
    setPaymentPage(null);
    requestRef.current = null;
    setCheckoutCheck(null);
    setCheckoutUnconfirmed(false);
    setQuantities({});
    setPressedTypeId(null);
    setAttendees({});
    setAcceptedCatalogRevision(null);
    setAcceptedByUid(null);
    setErrors({});
    setRequestFailure(null);
    setPassed([]);
    setFormNotice(null);
    setPromo(null);
    setPromoRefusal(null);
    setPromoCode('');
    setPromoError(null);
    setPromoCheck(null);
    setPromoUnconfirmed(false);
    return () => {
      submittingRef.current?.abort();
      submittingRef.current = null;
      promoCheckRef.current?.abort();
      promoCheckRef.current = null;
    };
  }, [user?.uid, user?.emailVerified, demo, purchaseRound]);

  // The saved attempt is only a reference. The order can expire while this tab
  // is closed, hidden or at Stripe, so its state is read when the page opens
  // and each time the tab is shown again. A failed read changes nothing.
  const attempt = saved && user && saved.uid === user.uid ? saved.attempt : null;
  const checkingSaved = Boolean(attempt && saved.checking);
  const savedOrderId = attempt?.orderId;
  const savedRequestId = attempt?.requestId;
  useEffect(() => {
    if (demo || !user?.emailVerified || !(savedOrderId || savedRequestId)) return undefined;
    const controller = new AbortController();
    let reading = false;
    const read = async () => {
      if (reading || submittingRef.current) return;
      reading = true;
      let order = null;
      try {
        order = await withTimeLimit((signal) => ticketingRequest('ticketingOrderStatus', {
          user, query: savedOrderId ? { orderId: savedOrderId } : { requestId: savedRequestId }, signal,
        }), controller.signal);
      } catch { /* The saved order keeps its own way out. */ }
      reading = false;
      // A checkout that started meanwhile brings its own answer.
      if (controller.signal.aborted || submittingRef.current) return;
      const words = order && closedOrderWords(order);
      if (words) {
        forgetCheckoutAttempt(user.uid);
        setSaved({ uid: user.uid, attempt: null });
        setClosed({ uid: user.uid, words });
        setPurchaseRound((value) => value + 1);
        // Its seats are free again, so the counts are read again.
        setLoadVersion((value) => value + 1);
      } else setSaved((current) => ({ ...current, checking: false, finished: order ? finishedOrderWords(order) : current.finished }));
    };
    const readWhenShown = () => { if (document.visibilityState === 'visible') read(); };
    if (checkingSaved) read();
    document.addEventListener('visibilitychange', readWhenShown);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', readWhenShown);
    };
  }, [demo, user, savedOrderId, savedRequestId, checkingSaved]);

  // The browser can bring this page back as it was left, with Stripe behind it.
  useEffect(() => {
    const back = () => setPaymentPage(null);
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);

  // The review and its pressed button go away while the order is made.
  const makingOrder = busy && !checkoutStalled && Boolean(requestRef.current) && !savedOrderId;
  const progressRef = useRef(null);
  useEffect(() => {
    if (makingOrder || paymentPage) progressRef.current?.focus();
  }, [makingOrder, paymentPage]);

  useEffect(() => {
    const moved = seenSlug.current !== stepSlug;
    seenSlug.current = stepSlug;
    if (moved) {
      if (!focusErrorAfterMove.current) return;
      focusErrorAfterMove.current = false;
    }
    if (Object.keys(errors).length) {
      if (formRef.current?.querySelector('[aria-invalid="true"]')) focusFirstError(formRef.current);
      else errorRef.current?.focus();
    } else if (requestFailure) errorRef.current?.focus();
  }, [errors, requestFailure, catalog, stepSlug]);

  // Consent belongs to the displayed offer and purchaser in this render.
  // A passive reset would briefly commit new terms with the old box checked.
  const validCatalogRevision = Number.isSafeInteger(catalog?.catalogRevision) && catalog.catalogRevision >= 0;
  const termsAccepted = validCatalogRevision && acceptedCatalogRevision === catalog.catalogRevision && acceptedByUid === user?.uid;

  const types = catalog?.ticketTypes || [];
  // A type for certain days says its days, so no sentence may call every type full-event.
  const dayTickets = types.some((type) => type.dayIds);
  const eventYear = eventConfig.days?.at(-1)?.date?.slice(0, 4);
  const money = (amount) => formatTicketMoney(amount, catalog.currency, WHOLE_WITHOUT_CENTS);
  const lines = types.filter((type) => Number(quantities[type.id]) > 0).map((type) => ({
    ticketTypeId: type.id, quantity: Number(quantities[type.id]),
    attendees: Array.from({ length: Number(quantities[type.id]) }, (_, index) => attendees[type.id]?.[index] || {}),
  }));
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const ticketTotal = lines.reduce((sum, line) => sum + line.quantity * types.find((type) => type.id === line.ticketTypeId).unitAmount, 0);
  const offeredAddOns = catalog?.addOns || [];
  // Add-on lines in catalog order, for the review and the total. The server prices them again.
  const addOnLines = offeredAddOns.map((addOn) => ({
    addOn, quantity: lines.reduce((sum, line) => sum + line.attendees.filter((attendee) => chosenAddOns(attendee, line.ticketTypeId, [addOn]).length).length, 0),
  })).filter((line) => line.quantity > 0);
  const addOnTotal = addOnLines.reduce((sum, line) => sum + line.quantity * line.addOn.unitAmount, 0);
  const total = ticketTotal + addOnTotal;
  // A code priced one cart. Another cart or catalog drops it without an effect.
  // Each line carries its add-on counts so the preview prices the same total as checkout.
  const cart = lines.map(({ ticketTypeId, quantity, attendees: lineAttendees }) => {
    const addOns = offeredAddOns.map((addOn) => ({
      id: addOn.id, quantity: lineAttendees.filter((attendee) => chosenAddOns(attendee, ticketTypeId, [addOn]).length).length,
    })).filter((addOn) => addOn.quantity > 0);
    return addOns.length ? { ticketTypeId, quantity, addOns } : { ticketTypeId, quantity };
  });
  const cartKey = JSON.stringify([catalog?.catalogRevision, cart]);
  const applied = promo?.owner === promoOwner && promo?.cartKey === cartKey ? promo.preview : null;
  // The preview prices tickets and add-ons, with any discount the code gives each.
  const payable = applied ? applied.totalAmount : total;
  // Every attendee in order, numbered across ticket types.
  const seats = lines.flatMap((line) => line.attendees.map((attendee, index) => ({
    type: types.find((candidate) => candidate.id === line.ticketTypeId), index, attendee,
  }))).map((seat, position) => {
    const name = fullName(seat.attendee);
    return { ...seat, key: `${seat.type.id}.${seat.index}`, label: `${text('Ticket', 'Entrada')} ${position + 1}: ${seat.type.name}${name ? text(` for ${name}`, ` para ${name}`) : ''}` };
  });

  function moveWithError(step) {
    if (currentSlug.current !== step.slug) focusErrorAfterMove.current = true;
    navigate(hrefFor(step));
  }

  // Each press starts from the last committed quantities, so fast presses on
  // several types cannot pass the order limit together.
  function pressQuantity(type, change) {
    setQuantities((previous) => ({ ...previous, [type.id]: pressedQuantity(type, previous, catalog, change) }));
    setPressedTypeId(type.id);
    // Next checks the step again. Clearing every error keeps focus on the counter.
    setErrors((previous) => (hasErrors(previous) ? {} : previous));
  }

  function updateAttendee(typeId, index, key, value) {
    setAttendees((previous) => {
      const next = [...(previous[typeId] || [])];
      next[index] = { ...next[index], [key]: value };
      return { ...previous, [typeId]: next };
    });
  }

  function updateAddOn(typeId, index, id, change) {
    setAttendees((previous) => {
      const next = [...(previous[typeId] || [])];
      const current = next[index] || {};
      next[index] = { ...current, addOns: { ...current.addOns, [id]: { ...current.addOns?.[id], ...change } } };
      return { ...previous, [typeId]: next };
    });
    setErrors((previous) => {
      const prefix = `${typeId}.${index}.addOns.${id}`;
      const next = Object.fromEntries(Object.entries(previous).filter(([key]) => key !== prefix && key !== `${prefix}.acknowledged`));
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
  }

  function updateAnswer(typeId, index, id, value) {
    setAttendees((previous) => {
      const next = [...(previous[typeId] || [])];
      const current = next[index] || {};
      next[index] = { ...current, answers: { ...current.answers, [id]: value } };
      return { ...previous, [typeId]: next };
    });
    const errorKey = `${typeId}.${index}.answers.${id}`;
    setErrors((previous) => {
      if (!(errorKey in previous)) return previous;
      const next = { ...previous };
      delete next[errorKey];
      return next;
    });
  }

  /**
   * One step's problems as [English, Spanish], with the keys its fields show
   * them under. An answer's problem stays the reason the shared check gives.
   */
  function stepErrors(slug) {
    const found = {};
    if (slug === 'tickets') {
      // An empty cart has one thing to fix. Its message takes focus alone.
      if (!count) return { cart: EMPTY_CART };
      const maximum = orderLimit(catalog);
      if (count > maximum) found.cart = [`Choose no more than ${maximum} tickets per order.`, `Elige como máximo ${maximum} entradas por pedido.`];
      for (const line of lines) {
        const type = types.find((candidate) => candidate.id === line.ticketTypeId);
        if (!type.available || line.quantity < (type.minPerOrder || 1) || line.quantity > type.maxPerOrder || (Number.isInteger(type.remaining) && line.quantity > type.remaining)) {
          found[`${type.id}.quantity`] = ['Choose an available quantity for this ticket type.', 'Elige una cantidad disponible para este tipo de entrada.'];
        }
      }
    } else if (slug === 'attendees') {
      for (const { key, type, attendee } of seats) {
        if (!attendee.firstName?.trim()) found[`${key}.firstName`] = ['Enter the attendee’s first name.', 'Escribe el nombre de la persona.'];
        if (!attendee.lastName?.trim()) found[`${key}.lastName`] = ['Enter the attendee’s last name.', 'Escribe el apellido de la persona.'];
        if (!EMAIL_RE.test(attendee.email?.trim() || '')) found[`${key}.email`] = ['Enter the attendee’s email address.', 'Escribe el correo electrónico de la persona.'];
        else if (!emailMatchesEndings(attendee.email, type.emailEndings)) found[`${key}.email`] = [`${type.name} tickets are only for email addresses ending in ${emailEndingsText(type.emailEndings)}.`, `Las entradas de ${type.name} son solo para correos electrónicos que terminen en ${emailEndingsText(type.emailEndings, 'o')}.`];
      }
      const taken = {};
      for (const { key, type, attendee } of seats) {
        for (const { addOn, acknowledged } of chosenAddOns(attendee, type.id, offeredAddOns)) {
          taken[addOn.id] = (taken[addOn.id] || 0) + 1;
          if (!addOn.available) found[`${key}.addOns.${addOn.id}`] = [`${addOn.name} is no longer available. Clear it to continue.`, `${addOn.name} ya no está disponible. Desmarca esta opción para continuar.`];
          else if (Number.isInteger(addOn.remaining) && taken[addOn.id] > addOn.remaining) found[`${key}.addOns.${addOn.id}`] = [`Only ${addOn.remaining} ${addOn.name} ${addOn.remaining === 1 ? 'place remains' : 'places remain'}.`, `Lugares que quedan para ${addOn.name}: ${addOn.remaining}.`];
          else if (addOn.acknowledgement && !acknowledged) found[`${key}.addOns.${addOn.id}.acknowledged`] = [`Confirm this statement to add ${addOn.name}.`, `Confirma esta declaración para agregar ${addOn.name}.`];
        }
      }
    } else if (slug === 'questions' && asksQuestions) {
      for (const { key, attendee } of seats) {
        const checked = checkAnswers(offeredAnswers(attendee.answers, form).answers, form);
        if (!checked.ok) for (const [id, reason] of Object.entries(checked.errors)) found[`${key}.answers.${id}`] = reason;
      }
    }
    return found;
  }

  async function checkPromo() {
    if (promoCheckRef.current || promoUnconfirmed || submittingRef.current) return;
    if (!promoCode.trim()) { setPromoError(['Enter a promo code.', 'Escribe un código promocional.']); return; }
    const controller = new AbortController();
    promoCheckRef.current = controller;
    setPromoCheck(controller);
    setPromoError(null);
    try {
      const preview = await ticketingRequest('ticketingPromoPreview', {
        user, body: { code: promoCode.trim(), catalogRevision: catalog.catalogRevision, lines: cart }, signal: controller.signal,
      });
      if (controller.signal.aborted || promoOwnerRef.current !== promoOwner) return;
      setPromoRefusal(null);
      setPromo({ owner: promoOwner, cartKey, preview });
      setPromoCode('');
    } catch (err) {
      if (controller.signal.aborted || promoOwnerRef.current !== promoOwner) return;
      if (err.code === 'network' || err.code === 'unknown' || err.status >= 500) setPromoUnconfirmed(true);
      else setPromoError(refusalWords(err));
    } finally {
      if (promoCheckRef.current === controller) {
        promoCheckRef.current = null;
        setPromoCheck(null);
      }
    }
  }

  function continueWithoutPromo() {
    promoCheckRef.current?.abort();
    promoCheckRef.current = null;
    setPromoCheck(null);
    setPromoUnconfirmed(false);
    setPromoCode('');
    setPromoRefusal(null);
  }

  async function sendCheckout(body, retryStalled = false) {
    if (!user || (submittingRef.current && (!retryStalled || submittingRef.current !== checkoutCheck))) return;
    submittingRef.current?.abort();
    const controller = new AbortController();
    const uid = user.uid;
    const startingNewCheckout = !attempt && body.resume !== true;
    // The form this request was answered against, for reading a refusal.
    const sentForm = form;
    submittingRef.current = controller;
    setCheckoutCheck(controller);
    setCheckoutUnconfirmed(false);
    setRequestFailure(null);
    setClosed(null);
    setPaymentPage(null);
    rememberCheckoutAttempt(uid, { requestId: body.requestId, orderId: body.orderId });
    setSaved({ uid, attempt: { requestId: body.requestId, orderId: body.orderId } });
    try {
      const result = await ticketingRequest('ticketingCheckout', { user, body, signal: controller.signal });
      if (controller.signal.aborted || promoOwnerRef.current !== promoOwner) return;
      rememberCheckoutAttempt(uid, { requestId: body.requestId, orderId: result.orderId });
      setSaved({ uid, attempt: { requestId: body.requestId, orderId: result.orderId } });
      if (result.checkoutUrl) {
        const url = safeCheckoutUrl(result.checkoutUrl);
        if (!url) throw new TicketingRequestError('payment-link', 'The payment link could not be verified. View your order status or contact the organizers.');
        setPaymentPage(url);
        window.location.assign(url);
      } else {
        navigate(`/tickets/status?orderId=${encodeURIComponent(result.orderId)}`);
      }
    } catch (err) {
      if (!controller.signal.aborted && promoOwnerRef.current === promoOwner) {
        if (err.code === 'purchase-in-progress' && err.existingOrderId) {
          rememberCheckoutAttempt(uid, { orderId: err.existingOrderId });
          requestRef.current = null;
          setSaved({ uid, attempt: { orderId: err.existingOrderId } });
          navigate(`/tickets/status?orderId=${encodeURIComponent(err.existingOrderId)}`);
          return;
        }
        const missingSavedCheckout = body.resume === true && err.status === 404 && err.code === 'not-found';
        // A missing profile rejects a first submission before reservation. A
        // retry can already hold seats from an earlier uncertain response.
        const profileRejectedBeforeCreation = startingNewCheckout && err.code === 'account-not-ready';
        // The gate refuses before the server reads the order. As above, a retry
        // can already have one.
        const refusedAtGate = startingNewCheckout && err.code === SECURITY_CHECK;
        const catalogChanged = err.code === 'catalog-changed';
        // Both refuse the answers before any order exists.
        const formChanged = err.code === 'form-changed';
        // stripeCheckout refuses bad answers as invalid-checkout.
        const answerErrors = err.code === 'invalid-checkout' && body.resume !== true ? answerErrorsOf(err.message, body.lines, sentForm) : null;
        if (missingSavedCheckout || profileRejectedBeforeCreation || refusedAtGate || catalogChanged || formChanged || answerErrors || NO_ORDER_CODES.includes(err.code)) {
          forgetCheckoutAttempt(uid);
          requestRef.current = null;
          setSaved({ uid, attempt: null });
          if (catalogChanged) {
            setAcceptedCatalogRevision(null);
            setAcceptedByUid(null);
            setErrors({});
            setCatalog(null);
          }
          setLoadVersion((value) => value + 1);
        }
        if (formChanged) {
          setFormNotice(FORM_CHANGED_NOTE);
          setFormStale(true);
          navigate(hrefFor(QUESTIONS_STEP));
          return;
        }
        if (answerErrors) {
          setErrors(answerErrors);
          moveWithError(QUESTIONS_STEP);
          return;
        }
        if (PROMO_CODES_REFUSED.includes(err.code)) {
          setPromo(null);
          setPromoRefusal(refusalWords(err));
        }
        if (missingSavedCheckout) {
          if (!currentEnded.current) moveWithError(STEPS[0]);
          setRequestFailure({ missingCheckout: true });
          return;
        }
        if (BACK_TO_SELECTION_CODES.includes(err.code)) moveWithError(STEPS[0]);
        if (!profileRejectedBeforeCreation && (err.code === 'network' || err.code === 'unknown' || err.status >= 500)) {
          setCheckoutUnconfirmed(true);
        }
        const words = refusalWords(err);
        setRequestFailure({ words: refusedAtGate ? [`${words[0]} No order was made.`, `${words[1]} No se creó ningún pedido.`] : words });
      }
    } finally {
      if (submittingRef.current === controller) {
        submittingRef.current = null;
        setCheckoutCheck(null);
      }
    }
  }

  const heading = <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Get tickets', 'Obtén entradas')}</h1>;
  const retryCatalog = () => setLoadVersion((value) => value + 1);
  // Without an answer the buyer gets the saved order with its own way out.
  const showSavedOrder = () => setSaved((current) => ({ ...current, checking: false }));
  const retryForm = () => setFormRead((value) => value + 1);
  if (demo) return (
    <article className="space-y-md" data-page-look={look}>
      {heading}
      {banded(<>
        <p>{text('This is an event demo. Ticket sales and payments are unavailable.', 'Esta es una demostración del evento. La venta de entradas y los pagos no están disponibles.')}</p>
        <Link to="/schedule" className={secondaryActionClass}>{text('Read the schedule', 'Ver el programa')}</Link>
      </>)}
    </article>
  );
  if (ended) return (
    <article className="space-y-md" data-page-look={look}>
      <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Tickets', 'Entradas')}</h1>
      {banded(<>
        {missingCheckout && !attempt ? null : <p>{say(endedWords)}</p>}
        {!attempt && requestError ? (
          <p ref={errorRef} tabIndex={-1} role="alert"
            className={missingCheckout ? `${savedCheckoutClass} text-danger` : 'text-danger'}>
            {requestError}
          </p>
        ) : null}
        {renderSavedCheckout()}
        {closedOrder ? <p role="status">{say(closedOrder)}</p> : null}
        {ticketing?.provider === 'none' ? null : (
          <p>
            <Link to="/tickets/mine" className="underline">{text('View your tickets', 'Ver tus entradas')}</Link>
            {' · '}
            <Link to="/ticket/claim" className="underline">{text('Claim an existing ticket', 'Reclamar una entrada que ya tienes')}</Link>
          </p>
        )}
      </>)}
    </article>
  );

  const stripeCatalog = !loadError && catalog?.provider === 'stripe';
  const catalogPending = !loadError && !catalog;
  const canShowPurchase = stripeCatalog && catalog.salesEnabled && !authLoading && user?.emailVerified && !attempt;
  const formPending = canShowPurchase && (form === undefined || formStale);
  const visible = STEPS.filter((step) => step.slug !== 'questions' || asksQuestions)
    .map((step) => ({ ...step, title: say(step.title), heading: say(step.heading) }));
  const { index: current, unknown } = resolveStep(visible, stepSlug, 0);
  let waitLabel;
  if (catalogPending) waitLabel = text('Loading ticket information…', 'Cargando la información de las entradas…');
  else if (stripeCatalog && catalog.salesEnabled && authLoading) waitLabel = text('Checking your sign-in…', 'Comprobando tu sesión…');
  else if (stripeCatalog && checkingSaved) waitLabel = text('Checking your earlier order…', 'Consultando tu pedido anterior…');
  else if (canShowPurchase && form === undefined) waitLabel = text('Loading registration questions…', 'Cargando las preguntas de inscripción…');
  else if (canShowPurchase && formStale) waitLabel = text('Loading the updated questions…', 'Cargando las preguntas actualizadas…');
  // The catalog answers before the sign-in and the questions do. What it brings
  // is drawn only with the form, so nothing moves in between.
  const stripeReady = stripeCatalog && !waitLabel;

  function renderRegistrationDetails() {
    const registrationAction = resolveRegistrationAction(eventConfig, now);
    if (siteRegistrationOpen(eventConfig, now, features)) {
      return (
        <>
          <p>{text('This event sells no tickets. Register with an account on this site.', 'Este evento no vende entradas. Inscríbete con una cuenta en este sitio.')}</p>
          <Link to="/signin" className={primaryActionClass}>{eventConfig.registration.actionLabel?.trim() || text(DEFAULT_REGISTRATION_LABEL, 'Inscribirse')}</Link>
        </>
      );
    }
    return (
      <>
        {/* No tickets are sold here. The register-interest link is the
            way in where the organizers set one; otherwise the page says
            so plainly rather than offering a claim for a ticket nobody
            could have bought. */}
        <p>
          {registrationAction
            ? text('Registration for this event is handled on another site.', 'La inscripción a este evento se hace en otro sitio.')
            : text('Tickets are not sold on this site. Check this page again for registration details.', 'Este sitio no vende entradas. Vuelve a esta página más adelante para ver cómo inscribirte.')}
        </p>
        {registrationAction ? <a href={registrationAction.url} className={primaryActionClass}>{registrationAction.label || text(DEFAULT_REGISTRATION_LABEL, 'Inscribirse')}</a> : null}
        {catalog.provider && catalog.provider !== 'none' ? (
          <p><Link to="/ticket/claim" className="underline">{text('Claim a ticket you already have', 'Reclamar una entrada que ya tienes')}</Link></p>
        ) : null}
      </>
    );
  }

  function renderPurchase() {
    if (unknown) return <Navigate to={stepSlug === 'questions' ? hrefFor(REVIEW_STEP) : '/tickets'} replace />;
    const formSteps = visible.filter((step) => step.slug !== 'review');
    const firstOpen = formSteps.findIndex((step) => hasErrors(stepErrors(step.slug)));
    const steps = visible.map((step, index) => {
      if (firstOpen !== -1 && index > firstOpen) return { ...step, state: 'locked' };
      const done = step.slug !== 'review' && passed.includes(step.slug) && !hasErrors(stepErrors(step.slug));
      return { ...step, state: done ? 'done' : 'todo' };
    });
    const step = steps[current];
    if (step.state === 'locked') return <Navigate to={hrefFor(steps[firstOpen])} replace />;
    const review = step.slug === 'review';

    function goNext() {
      if (review) return;
      const found = stepErrors(step.slug);
      setErrors(found);
      if (hasErrors(found)) return;
      setRequestFailure(null);
      if (step.slug === 'questions') setFormNotice(null);
      setPassed((previous) => (previous.includes(step.slug) ? previous : [...previous, step.slug]));
      navigate(hrefFor(steps[current + 1]));
    }

    function pay() {
      if (submittingRef.current || promoCheckRef.current || promoUnconfirmed) return;
      for (const formStep of formSteps) {
        const found = stepErrors(formStep.slug);
        if (hasErrors(found)) {
          setErrors(found);
          if (formStep.slug !== step.slug) moveWithError(formStep);
          return;
        }
      }
      if (!termsAccepted) { setErrors({ terms: ['Read and accept the refund policy before continuing.', 'Lee y acepta la política de reembolsos antes de continuar.'] }); return; }
      setErrors({});
      const answersOf = (attendee) => {
        const checked = asksQuestions ? checkAnswers(offeredAnswers(attendee.answers, form).answers, form) : null;
        return checked?.ok ? checked.answers : {};
      };
      // Answers (and the form revision they answer) go only when someone
      // answered something; then every attendee carries an answers object.
      const answered = lines.some((line) => line.attendees.some((attendee) => Object.keys(answersOf(attendee)).length > 0));
      const body = {
        requestId: newTicketingRequestId(),
        lang: language,
        catalogRevision: acceptedCatalogRevision,
        ...(answered ? { formRevision: readRegistrationForm(form).revision } : {}),
        ...(applied ? { promoCode: applied.code } : {}),
        lines: lines.map((line) => ({ ...line, attendees: line.attendees.map((attendee) => {
          const chosen = chosenAddOns(attendee, line.ticketTypeId, offeredAddOns);
          const sent = {
            firstName: attendee.firstName.trim(), lastName: (attendee.lastName || '').trim(), email: attendee.email.trim(),
            ...(chosen.length ? { addOns: chosen.map(({ addOn, acknowledged }) => ({ id: addOn.id, acknowledged })) } : {}),
          };
          return answered ? { ...sent, answers: answersOf(attendee) } : sent;
        }) })),
      };
      requestRef.current = body;
      sendCheckout(body);
    }

    const questions = asksQuestions ? activeQuestions(form) : [];
    const payControl = (
      <button type="submit" className={primaryActionClass} aria-busy={busy} aria-disabled={busy || promoBusy || promoUnknown}>{busy ? text('Preparing your order…', 'Preparando tu pedido…') : !count ? text('Continue', 'Continuar') : payable > 0 ? `${text('Continue to Stripe', 'Continuar a Stripe')} — ${money(payable)}` : text('Reserve tickets', 'Reservar entradas')}</button>
    );

    const pager = (
      <StepPager
        text={text}
        previous={steps[current - 1]}
        next={review ? null : steps[current + 1]}
        hrefFor={hrefFor}
        backClass={secondaryActionClass}
        nextClass={primaryActionClass}
        onNext={goNext}
        last={review ? payControl : null}
      />
    );
    const buyer = <p>{text('You are buying as', 'Compras con la cuenta')} <span className="wrap-anywhere font-semibold">{user.email}</span>.</p>;
    const limit = orderLimit(catalog);
    const countText = count === 1 ? text('1 ticket', '1 entrada') : text(`${count} tickets`, `${count} entradas`);
    const pressedType = types.find((type) => type.id === pressedTypeId);

    return (
      <div className="space-y-md">
        {step.slug === 'tickets' ? null : buyer}
        <div className="grid items-start gap-sm sm:gap-lg lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
          <StepList steps={steps} current={current} hrefFor={hrefFor} wide={wide} text={text} label={text('Ticket purchase steps', 'Pasos para comprar entradas')} />
          <section className="ticket-step min-w-0" aria-labelledby="ticket-step-heading">
            <StepHeading index={current} total={steps.length} title={step.heading} headingRef={headingRef} headingId="ticket-step-heading" text={text} />
            {formNotice ? <p role="status" className={noteClass}>{say(formNotice)}</p> : null}
            <form ref={formRef} className="space-y-lg" noValidate onSubmit={(event) => { event.preventDefault(); if (review) pay(); else goNext(); }}>
              {step.slug === 'tickets' ? (
                <div className="space-y-md">
                  {types.length === 0 ? <p>{text('No ticket types are currently available.', 'No hay entradas disponibles en este momento.')}</p> : null}
                  <TicketTypeList catalog={catalog} timezone={eventConfig.timezone} eventYear={eventYear} days={eventConfig.days} renderControl={(type) => {
                    const quantity = quantities[type.id] || 0;
                    // A type that sold out after it was chosen keeps its counter, so the buyer can remove it.
                    if (!type.available && !quantity) return null;
                    return <TicketQuantity name={type.name} quantity={quantity}
                      add={pressedQuantity(type, quantities, catalog, 1) - quantity} remove={quantity - pressedQuantity(type, quantities, catalog, -1)}
                      error={say(errors[`${type.id}.quantity`])} onStep={(change) => pressQuantity(type, change)} />;
                  }} />
                  {/* The list comes first, so a phone shows a ticket and its counter without a scroll. */}
                  <p>{dayTickets ? null : `${text('All ticket types include full-event admission.', 'Todas las entradas dan acceso al evento completo.')} `}{limit === 1 ? text('One order can hold up to 1 ticket.', 'Cada pedido puede incluir 1 entrada.') : text(`One order can hold up to ${limit} tickets.`, `Cada pedido puede incluir hasta ${limit} entradas.`)}</p>
                  {buyer}
                  {errors.cart ? <p ref={errorRef} tabIndex={-1} role="alert" className="text-danger">{say(errors.cart)}</p> : null}
                  <p role="status" className="sr-only">{pressedType ? `${pressedType.name}: ${quantities[pressedType.id] || 0}. ${count ? `${text('Total for', 'Total de')} ${countText}: ${money(payable)}` : say(EMPTY_CART)}` : ''}</p>
                </div>
              ) : null}

              {step.slug === 'attendees' ? (
                <div className="space-y-md">
                  <p>{text('Each attendee receives one ticket. They must sign in with their verified email to claim admission. Buying for someone does not give you their event access.', 'Cada asistente recibe una entrada y debe iniciar sesión con su correo verificado para reclamarla. Comprar para otra persona no te da su acceso al evento.')}</p>
                  {seats.map(({ type, index, attendee, key }) => (
                    <fieldset key={key} className="min-w-0 space-y-sm border-hairline border-rule-hairline p-md">
                      <legend className="px-xs font-semibold">{type.name} — {text('attendee', 'asistente')} {index + 1}</legend>
                      <div className="grid gap-md sm:grid-cols-2">
                        <TextField label={text('First name', 'Nombre')} value={attendee.firstName || ''} autoComplete="given-name" maxLength={100} required error={say(errors[`${key}.firstName`])} onChange={(value) => updateAttendee(type.id, index, 'firstName', value)} />
                        <TextField label={text('Last name', 'Apellido')} value={attendee.lastName || ''} autoComplete="family-name" maxLength={100} required error={say(errors[`${key}.lastName`])} onChange={(value) => updateAttendee(type.id, index, 'lastName', value)} />
                      </div>
                      <TextField label={text('Attendee email', 'Correo electrónico de la persona')} type="email" inputMode="email" autoComplete="email" maxLength={254} required value={attendee.email || ''} error={say(errors[`${key}.email`])} onChange={(value) => updateAttendee(type.id, index, 'email', value)} />
                      {offeredAddOns.filter((addOn) => addOn.ticketTypeIds.includes(type.id)).map((addOn) => {
                        const choice = attendee.addOns?.[addOn.id] || {};
                        const soldOut = !addOn.available && !choice.selected;
                        return (
                          <div key={addOn.id} className="min-w-0 space-y-xs border-t-hairline border-rule-hairline pt-sm">
                            <Checkbox label={`${text('Add', 'Agregar')} ${addOn.name} — ${money(addOn.unitAmount)}`} checked={choice.selected === true} disabled={soldOut}
                              error={choice.selected ? say(errors[`${key}.addOns.${addOn.id}`]) : undefined}
                              onChange={(event) => updateAddOn(type.id, index, addOn.id, { selected: event.target.checked, ...(event.target.checked ? {} : { acknowledged: false }) })} />
                            {addOn.description ? <p className="wrap-anywhere text-caption text-text-secondary">{addOn.description}</p> : null}
                            {soldOut ? <p className="text-caption">{text('Sold out', 'Agotado')}</p> : Number.isInteger(addOn.remaining) ? <p className="text-caption">{addOn.remaining === 1 ? text('1 place left', 'Queda 1 lugar') : text(`${addOn.remaining} places left`, `Quedan ${addOn.remaining} lugares`)}</p> : null}
                            {choice.selected && addOn.acknowledgement ? (
                              <Checkbox label={addOn.acknowledgement} checked={Boolean(addOn.acknowledgement) && choice.acknowledged === addOn.acknowledgement} error={say(errors[`${key}.addOns.${addOn.id}.acknowledged`])}
                                onChange={(event) => updateAddOn(type.id, index, addOn.id, { acknowledged: event.target.checked ? addOn.acknowledgement : false })} />
                            ) : null}
                          </div>
                        );
                      })}
                    </fieldset>
                  ))}
                </div>
              ) : null}

              {step.slug === 'questions' ? (
                <div className="space-y-md">
                  <p>{text('The organizers ask each attendee these questions. Answer them for the person who will use each ticket.', 'Los organizadores hacen estas preguntas a cada asistente. Responde por la persona que usará cada entrada.')}</p>
                  {seats.map(({ type, index, attendee, key, label }) => {
                    const prefix = `${key}.answers.`;
                    const { answers, withdrawn } = offeredAnswers(attendee.answers, form);
                    const fieldErrors = Object.fromEntries(Object.entries(errors).filter(([errorKey]) => errorKey.startsWith(prefix)).map(([errorKey, reason]) => [errorKey.slice(prefix.length), reason]));
                    return (
                      <fieldset key={key} className="min-w-0 space-y-sm border-hairline border-rule-hairline p-md">
                        <legend className="px-xs font-semibold">{label}</legend>
                        <RegistrationQuestionFields form={form} values={answers} errors={fieldErrors} withdrawn={withdrawn} onChange={(id, value) => updateAnswer(type.id, index, id, value)} />
                      </fieldset>
                    );
                  })}
                </div>
              ) : null}

              {review ? (
                <div className="space-y-md">
                  <dl className="space-y-xs">
                    {lines.map((line) => <div key={line.ticketTypeId} className="flex flex-wrap justify-between gap-sm">
                      <dt>{types.find((type) => type.id === line.ticketTypeId).name} × {line.quantity}</dt>
                      <dd className="font-data tabular-nums">{money(types.find((type) => type.id === line.ticketTypeId).unitAmount * line.quantity)}</dd>
                    </div>)}
                    {addOnLines.map(({ addOn, quantity }) => <div key={`addon-${addOn.id}`} className="flex flex-wrap justify-between gap-sm">
                      <dt>{addOn.name} × {quantity}</dt>
                      <dd className="font-data tabular-nums">{money(addOn.unitAmount * quantity)}</dd>
                    </div>)}
                    {applied ? <div className="flex flex-wrap justify-between gap-sm">
                      <dt>{text('Promo code', 'Código promocional')} {applied.code}</dt><dd className="font-data tabular-nums">−{money(applied.discountAmount)}</dd>
                    </div> : null}
                    <div className="flex flex-wrap justify-between gap-sm border-t-hairline border-rule-hairline pt-sm font-semibold">
                      <dt>{text('Total for', 'Total de')} {countText}</dt><dd className="font-data tabular-nums">{money(payable)}</dd>
                    </div>
                  </dl>
                  {count ? <PromoCodeField
                    code={promoCode} applied={applied} error={say(promoError || (promoCode ? null : promoRefusal))}
                    busy={promoBusy} unknown={promoUnknown}
                    onChange={(code) => { setPromoCode(code); setPromoError(null); }}
                    onApply={checkPromo} onRemove={() => { setPromo(null); setPromoRefusal(null); }}
                    onContinueWithoutPromo={continueWithoutPromo}
                  /> : null}
                  <p className="text-caption text-text-secondary">{catalog.taxTreatment === 'inclusive' ? text('Any applicable tax is included in these prices.', 'Estos precios incluyen los impuestos que correspondan.') : text('The organizer has configured this event not to collect tax.', 'La organización configuró este evento para no cobrar impuestos.')} {text('The organizer pays processing fees; no additional fees are added to your total.', 'La organización paga las comisiones de procesamiento; no se agregan otros cargos a tu total.')}</p>
                  <h3 className="font-heading text-h3 font-semibold">{text('Attendees', 'Asistentes')}</h3>
                  <ul className="space-y-sm">
                    {seats.map(({ key, label, attendee, type }) => (
                      <li key={key} className="min-w-0 space-y-2xs border-hairline border-rule-hairline p-sm">
                        <p className="font-medium">{label}</p>
                        {dayTickets ? <p>{ticketDaysSentence(type.dayIds, eventConfig.days, language)}</p> : null}
                        <p className="wrap-anywhere text-caption text-text-secondary">{(attendee.email || '').trim()}</p>
                        {chosenAddOns(attendee, type.id, offeredAddOns).length ? <p className="text-caption">{text('Add-ons', 'Extras')}: {chosenAddOns(attendee, type.id, offeredAddOns).map(({ addOn }) => addOn.name).join(', ')}</p> : null}
                        {questions.length ? (
                          <dl className="space-y-2xs">
                            {questions.map((question) => (
                              <div key={question.id}>
                                <dt className="text-caption font-semibold text-text-secondary">{questionWords(question, question.label, text)}</dt>
                                <dd className="wrap-anywhere">{answerWords(question, offeredAnswers(attendee.answers, form).answers[question.id], text).trim() || text('Not answered', 'Sin respuesta')}</dd>
                              </div>
                            ))}
                          </dl>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <h3 className="font-heading text-h3 font-semibold">{text('Refund policy', 'Política de reembolsos')}</h3>
                  <p className="whitespace-pre-wrap wrap-anywhere">{catalog.refundPolicy}</p>
                  <Checkbox label={text('I have read and accept the refund policy', 'He leído y acepto la política de reembolsos')} checked={termsAccepted} onChange={(event) => {
                    setAcceptedCatalogRevision(event.target.checked && validCatalogRevision ? catalog.catalogRevision : null);
                    setAcceptedByUid(event.target.checked ? user.uid : null);
                  }} error={say(errors.terms)} />
                  {!count ? <p>{text('Choose at least one ticket to continue.', 'Elige al menos una entrada para continuar.')}</p> : payable > 0 ? <p>{text('Stripe securely collects your payment on the next page. Your tickets are issued only after payment is confirmed. Returning to this site does not confirm a purchase.', 'Stripe cobra tu pago de forma segura en la página siguiente. Tus entradas se emiten solo cuando se confirma el pago. Volver a este sitio no confirma la compra.')}</p> : <p>{text('No payment is required. The server will confirm available seats before issuing your tickets.', 'No tienes que pagar. Confirmaremos que hay lugares disponibles antes de emitir tus entradas.')}</p>}
                </div>
              ) : null}

              {step.slug === 'tickets' ? (
                <TicketBuyBar>
                  <p className="min-w-0">
                    <span className="block text-caption">{count ? `${text('Total for', 'Total de')} ${countText}` : text('Choose a ticket to continue', 'Elige una entrada para continuar')}</span>
                    <span className="block font-data text-lead font-semibold tabular-nums">{money(payable)}</span>
                  </p>
                  {pager}
                </TicketBuyBar>
              ) : pager}
            </form>
          </section>
        </div>
      </div>
    );
  }

  function chooseAgain() {
    forgetCheckoutAttempt(user.uid);
    // The pressed button goes away, so its focus moves to the choice it opened.
    flushSync(() => setSaved({ uid: user.uid, attempt: null }));
    headingRef.current?.focus();
    // The finished order can be the one this tab filled in. Its tickets, names
    // and accepted policy must not become a second order. An
    // empty order has only its first step open.
    setPurchaseRound((value) => value + 1);
    // That order took seats, so the counts are read again.
    setLoadVersion((value) => value + 1);
  }

  function renderSavedCheckout() {
    if (!attempt) return null;
    if (saved.finished) return (
      <section className={`space-y-sm ${savedCheckoutClass}`} aria-labelledby="saved-checkout-heading">
        <h2 id="saved-checkout-heading" className="font-heading text-h2">{text('Your earlier order', 'Tu pedido anterior')}</h2>
        <p>{say(saved.finished)}</p>
        <div className="flex flex-wrap gap-sm">
          <Link to={`/tickets/status?${attempt.orderId ? `orderId=${encodeURIComponent(attempt.orderId)}` : `requestId=${encodeURIComponent(attempt.requestId)}`}`} className={secondaryActionClass}>{text('View order status', 'Ver el estado del pedido')}</Link>
          {ended ? null : <button type="button" className={secondaryActionClass} onClick={chooseAgain}>{text('Choose tickets for a new order', 'Elegir entradas para un pedido nuevo')}</button>}
        </div>
      </section>
    );
    if (paymentPage) return (
      <section className={`space-y-sm ${savedCheckoutClass}`} aria-labelledby="saved-checkout-heading">
        <h2 id="saved-checkout-heading" ref={progressRef} tabIndex={-1} className="font-heading text-h2">{text('Opening Stripe’s payment page', 'Abriendo la página de pago de Stripe')}</h2>
        <p>{text('Your order is saved. If the page does not open, use this link.', 'Tu pedido está guardado. Si la página no se abre, usa este enlace.')}</p>
        <a href={paymentPage} rel="noreferrer" className={primaryActionClass}>{text('Open the payment page', 'Abrir la página de pago')}</a>
      </section>
    );
    // This tab sent the order and has no answer yet, so it is not an earlier one.
    const sentHere = Boolean(requestRef.current) && !attempt.orderId;
    // A promo checkout spends a code check before looking for a matching
    // order. Use the status read first so recovery never repeats that check.
    const checkOrderOnly = checkoutUnknown && Boolean(requestRef.current?.promoCode);
    // The status page needs this tab's saved request to offer a way back
    // to ticket selection when the server has no order for it.
    const openStatusInNewTab = checkoutUnknown && !checkOrderOnly;
    const showCheckoutBusy = busy && !checkoutStalled;
    const resume = attempt.orderId ? { orderId: attempt.orderId, resume: true } : { requestId: attempt.requestId, resume: true };
    return (
        <section className={`space-y-sm ${savedCheckoutClass}`} aria-labelledby="saved-checkout-heading">
          <h2 id="saved-checkout-heading" ref={progressRef} tabIndex={-1} className="font-heading text-h2">{makingOrder ? text('Making your order', 'Creando tu pedido') : sentHere ? text('Check your order', 'Consulta tu pedido') : text('Continue your existing order', 'Continúa con tu pedido')}</h2>
          <p>{makingOrder ? (payable > 0 ? text('Stripe’s payment page opens next. Keep this page open.', 'Después se abre la página de pago de Stripe. No cierres esta página.') : text('Your order status opens next. Keep this page open.', 'Después se abre el estado de tu pedido. No cierres esta página.'))
            : sentHere ? text('Your order may already hold seats. Check or resume it before you start another.', 'Es posible que tu pedido ya tenga lugares reservados. Consúltalo o reanúdalo antes de empezar otro.')
              : text('A checkout request is already saved for this account. Check or resume that order. Going back from Stripe does not cancel a payment or release its seats.', 'Esta cuenta ya tiene una compra guardada. Consulta o reanuda ese pedido. Volver desde Stripe no cancela un pago ni libera sus lugares.')}</p>
          {requestError ? <p ref={errorRef} tabIndex={-1} role="alert" className="text-danger">{requestError}</p> : null}
          {checkoutUnknown ? <p role="status">{text('We don’t know whether checkout was completed. Your ticket details are still here.', 'No sabemos si la compra se completó. Los datos de tus entradas siguen aquí.')}</p> : null}
          <div className="flex flex-wrap gap-sm">
            {!checkOrderOnly ? (
              <button type="button" className={primaryActionClass} aria-busy={showCheckoutBusy} aria-disabled={showCheckoutBusy}
                onClick={() => sendCheckout(ended ? resume : requestRef.current || resume, checkoutStalled)}>
                {showCheckoutBusy ? text('Opening your order…', 'Abriendo tu pedido…') : text('Resume existing checkout', 'Reanudar la compra')}
              </button>
            ) : null}
            {makingOrder ? null : <Link to={`/tickets/status?${attempt.orderId ? `orderId=${encodeURIComponent(attempt.orderId)}` : `requestId=${encodeURIComponent(attempt.requestId)}`}`}
              state={checkOrderOnly ? { checkoutRequestId: attempt.requestId, checkoutUid: user.uid } : undefined}
              target={openStatusInNewTab ? '_blank' : undefined} rel={openStatusInNewTab ? 'noopener' : undefined} className={secondaryActionClass}>
              {openStatusInNewTab ? text('Check my order (opens in a new tab)', 'Consultar mi pedido (se abre en una pestaña nueva)') : checkOrderOnly ? text('Check my order', 'Consultar mi pedido') : text('View order status', 'Ver el estado del pedido')}
            </Link>}
          </div>
        </section>
    );
  }

  function renderStripeTickets() {
    if (checkingSaved) return null;
    // The server sends only public, active types (stripeCheckout.cjs
    // readTicketingCatalog); the organizer decides whether a signed-out
    // visitor sees them, whether or not sales are open now.
    const publicTypes = !authLoading && !user && catalog.showBeforeSignIn && types.length ? (
      <section aria-labelledby="ticket-types-heading" className="space-y-md">
        <SectionHead title={text('Ticket types', 'Tipos de entrada')} id="ticket-types-heading" />
        {dayTickets ? null : <p>{text('All ticket types include full-event admission.', 'Todas las entradas dan acceso al evento completo.')}</p>}
        <TicketTypeList catalog={catalog} timezone={eventConfig.timezone} eventYear={eventYear} days={eventConfig.days} />
      </section>
    ) : null;
    return <>
      {!attempt && requestError ? <p ref={errorRef} tabIndex={-1} role="alert" className="text-danger">{requestError}</p> : null}
      {renderSavedCheckout()}
      {closedOrder ? <p role="status" className={noteClass}>{say(closedOrder)}</p> : null}

      {!catalog.salesEnabled ? (
        <>
          <section className="space-y-xs">
            <SectionHead title={text('Ticket sales are closed', 'La venta de entradas está cerrada')} />
            <p>{say(closedReasonWords(catalog.closedReason))}</p>
            <Link to="/tickets/mine" className={secondaryActionClass}>{text('View your tickets', 'Ver tus entradas')}</Link>
          </section>
          {publicTypes}
        </>
      ) : waitLabel ? null : !user ? (
        <>
          {publicTypes}
          <section aria-labelledby="ticket-signin-heading" className="space-y-sm">
            <SectionHead title={text('Sign in to buy tickets', 'Inicia sesión para comprar entradas')} id="ticket-signin-heading" />
            <p>{catalog.showBeforeSignIn ? text('You sign in to buy or manage tickets, not to see what they cost. ', 'Inicias sesión para comprar o administrar entradas, no para ver los precios. ') : ''}{text('Your verified account keeps your order private. You can assign each ticket to a different attendee after signing in.', 'Tu cuenta verificada mantiene tu pedido privado. Después de iniciar sesión puedes asignar cada entrada a una persona distinta.')}</p>
            <SignInPanel card={Boolean(look)} />
          </section>
        </>
      ) : !user.emailVerified ? (
        <section className="space-y-sm">
          <SectionHead title={text('Verify your email before buying tickets', 'Verifica tu correo antes de comprar entradas')} />
          <p>{text('Sign in with an emailed code for the address that will own this order.', 'Inicia sesión con un código enviado al correo que será titular de este pedido.')}</p>
          <button type="button" className={secondaryActionClass} onClick={() => signOut()}>{text('Sign out to verify your email', 'Cerrar sesión para verificar tu correo')}</button>
        </section>
      ) : !attempt ? renderPurchase() : null}
      {waitLabel ? null : <p className="no-print"><Link to="/tickets/mine" className="underline">{text('View tickets assigned to you', 'Ver las entradas asignadas a ti')}</Link> · <Link to="/ticket/claim" className="underline">{text('Claim an existing ticket', 'Reclamar una entrada que ya tienes')}</Link></p>}
    </>;
  }

  return (
    <article data-page-look={look} className={stripeReady ? 'min-w-0 space-y-lg text-body text-text-primary' : 'space-y-md'}>
      <div className="space-y-xs">
        {heading}
        {stripeReady ? <p className="text-lead">{catalog.eventName || eventConfig.name}</p> : null}
        {stripeReady && catalog.mode === 'test' ? <p className="border-hairline border-rule-hairline bg-surface-alt p-sm">{text('Test mode. These tickets do not represent a live purchase.', 'Modo de prueba. Estas entradas no representan una compra real.')}</p> : null}
      </div>
      <LoadingState
        pageLoad
        active={Boolean(waitLabel)}
        phase={waitLabel}
        label={waitLabel}
        completion={loadError ? '' : canShowPurchase ? text('The ticket registration form is ready.', 'El formulario de entradas está listo.') : text('Ticket information is ready.', 'La información de las entradas está lista.')}
        rows={0}
        recover
        onRetry={catalogPending ? retryCatalog : checkingSaved ? showSavedOrder : formPending ? retryForm : undefined}
      />
      <div role="region" aria-label={text('Ticket information', 'Información de las entradas')} aria-busy={Boolean(waitLabel)} className={`${stripeCatalog ? 'space-y-lg' : 'space-y-md'}${waitLabel ? '' : ticketBand}`}>
        {loadError ? (
          <>
            <p role="alert" className="text-danger">{say(loadError)}</p>
            <button type="button" className={secondaryActionClass} onClick={retryCatalog}>{text('Retry ticket information', 'Cargar de nuevo la información de las entradas')}</button>
          </>
        ) : stripeCatalog ? renderStripeTickets() : catalog ? renderRegistrationDetails() : null}
      </div>
    </article>
  );
}
