// What the site says back.
//
// Every device here states a result in words. Loading adds restrained
// activity after a short wait; colour and motion support the explanation.
// A toast repeats a result the page already states.
import { useState } from 'react';
import EmptyState from '../../../components/EmptyState.jsx';
import EventCountdown from '../../../components/EventCountdown.jsx';
import FeedbackModal, { DIALOG_FRAME_CLASS } from '../../../components/FeedbackModal.jsx';
import PublicScreenshotField from '../../../components/forms/PublicScreenshotField.jsx';
import { useScreenshotFiles } from '@screenshot-ui/ScreenshotField.jsx';
import { PUBLIC_SCREENSHOT_MIB } from '@screenshot-ui/browser.mjs';
import InfoCards, { groupIntoCards } from '../../../components/InfoCards.jsx';
import { LoadingStateView } from '../../../components/LoadingState.jsx';
import LoadingStatus from '../../../components/LoadingStatus.jsx';
import { THEME_MOTIF_SET_IDS } from 'shared/theme';
import NoticeBar, { NOTICE_LEVELS } from '../../../components/NoticeBar.jsx';
import Progress from '../../../components/Progress.jsx';
import Count from '../../../components/editorial/Count.jsx';
import FigureSentence, { SentenceFigure } from '../../../components/editorial/FigureSentence.jsx';
import Legend from '../../../components/editorial/Legend.jsx';
import StateMarker from '../../../components/editorial/StateMarker.jsx';
import RegistrationAction, {
  resolveRegistrationLink,
} from '../../../components/RegistrationAction.jsx';
import {
  inputClass,
  primaryActionClass,
  quietActionClass,
  secondaryActionClass,
} from '../../../components/controlClasses.js';
import { TOAST_BAR_CLASS, TOAST_TONES, useToast } from '../../../contexts/ToastContext.jsx';
import Figure from '../Figure.jsx';
import SpecimenSection from '../SpecimenSection.jsx';
import { eventConfig } from '@generated/eventConfig.js';
import { siteContent } from '@generated/siteContent.js';

// The `info` section is the one seeded section that carries a fact and the
// lines written under it, which is the whole shape of an info card.
const CARD_BLOCKS = Object.values(siteContent)
  .filter((block) => block.section === 'info')
  .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));

const CARDS = groupIntoCards(CARD_BLOCKS);

/**
 * Both tones, drawn from the provider's own tone table.
 *
 * A live toast leaves after five seconds, so a still is the only way a
 * capture holds one. The bar's class and its two tones come from
 * ToastContext, so a tone added there appears here without a second edit.
 */
const TONE_LINES = Object.freeze({
  info: 'Your session is saved to your schedule.',
  error: 'We could not save that session. Try again.',
});

/**
 * One notice bar that comes back after it is dismissed. The product
 * remembers a dismissal per browser; a book that did the same would lose
 * its figure the first time a reviewer pressed the control.
 */
function NoticeSpecimen({ level }) {
  const [generation, setGeneration] = useState(0);
  return (
    <NoticeBar
      key={generation}
      id={`specimen-${level}`}
      level={level}
      remember={false}
      onDismiss={() => setGeneration((current) => current + 1)}
    >
      {level === 'urgent'
        ? 'The main hall is closed this morning. Sessions run in Room A until noon.'
        : 'Doors open at nine. The cloakroom is beside the main entrance.'}
    </NoticeBar>
  );
}

function ToastSpecimen() {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-sm">
      {Object.entries(TOAST_TONES).map(([tone, shape]) => (
        <p key={tone} className={`${TOAST_BAR_CLASS} ${shape.frame}`}>
          <span className="font-data text-folio font-semibold uppercase">{shape.word}</span>
          <span className="flex-1">{TONE_LINES[tone]}</span>
        </p>
      ))}
      <p>
        <button
          type="button"
          className={quietActionClass}
          onClick={() => toast?.showToast?.(TONE_LINES.info)}
        >
          Raise a real toast
        </button>
      </p>
    </div>
  );
}

