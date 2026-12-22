import { describe, expect, it } from 'vitest';
import {
  brandColors,
  contrastRatio,
  defaultSiteContent,
  describeHours,
  siteContentSchema,
  siteImageSources,
} from './site';

const key = 'site/01a2808d-c545-76cf-87f1-541e559b7091/01a2808d-c545-76cf-87f1-541e559b7092';

describe('brand colours', () => {
  it('stay readable whatever a café picks (TC-WEB-01)', () => {
    for (const brand of [
      '#ffe600',
      '#000000',
      '#ffffff',
      '#6b4226',
      '#ff69b4',
      '#0b5d3b',
      '#7f7f7f',
    ]) {
      for (const page of ['light', 'dark'] as const) {
        const c = brandColors(brand, page);
        const paper = page === 'light' ? '#f3efe9' : '#2a2420';
        expect(contrastRatio(c.primary, paper), `${brand} ${page}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(c.primary, c.primaryForeground)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('leave a colour that is fine alone', () => {
    expect(brandColors('#6B4226', 'light').primary).toBe('#6b4226');
  });
});

describe('content', () => {
  it('fills everything a café hasn’t written', () => {
    const c = defaultSiteContent();
    expect(c.theme).toEqual({ color: '#6b4226', font: 'modern', mode: 'light' });
    expect(c.hero).toEqual({ title: '', subtitle: '', image: null });
    expect(c.social.instagram).toBe('');
    expect(c.policies.refunds).toBe('');
  });
  it('only takes https links and its own pictures', () => {
    const bad = (content: object) => siteContentSchema.safeParse(content).success;
    expect(bad({ social: { instagram: 'https://instagram.com/cafe' } })).toBe(true);
    expect(bad({ social: { instagram: 'javascript:alert(1)' } })).toBe(false);
    expect(bad({ social: { instagram: 'http://instagram.com/cafe' } })).toBe(false);
    expect(bad({ logo: { key: 'https://evil.test/x.png', width: 1, height: 1 } })).toBe(false);
    expect(bad({ logo: { key: `${key}/../x`, width: 1, height: 1 } })).toBe(false);
  });
  it('names each picture file once, with its real width', () => {
    const image = (width: number) => ({ key, width, height: 500, alt: '' });
    expect(siteImageSources(image(1920), null).srcSet.split(', ')).toHaveLength(3);
    const small = siteImageSources(image(700), 'https://cdn.test/');
    expect(small.srcSet).toBe(
      `https://cdn.test/${key}-480.webp 480w, https://cdn.test/${key}-960.webp 700w`,
    );
    expect(siteImageSources(image(300), null).srcSet).toBe(`/api/v1/media/${key}-480.webp 300w`);
  });
});

describe('describeHours', () => {
  it('groups days with the same hours', () => {
    const day = [{ open: '08:00', close: '22:30' }];
    expect(describeHours({})).toEqual([]);
    expect(
      describeHours({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }),
    ).toEqual([{ days: 'Every day', hours: '8 am to 10:30 pm' }]);
    expect(
      describeHours({ mon: day, tue: day, sat: [{ open: '18:00', close: '00:00' }], sun: [] }),
    ).toEqual([
      { days: 'Mon to Tue', hours: '8 am to 10:30 pm' },
      { days: 'Wed to Fri', hours: 'Closed' },
      { days: 'Sat', hours: '6 pm to 12 am' },
      { days: 'Sun', hours: 'Closed' },
    ]);
  });
});
