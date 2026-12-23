import type { Metadata } from 'next';
import { Inter_Tight, Instrument_Serif } from 'next/font/google';
import './globals.css';
import './premium-physical-ui.css';
import './premium-physical-ui-phase2.css';
import './premium-physical-ui-phase3.css';
import './premium-physical-ui-final.css';
import './premium-glass-refinement.css';
import './premium-controls.css';
import './text-visibility.css';
import './prototype-redesign.css';
import './arctic-v2.css';
import './dump-review.css';
import './auth-arctic.css';
import { ThemeProvider } from '@/components/layout/theme-provider';
import { AuthProvider } from '@/components/layout/auth-provider';
import { AppLayout } from '@/components/layout/app-layout';
const interTight = Inter_Tight({ subsets: ['latin'], display: 'swap', variable: '--font-inter-tight' });
const instrumentSerif = Instrument_Serif({ subsets: ['latin'], weight: '400', display: 'swap', variable: '--font-instrument-serif' });

export const metadata: Metadata = {
  title: 'CrysTrack · Today, as it is.',
  manifest: '/manifest.webmanifest?v=3',
  icons: {
    icon: [
      { url: '/icons/arctic-icon-192-v3.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/arctic-icon-512-v3.png', sizes: '512x512', type: 'image/png' },
    ],
    shortcut: '/icons/arctic-icon-192-v3.png',
    apple: '/icons/arctic-icon-192-v3.png',
  },
  description: 'A private adaptive personal command centre for tasks, goals, assignments, Wealth and progress intelligence.',
  keywords: ['productivity', 'goals', 'tasks', 'wealth', 'personal finance', 'tracking'],
  authors: [{ name: 'CrysTrack' }],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        <link rel="preload" as="image" fetchPriority="high"
          imageSrcSet="/arctic/forest-828.webp 828w, /arctic/forest.webp 1672w" imageSizes="100vw" />
      </head>
      <body className={`${interTight.variable} ${instrumentSerif.variable} min-h-screen overflow-x-hidden`}>
        <AuthProvider>
          <ThemeProvider>
            <AppLayout>{children}</AppLayout>
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
