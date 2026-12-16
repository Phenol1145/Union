import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { tokenizeForWordCloud, scaleWordCloudItem } from '../src/wordcloudHelpers.ts';

describe('wordcloudHelpers.tokenizeForWordCloud', () => {
  it('tokenizes mixed CJK and English texts and filters stopwords/numbers', () => {
    const terms = tokenizeForWordCloud([
      'The Agent Kernel executed python-sandbox and vault_read 12345 times.',
      '我们在监督树中配置了内核策略和遥测甘特图，监督树的运行稳定。',
      'The kernel policy for python-sandbox is enabled.',
    ]);
    const map = new Map(terms.map(t => [t.text, t.value]));

    assert.equal(map.get('kernel'), 2);
    assert.equal(map.get('python-sandbox'), 2);
    assert.equal(map.get('vault_read'), 1);
    assert.equal(map.get('监督树'), 2);
    assert.equal(map.has('the'), false);
    assert.equal(map.has('and'), false);
    assert.equal(map.has('12345'), false);
    assert.equal(map.has('我们'), false);
    assert.equal(map.has('的'), false);
  });

  it('splits long CJK clauses into bigrams rather than whole sentences', () => {
    const terms = tokenizeForWordCloud([
      '遥测词云分词算法性能优化验证',
      '遥测词云分词算法',
    ]);
    assert.ok(terms.length > 0);
    assert.ok(terms.every(t => t.text.length <= 4), 'no whole-sentence CJK terms');
    const top = terms[0];
    assert.ok(top.value >= 2);
  });

  it('supports monitoredWords case-insensitive matching', () => {
    const terms = tokenizeForWordCloud(
      ['Kernel and KERNEL with gantt chart'],
      { monitoredWords: ['kernel', 'gantt', 'missing'] }
    );
    assert.deepEqual(terms, [
      { text: 'kernel', value: 2 },
      { text: 'gantt', value: 1 },
    ]);
  });

  it('returns empty array for blank inputs', () => {
    assert.deepEqual(tokenizeForWordCloud(['', '   ', '123 456']), []);
  });
});

describe('wordcloudHelpers.scaleWordCloudItem', () => {
  it('scales font size smoothly between 11px and 28px with opacity and weight', () => {
    const low = scaleWordCloudItem(1, 1, 10);
    const mid = scaleWordCloudItem(5.5, 1, 10);
    const high = scaleWordCloudItem(10, 1, 10);

    assert.equal(low.fontSize, 11);
    assert.equal(low.opacity, 0.65);
    assert.equal(low.fontWeight, 400);

    assert.ok(mid.fontSize > 18 && mid.fontSize < 21);
    assert.equal(mid.fontWeight, 600);

    assert.equal(high.fontSize, 28);
    assert.equal(high.opacity, 1);
    assert.equal(high.fontWeight, 700);
  });
});
