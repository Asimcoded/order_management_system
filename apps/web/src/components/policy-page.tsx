import { SITE_POLICY_LABELS, type SitePolicy } from '@brewops/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { findSite, requireSite } from '../lib/site';
import { SiteFooter, SiteHeader } from './landing';

export async function policyMetadata(policy: SitePolicy): Promise<Metadata> {
  const site = await findSite();
  if (!site?.content.policies[policy]) return {};
  return {
    title: SITE_POLICY_LABELS[policy],
    description: `${SITE_POLICY_LABELS[policy]} of ${site.name}.`,
    alternates: { canonical: `/${policy}` },
  };
}

/** Plain text: an empty line starts a new block, and a short first line without a full stop is a heading */
export async function PolicyPage({ policy }: { policy: SitePolicy }) {
  const site = await requireSite();
  const text = site.content.policies[policy];
  if (!text) notFound();
  return (
    <>
      <SiteHeader site={site} />
      <main className="mx-auto w-full max-w-[72ch] px-5 py-12 text-lg leading-relaxed">
        <h1 className="display text-4xl leading-tight sm:text-5xl">{SITE_POLICY_LABELS[policy]}</h1>
        {text.split(/\n\s*\n/).map((block, i) => {
          const [first, ...rest] = block.split('\n');
          const heading = rest.length > 0 && first!.length <= 60 && !/[.!?:]\s*$/.test(first!);
          return (
            <section key={i} className="mt-6">
              {heading && <h2 className="text-2xl font-semibold">{first}</h2>}
              <p className="mt-1 break-words whitespace-pre-line">
                {heading ? rest.join('\n') : block}
              </p>
            </section>
          );
        })}
      </main>
      <SiteFooter site={site} />
    </>
  );
}
