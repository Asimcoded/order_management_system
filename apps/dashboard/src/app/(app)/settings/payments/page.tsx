'use client';

import { gatewayConfigSchema, type GatewayConfigDto } from '@brewops/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
} from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { api, errorMessage, post, put } from '@/lib/api';
import { formatBillTime } from '@/lib/receipt';

/** The café's own Razorpay account (TASKS P5-02): money goes straight to the café. */
export default function PaymentSettingsPage() {
  return (
    <Gate permission="settings.payment_gateway">
      <Settings />
    </Gate>
  );
}

const KEY = ['payment-gateway'];

function Settings() {
  const config = useQuery({
    queryKey: KEY,
    queryFn: () => api<GatewayConfigDto>('/settings/payment-gateway'),
  });
  if (config.isLoading) return <Spinner />;
  if (!config.data) return <Alert>{errorMessage(config.error)}</Alert>;
  return <Form key={config.dataUpdatedAt} config={config.data} />;
}

function Form({ config }: { config: GatewayConfigDto }) {
  const queryClient = useQueryClient();
  const [keyId, setKeyId] = useState(config.keyId ?? '');
  const [keySecret, setKeySecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [isActive, setIsActive] = useState(config.configured ? config.isActive : true);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<GatewayConfigDto>, success: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ ok: true, text: success });
      return true;
    } catch (error) {
      setMessage({ ok: false, text: errorMessage(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const parsed = gatewayConfigSchema.safeParse({
      keyId,
      keySecret: keySecret || undefined,
      webhookSecret: webhookSecret || undefined,
      isActive,
    });
    if (!parsed.success) {
      setMessage({ ok: false, text: parsed.error.issues[0]?.message ?? 'Check the values' });
      return;
    }
    await run(async () => {
      const saved = await put<GatewayConfigDto>('/settings/payment-gateway', parsed.data);
      setKeySecret('');
      setWebhookSecret('');
      queryClient.setQueryData(KEY, saved, {
        updatedAt: queryClient.getQueryState(KEY)?.dataUpdatedAt,
      });
      return saved;
    }, 'Saved. Razorpay accepted the keys.');
  }

  return (
    <>
      <PageHeader
        title="Online payments"
        description="Your own Razorpay account. Customers’ money goes straight to you."
        actions={
          config.configured ? (
            <>
              <Badge tone={config.mode === 'LIVE' ? 'success' : 'warning'}>
                {config.mode === 'LIVE' ? 'Live' : 'Test mode, no real money'}
              </Badge>
              {!config.isActive && <Badge tone="danger">Switched off</Badge>}
            </>
          ) : (
            <Badge>Not connected</Badge>
          )
        }
      />
      {message && (
        <Alert tone={message.ok ? 'success' : 'danger'} className="mb-4">
          {message.text}
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>API keys</CardTitle>
            <p className="text-sm text-muted-foreground">
              Razorpay dashboard → Account &amp; Settings → API keys
            </p>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-4"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <Field label="Key ID" htmlFor="keyId">
                <Input
                  id="keyId"
                  required
                  placeholder="rzp_live_…"
                  spellCheck={false}
                  value={keyId}
                  onChange={(e) => setKeyId(e.target.value)}
                />
              </Field>
              <Field
                label="Key secret"
                htmlFor="keySecret"
                hint={
                  config.hasKeySecret
                    ? 'Stored. Leave empty to keep it.'
                    : 'Stored encrypted and never shown again.'
                }
              >
                <Input
                  id="keySecret"
                  type="password"
                  autoComplete="new-password"
                  value={keySecret}
                  onChange={(e) => setKeySecret(e.target.value)}
                />
              </Field>
              <Field
                label="Webhook secret"
                htmlFor="webhookSecret"
                hint={
                  config.hasWebhookSecret
                    ? 'Stored. Leave empty to keep it.'
                    : 'Make one up (12 or more characters) and enter the same in Razorpay.'
                }
              >
                <Input
                  id="webhookSecret"
                  type="password"
                  autoComplete="new-password"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
                Take online payments
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy}>
                  Save
                </Button>
                {config.configured && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => post<GatewayConfigDto>('/settings/payment-gateway/test'),
                        'Razorpay answered. The stored keys work.',
                      )
                    }
                  >
                    Test connection
                  </Button>
                )}
              </div>
              {config.verifiedAt && (
                <p className="text-sm text-muted-foreground">
                  Last checked {formatBillTime(config.verifiedAt)}
                </p>
              )}
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Webhook</CardTitle>
            <p className="text-sm text-muted-foreground">
              Lets Razorpay tell us about payments at once. Razorpay dashboard → Account &amp;
              Settings → Webhooks → Add.
            </p>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            <Field label="Address" htmlFor="webhookUrl">
              <Input
                id="webhookUrl"
                readOnly
                value={config.webhookUrl}
                onFocus={(e) => e.target.select()}
              />
            </Field>
            <div>
              <p className="font-medium">Events to switch on</p>
              <ul className="mt-1 list-disc pl-5 font-mono">
                {config.webhookEvents.map((event) => (
                  <li key={event}>{event}</li>
                ))}
              </ul>
            </div>
            {config.configured && !config.hasWebhookSecret && (
              <Alert>
                Without the webhook secret, payments are only noticed after a few minutes.
              </Alert>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
