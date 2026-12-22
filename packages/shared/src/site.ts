import { z } from 'zod';
import type { PublicMenuDto, PublicMenuItemDto } from './api-types';
import type { PublicOutletDto } from './online';
import { emailSchema, phoneSchema, type OpeningHours } from './schemas';

/**
 * A café's landing website (TASKS P7). Everything is optional: what a café hasn't written is left
 * out or filled from its outlets and menu, so a new café has a decent page from the first day.
 */

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

export const SITE_IMAGE_WIDTHS = [480, 960, 1920] as const;
const IMAGE_KEY = /^site\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

const siteImageSchema = z.object({
  key: z.string().regex(IMAGE_KEY, 'Upload the picture again'),
  /** Size of the largest file, so the page keeps its place while pictures load */
  width: z.number().int().min(1).max(4000),
  height: z.number().int().min(1).max(8000),
  /** What it shows, for people who can't see it */
  alt: z.string().trim().max(160).default(''),
});
export type SiteImage = z.infer<typeof siteImageSchema>;

const mediaRoot = (mediaBase: string | null) => (mediaBase ?? '/api/v1/media').replace(/\/+$/, '');

/** `src`, `srcSet` and size of a picture */
export function siteImageSources(image: SiteImage, mediaBase: string | null) {
  const root = `${mediaRoot(mediaBase)}/${image.key}`;
  // A small original isn't enlarged: its bigger files all have its own width
  const files = SITE_IMAGE_WIDTHS.map((w) => ({
    url: `${root}-${w}.webp`,
    width: Math.min(w, image.width),
  })).filter((f, i, all) => i === 0 || f.width > all[i - 1]!.width);
  return {
    src: files.at(-1)!.url,
    srcSet: files.map((f) => `${f.url} ${f.width}w`).join(', '),
    width: image.width,
    height: image.height,
  };
}
/** 1200×630 JPEG for link previews (WhatsApp and others don't all read WebP) */
export const siteShareImage = (image: SiteImage, mediaBase: string | null) =>
  `${mediaRoot(mediaBase)}/${image.key}-og.jpg`;

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

