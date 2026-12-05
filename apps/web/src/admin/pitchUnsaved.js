import { useEffect } from 'react';

/**
 * Tell the open pitch panel whether one of its forms holds unsaved text, so
 * closing the panel asks first. Reports false when the form goes away.
 *
 * @param {((key: string, unsaved: boolean) => void) | undefined} report
 * @param {string} key one name per form
 * @param {boolean} unsaved
 */
export function useReportUnsaved(report, key, unsaved) {
  useEffect(() => {
    report?.(key, unsaved);
    return () => report?.(key, false);
  }, [report, key, unsaved]);
}

/**
 * Tell the open pitch panel that one of its forms is writing (a note, an
 * email, the draft conversion), so Close waits for the result instead of
 * offering to discard a write that cannot be stopped (#1681). The report
 * works as the unsaved one does.
 */
export const useReportBusy = useReportUnsaved;
