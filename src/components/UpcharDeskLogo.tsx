import React, { useEffect, useState } from 'react';

const BASE = (import.meta.env?.BASE_URL || '/').replace(/\/$/, '');

export const BRAND_ASSETS = {
  logoLight: `${BASE}/brand/upchardesk-logo-light.svg`,
  logoDark: `${BASE}/brand/upchardesk-logo-dark.svg`,
  logoColorPng: `${BASE}/brand/upchardesk-logo-color.png`,
  logoDarkPng: `${BASE}/brand/upchardesk-logo-dark.png`,
  logoGrayscale: `${BASE}/brand/upchardesk-logo-grayscale.svg`,
  logoGrayscalePng: `${BASE}/brand/upchardesk-logo-grayscale.png`,
  logoHorizontalLight: `${BASE}/brand/upchardesk-logo-horizontal.svg`,
  logoHorizontalDark: `${BASE}/brand/upchardesk-logo-horizontal-dark.svg`,
  logoHorizontalGrayscale: `${BASE}/brand/upchardesk-logo-horizontal-grayscale.svg`,
  logoHorizontalGrayscalePng: `${BASE}/brand/upchardesk-logo-horizontal-grayscale.png`,
  iconLight: `${BASE}/brand/upchardesk-icon.svg`,
  iconDark: `${BASE}/brand/upchardesk-icon-dark.svg`,
  faviconSvg: `${BASE}/brand/favicon.svg`,
} as const;

export const DEFAULT_LOGO_ALT = 'UpcharDesk, Clinic Management Simplified';

/**
 * Synchronously tracks the application's single theme state via `<html class="dark">`.
 * Guarantees zero flash of the wrong logo on initial mount and immediate updates
 * whenever Light, Dark, or System (OS preference) changes.
 */
export function useResolvedTheme(): 'light' | 'dark' {
  const [resolved, setResolved] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return 'dark';
    }
    return 'light';
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => {
      setResolved(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  return resolved;
}

export type LogoVariant = 'stacked' | 'horizontal' | 'icon' | 'print' | 'print-horizontal';

export interface UpcharDeskLogoProps {
  /** Layout variant: stacked (primary), horizontal (headers/nav), icon (compact/collapsed), or dedicated print grayscale. */
  variant?: LogoVariant;
  /** Override automatic theme detection if rendering on a fixed light or dark surface. */
  forceTheme?: 'light' | 'dark';
  /** Optional explicit rendered width in pixels (aspect ratio is preserved automatically). */
  width?: number;
  /** Optional explicit rendered height in pixels (aspect ratio is preserved automatically). */
  height?: number;
  /** Additional Tailwind classes for sizing/spacing (e.g. "h-9 w-auto"). */
  className?: string;
  /** Mark as decorative when accompanied by redundant visible brand text. */
  decorative?: boolean;
  /** Custom accessible alt text (defaults to "UpcharDesk, Clinic Management Simplified"). */
  alt?: string;
}

const INTRINSIC_DIMENSIONS: Record<LogoVariant, { width: number; height: number }> = {
  stacked: { width: 420, height: 296 },
  horizontal: { width: 430, height: 112 },
  icon: { width: 128, height: 128 },
  print: { width: 420, height: 296 },
  'print-horizontal': { width: 430, height: 112 },
};

export const UpcharDeskLogo: React.FC<UpcharDeskLogoProps> = ({
  variant = 'stacked',
  forceTheme,
  width,
  height,
  className = '',
  decorative = false,
  alt = DEFAULT_LOGO_ALT,
}) => {
  const systemTheme = useResolvedTheme();
  const activeTheme = forceTheme ?? systemTheme;

  let src: string;
  if (variant === 'print') {
    src = BRAND_ASSETS.logoGrayscale;
  } else if (variant === 'print-horizontal') {
    src = BRAND_ASSETS.logoHorizontalGrayscale;
  } else if (variant === 'icon') {
    src = activeTheme === 'dark' ? BRAND_ASSETS.iconDark : BRAND_ASSETS.iconLight;
  } else if (variant === 'horizontal') {
    src = activeTheme === 'dark' ? BRAND_ASSETS.logoHorizontalDark : BRAND_ASSETS.logoHorizontalLight;
  } else {
    src = activeTheme === 'dark' ? BRAND_ASSETS.logoDark : BRAND_ASSETS.logoLight;
  }

  const intrinsic = INTRINSIC_DIMENSIONS[variant];
  const aspect = intrinsic.width / intrinsic.height;

  const computedWidth = width ?? (height ? Math.round(height * aspect) : intrinsic.width);
  const computedHeight = height ?? (width ? Math.round(width / aspect) : intrinsic.height);

  return (
    <img
      src={src}
      width={computedWidth}
      height={computedHeight}
      alt={decorative ? '' : alt}
      aria-hidden={decorative ? true : undefined}
      decoding="async"
      className={`select-none shrink-0 object-contain ${className}`.trim()}
    />
  );
};

/**
 * Dedicated grayscale logo component for printable clinic documents, reports, and prescriptions.
 * Always renders the true grayscale vector asset rather than relying on CSS filters.
 */
export const UpcharDeskPrintLogo: React.FC<{
  layout?: 'stacked' | 'horizontal';
  className?: string;
  decorative?: boolean;
}> = ({ layout = 'horizontal', className = 'h-7 w-auto', decorative = false }) => {
  return (
    <UpcharDeskLogo
      variant={layout === 'stacked' ? 'print' : 'print-horizontal'}
      className={className}
      decorative={decorative}
    />
  );
};
