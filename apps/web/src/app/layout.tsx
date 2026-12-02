import './globals.css';

import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque } from 'next/font/google';
import React from 'react';

import { ThemeProvider } from '@/components/theme/theme-provider';
import {siteDescription, siteUrl} from "@/lib/site";

const bricolage = Bricolage_Grotesque({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  variable: '--font-bricolage',
});

const themeInitScript = `
(() => {
  const STORAGE_KEY = 'bagg-theme';
  const VALID_THEMES = ['system', 'light', 'dark'];

  try {
    const path = window.location.pathname;
    const isLightOnly = path === '/' || /^\\/(about|pricing|contact|audiences|help|security|legal|features|login|signup|onboarding)(\\/|$)/.test(path);

    if (isLightOnly) {
      document.documentElement.dataset.theme = 'light';
      return;
    }

    const storedPreference = localStorage.getItem(STORAGE_KEY);
    const preference = VALID_THEMES.includes(storedPreference)
      ? storedPreference
      : 'system';

    const prefersDark = window.matchMedia(
      '(prefers-color-scheme: dark)'
    ).matches;

    const resolvedTheme =
      preference === 'system'
        ? (prefersDark ? 'dark' : 'light')
        : preference;

    document.documentElement.dataset.theme = resolvedTheme;
  } catch {
    document.documentElement.dataset.theme = 'light';
  }
})();
`;

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#FF7A1A' },
    { media: '(prefers-color-scheme: dark)', color: '#1A110A' },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),

  title: {
    default: 'Freelancer Invoicing & Payment Software | Bagg',
    template: '%s | Bagg',
  },

  description: siteDescription,

  applicationName: 'Bagg',

  manifest: '/manifest.json',

  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },

  openGraph: {
    title: 'Freelancer Invoicing & Payment Software | Bagg',
    description: siteDescription,
    type: 'website',
    locale: 'en_NG',
    siteName: 'Bagg',
  },

  twitter: {
    card: 'summary_large_image',
    title: 'Freelancer Invoicing & Payment Software | Bagg',
    description: siteDescription,
  },

  other: {
    'apple-mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-status-bar-style': 'default',
    'format-detection': 'telephone=no',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${bricolage.variable} scroll-smooth`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>

      <body className="min-h-dvh bg-cream font-sans text-text antialiased selection:bg-sun">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}