import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SafeFetchError } from '@/lib/net/safeFetch';
import type { SafeFetch } from '@/lib/types';
import { MAX_HTML_BYTES } from '../caps';
import { BlockedError, failReasonOf, PageTooLargeError, RobotCheckError } from '../errors';
import { createPoliteFetch, type PoliteFetch } from '../politeFetch';
import { AMAZON_MAX_BYTES, amazonFromHtml, decodeEntities } from './amazon';
import { extract, pickAdapter } from './index';

// trimmed from one live amazon.com/dp/B09B8V1LZ3 fetch (2026-12-01)
const PAGE = readFileSync(new URL('./fixtures/amazon-dp.html', import.meta.url), 'utf8');
const DP = 'https://www.amazon.com/dp/B09B8V1LZ3';
const sig = () => new AbortController().signal;

/** Polite fetch whose fake safeFetch serves `body` for the canonical page (robots 404) and honours maxBytes. */
function net(body: string) {
  const calls: { url: string; maxBytes?: number }[] = [];
  const safe: SafeFetch = async (url, o) => {
    calls.push({ url, maxBytes: o?.maxBytes });
    if (url !== DP) return new Response('nf', { status: 404 });
    if (body.length > (o?.maxBytes ?? MAX_HTML_BYTES)) throw new SafeFetchError('too_large', `body exceeds ${o?.maxBytes} bytes`);
    return new Response(body);
  };
  return { f: createPoliteFetch(safe, { hostIntervalMs: 0 }), calls };
}

const run = (body: string, url = DP, currency = 'USD') => extract(new URL(url), net(body).f, sig(), currency);
const read = (html: string, currency = 'USD') => amazonFromHtml(html, new URL(DP), currency);

// the desktop price block's price-to-pay span, as on the live page
const TO_PAY = '<span class="a-price aok-align-center reinventPricePriceToPayMargin priceToPay apex-pricetopay-value"';

