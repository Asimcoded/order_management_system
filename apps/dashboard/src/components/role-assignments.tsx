'use client';

import type { OutletSummaryDto, RoleAssignment, RoleDto } from '@brewops/shared';
import { Button, Select } from '@brewops/ui';

/** Rows of "role in outlet" — an outlet of null means every outlet. */
export function RoleAssignments({
  value,
  onChange,
  roles,
  outlets,
  disabled,
}: {
  value: RoleAssignment[];
  onChange(next: RoleAssignment[]): void;
  roles: RoleDto[];
  outlets: OutletSummaryDto[] | null;
  disabled?: boolean;
}) {
  const update = (i: number, patch: Partial<RoleAssignment>) =>
    onChange(value.map((row, j) => (i === j ? { ...row, ...patch } : row)));

  return (
    <div className="flex flex-col gap-3">
      {value.map((row, i) => (
        <div key={i} className="flex flex-wrap gap-2">
          <Select
            aria-label="Role"
            className="min-w-48 flex-1"
            value={row.roleId}
            disabled={disabled}
            onChange={(e) => update(i, { roleId: e.target.value })}
          >
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
          {outlets && (
            <Select
              aria-label="Outlet"
              className="min-w-40 flex-1"
              value={row.outletId ?? ''}
              disabled={disabled}
              onChange={(e) => update(i, { outletId: e.target.value || null })}
            >
              <option value="">All outlets</option>
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          )}
          <Button
            variant="ghost"
            disabled={disabled || value.length === 1}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        disabled={disabled || !roles.length}
        onClick={() => onChange([...value, { roleId: roles[0]!.id, outletId: null }])}
      >
        Add another role
      </Button>
    </div>
  );
}