export const SITE_FONTS = ['modern', 'classic', 'friendly'] as const;
export type SiteFont = (typeof SITE_FONTS)[number];
export const SITE_MODES = ['light', 'dark', 'auto'] as const;
export type SiteMode = (typeof SITE_MODES)[number];
export const DEFAULT_BRAND_COLOR = '#6b4226';

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (rgb: Rgb) =>
  `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio of two #rrggbb colours, 1 to 21 */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(toRgb(a)), luminance(toRgb(b))].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/** Page backgrounds the brand colour must stay readable on (close to the design tokens) */
const PAPER = { light: '#f3efe9', dark: '#2a2420' };

/**
 * The café's brand colour, darkened (or lightened, on dark pages) just until text in it is
 * readable, and the text colour to put on top of it. Whatever colour a café picks, WCAG AA holds.
 */
export function brandColors(
  brand: string,
  page: 'light' | 'dark',
): { primary: string; primaryForeground: string } {
  const target: Rgb = page === 'light' ? [0, 0, 0] : [255, 255, 255];
  const from = toRgb(brand);
  let primary = brand.toLowerCase();
  for (let step = 1; step <= 20 && contrastRatio(primary, PAPER[page]) < 4.6; step++) {
    primary = toHex(from.map((v, i) => v + ((target[i]! - v) * step) / 20) as Rgb);
  }
  const white = contrastRatio(primary, '#ffffff') >= 4.5;
  return { primary, primaryForeground: white ? '#ffffff' : '#1c1410' };
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max).default('');
const link = z
  .union([
    z.literal(''),
    z.url({ protocol: /^https$/, error: 'Use a full https:// link' }).max(300),
  ])
  .default('');

export const SITE_SOCIALS = ['instagram', 'facebook', 'youtube', 'x', 'zomato', 'swiggy'] as const;
export type SiteSocial = (typeof SITE_SOCIALS)[number];
export const SITE_SOCIAL_LABELS: Record<SiteSocial, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  x: 'X',
  zomato: 'Zomato',
  swiggy: 'Swiggy',
};

export const SITE_POLICIES = ['privacy', 'terms', 'refunds'] as const;
export type SitePolicy = (typeof SITE_POLICIES)[number];
export const SITE_POLICY_LABELS: Record<SitePolicy, string> = {
  privacy: 'Privacy policy',
  terms: 'Terms of service',
  refunds: 'Refunds and cancellations',
};

/** `prefault({})`: a missing part is filled with its own defaults */
const part = <T extends z.ZodRawShape>(shape: T) => z.object(shape).prefault({} as never);

export const siteContentSchema = z.object({
  theme: part({
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i, 'Choose a colour')
      .default(DEFAULT_BRAND_COLOR),
    font: z.enum(SITE_FONTS).default('modern'),
    mode: z.enum(SITE_MODES).default('light'),
  }),
  logo: siteImageSchema.nullable().default(null),
  hero: part({
    title: text(80),
    subtitle: text(200),
    image: siteImageSchema.nullable().default(null),
  }),
  about: part({
    title: text(80),
    text: text(2000),
    image: siteImageSchema.nullable().default(null),
  }),
  /** Menu items to show; none = chosen automatically */
  featuredItemIds: z.array(z.uuid()).max(8).default([]),
  gallery: z.array(siteImageSchema).max(12).default([]),
  testimonials: z
    .array(
      z.object({
        text: z.string().trim().min(1, 'Write what they said').max(300),
        name: z.string().trim().min(1, 'Who said it?').max(60),
      }),
    )
    .max(6)
    .default([]),
  contact: part({
    email: z.union([z.literal(''), emailSchema]).default(''),
    whatsapp: z.union([z.literal(''), phoneSchema]).default(''),
  }),
  social: part(
    Object.fromEntries(SITE_SOCIALS.map((s) => [s, link])) as Record<SiteSocial, typeof link>,
  ),
  seo: part({ title: text(70), description: text(170) }),
  policies: part(
    Object.fromEntries(SITE_POLICIES.map((p) => [p, text(20_000)])) as Record<
      SitePolicy,
      ReturnType<typeof text>
    >,
  ),
});
export type SiteContent = z.infer<typeof siteContentSchema>;
export const defaultSiteContent = (): SiteContent => siteContentSchema.parse({});

export const saveSiteSchema = z.object({
  /** The version the editor loaded: two people can't overwrite each other */
  version: z.number().int().min(0),
  content: siteContentSchema,
});
export type SaveSiteInput = z.infer<typeof saveSiteSchema>;

/** Storage keys of every picture on the site */
export const siteImageKeys = (c: SiteContent): string[] =>
  [c.logo, c.hero.image, c.about.image, ...c.gallery].flatMap((i) => (i ? [i.key] : []));

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface SiteOutletDto extends PublicOutletDto {
  street: string;
  pincode: string;
  state: string;
  fssaiNo: string | null;
  hours: OpeningHours;
}
export type SiteItemDto = Pick<
  PublicMenuItemDto,
  'id' | 'name' | 'description' | 'image' | 'dietType' | 'pricePaise' | 'soldOut'
> & {
  /** The cheapest of several sizes */
  from: boolean;
};

/** The chosen items in their order, or a selection: with a picture first, sold out never. */
export function pickFeatured(menu: Pick<PublicMenuDto, 'categories'>, chosen: string[]) {
  const all = menu.categories.flatMap((c) => c.items);
  const picked = chosen.flatMap((id) => all.find((i) => i.id === id) ?? []);
  const items = picked.length
    ? picked
    : all
        .filter((i) => !i.soldOut)
        .sort((a, b) => Number(!!b.image) - Number(!!a.image))
        .slice(0, 6);
  return items.map((i): SiteItemDto => ({
    id: i.id,
    name: i.name,
    description: i.description,
    image: i.image,
    dietType: i.dietType,
    soldOut: i.soldOut,
    pricePaise: i.variants.length ? Math.min(...i.variants.map((v) => v.pricePaise)) : i.pricePaise,
    from: i.variants.length > 1,
  }));
}

/** Everything the public pages need */
export interface PublicSiteDto {
  name: string;
  content: SiteContent;
  /** Where pictures are served from; null = the API itself */
  mediaBase: string | null;
  outlets: SiteOutletDto[];
  featured: SiteItemDto[];
  /** Address of the dashboard, the only page that may drive the preview */
  editorOrigin: string;
}

/** For the editor in the dashboard */
export interface SiteEditorDto {
  version: number;
  content: SiteContent;
  mediaBase: string | null;
  siteUrl: string;
}

/** Dashboard → preview frame: unsaved content to show */
export interface SitePreviewMessage {
  type: 'brewops:site-preview';
  content: SiteContent;
  /** What the featured items would be; null = not known, keep what is shown */
  featured: SiteItemDto[] | null;
}

// ---------------------------------------------------------------------------
// Hours and policies
// ---------------------------------------------------------------------------

const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const clock = (time: string) => {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
};

/** [{ days: "Mon to Fri", hours: "8 am to 10 pm" }, …]; empty when no hours are set */
export function describeHours(hours: OpeningHours): { days: string; hours: string }[] {
  if (!Object.keys(hours).length) return [];
  const rows: { first: number; last: number; hours: string }[] = [];
  DAY_ORDER.forEach((day, i) => {
    const said =
      hours[day]?.map((p) => `${clock(p.open)} to ${clock(p.close)}`).join(', ') || 'Closed';
    const last = rows.at(-1);
    if (last?.hours === said) last.last = i;
    else rows.push({ first: i, last: i, hours: said });
  });
  return rows.map((r) => ({
    days:
      r.first === 0 && r.last === 6
        ? 'Every day'
        : r.first === r.last
          ? DAY_NAMES[r.first]!
          : `${DAY_NAMES[r.first]} to ${DAY_NAMES[r.last]}`,
    hours: r.hours,
  }));
}

/**
 * Starting texts that say what BrewOps really does with orders, payments and data. Not legal
 * advice: the editor tells cafés to have them checked.
 */
export function policyTemplate(
  policy: SitePolicy,
  cafe: { name: string; legalName: string; address: string; contact: string },
): string {
  const contact = cafe.contact || '[your email or phone number]';
  const who = `${cafe.name} is run by ${cafe.legalName}, ${cafe.address}.`;
  switch (policy) {
    case 'privacy':
      return `${who}

