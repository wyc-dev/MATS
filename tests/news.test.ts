// Headlines: what is asked for, how the two feeds are read, and what counts as new.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.UTC(2026, 11, 26, 12);
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toUTCString();
const item = (title: string, publisher: string, hours: number | null) =>
  `<item><title>${title} - ${publisher}</title><source url="https://example.com">${publisher}</source>${hours === null ? '' : `<pubDate>${ago(hours)}</pubDate>`}</item>`;
const feed = (...items: string[]) => `<rss><channel><title>News</title>${items.join('')}</channel></rss>`;
const gold = { name: 'GOLD', category: 'commodities' as const, keywords: [] };

describe('news', () => {
  const asked: string[] = [];
  let google: string | number = '';
  let bing: string | number = '';
  let mood: unknown = null;
  let news: typeof import('../src/data/news.ts');

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    asked.length = 0;
    [google, bing, mood] = [feed(), feed(), null];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      const answer = url.includes('alternative.me') ? JSON.stringify(mood) : url.includes('google') ? google : bing;
      return typeof answer === 'number' ? new Response('', { status: answer }) : new Response(answer);
    });
    news = await import('../src/data/news.ts');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for the market by the name newspapers use, and for nothing else', async () => {
    google = feed(item('A', 'x', 1), item('B', 'y', 2), item('C', 'z', 3));
    await news.newsAbout(gold);
    await news.newsAbout({ name: 'BTC', category: 'crypto', keywords: [] });
    await news.newsAbout({ name: 'NVDA', category: 'stocks', keywords: ['US', 'nvidia'] });
    expect(asked.map((u) => new URL(u).searchParams.get('q'))).toEqual(['gold price when:7d', 'Bitcoin crypto when:7d', 'NVDA nvidia stock when:7d']);
  });

  it('reads title, newspaper and time; the newest first, nothing twice', async () => {
    google = feed(
      item('Gold &amp; silver rise &#8217;again&#x2019;', 'Reuters', 5),
      item('Gold falls', 'Kitco', 1),
      item('GOLD FALLS!', 'Another', 2),
      item('<![CDATA[Banks <b>buy</b>]]>', 'Bloomberg', 9),
    );
    expect(await news.newsAbout(gold)).toEqual([
      { title: 'Gold falls', publisher: 'Kitco', at: NOW - 3_600_000 },
      { title: 'Gold & silver rise ’again’', publisher: 'Reuters', at: NOW - 5 * 3_600_000 },
      { title: 'Banks buy', publisher: 'Bloomberg', at: NOW - 9 * 3_600_000 },
    ]);
    expect(asked).toHaveLength(1);
  });

  it('looks further back, and into the second feed, when a day brought too little', async () => {
    google = feed(item('Today', 'a', 3), item('Two days ago', 'b', 48));
    bing = feed(item('Yesterday', 'c', 30), item('Last month', 'd', 24 * 30), item('Without a date', 'e', null));
    expect((await news.newsAbout(gold)).map((h) => h.title)).toEqual(['Today', 'Yesterday', 'Two days ago']);
    expect(asked.map((u) => new URL(u).host)).toEqual(['news.google.com', 'www.bing.com']);
  });

  it('is kept for five minutes, a failure only for one', async () => {
    [google, bing] = [503, 503];
    expect(await news.newsAbout(gold)).toEqual([]);
    google = feed(item('A', 'x', 1), item('B', 'y', 2), item('C', 'z', 3));
    vi.setSystemTime(NOW + 30_000);
    expect(await news.newsAbout(gold)).toEqual([]);
    vi.setSystemTime(NOW + 61_000);
    expect(await news.newsAbout(gold)).toHaveLength(3);
    const before = asked.length;
    vi.setSystemTime(NOW + 4 * 60_000);
    await news.newsAbout(gold);
    expect(asked).toHaveLength(before);
    vi.setSystemTime(NOW + 7 * 60_000);
    await news.newsAbout(gold);
    expect(asked).toHaveLength(before + 1);
  });

  it('knows the mood of the coin holders today and a week ago, and does without', async () => {
    mood = { data: [{ value: '20', value_classification: 'Extreme Fear' }, ...Array(6).fill({ value: '30', value_classification: 'Fear' }), { value: '45', value_classification: 'Fear' }] };
    expect(await news.coinMood()).toBe('20 of 100 (extreme fear), a week ago 45');
    vi.resetModules();
    mood = {};
    expect(await (await import('../src/data/news.ts')).coinMood()).toBe('');
  });
});
