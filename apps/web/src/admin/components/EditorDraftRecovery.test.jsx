import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { openLocalDraft } from '../../lib/localDraft.js';
import { useEditorDraftRecovery } from './EditorDraftRecovery.jsx';

vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: { uid: 'staff' } }) }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: {} }) }));

it('keeps a newer question when restoring an answer in the same block', () => {
  const docPath = 'cmsContent/faq';
  const original = { values: { question: 'Original question', answer: 'Original answer' } };
  const copy = { values: { ...original.values, answer: 'Unsaved answer' } };
  const current = { values: { ...original.values, question: 'New question' } };
  openLocalDraft('staff', docPath, '1').write(JSON.stringify(copy), JSON.stringify(original));
  const { result } = renderHook(() => useEditorDraftRecovery({
    docPath, revision: 2, value: current, baseline: current, dirty: false,
  }));
  let restored;
  act(() => { restored = result.current.restore(); });
  expect(restored).toEqual({ values: { question: 'New question', answer: 'Unsaved answer' } });
});
