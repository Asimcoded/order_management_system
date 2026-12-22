'use client';

import {
  SITE_FONTS,
  SITE_MODES,
  SITE_POLICIES,
  SITE_POLICY_LABELS,
  SITE_SOCIALS,
  SITE_SOCIAL_LABELS,
  pickFeatured,
  policyTemplate,
  siteContentSchema,
  siteImageSources,
  type OutletDto,
  type PublicMenuDto,
  type SiteContent,
  type SiteEditorDto,
  type SiteFont,
  type SiteImage,
  type SiteMode,
  type SitePolicy,
} from '@brewops/shared';
import { Alert, Button, Field, Input, Select, buttonVariants, cn } from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { Gate, PageHeader, Spinner } from '@/components/no-access';
import { SitePreview } from '@/components/site-preview';
import { api, errorMessage, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { uploadPicture } from '@/lib/upload';

const FONT_LABELS: Record<SiteFont, string> = {
  modern: 'Modern (Anek)',
  classic: 'Classic (Rozha)',
  friendly: 'Friendly (Baloo)',
};
const MODE_LABELS: Record<SiteMode, string> = {
  light: 'Light',
  dark: 'Dark',
  auto: 'Like the visitor’s phone',
};
const KEY = ['site'];

/** The café's website (TASKS P7-03): every change shows in the preview, and goes live on Publish. */
export default function WebsitePage() {
  return (
    <Gate permission="settings.view">
      <Loader />
    </Gate>
  );
}

function Loader() {
  const { can } = useAuth();
  const site = useQuery({
    queryKey: KEY,
    queryFn: () => api<SiteEditorDto>('/site'),
    // Loading again in the middle of an edit would throw the edit away
    staleTime: Infinity,
    gcTime: 0,
  });
  if (site.isLoading) return <Spinner />;
  if (!site.data) return <Alert>{errorMessage(site.error)}</Alert>;
  return <Editor key={site.data.version} saved={site.data} editable={can('settings.update')} />;
}

function Editor({ saved, editable }: { saved: SiteEditorDto; editable: boolean }) {
  const { me, can } = useAuth();
  const queryClient = useQueryClient();
  const [content, setContent] = useState(saved.content);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const changed = useMemo(
    () => JSON.stringify(content) !== JSON.stringify(saved.content),
    [content, saved.content],
  );

  const menu = useQuery({
    queryKey: ['menu', 'site-featured'],
    queryFn: () => api<PublicMenuDto>('/menu/preview?channel=ONLINE'),
    enabled: can('menu.view'),
  });
  const outlets = useQuery({
    queryKey: ['outlets'],
    queryFn: () => api<OutletDto[]>('/outlets'),
  });
  const featured = useMemo(
    () => (menu.data ? pickFeatured(menu.data, content.featuredItemIds) : null),
    [menu.data, content.featuredItemIds],
  );

  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  /** Changes one part: set('hero', { title }) */
  const set = <K extends keyof SiteContent>(part: K, value: Partial<SiteContent[K]>) =>
    setContent((c) => ({ ...c, [part]: { ...(c[part] as object), ...value } }));
  const replace = <K extends keyof SiteContent>(part: K, value: SiteContent[K]) =>
    setContent((c) => ({ ...c, [part]: value }));

  async function publish() {
    setError(null);
    const parsed = siteContentSchema.safeParse(content);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const network = issue.path[0] === 'social' && SITE_SOCIAL_LABELS[issue.path[1] as 'x'];
      setError(network ? `${network}: ${issue.message}` : issue.message);
      return;
    }
    setBusy(true);
    try {
      const next = await put<SiteEditorDto>('/site', {
        version: saved.version,
        content: parsed.data,
      });
      queryClient.setQueryData(KEY, next);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const items = menu.data?.categories.flatMap((c) => c.items) ?? [];
  const outlet = outlets.data?.[0];
  const template = (policy: SitePolicy) =>
    policyTemplate(policy, {
      name: me?.tenant?.name ?? '',
      legalName: outlet?.legalName ?? '',
      address: outlet
        ? [outlet.addressLine1, outlet.addressLine2, `${outlet.city} ${outlet.pincode}`]
            .filter(Boolean)
            .join(', ')
        : '',
      contact: content.contact.email || outlet?.phone || '',
    });

  return (
    <>
      <PageHeader
        title="Website"
        description="Changes show in the preview at once. Visitors see them after you publish."
        actions={
          <a
            href={saved.siteUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: 'outline' })}
          >
            Open website
          </a>
        }
      />
      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <Button
            variant="outline"
            className="mb-4 w-full xl:hidden"
            onClick={() => setShowPreview((v) => !v)}
          >
            {showPreview ? 'Back to editing' : 'Show preview'}
          </Button>
          <fieldset
            disabled={!editable || busy}
            className={cn('flex min-w-0 flex-col', showPreview && 'max-xl:hidden')}
          >
            <Part title="Look" open>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Brand colour" htmlFor="color">
                  <input
                    id="color"
                    type="color"
                    className="h-11 w-full cursor-pointer rounded-xl border border-border bg-card p-1"
                    value={content.theme.color}
                    onChange={(e) => set('theme', { color: e.target.value })}
                  />
                </Field>
                <Field label="Headlines" htmlFor="font">
                  <Select
                    id="font"
                    value={content.theme.font}
                    onChange={(e) => set('theme', { font: e.target.value as SiteFont })}
                  >
                    {SITE_FONTS.map((f) => (
                      <option key={f} value={f}>
                        {FONT_LABELS[f]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Background" htmlFor="mode">
                  <Select
                    id="mode"
                    value={content.theme.mode}
                    onChange={(e) => set('theme', { mode: e.target.value as SiteMode })}
                  >
                    {SITE_MODES.map((m) => (
                      <option key={m} value={m}>
                        {MODE_LABELS[m]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <p className="text-xs text-muted-foreground">
                A colour that is hard to read is made a little darker on its own.
              </p>
              <PictureField
                label="Logo"
                hint="Best with a transparent background. Without one, your café’s name is shown."
                image={content.logo}
                mediaBase={saved.mediaBase}
                describe={false}
                onChange={(logo) => replace('logo', logo)}
              />
            </Part>

            <Part title="Top of the page" open>
              <TextField
                label="Headline"
                hint="Empty: your café’s name"
                maxLength={80}
                value={content.hero.title}
                onValue={(title) => set('hero', { title })}
              />
              <TextField
                label="One line about your café"
                maxLength={200}
                value={content.hero.subtitle}
                onValue={(subtitle) => set('hero', { subtitle })}
              />
              <PictureField
                label="Main photo"
                hint="Without a photo, your menu is shown here as a price board."
                image={content.hero.image}
                mediaBase={saved.mediaBase}
                onChange={(image) => set('hero', { image })}
              />
            </Part>

            <Part title="Featured items">
              <p className="text-sm text-muted-foreground">
                Up to 8. With none chosen, items with photos are picked for you.
              </p>
              {content.featuredItemIds.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {content.featuredItemIds.map((id) => {
                    const name = items.find((i) => i.id === id)?.name ?? 'No longer on the menu';
                    return (
                      <li key={id} className="flex items-center justify-between gap-3 text-sm">
                        {name}
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove ${name}`}
                          onClick={() =>
                            replace(
                              'featuredItemIds',
                              content.featuredItemIds.filter((x) => x !== id),
                            )
                          }
                        >
                          Remove
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {content.featuredItemIds.length < 8 && (
                <Select
                  aria-label="Add a featured item"
                  value=""
                  onChange={(e) =>
                    replace('featuredItemIds', [...content.featuredItemIds, e.target.value])
                  }
                >
                  <option value="">Add an item…</option>
                  {items
                    .filter((i) => !content.featuredItemIds.includes(i.id))
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                </Select>
              )}
            </Part>

            <Part title="About">
              <TextField
                label="Heading"
                maxLength={80}
                value={content.about.title}
                onValue={(title) => set('about', { title })}
              />
              <TextArea
                label="Your story"
                hint="How it started, what you’re known for. Left empty, this part isn’t shown."
                rows={7}
                maxLength={2000}
                value={content.about.text}
                onValue={(text) => set('about', { text })}
              />
              <PictureField
                label="Photo"
                image={content.about.image}
                mediaBase={saved.mediaBase}
                onChange={(image) => set('about', { image })}
              />
            </Part>

            <Part title="Photos">
              {content.gallery.map((image, i) => (
                <PictureField
                  key={image.key}
                  label={`Photo ${i + 1}`}
                  image={image}
                  mediaBase={saved.mediaBase}
                  onChange={(next) =>
                    replace(
                      'gallery',
                      content.gallery.flatMap((g, n) => (n === i ? (next ?? []) : g)),
                    )
                  }
                />
              ))}
              {content.gallery.length < 12 && (
                <PictureField
                  label="Add a photo"
                  image={null}
                  mediaBase={saved.mediaBase}
                  onChange={(image) =>
                    image && setContent((c) => ({ ...c, gallery: [...c.gallery, image] }))
                  }
                />
              )}
            </Part>

            <Part title="What guests say">
              <p className="text-sm text-muted-foreground">
                Only use words real guests gave you, with their permission.
              </p>
              {content.testimonials.map((t, i) => {
                const change = (value: Partial<typeof t>) =>
                  replace(
                    'testimonials',
                    content.testimonials.map((x, n) => (n === i ? { ...x, ...value } : x)),
                  );
                return (
                  <div key={i} className="flex flex-col gap-3 border-b border-border pb-4">
                    <TextArea
                      label={`Guest ${i + 1} said`}
                      rows={3}
                      maxLength={300}
                      value={t.text}
                      onValue={(text) => change({ text })}
                    />
                    <div className="flex items-end gap-3">
                      <TextField
                        label={`Guest ${i + 1} name`}
                        maxLength={60}
                        value={t.name}
                        onValue={(name) => change({ name })}
                      />
                      <Button
                        variant="ghost"
                        aria-label={`Remove guest ${i + 1}`}
                        onClick={() =>
                          replace(
                            'testimonials',
                            content.testimonials.filter((_, n) => n !== i),
                          )
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                );
              })}
              {content.testimonials.length < 6 && (
                <Button
                  variant="outline"
                  onClick={() =>
                    replace('testimonials', [...content.testimonials, { text: '', name: '' }])
                  }
                >
                  Add a quote
                </Button>
              )}
            </Part>

            <Part title="Contact and links">
              <p className="text-sm text-muted-foreground">
                Address, phone, opening hours and FSSAI number come from Outlets &amp; GST.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="Email"
                  type="email"
                  value={content.contact.email}
                  onValue={(email) => set('contact', { email })}
                />
                <TextField
                  label="WhatsApp number"
                  type="tel"
                  value={content.contact.whatsapp}
                  onValue={(whatsapp) => set('contact', { whatsapp })}
                />
                {SITE_SOCIALS.map((s) => (
                  <TextField
                    key={s}
                    label={SITE_SOCIAL_LABELS[s]}
                    type="url"
                    placeholder="https://"
                    value={content.social[s]}
                    onValue={(v) => set('social', { [s]: v })}
                  />
                ))}
              </div>
            </Part>

            <Part title="Search results">
              <p className="text-sm text-muted-foreground">
                What Google shows. Left empty, both are written from your café’s details.
              </p>
              <TextField
                label="Title"
                maxLength={70}
                value={content.seo.title}
                onValue={(title) => set('seo', { title })}
              />
              <TextArea
                label="Description"
                rows={3}
                maxLength={170}
                value={content.seo.description}
                onValue={(description) => set('seo', { description })}
              />
            </Part>

            <Part title="Policies">
              <p className="text-sm text-muted-foreground">
                Payment companies ask for all three. The starting text isn’t legal advice: read it,
                change what doesn’t fit, and have it checked. An empty policy isn’t shown.
              </p>
              {SITE_POLICIES.map((p) => (
                <div key={p} className="flex flex-col items-start gap-2">
                  <TextArea
                    label={SITE_POLICY_LABELS[p]}
                    rows={6}
                    maxLength={20_000}
                    value={content.policies[p]}
                    onValue={(v) => set('policies', { [p]: v })}
                  />
                  {!content.policies[p] && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!outlet}
                      onClick={() => set('policies', { [p]: template(p) })}
                      aria-label={`Use the starting text for ${SITE_POLICY_LABELS[p]}`}
                    >
                      Use the starting text
                    </Button>
                  )}
                </div>
              ))}
            </Part>
          </fieldset>

          {editable && (
            <div className="sticky bottom-0 z-10 flex flex-col gap-3 border-t border-border bg-background py-4">
              {error && <Alert>{error}</Alert>}
              <div className="flex items-center gap-4">
                <Button onClick={publish} disabled={busy || !changed}>
                  {busy ? 'Publishing…' : 'Publish'}
                </Button>
                <span className="text-sm text-muted-foreground" role="status">
                  {changed
                    ? 'Not published yet'
                    : saved.version > 0
                      ? 'Published'
                      : 'Nothing changed yet'}
                </span>
              </div>
            </div>
          )}
        </div>
        <div
          className={cn(
            'h-[calc(100dvh-4rem)] xl:sticky xl:top-8',
            !showPreview && 'max-xl:hidden',
          )}
        >
          <SitePreview siteUrl={saved.siteUrl} content={content} featured={featured} />
        </div>
      </div>
    </>
  );
}

function Part({
  title,
  open = false,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="border-b border-border">
      <summary className="cursor-pointer py-4 text-base font-semibold">{title}</summary>
      <div className="flex flex-col gap-4 pb-6">{children}</div>
    </details>
  );
}

function TextField({
  label,
  hint,
  onValue,
  ...props
}: Omit<ComponentProps<'input'>, 'onChange'> & {
  label: string;
  hint?: string;
  onValue: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint} className="min-w-0 flex-1">
      <Input id={id} {...props} onChange={(e) => onValue(e.target.value)} />
    </Field>
  );
}

function TextArea({
  label,
  hint,
  onValue,
  ...props
}: Omit<ComponentProps<'textarea'>, 'onChange'> & {
  label: string;
  hint?: string;
  onValue: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint} className="w-full">
      <textarea
        id={id}
        className="w-full rounded-xl border border-border bg-card px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        {...props}
        onChange={(e) => onValue(e.target.value)}
      />
    </Field>
  );
}

function PictureField({
  label,
  hint,
  image,
  mediaBase,
  describe = true,
  onChange,
}: {
  label: string;
  hint?: string;
  image: SiteImage | null;
  mediaBase: string | null;
  /** Ask what the picture shows (not needed for a logo) */
  describe?: boolean;
  onChange: (image: SiteImage | null) => void;
}) {
  const [status, setStatus] = useState<{ busy: boolean; text: string } | null>(null);

  async function upload(file: File) {
    setStatus({ busy: true, text: 'Uploading…' });
    try {
      const uploadKey = await uploadPicture(file, '/site/image-upload');
      const added = await post<SiteImage>('/site/images', { uploadKey });
      onChange({ ...added, alt: image?.alt ?? '' });
      setStatus(null);
    } catch (err) {
      setStatus({ busy: false, text: errorMessage(err) });
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex flex-wrap items-center gap-4">
        {image && (
          // eslint-disable-next-line @next/next/no-img-element -- resized on upload
          <img
            src={siteImageSources(image, mediaBase).srcSet.split(' ')[0]}
            alt={image.alt || label}
            className="h-20 max-w-40 rounded-lg bg-muted object-contain"
          />
        )}
        <label
          className={cn(
            buttonVariants({ variant: 'outline', size: 'sm' }),
            'cursor-pointer focus-within:ring-2 focus-within:ring-ring',
          )}
        >
          {image ? 'Change' : 'Choose a picture'}
          <input
            type="file"
            aria-label={label}
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            disabled={status?.busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void upload(file);
            }}
          />
        </label>
        {image && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Remove ${label}`}
            onClick={() => onChange(null)}
          >
            Remove
          </Button>
        )}
      </div>
      {status && (
        <p
          role={status.busy ? 'status' : 'alert'}
          className={cn('text-sm', status.busy ? 'text-muted-foreground' : 'text-danger')}
        >
          {status.text}
        </p>
      )}
      {image && describe && (
        <Input
          aria-label={`What ${label} shows`}
          placeholder="What it shows, for people who can’t see it"
          maxLength={160}
          value={image.alt}
          onChange={(e) => onChange({ ...image, alt: e.target.value })}
        />
      )}
      {!image && hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