/**
 * The dialog's frame, and a control that opens the real one.
 *
 * The still is a frame, not a form: a native dialog opened with
 * showModal() goes into the top layer and covers the page, which is right
 * in the product and useless in a capture. So the book draws the frame and
 * the scrim it sits on, and the four behaviours that make it a dialog —
 * the trap, the inert page behind it, Escape, and the return of focus —
 * are reachable through the control under it.
 */
function DialogSpecimen() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      {/* The scrim is the page's own ink at low alpha, never a blur. */}
      <div className="flex justify-center bg-text-primary/45 p-lg">
        <div className={DIALOG_FRAME_CLASS}>
          <h3 className="font-heading text-h3 font-semibold text-text-primary">Share feedback</h3>
          <p className="mt-sm text-body text-text-secondary">
            On a phone, the feedback form opens against the bottom edge and keeps Close visible
            as the form scrolls. Type a draft and press Close to try the keep or discard choice.
          </p>
          <div className="mt-md flex flex-wrap justify-end gap-xs">
            <span className={secondaryActionClass}>Cancel</span>
            <span className={primaryActionClass}>Send feedback</span>
          </div>
        </div>
      </div>
      <p className="mt-sm">
        <button type="button" className={quietActionClass} onClick={() => setOpen(true)}>
          Open the real dialog
        </button>
      </p>
      {open ? <FeedbackModal onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function LoadingSpecimen() {
  const [stage, setStage] = useState('initial');
  const [shape, setShape] = useState('schedule');
  const labels = {
    rows: 'Loading event details…',
    schedule: 'Loading the schedule…',
    directory: 'Loading the speaker directory…',
  };
  return (
    <div data-loading-preview>
      <div className="grid gap-md sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-xs font-data text-caption">
          Loading preview stage
          <select className={`${inputClass} w-full`} value={stage} onChange={(event) => setStage(event.target.value)}>
            <option value="initial">Immediate · task label</option>
            <option value="active">After 1 second · activity</option>
            <option value="slow">After 10 seconds · explanation</option>
            <option value="prolonged">After 60 seconds · continued wait</option>
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-xs font-data text-caption">
          Loading preview layout
          <select className={`${inputClass} w-full`} value={shape} onChange={(event) => setShape(event.target.value)}>
            <option value="rows">Rows</option>
            <option value="schedule">Schedule</option>
            <option value="directory">Directory</option>
          </select>
        </label>
      </div>
      <p className="mt-sm text-caption text-text-secondary">
        Choose an elapsed waiting stage to preview it immediately. These controls do not start a request.
      </p>
      <LoadingStateView label={labels[shape]} rows={3} shape={shape} stage={stage} still />
    </div>
  );
}

const HELD_STAGES = [
  ['initial', 'Immediate'],
  ['active', 'After 1 second'],
  ['slow', 'After 10 seconds'],
  ['prolonged', 'After 60 seconds'],
];

const HELD_CONTROLS = [
  ['Filled', primaryActionClass],
  ['Outlined', secondaryActionClass],
  ['Quiet', quietActionClass],
];

/**
 * Every stage at once, for each motif set and for busy controls, so the
 * book can be captured as stills. Nothing here waits: each row names its
 * stage, and `data-held-still` keeps the controls' stage where it is set.
 */
function HeldUpSpecimen() {
  return (
    <div data-held-preview className="grid gap-md">
      {THEME_MOTIF_SET_IDS.map((setId) => (
        <div key={setId} data-motif-set={setId} className="grid gap-sm border-t-hairline border-t-rule-hairline pt-sm">
          <p className="font-data text-caption font-semibold text-text-primary">Motif set: {setId}</p>
          <div className="grid gap-sm sm:grid-cols-2">
            {HELD_STAGES.map(([stage, when]) => (
              <div key={stage} className="font-data text-caption text-text-secondary">
                <p className="mb-2xs text-text-primary">{when}</p>
                <LoadingStatus label="Loading the schedule…" stage={stage} still />
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="grid gap-sm border-t-hairline border-t-rule-hairline pt-sm">
        <p className="font-data text-caption font-semibold text-text-primary">Busy controls after 1 second</p>
        <div className="flex flex-wrap gap-sm">
          {HELD_CONTROLS.map(([kind, className]) => (
            <button key={kind} type="button" className={className} aria-busy="true" aria-disabled="true"
              data-held-stage="active" data-held-still="">
              {kind}: Saving your answers…
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ScreenshotSpecimen() {
  const selection = useScreenshotFiles(PUBLIC_SCREENSHOT_MIB);
  return <div onPaste={selection.onPaste}><PublicScreenshotField selection={selection} /></div>;
}

export default function FeedbackSection({ folio }) {
  return (
    <SpecimenSection
      id="specimen-feedback"
      title="Feedback"
      folio={folio}
      standfirst="Every result is stated in words. Restrained colour and motion make waiting and changes easier to follow."
    >
      <Figure
        name="Toast"
        file="contexts/ToastContext.jsx"
        contract={null}
        ground="alt"
        note="Two tones, and neither of them is a colour: each states its own word at the head of the line and draws its own rule weight around the bar. The rule is drawn in the page ground, because the bar floats over content with nothing behind it to tint against, so the weight is the width of the halo around it — which is why these two sit on the alternate ground here and not on the page’s own. A toast repeats a result the page already states, and a repeat is silent, so one result is announced once."
      >
        <ToastSpecimen />
      </Figure>

      <Figure
        name="Dialog"
        file="components/FeedbackModal.jsx"
        contract={null}
        note="A native dialog opened with showModal(): focus is trapped inside it, the page behind it is inert, Escape closes it, and focus returns to the control that opened it. The scrim is tinted ink at low alpha and carries no blur."
      >
        <DialogSpecimen />
      </Figure>

      <Figure
        name="Screenshot picker"
        file="components/forms/PublicScreenshotField.jsx"
        contract={null}
        note="Choose files with the keyboard, paste an image, or drop it onto the field. The field announces the selection and offers a Remove button for each image."
      >
        <ScreenshotSpecimen />
      </Figure>

      <Figure
        name="Notice bar"
        file="components/NoticeBar.jsx"
        contract="notice-bar"
        note="A site-wide message with a level, as a ruled band at the end of the window, over the page, until the reader dismisses it. The level is a word: Notice on the quiet ground as a status region, Urgent as an alert that fills the band with the action colour and adds an icon. The dismiss control is remembered per browser on the site; the book forgets it and redraws the bar after a press, so the figure is always here."
      >
        <div className="flex flex-col gap-md">
          {Object.keys(NOTICE_LEVELS).map((level) => (
            <NoticeSpecimen key={level} level={level} />
          ))}
        </div>
      </Figure>

      <Figure
        name="Count"
        file="components/editorial/Count.jsx"
        contract="count"
        note="A labelled figure beside the thing it counts. The figure in the mono face with tabular figures, the label always present, never a bubble. The saved figure on a session row is this device."
      >
        <ul className="flex flex-wrap gap-lg">
          {[[12, 'saved'], [3, 'sessions'], [0, 'matches']].map(([value, label]) => (
            <li key={label} className="text-caption text-text-secondary">
              <Count value={value} label={label} />
            </li>
          ))}
        </ul>
      </Figure>

      <Figure
        name="Figure sentence"
        file="components/editorial/FigureSentence.jsx"
        contract="figure-sentence"
        note="A line of copy whose figures are set as figures, in place of a tile: the number, what it counts, over what period, and when it was read, in the order a person would say them."
      >
        <FigureSentence>
          <SentenceFigure>412</SentenceFigure> registered, <SentenceFigure>38</SentenceFigure> in
          the last day, read at <SentenceFigure>09:14</SentenceFigure>.
        </FigureSentence>
      </Figure>

      <Figure
        name="Legend"
        file="components/editorial/Legend.jsx"
        contract="legend"
        note="One line at the head of a list that names what a mark or a count means. The schedule header carries this line above the saved figures."
      >
        <Legend
          items={[
            { term: 'Saved', meaning: 'how many attendees bookmarked a session' },
            { term: 'Running now', meaning: 'a session on at this minute, on the event’s clock' },
          ]}
        />
      </Figure>

      <Figure
        name="Session state marker"
        file="components/editorial/StateMarker.jsx"
        contract="state-marker"
        note="A word in the data face with an ink change and a rule under it. A live session takes the accent, the next one the ink, and a finished one the back-issue ink on the hairline. Never a pill, never a dot."
      >
        <ul className="flex flex-wrap items-baseline gap-lg">
          {[['live', 'Running now'], ['next', 'Next'], ['past', 'Finished']].map(([tone, word]) => (
            <li key={tone}>
              <StateMarker tone={tone}>{word}</StateMarker>
            </li>
          ))}
        </ul>
      </Figure>

      <Figure
        name="Progress"
        file="components/Progress.jsx"
        contract="progress"
        note="How much of a set of tasks is done: a native progress element with the fraction stated beside it. Never a ring, never a meter, and nothing moves."
      >
        <div className="flex flex-col gap-md">
          <Progress value={3} max={5} />
          <Progress value={2} max={2} unit="files" done="sent" />
        </div>
      </Figure>

      <Figure
        name="Status line"
        file="components/SignInPanel.jsx"
        contract={null}
        note="The in-place result pattern the public pages use, in a role=status region that stays."
      >
        <p role="status" className="font-data text-caption text-text-secondary">
          We sent a sign-in code to your email address.
        </p>
      </Figure>

      <Figure
        name="Loading"
        file="components/LoadingState.jsx"
        contract={null}
        note="The task label appears immediately. The held-up figure appears after one second. It moves until the wait ends when motion is allowed and stays still under reduced motion. The explanation changes at ten seconds and again at one minute. Still text, time, and portrait shapes preview the layout of rows, a schedule, or a responsive directory. The messages describe elapsed time."
      >
        <LoadingSpecimen />
      </Figure>

      <Figure
        name="Held-up figure"
        file="components/HeldFigure.jsx"
        contract={null}
        note="A small figure in the site's own drawing, from one second of waiting. Each motif set has a body and one moving part: the seedling waves, the bird pecks, the compass needle hunts. A set with no drawing uses the ampersand, which rocks on its heel. At ten seconds the gesture reverses, and it keeps moving until the wait ends. Under reduced motion it holds still and only the words change. A busy button draws the ampersand centred in its end padding, in its own text colour, so its width does not change. A busy bookmark turns its star into the ampersand instead. The figure is decoration: the words carry the wait, and assistive technology does not see it."
      >
        <HeldUpSpecimen />
      </Figure>

      <Figure
        name="Empty state"
        file="components/EmptyState.jsx"
        contract="plate"
        note="One sentence that names what is missing, and exactly one action. The style's own empty-state drawing sits with it where the style has one."
      >
        <EmptyState
          title="No session matches that search"
          description="Clear the search to read the whole programme."
          action={
            <button type="button" className={quietActionClass}>
              Clear the search
            </button>
          }
        />
      </Figure>

      <Figure
        name="Registration action"
        file="components/RegistrationAction.jsx"
        contract={null}
        note="The lead placement is the filled action and the header placement is the quiet one. Every action has a stated workflow behind it, so an event with no registration link draws no control at all rather than a dead one."
      >
        <RegistrationAction placement="lead" />
        {resolveRegistrationLink(eventConfig) ? null : (
          <p className="font-data text-caption text-text-secondary">
            This event configures no registration link, so the control is not in the page.
          </p>
        )}
      </Figure>

      <Figure
        name="Event countdown"
        file="components/EventCountdown.jsx"
        contract={null}
        note="A stated figure on the event's own clock, in tabular figures. It never counts up and it never animates."
      >
        <EventCountdown eventConfig={eventConfig} />
      </Figure>

      <Figure
        name="Info cards"
        file="components/InfoCards.jsx"
        contract="page"
        note="A fact and the lines written under it. A card with nothing in it is not drawn at all."
      >
        <InfoCards cards={CARDS} />
      </Figure>
    </SpecimenSection>
  );
}
