import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WebHitView, WebUrl } from './WebResults';

const html = (url: string) => renderToStaticMarkup(createElement(WebUrl, { url }));

describe('v0.21 store-link boundary (rendered)', () => {
  it('an allow-listed canonical product URL is a nofollow link', () => {
    const out = html('https://www.walmart.com/ip/LEGO-Orchid/1234567890');
    expect(out).toMatch(/^<a href="https:\/\/www\.walmart\.com\/ip\/LEGO-Orchid\/1234567890" target="_blank" rel="noopener noreferrer nofollow"/);
  });

  it('anything else is plain text (host + path), never an href', () => {
    for (const u of [
      'https://darntough.com/products/hiker-micro-crew',
      'https://www.amazon.com/dp/B09XS7JWHH?tag=someone-20',
      'https://walmart.com.evil.example/ip/x/1234567890',
      'http://www.target.com/p/x/-/A-81234567',
      'javascript:alert(1)',
    ]) {
      const out = html(u);
      expect(out).not.toMatch(/<a\b|href=/);
      expect(out).toMatch(/^<span/);
    }
    expect(html('https://darntough.com/products/hiker-micro-crew?x=1')).toContain('darntough.com/products/hiker-micro-crew<');
  });

  it('an unverified card renders the search title as escaped text', () => {
    const out = renderToStaticMarkup(createElement(WebHitView, {
      hit: { url: 'https://shop.example/products/x', title: '<img src=x onerror=alert(1)>', retailer: 'shop.example', camelUrl: null, why: 'blocked' },
      actions: null,
    }));
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toContain('this store blocks automatic checks');
  });
});