describe('amazon adapter (v0.22)', () => {
  it('reads the live-shaped page: title, buy-box price, stock, hi-res image, ASIN, canonical URL', async () => {
    const { f, calls } = net(PAGE);
    const u = new URL('https://www.amazon.com/gp/product/B09B8V1LZ3?th=1');
    expect((await pickAdapter(u)).name).toBe('amazon');
    expect(await extract(u, f, sig(), 'USD')).toEqual({
      title: 'Amazon Echo Dot (5th gen), Vibrant sounding speaker, Great for bedrooms, dining rooms and offices, Designed for Alexa+, Charcoal',
      brand: 'Amazon', category: null, gtin: null, model: null,
      externalId: 'B09B8V1LZ3',
      priceCents: 7999,
      listPriceCents: null,
      inStock: true,
      imageUrl: 'https://m.media-amazon.com/images/I/61V0QJrxh7L._AC_SL1500_.jpg',
      unitQty: null, unitKind: null,
      finalUrl: DP,
    });
    // only the canonical /dp/ page, read with the Amazon cap
    expect(calls.map((c) => c.url)).toEqual(['https://www.amazon.com/robots.txt', DP]);
    expect(calls[1]!.maxBytes).toBe(AMAZON_MAX_BYTES);
  });

  it('picks the buy-box price over list, typical, was, per-unit, subscribe-and-save and other sellers', () => {
    const decoys = '<div id="sns-base-price"><span class="a-price"><span class="a-offscreen">$71.99</span></span></div>'
      + '<div id="mbc"><span class="a-price priceToPay"><span class="a-offscreen">$60.00</span></span></div>';
    const strikes = '<span class="a-size-small a-color-secondary">List Price: <span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">$99.99</span></span></span>'
      + '<span>Typical price: <span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">$89.99</span></span></span>'
      + '<span>Was: <span class="a-price a-text-price"><span class="a-offscreen">$119.99</span></span></span>';
    const unit = '<span class="a-size-mini aok-offscreen pricePerUnit">(<span class="a-price a-text-price" data-a-size="mini"><span class="a-offscreen">$0.80</span></span>/count)</span>';
    const html = PAGE.replace('<div id="dp"', `${decoys}<div id="dp"`)
      .replaceAll('<span class="a-price aok-align-center', `${strikes}<span class="a-price aok-align-center`)
      .replace('<span id="taxInclusiveMessage"', `${unit}<span id="taxInclusiveMessage"`);
    expect(html).toContain('$99.99');
    expect(read(html)?.priceCents).toBe(7999);
  });

  it('reads the price from whole + fraction when a-offscreen is blank, from either price block, or from the buy-box JSON alone', () => {
    const desktopOnly = PAGE.replace('id="corePrice_feature_div"', 'id="x"').replace('twister-plus-buying-options-price-data', 'x');
    expect(desktopOnly).toContain(`${TO_PAY} data-a-size="xl" data-a-color="base"><span class="a-offscreen"> </span>`);
    expect(read(desktopOnly)?.priceCents).toBe(7999);
    const coreOnly = PAGE.replace('id="corePriceDisplay_desktop_feature_div"', 'id="x"').replace('twister-plus-buying-options-price-data', 'x');
    expect(read(coreOnly)?.priceCents).toBe(7999);
    const jsonOnly = PAGE.replace('id="corePriceDisplay_desktop_feature_div"', 'id="x"').replace('id="corePrice_feature_div"', 'id="y"');
    expect(read(jsonOnly)?.priceCents).toBe(7999);
  });

  it('ambiguous prices give no data: blocks that disagree, no price-to-pay span, a converted currency', async () => {
    await expect(run(PAGE.replace('"priceAmount":79.99', '"priceAmount":74.99'))).rejects.toThrow(/no usable/);
    const noToPay = PAGE.replaceAll('priceToPay apex-pricetopay-value', 'x').replaceAll('apex-pricetopay-value', 'x').replace('twister-plus-buying-options-price-data', 'x');
    expect(read(noToPay)).toBeNull();
    const euros = PAGE.replaceAll('<span class="a-price-symbol">$</span>', '<span class="a-price-symbol">EUR</span>')
      .replace('<span class="a-offscreen">$79.99</span>', '<span class="a-offscreen">EUR 79.99</span>').replace('"currencySymbol":"$"', '"currencySymbol":"EUR"');
    expect(read(euros)).toBeNull();
  });

  it('review: the earliest price-to-pay span wins, whatever its class name', () => {
    const earlier = '<span class="a-price apexPriceToPay" data-a-size="xl"><span class="a-offscreen">$74.99</span></span>';
    const html = PAGE.replace(TO_PAY, `${earlier}${TO_PAY}`).replace('twister-plus-buying-options-price-data', 'x');
    expect(read(html)?.priceCents).toBe(7499);
  });

  it('review: the price is read only inside its own a-price element, never a neighbouring unit or list price', () => {
    // the desktop price-to-pay element with no readable digits, followed at once by a per-unit price
    const empty = `${TO_PAY} data-a-size="xl"><span class="a-offscreen"> </span></span>`
      + '<span class="a-price a-text-price" data-a-size="mini"><span class="a-offscreen">$0.80</span><span class="a-price-whole">0</span><span class="a-price-fraction">80</span></span>';
    const i = PAGE.indexOf(TO_PAY, PAGE.indexOf('id="corePriceDisplay_desktop_feature_div"'));
    const j = PAGE.indexOf('<span id="taxInclusiveMessage"', i);
    const html = PAGE.slice(0, i) + empty + PAGE.slice(j);
    expect(html).toContain('$0.80');
    // the core block yields nothing, so the buy-box JSON alone gives the price
    expect(read(html)?.priceCents).toBe(7999);
    expect(read(html.replace('twister-plus-buying-options-price-data', 'x'))).toBeNull();
  });

  it('review: buy-box JSON present but rejected (subscribe-and-save, not NEW, unparseable) means no price', () => {
    expect(read(PAGE.replace('"buyingOptionType":"NEW"', '"buyingOptionType":"SNS"'))).toBeNull();
    expect(read(PAGE.replace(',"buyingOptionType":"NEW"', ''))).toBeNull();
    expect(read(PAGE.replace('{"desktop_buybox_group_1"', '{oops'))).toBeNull();
  });

  it('review: a 503 (Amazon\'s automated-access page) is a robot check; the body is never read', async () => {
    const safe: SafeFetch = async (url) => (url === DP ? new Response('<html>busy</html>', { status: 503 }) : new Response('nf', { status: 404 }));
    const err = await extract(new URL(DP), createPoliteFetch(safe, { hostIntervalMs: 0 }), sig(), 'USD').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RobotCheckError);
    expect(failReasonOf(err)).toBe('blocked');
  });

  it('review: a page that lands on another Amazon store gives no data (its currency would be wrong)', async () => {
    const au = 'https://www.amazon.com.au/dp/B09B8V1LZ3';
    const f: PoliteFetch = async () => Object.defineProperty(new Response(PAGE), 'url', { value: DP });
    await expect(extract(new URL(au), f, sig(), 'AUD')).rejects.toThrow(/another Amazon store/);
  });

  it('review: the adapter asks politeFetch for the Amazon hop rule (amazon: true)', async () => {
    const seen: unknown[] = [];
    const f: PoliteFetch = async (_u, o) => {
      seen.push(o?.amazon);
      return Object.defineProperty(new Response(PAGE), 'url', { value: DP });
    };
    await extract(new URL(DP), f, sig(), 'USD');
    expect(seen).toEqual([true]);
  });

  it('a page whose ASIN differs from the URL (or has none) gives no data', async () => {
    await expect(run(PAGE.replace('value="B09B8V1LZ3"', 'value="B0OTHER123"'))).rejects.toThrow(/no usable/);
    expect(read(PAGE.replace('id="ASIN"', 'id="other"'))).toBeNull();
    expect(amazonFromHtml(PAGE, new URL('https://www.amazon.com/dp/B000000000'), 'USD')).toBeNull();
  });

  it('the store currency must be the instance currency (nothing is fetched otherwise)', async () => {
    const { f, calls } = net(PAGE);
    await expect(extract(new URL(DP), f, sig(), 'EUR')).rejects.toThrow(/amazon\.com prices in USD, not EUR/);
    expect(calls).toEqual([]);
    expect(read(PAGE, 'EUR')).toBeNull();
  });

  it('a Robot Check page is blocked at once, with the note, and never retried', async () => {
    const captcha = '<!doctype html><html><head><title>Robot Check</title></head><body><p>Enter the characters you see below</p>'
      + '<form method="get" action="/errors/validateCaptcha"><input type=hidden name="amzn" value="x"></form>'
      + '<p>For automated access to price change or offer listing change events, contact api-services-support@amazon.com</p></body></html>';
    const { f, calls } = net(captcha);
    const err = await extract(new URL(DP), f, sig(), 'USD').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RobotCheckError);
    expect(err).toBeInstanceOf(BlockedError);
    expect((err as Error).message).toBe("Amazon showed a robot check; we don't solve those");
    expect(failReasonOf(err)).toBe('blocked');
    expect(calls.filter((c) => c.url === DP)).toHaveLength(1);
  });

  it('size cap: a page over MAX_HTML_BYTES but under AMAZON_MAX_BYTES reads; over the Amazon cap is PageTooLargeError', async () => {
    const pad = (n: number) => PAGE.replace('<div id="dp"', `<!--${'x'.repeat(n)}--><div id="dp"`);
    expect((await run(pad(MAX_HTML_BYTES + 100_000))).priceCents).toBe(7999);
    await expect(run(pad(AMAZON_MAX_BYTES))).rejects.toBeInstanceOf(PageTooLargeError);
  });

  it('out of stock, entity-decoded title, image fallbacks', () => {
    const gone = PAGE.replace('> In Stock </span>', '>Currently unavailable.</span>');
    expect(read(gone)?.inStock).toBe(false);
    expect(read(PAGE.replace('> Amazon Echo Dot (5th gen)', '> Echo &amp; Dot &#8211; &quot;5th&quot;'))?.title).toMatch(/^Echo & Dot – "5th", Vibrant/);
    // no data-old-hires: the MAIN colorImages hiRes
    expect(read(PAGE.replace('data-old-hires="', 'data-x="'))?.imageUrl).toBe('https://m.media-amazon.com/images/I/61V0QJrxh7L._AC_SL1500_.jpg');
    // nor hiRes: the largest data-a-dynamic-image
    expect(read(PAGE.replace('data-old-hires="', 'data-x="').replace('"hiRes":"', '"hiResX":"'))?.imageUrl).toMatch(/^https:\/\/m\.media-amazon\.com\/images\/I\/61V0QJrxh7L\./);
    // only m.media-amazon.com images
    expect(read(PAGE.replaceAll('https://m.media-amazon.com/', 'https://evil.example/'))?.imageUrl).toBeNull();
    expect(decodeEntities('&#x27;&lt;b&gt;&nbsp;&bogus;')).toBe("'<b> &bogus;");
  });

  it('a page with no product title is not read', () => {
    expect(read(PAGE.replace('id="productTitle"', 'id="x"'))).toBeNull();
  });
});
