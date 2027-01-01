import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Resvg } from '@resvg/resvg-js';

const BRAND_DIR = path.resolve(process.cwd(), 'public/brand');
const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

function renderSvgToPng(svgPath, outPath, { width, background }) {
  const svg = fs.readFileSync(svgPath, 'utf8');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    background,
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'Noto Sans',
      sansSerifFamily: 'Noto Sans',
    },
  });
  const pngData = resvg.render();
  fs.writeFileSync(outPath, pngData.asPng());
  console.log(`Generated ${path.relative(process.cwd(), outPath)} (${pngData.width}x${pngData.height})`);
}

// 1. High-resolution primary color logo (light theme, crisp white background)
renderSvgToPng(
  path.join(BRAND_DIR, 'upchardesk-logo-light.svg'),
  path.join(BRAND_DIR, 'upchardesk-logo-color.png'),
  { width: 1680, background: '#FFFFFF' }
);

// 2. High-resolution dark-theme logo (deep navy background matching reference)
renderSvgToPng(
  path.join(BRAND_DIR, 'upchardesk-logo-dark.svg'),
  path.join(BRAND_DIR, 'upchardesk-logo-dark.png'),
  { width: 1680, background: '#071A3C' }
);

// 3. High-resolution grayscale logo for print & PDFs (plain white background)
renderSvgToPng(
  path.join(BRAND_DIR, 'upchardesk-logo-grayscale.svg'),
  path.join(BRAND_DIR, 'upchardesk-logo-grayscale.png'),
  { width: 1680, background: '#FFFFFF' }
);

// 4. Compact horizontal grayscale PNG for PDF footers & report headers
renderSvgToPng(
  path.join(BRAND_DIR, 'upchardesk-logo-horizontal-grayscale.svg'),
  path.join(BRAND_DIR, 'upchardesk-logo-horizontal-grayscale.png'),
  { width: 1290, background: '#FFFFFF' }
);

// 5. Favicons (32x32, 16x16) and Apple Touch Icon (180x180)
renderSvgToPng(
  path.join(BRAND_DIR, 'favicon.svg'),
  path.join(BRAND_DIR, 'favicon-32x32.png'),
  { width: 32, background: 'rgba(255, 255, 255, 0)' }
);

renderSvgToPng(
  path.join(BRAND_DIR, 'favicon.svg'),
  path.join(BRAND_DIR, 'favicon-16x16.png'),
  { width: 16, background: 'rgba(255, 255, 255, 0)' }
);

// Apple touch icon: solid crisp white square canvas with centered icon
const iconSvg = fs.readFileSync(path.join(BRAND_DIR, 'upchardesk-icon.svg'), 'utf8');
const appleWrapperSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="180" height="180">
  <rect x="0" y="0" width="180" height="180" fill="#FFFFFF" />
  <g transform="translate(22, 22) scale(1.0625)">
    ${iconSvg.replace(/<svg[^>]*>/, '').replace(/<\/svg>/, '')}
  </g>
</svg>`;
const appleResvg = new Resvg(appleWrapperSvg, {
  fitTo: { mode: 'width', value: 180 },
  background: '#FFFFFF',
  font: { loadSystemFonts: true },
});
fs.writeFileSync(path.join(BRAND_DIR, 'apple-touch-icon.png'), appleResvg.render().asPng());
console.log('Generated public/brand/apple-touch-icon.png (180x180)');

// Also build multi-resolution public/favicon.ico if ImageMagick convert is available
try {
  execFileSync('convert', [
    path.join(BRAND_DIR, 'favicon-16x16.png'),
    path.join(BRAND_DIR, 'favicon-32x32.png'),
    path.join(PUBLIC_DIR, 'favicon.ico'),
  ]);
  console.log('Generated public/favicon.ico (16x16 + 32x32)');
} catch {
  console.log('Skipped public/favicon.ico (ImageMagick convert unavailable)');
}
