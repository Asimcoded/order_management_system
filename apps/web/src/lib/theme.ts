import { brandColors, type SiteContent } from '@brewops/shared';

type Theme = SiteContent['theme'];

/**
 * CSS variables of a café's theme. --primary follows light and dark pages; --brand is the café's
 * colour as a large area with text on it, the same on both.
 */
export function themeVars(theme: Theme, page: 'light' | 'dark'): Record<string, string> {
  const { primary, primaryForeground } = brandColors(theme.color, page);
  const slab = brandColors(theme.color, 'light');
  const paper = page === 'light' ? 'white' : '#161412';
  const ink = page === 'light' ? '#1b1816' : '#f6f3f0';
  // Neutrals carry a trace of the café's colour, so no two cafés share the same grey
  const mix = (percent: number, base: string) =>
    `color-mix(in oklab, ${slab.primary} ${percent}%, ${base})`;
  return {
    '--primary': primary,
    '--primary-foreground': primaryForeground,
    '--ring': primary,
    '--brand': slab.primary,
    '--brand-foreground': slab.primaryForeground,
    '--background': page === 'light' ? mix(2, paper) : mix(5, paper),
    '--card': page === 'light' ? 'white' : mix(9, '#1d1a18'),
    '--muted': page === 'light' ? mix(7, 'white') : mix(12, '#221f1c'),
    '--border': page === 'light' ? mix(18, 'white') : mix(22, '#2c2825'),
    '--foreground': ink,
  };
}

export const FONT_CLASS: Record<Theme['font'], string> = {
  modern: 'font-modern',
  classic: 'font-classic',
  friendly: 'font-friendly',
};

const css = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');

/** For a <style> tag: colours are checked #rrggbb values, so nothing can escape from it */
export const themeCss = (theme: Theme) =>
  `:root{${css(themeVars(theme, 'light'))}}.dark{${css(themeVars(theme, 'dark'))}}`;
