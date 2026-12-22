import type { IngredientDto, StockLevelDto, SupplierDto } from '@brewops/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from './api';
import { useAuth } from './auth';

/** Everything under the ['stock'] key reloads together after a change and on live events. */
export const useIngredients = () =>
  useQuery({
    queryKey: ['stock', 'ingredients'],
    queryFn: () => api<IngredientDto[]>('/inventory/ingredients'),
  });

export function useStockLevels() {
  const { outletId } = useAuth();
  return useQuery({
    queryKey: ['stock', 'levels', outletId],
    queryFn: () => api<StockLevelDto[]>('/stock/levels'),
    enabled: !!outletId,
  });
}

export const useSuppliers = () =>
  useQuery({
    queryKey: ['stock', 'suppliers'],
    queryFn: () => api<SupplierDto[]>('/inventory/suppliers'),
  });

/** Runs a change once at a time, shows its error, then reloads the stock screens. */
export function useAction() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['stock'] });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}
