import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasSizerParams, resolveSizerQuery, sideFromStop } from '../src/sizerLink.ts';

describe('resolveSizerQuery', () => {
  it('reads nothing from a link that carries none of the params', () => {
    assert.equal(resolveSizerQuery(''), null);
    assert.equal(resolveSizerQuery('?ticker=BTC&venue=hyperliquid&tf=4h'), null);
    assert.equal(hasSizerParams('?ticker=BTC'), false);
  });

  it('reads a valid long, the side from the stop', () => {
    assert.deepEqual(resolveSizerQuery('?entry=82000&stop=80500&lev=10'), {
      plan: { side: 'long', entry: 82000, stop: 80500, lev: 10 },
      refused: [],
    });
  });

  it('reads a valid short, and an explicit side that agrees with the stop', () => {
    assert.deepEqual(resolveSizerQuery('?entry=3000&stop=3100&lev=5&risk=0.5')?.plan, {
      side: 'short', entry: 3000, stop: 3100, lev: 5, risk: 0.5,
    });
    assert.equal(resolveSizerQuery('?side=SHORT&entry=3000&stop=3100')?.plan?.side, 'short');
  });

  it('leaves out whatever the link did not name', () => {
    assert.deepEqual(resolveSizerQuery('?lev=3')?.plan, { lev: 3 });
    assert.deepEqual(resolveSizerQuery('?entry=150')?.plan, { entry: 150 });
  });

  it('refuses a figure that is not a plain positive number, and keeps the rest', () => {
    for (const bad of ['0', '-5', 'abc', '1e5', '1,000', '82000x', '', 'Infinity', 'NaN', '0x10', '1.2.3']) {
      const r = resolveSizerQuery(`?entry=${encodeURIComponent(bad)}&lev=4`);
      assert.deepEqual(r?.plan, { lev: 4 }, bad);
      assert.equal(r?.refused.length, 1, bad);
    }
  });

  it('refuses a price outside the sizer bounds', () => {
    assert.equal(resolveSizerQuery('?entry=2000000000')?.plan, null);
    assert.equal(resolveSizerQuery('?entry=0.0000001')?.plan, null);
    assert.deepEqual(resolveSizerQuery('?entry=0.000001')?.plan, { entry: 0.000001 });
  });

  it('refuses a stop on the entry, and a stop with no usable entry', () => {
    const same = resolveSizerQuery('?entry=82000&stop=82000&lev=5');
    assert.deepEqual(same?.plan, { entry: 82000, lev: 5 });
    assert.match(same!.refused[0], /stop is on its entry/);
    const noEntry = resolveSizerQuery('?stop=80000&lev=5');
    assert.deepEqual(noEntry?.plan, { lev: 5 });
    assert.match(noEntry!.refused[0], /no usable entry/);
    assert.equal(resolveSizerQuery('?entry=abc&stop=80000')?.plan, null);
  });

  it('refuses a side the stop contradicts, together with that stop', () => {
    const r = resolveSizerQuery('?side=long&entry=82000&stop=83000&lev=5');
    assert.deepEqual(r?.plan, { entry: 82000, lev: 5 });
    assert.match(r!.refused[0], /wrong side/);
    assert.deepEqual(resolveSizerQuery('?side=short&entry=82000&stop=81000')?.plan, { entry: 82000 });
  });

  it('refuses a side that is neither long nor short, and a bad leverage or risk', () => {
    assert.match(resolveSizerQuery('?side=up&entry=1')!.refused[0], /neither long nor short/);
    for (const lev of ['0', '2.5', '-3', 'ten', '10x', '5000']) {
      assert.deepEqual(resolveSizerQuery(`?entry=100&lev=${encodeURIComponent(lev)}`)?.plan, { entry: 100 }, lev);
    }
    for (const risk of ['0', '101', '-1', '1%', 'x']) {
      assert.deepEqual(resolveSizerQuery(`?entry=100&risk=${encodeURIComponent(risk)}`)?.plan, { entry: 100 }, risk);
    }
  });
});

describe('sideFromStop', () => {
  it('reads the side a stop implies, and none on the entry', () => {
    assert.equal(sideFromStop(100, 90), 'long');
    assert.equal(sideFromStop(100, 110), 'short');
    assert.equal(sideFromStop(100, 100), null);
  });
});

describe('account in a link', () => {
  it('reads a plain account figure with the rest of the plan', () => {
    const read = resolveSizerQuery('?side=long&entry=60&stop=56&risk=1&account=1000');
    assert.deepEqual(read?.plan, { side: 'long', entry: 60, stop: 56, risk: 1, account: 1000 });
    assert.deepEqual(read?.refused, []);
  });

  it('a link with only an account is a sizer link', () => {
    assert.equal(hasSizerParams('?account=500'), true);
    assert.deepEqual(resolveSizerQuery('?account=500')?.plan, { account: 500 });
  });

  for (const raw of ['0', '-5', '1e5', 'abc', '2000000000000', '']) {
    it(`refuses account=${raw} in one clause`, () => {
      const read = resolveSizerQuery(`?entry=60&stop=56&account=${raw}`);
      assert.equal(read?.plan?.account, undefined);
      assert.ok(read?.refused.includes("the link's account is not a size the sizer can use"));
    });
  }
});
