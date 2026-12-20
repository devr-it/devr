import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { toast } from 'react-toastify';
import { CLEAR_SIGNED_IN_COOKIE, readSignedInReason, signedInMessage } from '~/lib/team/signed-in-notice';

/** Says once, after signing in, which account and team is active (app/lib/team/signed-in-notice.ts). */
export function SignedInNotice({ email, teamName }: { email: string; teamName?: string | null }) {
  const { key } = useLocation();

  useEffect(() => {
    const reason = readSignedInReason(document.cookie);

    if (reason) {
      document.cookie = CLEAR_SIGNED_IN_COOKIE;
      toast.info(signedInMessage(reason, { email, teamName }), { autoClose: 8000, toastId: 'signed-in' });
    }
  }, [key, email, teamName]);

  return null;
}
