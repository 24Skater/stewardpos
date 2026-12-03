import { useEffect, useState } from 'react';
import { adminApi, type MailStatus } from '@/lib/api';

/** Hosted-ness and add-ons for the Email and SMS cards; standalone until the answer arrives. */
export function useMailStatus(): MailStatus {
  const [status, setStatus] = useState<MailStatus>({ hosted: false, addons: { email: false, sms: false } });
  useEffect(() => {
    let live = true;
    adminApi.mail
      .status()
      .then((s) => live && setStatus(s))
      .catch(() => undefined); // The cards still work; they just do not show add-on state.
    return () => {
      live = false;
    };
  }, []);
  return status;
}
