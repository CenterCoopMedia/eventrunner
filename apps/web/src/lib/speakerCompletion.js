import { materialCounts, sessionNeedsMaterials, speakerHasBio, speakerHasHeadshot } from 'shared/speakerReadiness';

/**
 * One set of requirements supplies both the checklist and the meter.
 * The test behind each item is shared/speakerReadiness, the same rule the
 * staff reminder email reads, so a reminder never asks for an item this list
 * shows as done.
 *
 * The requirements come from the speaker and the sessions alone. The materials
 * only complete them, so the checklist has all its rows before that answer.
 */
export function speakerCompletion({ speaker, sessions, materialsBySession }) {
  const bioPath = '/speaker/profile/bio';
  const requirements = [
    {
      id: 'bio',
      label: 'Add your biography',
      labelEs: 'Agrega tu biografía',
      to: bioPath,
      complete: speakerHasBio(speaker),
    },
    {
      id: 'headshot',
      label: 'Add your headshot',
      labelEs: 'Agrega tu foto',
      to: bioPath,
      complete: speakerHasHeadshot(speaker),
    },
  ];

  const seenSessions = new Set();
  for (const session of sessions) {
    if (seenSessions.has(session.id)) continue;
    seenSessions.add(session.id);
    // A session staff marked as needing no materials asks for none.
    if (!sessionNeedsMaterials(session)) continue;
    requirements.push({
      id: `materials:${session.id}`,
      label: `Send materials for ${session.title || 'your session'}`,
      labelEs: `Envía los materiales de ${session.title || 'tu sesión'}`,
      to: `/speaker/dashboard?session=${encodeURIComponent(session.id)}&tab=materials#speaker-sessions-heading`,
      complete: (materialsBySession[session.id] ?? []).some(materialCounts),
    });
  }

  return {
    completed: requirements.filter((item) => item.complete).length,
    total: requirements.length,
    requirements,
  };
}