What we collect
When you order, we keep your name, your mobile number if you give it, and what you ordered. Payments are handled by Razorpay. We never see or store your card or UPI details.

Why we collect it
To prepare your order, tell you when it is ready, send you your bill and answer your questions. We only send offers if you agreed to them.

Who sees it
Our staff, and the services that help us run this website: order system, payments and SMS. We don't sell your data.

How long we keep it
Bills are kept as long as tax law requires. You can download or delete your details at any time on the Account page.

Your rights and questions
You can ask to see, correct or delete your data, or withdraw your consent. Write to our contact for data questions: ${contact}.`;
    case 'terms':
      return `${who}

Orders
Your order is confirmed when we accept it. If we can't make it, we cancel it and refund what you paid online.

Prices
Prices are in Indian rupees. The total, with GST where it applies, is shown before you pay.

Pickup
Show your pickup code at the counter. Please collect your order soon after it is ready, so it is fresh.

Allergies
Our kitchen handles milk, nuts, gluten, egg and other allergens. Tell our staff about any allergy before you order.

Contact
${contact}`;
    case 'refunds':
      return `${who}

If we cancel
If we can't make your order, you get a full refund to the account you paid from.

If you want to cancel
Call us or tell our staff. We can cancel until we start preparing your order. After that we usually can't.

If something is wrong
Tell us the same day and we will make it again or refund it.

How refunds are paid
Online payments go back to the same card, UPI or bank account, usually within 5 to 7 working days. Cash orders are refunded in cash at the counter.

Contact
${contact}`;
  }
}
