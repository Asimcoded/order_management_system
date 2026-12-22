import {
  SITE_POLICIES,
  SITE_POLICY_LABELS,
  SITE_SOCIALS,
  SITE_SOCIAL_LABELS,
  describeHours,
  formatINR,
  siteImageSources,
  type PublicSiteDto,
  type SiteImage,
  type SiteItemDto,
  type SiteOutletDto,
} from '@brewops/shared';
import { cn } from '@brewops/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { DietMark } from './bits';

const wrap = 'mx-auto w-full max-w-6xl px-5 sm:px-8';
const textLink = 'inline-flex min-h-11 items-center underline underline-offset-4';

/** Where "Order" leads, and what it may promise */
export function orderLink(outlets: SiteOutletDto[]) {
  return {
    href: outlets.length === 1 ? `/${outlets[0]!.slug}` : '/order',
    label: outlets.some((o) => o.acceptsOnlineOrders) ? 'Order online' : 'See the menu',
  };
}

function Picture({
  image,
  site,
  sizes,
  first = false,
  className,
}: {
  image: SiteImage;
  site: PublicSiteDto;
  sizes: string;
  /** The first thing on the page: load it before anything else */
  first?: boolean;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- resized on upload, with its own srcset
    <img
      {...siteImageSources(image, site.mediaBase)}
      alt={image.alt}
      sizes={sizes}
      loading={first ? 'eager' : 'lazy'}
      fetchPriority={first ? 'high' : undefined}
      decoding={first ? undefined : 'async'}
      className={className}
    />
  );
}

/** Used by the page itself (on the server) and by the editor's preview (in the browser) */
export function Landing({ site }: { site: PublicSiteDto }) {
  const { content, outlets, featured } = site;
  const order = orderLink(outlets);
  // Without a photo, the menu itself is the picture
  const boardInHero = !content.hero.image && featured.length > 0;
  return (
    <>
      <SiteHeader site={site} />
      <main>
        <Hero site={site} order={order} board={boardInHero ? featured : null} />
        {(!boardInHero || featured.some((i) => i.image)) && featured.length > 0 && (
          <Featured items={featured} href={order.href} />
        )}
        <About site={site} />
        <Gallery site={site} />
        <Testimonials site={site} />
        <Visit site={site} />
      </main>
      <SiteFooter site={site} />
    </>
  );
}

export function SiteHeader({ site }: { site: PublicSiteDto }) {
  const order = orderLink(site.outlets);
  return (
    <header className="bg-brand text-brand-foreground">
      <div className={cn(wrap, 'flex items-center justify-between gap-4 py-3')}>
        <Link href="/" className="flex min-h-11 min-w-0 items-center text-lg font-semibold">
          {site.content.logo ? (
            <Picture
              image={{ ...site.content.logo, alt: site.name }}
              site={site}
              sizes="160px"
              first
              className="h-11 w-auto max-w-40 object-contain"
            />
          ) : (
            <span className="truncate">{site.name}</span>
          )}
        </Link>
        <nav aria-label="Website" className="flex shrink-0 gap-5 text-base font-medium">
          <Link href={order.href} className="flex min-h-11 items-center hover:underline">
            Menu
          </Link>
          <Link href="/track" className="flex min-h-11 items-center hover:underline">
            Track order
          </Link>
        </nav>
      </div>
    </header>
  );
}

function OpenStatus({ outlet }: { outlet: SiteOutletDto }) {
  return (
    <span className="flex items-center gap-2">
      <span
        aria-hidden
        className={cn('size-2.5 rounded-full border-2 border-current', outlet.open && 'bg-current')}
      />
      {outlet.open ? 'Open now' : `Closed${outlet.opensAt ? `, opens ${outlet.opensAt}` : ' now'}`}
    </span>
  );
}

function Hero({
  site,
  order,
  board,
}: {
  site: PublicSiteDto;
  order: ReturnType<typeof orderLink>;
  board: SiteItemDto[] | null;
}) {
  const { hero } = site.content;
  const cities = [...new Set(site.outlets.map((o) => o.city))].join(' and ');
  const only = site.outlets.length === 1 ? site.outlets[0]! : null;
  return (
    <section className="overflow-hidden bg-brand text-brand-foreground">
      <div
        className={cn(
          'mx-auto grid w-full max-w-6xl lg:min-h-[34rem]',
          (hero.image || board) && 'lg:grid-cols-[1.1fr_1fr]',
        )}
      >
        <div className="flex flex-col justify-center gap-7 px-5 pt-10 pb-12 sm:px-8 lg:py-20">
          <h1 className="display text-[clamp(2.75rem,9vw,5.25rem)] leading-[0.98] break-words">
            {hero.title || site.name}
          </h1>
          <p className="max-w-[34ch] text-xl leading-snug sm:text-2xl">
            {hero.subtitle || (cities ? `Coffee and food in ${cities}.` : 'Coffee and food.')}
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-4 text-lg">
            <Link
              href={order.href}
              className="flex min-h-14 items-center rounded-full bg-brand-foreground px-8 font-semibold text-brand hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-current"
            >
              {order.label}
            </Link>
            {only && <OpenStatus outlet={only} />}
          </div>
        </div>
        {hero.image ? (
          <Picture
            image={hero.image}
            site={site}
            sizes="(min-width: 1024px) 50vw, 100vw"
            first
            // On wide screens it runs on to the edge of the window
            className="aspect-[4/3] h-full w-full max-w-none object-cover lg:aspect-auto lg:max-h-[42rem] lg:w-[calc(100%+max(0px,(100vw-72rem)/2))]"
          />
        ) : (
          board && (
            <div className="flex flex-col justify-center px-5 pb-12 sm:px-8 lg:py-20">
              <PriceBoard items={board} />
            </div>
          )
        )}
      </div>
    </section>
  );
}

