import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WebHit } from '@/lib/search/web';
import { WebHitView, WebUrl } from './WebResults';

const html = (url: string) => renderToStaticMarkup(createElement(WebUrl, { url }));
const hit = (url: string, why: WebHit['why'] = 'blocked'): WebHit => ({ url, title: 'A thing', retailer: new URL(url).hostname, camelUrl: null, why });

describe('v0.21 store-link boundary (rendered)', () => {
  it('an allow-listed product URL links to the rebuilt canonical URL (nofollow), never the search URL', () => {
    const out = html('https://www.walmart.com/ip/LEGO-Orchid/1234567890?sourceid=imp_1&athbdg=x');
    expect(out).toMatch(/^<a href="https:\/\/www\.walmart\.com\/ip\/1234567890" target="_blank" rel="noopener noreferrer nofollow"/);
    expect(out).not.toMatch(/sourceid|athbdg/);
  });

  it('anything else is plain text (host + path), never an href', () => {
    for (const u of [
      'https://darntough.com/products/hiker-micro-crew',
      'https://www.amazon.com/dp/B09XS7JWHH?tag=someone-20',
      'https://walmart.com.evil.example/ip/x/1234567890',
      'javascript:alert(1)',
    ]) {
      const out = html(u);
      expect(out).not.toMatch(/<a\b|href=/);
      expect(out).toMatch(/^<span/);
    }
    expect(html('https://darntough.com/products/hiker-micro-crew?x=1')).toContain('darntough.com/products/hiker-micro-crew<');
  });

  it('M2: save actions only on linkable hits, saving the canonical URL; plain-text hits get none', () => {
    const picked: string[] = [];
    const pick = (url: string) => { picked.push(url); return createElement('button', null, 'Use this link'); };
    const linkable = renderToStaticMarkup(createElement(WebHitView, { hit: hit('https://www.target.com/p/x/-/A-81234567?lnm=y&msockid=q'), pick }));
    expect(linkable).toContain('Use this link');
    expect(picked).toEqual(['https://www.target.com/p/-/A-81234567']);
    const plain = renderToStaticMarkup(createElement(WebHitView, { hit: hit('https://darntough.com/products/hiker') }));
    expect(plain).not.toMatch(/Add to wishlist|Use this link|<button/);
    const plainPick = renderToStaticMarkup(createElement(WebHitView, { hit: hit('https://darntough.com/products/hiker'), pick }));
    expect(plainPick).not.toContain('Use this link');
    expect(renderToStaticMarkup(createElement(WebHitView, { hit: hit('https://www.walmart.com/ip/x/1234567890', 'failed') }))).toContain('Add to wishlist');
  });

  it('an unverified card renders the search title as escaped text', () => {
    const out = renderToStaticMarkup(createElement(WebHitView, {
      hit: { url: 'https://shop.example/products/x', title: '<img src=x onerror=alert(1)>', retailer: 'shop.example', camelUrl: null, why: 'blocked' },
    }));
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toContain('this store blocks automatic checks');
  });
});
