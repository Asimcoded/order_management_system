import { Suspense } from 'react';
import { SetPasswordForm } from '@/components/set-password-form';

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <SetPasswordForm
        title="Choose a new password"
        done="Password changed. You’ve been signed out everywhere else."
      />
    </Suspense>
  );
}
