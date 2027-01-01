'use strict';

const assert = require('assert').strict || require('assert');
const images = require('./images');

function main() {
  let decodeCalls = 0;
  let rasterCalls = 0;
  let exists = false;
  let decodeResult = null;
  let rasterResult = null;
  let decodeThrows = false;

  const loader = images.create({
    baseDir: '/base',
    join: (base, file) => base + '/' + file,
    existsSync: () => exists,
    decode: () => {
      decodeCalls++;
      if (decodeThrows) throw new Error('invalid png');
      return decodeResult;
    },
    rasterRuns: () => {
      rasterCalls++;
      return rasterResult;
    }
  });

  assert.strictEqual(loader.runs('missing.png', 56, 56), null, 'missing icon must return null');
  assert.strictEqual(decodeCalls, 0, 'missing icon must not be decoded');
  assert.strictEqual(loader.runs(null, 56, 56), null, 'empty icon name must return null');
  assert.strictEqual(loader.runs('', 56, 56), null);

  exists = true;
  decodeThrows = true;
  assert.strictEqual(loader.runs('broken.png', 56, 56), null, 'undecodable icon must return null');
  assert.strictEqual(decodeCalls, 1);
  assert.strictEqual(loader.runs('broken.png', 56, 56), null, 'failure is cached');
  assert.strictEqual(decodeCalls, 1, 'undecodable icon is decoded only once');

  decodeThrows = false;
  decodeResult = { image: true };
  rasterResult = [];
  assert.strictEqual(loader.runs('empty.png', 56, 56), null, 'an image without raster runs is treated as missing');
  assert.strictEqual(rasterCalls, 1);

  rasterResult = [{ x: 0, y: 0, width: 56, height: 56, color: 0xffffffff }];
  const runs = loader.runs('valid.png', 56, 56);
  assert.ok(Array.isArray(runs) && runs.length === 1, 'valid icon returns raster runs');
  assert.strictEqual(decodeCalls, 3);
  const cached = loader.runs('valid.png', 56, 56);
  assert.strictEqual(cached, runs, 'runs are cached by file and size');
  assert.strictEqual(decodeCalls, 3, 'cached icon is not decoded again');
  const larger = loader.runs('valid.png', 88, 88);
  assert.strictEqual(decodeCalls, 4, 'a different size is decoded separately');
  assert.deepStrictEqual(larger, runs);

  console.log('ok - missing and invalid icon handling');
  console.log('all images tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
