import type { MetadataRoute } from 'next';

/** Lets staff install the dashboard / POS on a tablet like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'BrewOps',
    short_name: 'BrewOps',
    description: 'POS, kitchen and admin for your café',
    start_url: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#faf7f2',
    theme_color: '#5b3a24',
    icons: [],
  };
}
