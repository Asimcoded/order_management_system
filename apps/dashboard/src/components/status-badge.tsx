import type { UserDto } from '@brewops/shared';
import { Badge } from '@brewops/ui';

export function StatusBadge({ user }: { user: UserDto }) {
  if (user.status === 'DEACTIVATED') return <Badge tone="danger">Deactivated</Badge>;
  if (user.status === 'INVITED') return <Badge tone="warning">Invited</Badge>;
  if (user.pinLocked) return <Badge tone="danger">PIN locked</Badge>;
  return <Badge tone="success">Active</Badge>;
}