/** "from ₹160": whole rupees without the paise */
const price = (item: SiteItemDto) =>
  `${item.from ? 'from ' : ''}${formatINR(item.pricePaise).replace(/\.00$/, '')}`;

/** The café's real menu, set like the board behind its counter */
function PriceBoard({ items }: { items: SiteItemDto[] }) {
  return (
    <ul className="board text-xl sm:text-2xl" aria-label="From the menu">
      {items.map((item, i) => (
        <li
          key={item.id}
          style={{ '--line': i } as React.CSSProperties}
          className="flex items-baseline gap-3 py-2.5"
        >
          <span className="min-w-0 font-medium break-words">{item.name}</span>
          <span
            aria-hidden
            className="min-w-6 flex-1 -translate-y-1 border-b-2 border-dotted border-current opacity-45"
          />
          <span className="shrink-0 tabular-nums">{price(item)}</span>
        </li>
      ))}
    </ul>
  );
}

function Section({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn(wrap, 'py-14 sm:py-20', className)}>
      <h2 className="display text-4xl leading-tight sm:text-5xl">{title}</h2>
      {children}
    </section>
  );
}

function Featured({ items, href }: { items: SiteItemDto[]; href: string }) {
  return (
    <Section title="From the menu">
      <ul className="mt-8 grid gap-x-10 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <li key={item.id} className="flex items-start gap-4">
            {item.image && (
              // eslint-disable-next-line @next/next/no-img-element -- already resized on upload
              <img
                src={item.image.thumb}
                alt=""
                width={400}
                height={400}
                loading="lazy"
                decoding="async"
                className="size-28 shrink-0 rounded-full object-cover"
              />
            )}
            <div className="min-w-0 pt-1">
              <h3 className="flex items-center gap-2 text-xl leading-snug font-semibold">
                <DietMark diet={item.dietType} />
                <span className="min-w-0 break-words">{item.name}</span>
              </h3>
              {item.description && (
                <p className="mt-1 line-clamp-2 text-muted-foreground">{item.description}</p>
              )}
              <p className="mt-1 tabular-nums">{item.soldOut ? 'Sold out today' : price(item)}</p>
            </div>
          </li>
        ))}
      </ul>
      <Link href={href} className={cn(textLink, 'mt-7 text-lg font-medium text-primary')}>
        See the whole menu
      </Link>
    </Section>
  );
}

function About({ site }: { site: PublicSiteDto }) {
  const { about } = site.content;
  if (!about.text) return null;
  const title = (
    <h2 className="display text-4xl leading-tight sm:text-5xl">
      {about.title || `About ${site.name}`}
    </h2>
  );
  return (
    <section className="bg-muted">
      <div
        className={cn(
          wrap,
          'grid gap-x-16 gap-y-7 py-14 sm:py-20 lg:grid-cols-[1fr_1.15fr]',
          about.image && 'items-center',
        )}
      >
        {about.image ? (
          <Picture
            image={about.image}
            site={site}
            sizes="(min-width: 1024px) 480px, 100vw"
            className="max-h-[36rem] w-full rounded-2xl object-cover"
          />
        ) : (
          title
        )}
        <div className="flex flex-col gap-6">
          {about.image && title}
          <div className="max-w-[62ch] text-lg leading-relaxed whitespace-pre-line">
            {about.text}
          </div>
        </div>
      </div>
    </section>
  );
}

