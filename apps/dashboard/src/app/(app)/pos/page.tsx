'use client';

import { Gate } from '@/components/no-access';
import { PosScreen } from '@/components/pos/pos-screen';

/** Counter POS (TASKS P3-05): full screen, no sidebar. */
export default function PosPage() {
  return (
    <Gate permission="pos.access">
      <PosScreen />
    </Gate>
  );
}
