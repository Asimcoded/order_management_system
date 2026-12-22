'use client';

import { parsePickupRef } from '@brewops/shared';
import { Alert, Button, Input } from '@brewops/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function CodeForm() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [error, setError] = useState(false);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const ref = parsePickupRef(code);
        if (ref) router.push(`/track/${ref.value}`);
        else setError(true);
      }}
    >
      <Input
        aria-label="Order code"
        placeholder="A7K3"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
          setError(false);
        }}
        className="h-16 text-center font-mono text-3xl tracking-[0.3em] uppercase"
      />
      {error && <Alert>That isn’t an order code. It looks like A7K3.</Alert>}
      <Button type="submit" size="lg" disabled={!code.trim()}>
        Track order
      </Button>
    </form>
  );
}
