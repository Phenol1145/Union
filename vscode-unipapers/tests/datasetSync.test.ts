import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: vi.fn(() => ''),
    })),
  },
}));

const quoteCalls: Array<{ method: string; params: unknown }> = [];
let forceQuoteOffline = false;

vi.mock('@uni/gateway-client', () => {
  class GatewayRemoteClient {
    constructor(public options: unknown) {}
    dispose = vi.fn();
    quote = {
      formatCitation: async (p: unknown) => {
        quoteCalls.push({ method: 'formatCitation', params: p });
        if (forceQuoteOffline) throw new Error('NETWORK_ERROR');
        const req = p as { style: string };
        return {
          style: req.style,
          citeKey: 'vaswani2017attention',
          text:
            req.style === 'bibtex'
              ? '@article{vaswani2017attention,\n  title = {{Attention}}\n}'
              : 'Vaswani, A. (2017).',
        };
      },
      upsertPaper: async (p: unknown) => {
        quoteCalls.push({ method: 'upsertPaper', params: p });
        if (forceQuoteOffline) throw new Error('NETWORK_ERROR');
        return { id: 'ptr:PAPER1', kind: 'quote.paper', created: true };
      },
      createExcerpt: async (p: unknown) => {
        quoteCalls.push({ method: 'createExcerpt', params: p });
        if (forceQuoteOffline) throw new Error('NETWORK_ERROR');
        return {
          paper: { id: 'ptr:PAPER1', kind: 'quote.paper' },
          excerpt: { id: 'ptr:EXCERPT1', kind: 'quote.excerpt' },
        };
      },
    };
  }
  return { GatewayRemoteClient };
});

import {
  formatCitationViaQuote,
  upsertPaperViaQuote,
  createExcerptViaQuote,
  zoteroItemToQuotePaper,
  serverUrlFromConfig,
} from '../src/datasetSync.js';

describe('datasetSync: Quote Subengine excerpt bridging & Gateway client', () => {
  beforeEach(() => {
    quoteCalls.length = 0;
    forceQuoteOffline = false;
  });

  it('defaults serverUrlFromConfig() to auto when unconfigured', () => {
    expect(serverUrlFromConfig()).toBe('auto');
  });

  it('delegates citation formatting, paper upsert, and excerpt creation to quote.*', async () => {
    const paper = {
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani'],
      year: 2017,
      arxivId: '1706.03762',
    };

    const formatted = await formatCitationViaQuote(paper, 'apa');
    expect(formatted?.text).toContain('Vaswani');

    const upserted = await upsertPaperViaQuote(paper);
    expect(upserted?.id).toBe('ptr:PAPER1');

    const excerpt = await createExcerptViaQuote({
      paper,
      quoteText: 'Self-attention is key.',
      page: '2',
    });
    expect(excerpt?.excerpt.id).toBe('ptr:EXCERPT1');

    expect(quoteCalls.map((c) => c.method)).toEqual([
      'formatCitation',
      'upsertPaper',
      'createExcerpt',
    ]);
  });

  it('falls back gracefully (returns null) when UniEngine quote.* is offline', async () => {
    forceQuoteOffline = true;
    expect(await formatCitationViaQuote({ title: 'Offline Paper' }, 'bibtex')).toBeNull();
    expect(await upsertPaperViaQuote({ title: 'Offline Paper' })).toBeNull();
    expect(
      await createExcerptViaQuote({ paper: { title: 'Offline Paper' }, quoteText: 'q' })
    ).toBeNull();
  });

  it('zoteroItemToQuotePaper extracts normalized paper fields and arXiv ID', () => {
    const paper = zoteroItemToQuotePaper({
      key: 'ZKEY9',
      version: 3,
      data: {
        key: 'ZKEY9',
        version: 3,
        itemType: 'preprint',
        title: 'Attention Is All You Need',
        creators: [{ creatorType: 'author', firstName: 'Ashish', lastName: 'Vaswani' }],
        date: '2017-06-12',
        DOI: '10.48550/arXiv.1706.03762',
        extra: 'arXiv:1706.03762v7',
        url: 'https://arxiv.org/abs/1706.03762',
        tags: [{ tag: 'cs.CL' }],
      },
    });
    expect(paper.sourceKey).toBe('ZKEY9');
    expect(paper.authors).toEqual(['Ashish Vaswani']);
    expect(paper.year).toBe(2017);
    expect(paper.arxivId).toBe('1706.03762v7');
    expect(paper.doi).toBe('10.48550/arXiv.1706.03762');
    expect(paper.tags).toEqual(['cs.CL']);
  });
});
