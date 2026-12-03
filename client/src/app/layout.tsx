import type { Metadata } from "next";
import localFont from "next/font/local";
import { Noto_Sans_Devanagari } from "next/font/google";
import "./globals.css";

import { LocationProvider } from "@/contexts/LocationContext";
import { AuthProvider } from "@/contexts/AuthContext";
import { CartProvider } from "@/contexts/CartContext";
import { AuthGateProvider } from "@/contexts/AuthGateContext";
import { FeaturesProvider } from "@/contexts/FeaturesContext";
import { publicFeatures } from "@/lib/features.server";
import { Toaster } from "react-hot-toast";
import { GlobalHeader } from "@/components/GlobalHeader";
import { SupportChat } from "@/components/support/SupportChat";

import { LegacyCookieCleanup } from "@/components/LegacyCookieCleanup";

const inter = localFont({
  src: "./fonts/InterVariable.woff2",
  variable: "--font-inter",
  display: "swap",
});

// Hindi text (family room, consent) needs a face that matches Inter's weight and height.
const devanagari = Noto_Sans_Devanagari({
  subsets: ["devanagari"],
  weight: ["400", "500", "600"],
  variable: "--font-devanagari",
  display: "swap",
});

import Script from "next/script";

export const metadata: Metadata = {
  title: "DOCNOW - Premium Health Bookings",
  description: "Book lab tests from home with our premium partners.",
  icons: {
    icon: "/docnow-logo.png",
    shortcut: "/docnow-logo.png",
    apple: "/docnow-logo.png",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Logged-out answer, cached 30 s: pages stay static and a flag that is on for everyone shows
  // without a flash. FeaturesProvider then asks again for the signed-in account (testers).
  const features = await publicFeatures();
  return (
    <html lang="en">
      <head>
        {/* Google Tag Manager */}
        <Script id="gtm" strategy="afterInteractive">{`
          (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
          new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
          j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
          'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
          })(window,document,'script','dataLayer','GTM-N2ZN3K33');
        `}</Script>
        {/* Google Analytics 4 (gtag.js) */}
        <Script src="https://www.googletagmanager.com/gtag/js?id=G-81VWJM4ZDN" strategy="afterInteractive" />
        <Script id="ga4" strategy="afterInteractive">{`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', 'G-81VWJM4ZDN');
        `}</Script>
      </head>
      <body className={`${inter.variable} ${devanagari.variable}`}>
        {/* Google Tag Manager (noscript) */}
        <noscript>
          <iframe
            src="https://www.googletagmanager.com/ns.html?id=GTM-N2ZN3K33"
            height="0"
            width="0"
            style={{ display: 'none', visibility: 'hidden' }}
          />
        </noscript>
        <LegacyCookieCleanup />
        <AuthProvider>
          <FeaturesProvider initial={features}>
          <CartProvider>
            <AuthGateProvider>
            <LocationProvider>
              {/* Global sticky navbar — excluded on /manager and /super-admin by GlobalHeader */}
              <GlobalHeader />
              {children}
              <SupportChat />
              <Toaster position="top-right" />
            </LocationProvider>
            </AuthGateProvider>
          </CartProvider>
          </FeaturesProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