function Gallery({ site }: { site: PublicSiteDto }) {
  const { gallery } = site.content;
  if (!gallery.length) return null;
  return (
    <section aria-label="Photos" className="py-14 sm:py-20">
      {/* One height, natural widths: every photo keeps the shape it was taken in */}
      <ul
        tabIndex={0}
        aria-label="Photos, scroll sideways"
        className="flex snap-x gap-3 overflow-x-auto px-5 pb-3 focus-visible:outline-2 focus-visible:outline-ring sm:px-8"
      >
        {gallery.map((image) => (
          <li key={image.key} className="shrink-0 snap-center">
            <Picture
              image={image}
              site={site}
              sizes="(min-width: 640px) 560px, 85vw"
              className="h-64 w-auto max-w-[85vw] rounded-lg object-cover sm:h-96"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Testimonials({ site }: { site: PublicSiteDto }) {
  const { testimonials } = site.content;
  if (!testimonials.length) return null;
  return (
    <Section title="What guests say">
      <ul className="mt-8 grid gap-10 md:grid-cols-2">
        {testimonials.map((t, i) => (
          <li key={i}>
            <figure>
              <blockquote className="text-2xl leading-snug font-medium text-pretty">
                “{t.text}”
              </blockquote>
              <figcaption className="mt-3 text-muted-foreground">{t.name}</figcaption>
            </figure>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const mapQuery = (site: PublicSiteDto, o: SiteOutletDto) =>
  encodeURIComponent(`${site.name}, ${o.address}`);

function Visit({ site }: { site: PublicSiteDto }) {
  const { contact } = site.content;
  if (!site.outlets.length) return null;
  return (
    <Section title="Visit us">
      <div className={cn('mt-8 grid gap-12', site.outlets.length > 1 && 'lg:grid-cols-2')}>
        {site.outlets.map((o) => {
          const hours = describeHours(o.hours);
          return (
            <article
              key={o.slug}
              className={cn('grid gap-8', site.outlets.length === 1 && 'md:grid-cols-2')}
            >
              <div className="text-lg">
                {site.outlets.length > 1 && <h3 className="text-2xl font-semibold">{o.name}</h3>}
                <address className="mt-1 not-italic">
                  {o.street}
                  <br />
                  {o.city} {o.pincode}
                </address>
                <p className="mt-3 font-medium">
                  <OpenStatus outlet={o} />
                </p>
                <div className="mt-2 flex flex-wrap gap-x-6">
                  <a
                    className={textLink}
                    href={`https://www.google.com/maps/dir/?api=1&destination=${mapQuery(site, o)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Get directions
                  </a>
                  {o.phone && (
                    <a className={textLink} href={`tel:${o.phone}`}>
                      Call {o.phone}
                    </a>
                  )}
                </div>
                {/* Google's map is only fetched when someone asks for it */}
                <details className="mt-2">
                  <summary className="flex min-h-11 cursor-pointer items-center underline underline-offset-4">
                    Show on a map
                  </summary>
                  <iframe
                    title={`Map of ${o.name}`}
                    src={`https://www.google.com/maps?q=${mapQuery(site, o)}&output=embed`}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="mt-2 aspect-[4/3] w-full rounded-lg border-0"
                  />
                </details>
              </div>
              {hours.length > 0 && (
                <div>
                  <h3 className="text-2xl font-semibold">Opening hours</h3>
                  <dl className="mt-2 text-lg">
                    {hours.map((h) => (
                      <div key={h.days} className="flex justify-between gap-6 py-1.5">
                        <dt>{h.days}</dt>
                        <dd className="text-right tabular-nums">{h.hours}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </article>
          );
        })}
      </div>
      {(contact.whatsapp || contact.email) && (
        <p className="mt-6 flex flex-wrap gap-x-6 text-lg">
          {contact.whatsapp && (
            <a
              className={textLink}
              href={`https://wa.me/${contact.whatsapp.replace(/\D/g, '')}`}
              target="_blank"
              rel="noreferrer"
            >
              Message us on WhatsApp
            </a>
          )}
          {contact.email && (
            <a className={cn(textLink, 'break-all')} href={`mailto:${contact.email}`}>
              {contact.email}
            </a>
          )}
        </p>
      )}
    </Section>
  );
}

export function SiteFooter({ site }: { site: PublicSiteDto }) {
  const { social, policies } = site.content;
  const socials = SITE_SOCIALS.filter((s) => social[s]);
  const written = SITE_POLICIES.filter((p) => policies[p]);
  const licences = site.outlets.filter((o) => o.fssaiNo);
  const link = 'inline-flex min-h-11 items-center hover:underline';
  return (
    <footer className="bg-brand text-brand-foreground">
      <div className={cn(wrap, 'flex flex-col gap-5 py-10')}>
        {socials.length > 0 && (
          <ul className="flex flex-wrap gap-x-6 text-lg font-medium">
            {socials.map((s) => (
              <li key={s}>
                <a className={link} href={social[s]} target="_blank" rel="noreferrer">
                  {SITE_SOCIAL_LABELS[s]}
                </a>
              </li>
            ))}
          </ul>
        )}
        <ul className="flex flex-wrap gap-x-6">
          <li>
            <Link className={link} href="/account">
              Your account
            </Link>
          </li>
          {written.map((p) => (
            <li key={p}>
              <Link className={link} href={`/${p}`}>
                {SITE_POLICY_LABELS[p]}
              </Link>
            </li>
          ))}
        </ul>
        <div className="text-base">
          <p>{site.name}</p>
          {licences.map((o) => (
            <p key={o.slug}>
              FSSAI licence {o.fssaiNo}
              {licences.length > 1 && ` (${o.name})`}
            </p>
          ))}
        </div>
      </div>
    </footer>
  );
}
