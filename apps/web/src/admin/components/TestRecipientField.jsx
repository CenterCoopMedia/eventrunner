// "Send the test to" beside a test email button: the organizer, or somebody else who can
// sign in to this site's admin. The server lists the people and asks again
// before it sends (functions/src/admin/testRecipients.cjs). The field has a
// fixed width, because a long name that arrives late must not move the button.
import { useEffect, useState } from 'react';
import { useAdminApi } from '../adminApi.js';
import { SelectField } from './formControls.jsx';

/** @param {{ value: string, onChange: (email: string) => void }} props `value` is '' for the organizer */
export default function TestRecipientField({ value, onChange }) {
  const call = useAdminApi();
  const [people, setPeople] = useState([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    call('emailDesignSample', { action: 'people' }).then(
      (answer) => { if (current) setPeople(answer.people); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [call]);
  // The chosen person stays shown while the list loads again, or cannot.
  const chosen = value && !people.some(({ email }) => email === value) ? [{ email: value, name: '' }] : [];
  return (
    <div className="w-full sm:w-80">
      <SelectField
        label="Send the test to"
        value={value}
        onChange={onChange}
        className="w-full"
        options={[
          { value: '', label: 'You' },
          ...[...chosen, ...people].map(({ email, name }) => ({ value: email, label: name ? `${name} (${email})` : email })),
          ...(failed ? [{ value: 'failed', label: 'The other people did not load', disabled: true }] : []),
        ]}
      />
    </div>
  );
}
