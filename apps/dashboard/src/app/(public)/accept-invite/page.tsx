import { Suspense } from 'react';
import { SetPasswordForm } from '@/components/set-password-form';

export default function AcceptInvitePage() {
  return (
    <Suspense>
      <SetPasswordForm
        title="Welcome to the team"
        done="Your password is set. You can sign in now."
      />
    </Suspense>
  );
}
