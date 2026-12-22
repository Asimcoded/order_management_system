'use client';

import {
  GST_STATES,
  INVOICE_NUMBER_MAX_LENGTH,
  WEEKDAYS,
  financialYearLabel,
  formatInvoiceNumber,
  outletSchema,
  type OutletDto,
} from '@brewops/shared';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
  Select,
} from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, errorMessage, patch, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';

type Hours = OutletDto['openingHours'];
type Form = Omit<OutletDto, 'id' | 'slug' | 'isActive'>;

const EMPTY: Form = {
  name: '',
  legalName: '',
  addressLine1: '',
  addressLine2: null,
  city: '',
  stateCode: '29',
  pincode: '',
  phone: null,
  gstin: null,
  gstRegistrationType: 'REGULAR',
  fssaiNo: null,
  pricesIncludeTax: true,
  invoicePrefix: '',
  serviceChargeEnabled: false,
  serviceChargeBp: 0,
  acceptsOnlineOrders: false,
  acceptsTableOrders: false,
  autoAcceptOnline: false,
  openingHours: {},
};

const DAY_NAMES = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

/** Outlet settings (TASKS P1-17): GST, FSSAI, invoice prefix with a live preview, hours. */
export default function OutletSettingsPage() {
  const { id } = useParams<{ id: string }>();
  const outlet = useQuery({
    queryKey: ['outlets', id],
    queryFn: () => api<OutletDto>(`/outlets/${id}`),
    enabled: id !== 'new',
  });
  if (outlet.isLoading) return <Spinner />;
  return <OutletEditor key={outlet.data?.id ?? 'new'} initial={outlet.data} />;
}

function toForm(outlet?: OutletDto): Form {
  if (!outlet) return EMPTY;
  const form: Partial<OutletDto> = { ...outlet };
  delete form.id;
  delete form.slug;
  delete form.isActive;
  return form as Form;
}

