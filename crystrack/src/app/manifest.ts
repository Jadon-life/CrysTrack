import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'CrysTrack',
    short_name: 'CrysTrack',
    id: '/',
    scope: '/',
    description: 'Personal command centre for routines, goals, assignments and progress.',
    start_url: '/',
    display: 'standalone',
    background_color: '#0B2A3D',
    theme_color: '#0B2A3D',
    orientation: 'any',
    shortcuts: [
      { name: 'Today', short_name: 'Today', url: '/', description: 'Open your routines' },
      { name: 'Plan', short_name: 'Plan', url: '/plan', description: 'Open goals and assignments' },
      { name: 'Wealth', short_name: 'Wealth', url: '/finance', description: 'Open your finance overview' },
    ],
    icons: [
      { src: '/icons/arctic-icon-192-v3.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/arctic-icon-512-v3.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
