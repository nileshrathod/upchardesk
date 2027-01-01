import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const BRAND_DIR = path.join(ROOT, 'public/brand');

describe('UpcharDesk Brand Assets, Favicons & Print Grayscale Integrity', () => {
  const requiredAssets = [
    'upchardesk-logo-light.svg',
    'upchardesk-logo-dark.svg',
    'upchardesk-logo-color.png',
    'upchardesk-logo-dark.png',
    'upchardesk-logo-grayscale.svg',
    'upchardesk-logo-grayscale.png',
    'upchardesk-icon.svg',
    'favicon.svg',
    'favicon-32x32.png',
    'favicon-16x16.png',
    'apple-touch-icon.png',
    'upchardesk-logo-horizontal.svg',
    'upchardesk-logo-horizontal-dark.svg',
    'upchardesk-logo-horizontal-grayscale.svg',
    'upchardesk-logo-horizontal-grayscale.png',
  ];

  it('includes every required UpcharDesk SVG and PNG brand asset in public/brand/', () => {
    for (const file of requiredAssets) {
      const fullPath = path.join(BRAND_DIR, file);
      expect(fs.existsSync(fullPath), `Missing brand asset: ${file}`).toBe(true);
      expect(fs.statSync(fullPath).size, `Empty brand asset: ${file}`).toBeGreaterThan(100);
    }
    expect(fs.existsSync(path.join(ROOT, 'public/site.webmanifest'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'public/favicon.ico'))).toBe(true);
  });

  it('preserves exact UpcharDesk spelling, tagline, and excludes unapproved green badges', () => {
    for (const svgFile of [
      'upchardesk-logo-light.svg',
      'upchardesk-logo-dark.svg',
      'upchardesk-logo-grayscale.svg',
      'upchardesk-logo-horizontal.svg',
      'upchardesk-logo-horizontal-dark.svg',
    ]) {
      const content = fs.readFileSync(path.join(BRAND_DIR, svgFile), 'utf8');
      expect(content).toContain('>Upchar</tspan>');
      expect(content).toContain('>Desk</tspan>');
      expect(content).toContain('Clinic Management Simplified');
      expect(content).not.toMatch(/#10b981|#22c55e|#16a34a/i);
    }
  });

  it('uses dedicated monochrome grayscale palette in grayscale print SVGs (no red/blue/cyan)', () => {
    for (const graySvg of ['upchardesk-logo-grayscale.svg', 'upchardesk-logo-horizontal-grayscale.svg']) {
      const content = fs.readFileSync(path.join(BRAND_DIR, graySvg), 'utf8');
      expect(content).not.toMatch(/#0B2C66|#0C8CE9|#ED1C24|#41C8F5|#F21E28/i);
    }
  });

  it('wires UpcharDesk title, favicons, manifest, and zero-flash theme script in index.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(html).toContain('<title>UpcharDesk — Clinic Management Simplified</title>');
    expect(html).toContain('href="/brand/favicon.svg"');
    expect(html).toContain('href="/brand/favicon-32x32.png"');
    expect(html).toContain('href="/brand/favicon-16x16.png"');
    expect(html).toContain('href="/brand/apple-touch-icon.png"');
    expect(html).toContain('href="/site.webmanifest"');
    expect(html).toContain('upchardesk_theme');
  });
});