function OutletEditor({ initial }: { initial?: OutletDto }) {
  const { id } = useParams<{ id: string }>();
  const isNew = id === 'new';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const [form, setForm] = useState<Form>(() => toForm(initial));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const editable = isNew ? can('outlets.manage') : can('settings.update');
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  };
  const text = (key: keyof Form) => ({
    id: key,
    value: (form[key] as string | null) ?? '',
    disabled: !editable,
    'aria-invalid': !!errors[key],
    onChange: (e: { target: { value: string } }) => set(key, e.target.value as never),
  });

  const preview = formatInvoiceNumber(
    form.invoicePrefix.toUpperCase() || 'ABC',
    financialYearLabel(new Date()),
    1,
  );

  function setDay(day: (typeof WEEKDAYS)[number], period: { open: string; close: string } | null) {
    const next: Hours = { ...form.openingHours };
    if (period) next[day] = [period];
    else delete next[day];
    set('openingHours', next);
  }

  async function save() {
    setError(null);
    const input = {
      ...form,
      addressLine2: form.addressLine2 || undefined,
      phone: form.phone || undefined,
      gstin: form.gstin || undefined,
      fssaiNo: form.fssaiNo || undefined,
    };
    const check = outletSchema.safeParse(input);
    if (!check.success) {
      setErrors(Object.fromEntries(check.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    try {
      const result = isNew
        ? await post<OutletDto>('/outlets', input)
        : await patch<OutletDto>(`/outlets/${id}`, input);
      await queryClient.invalidateQueries({ queryKey: ['outlets'] });
      setSaved(true);
      if (isNew) router.push(`/settings/outlets/${result.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Gate permission="settings.view">
      <PageHeader
        title={isNew ? 'New outlet' : form.name}
        actions={
          editable && <Button onClick={save}>{isNew ? 'Create outlet' : 'Save settings'}</Button>
        }
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {saved && (
        <Alert tone="success" className="mb-4">
          Saved
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Address</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Outlet name" htmlFor="name" error={errors.name}>
              <Input {...text('name')} />
            </Field>
            <Field label="Legal name (on invoices)" htmlFor="legalName" error={errors.legalName}>
              <Input {...text('legalName')} />
            </Field>
            <Field
              label="Address"
              htmlFor="addressLine1"
              error={errors.addressLine1}
              className="sm:col-span-2"
            >
              <Input {...text('addressLine1')} />
            </Field>
            <Field label="Address line 2" htmlFor="addressLine2" className="sm:col-span-2">
              <Input {...text('addressLine2')} />
            </Field>
            <Field label="City" htmlFor="city" error={errors.city}>
              <Input {...text('city')} />
            </Field>
            <Field label="PIN code" htmlFor="pincode" error={errors.pincode}>
              <Input {...text('pincode')} inputMode="numeric" maxLength={6} />
            </Field>
            <Field label="State" htmlFor="stateCode" error={errors.stateCode}>
              <Select
                id="stateCode"
                value={form.stateCode}
                disabled={!editable}
                onChange={(e) => set('stateCode', e.target.value)}
              >
                {Object.entries(GST_STATES).map(([code, name]) => (
                  <option key={code} value={code}>
                    {code} · {name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Phone" htmlFor="phone" error={errors.phone}>
              <Input {...text('phone')} inputMode="tel" />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>GST & billing</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="GST registration" htmlFor="gstRegistrationType">
              <Select
                id="gstRegistrationType"
                value={form.gstRegistrationType}
                disabled={!editable}
                onChange={(e) =>
                  set('gstRegistrationType', e.target.value as Form['gstRegistrationType'])
                }
              >
                <option value="REGULAR">Regular (5% GST, tax invoice)</option>
                <option value="COMPOSITION">Composition (bill of supply)</option>
                <option value="UNREGISTERED">Not registered</option>
              </Select>
            </Field>
            <Field
              label="GSTIN"
              htmlFor="gstin"
              error={errors.gstin}
              hint="15 characters; the first two must be the state code"
            >
              <Input {...text('gstin')} maxLength={15} className="uppercase" />
            </Field>
            <Field label="FSSAI licence no." htmlFor="fssaiNo" error={errors.fssaiNo}>
              <Input {...text('fssaiNo')} inputMode="numeric" maxLength={14} />
            </Field>
            <Field
              label="Invoice prefix"
              htmlFor="invoicePrefix"
              error={errors.invoicePrefix}
              hint={`First invoice: ${preview} (${preview.length}/${INVOICE_NUMBER_MAX_LENGTH} characters)`}
            >
              <Input {...text('invoicePrefix')} maxLength={3} className="uppercase" />
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Checkbox
                checked={form.pricesIncludeTax}
                disabled={!editable}
                onChange={(e) => set('pricesIncludeTax', e.target.checked)}
              />
              Menu prices include GST
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.serviceChargeEnabled}
                disabled={!editable}
                onChange={(e) => set('serviceChargeEnabled', e.target.checked)}
              />
              Service charge (optional for customers)
            </label>
            {form.serviceChargeEnabled && (
              <Field label="Service charge %" htmlFor="serviceCharge">
                <Input
                  id="serviceCharge"
                  type="number"
                  min={0}
                  max={20}
                  step={0.5}
                  value={form.serviceChargeBp / 100}
                  disabled={!editable}
                  onChange={(e) => set('serviceChargeBp', Math.round(Number(e.target.value) * 100))}
                />
              </Field>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Online ordering</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            {(
              [
                ['acceptsOnlineOrders', 'Pickup orders on the website (paid online)'],
                ['acceptsTableOrders', 'Orders from the QR codes on tables'],
                ['autoAcceptOnline', 'Send them to the kitchen without asking the counter first'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                <Checkbox
                  checked={form[key]}
                  disabled={!editable}
                  onChange={(e) => set(key, e.target.checked)}
                />
                {label}
              </label>
            ))}
            <p className="text-muted-foreground">
              Customers can only order within the opening hours below. Website orders also need
              Online payments to be connected.
            </p>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Opening hours</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {WEEKDAYS.map((day) => {
              const period = form.openingHours[day]?.[0];
              return (
                <div key={day} className="flex items-center gap-2 text-sm">
                  <label className="flex w-20 items-center gap-2">
                    <Checkbox
                      checked={!!period}
                      disabled={!editable}
                      onChange={(e) =>
                        setDay(day, e.target.checked ? { open: '08:00', close: '22:00' } : null)
                      }
                    />
                    {DAY_NAMES[day]}
                  </label>
                  {period ? (
                    <>
                      <Input
                        type="time"
                        aria-label={`${day} opens`}
                        value={period.open}
                        disabled={!editable}
                        onChange={(e) => setDay(day, { ...period, open: e.target.value })}
                      />
                      <Input
                        type="time"
                        aria-label={`${day} closes`}
                        value={period.close}
                        disabled={!editable}
                        onChange={(e) => setDay(day, { ...period, close: e.target.value })}
                      />
                    </>
                  ) : (
                    <span className="text-muted-foreground">Closed</span>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>
    </Gate>
  );
}
