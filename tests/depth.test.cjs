// extension/depth.js: book rows, the 100 ms columns and their trades.
const assert = require('node:assert');
const D = require('../extension/depth.js');

// rows of 0.5 near the middle, sizes summed per row
const g = D.group(new Map([[100.0, 1], [100.2, 2], [100.6, 3], [140, 9]]), 0.5, 190, 210);
assert.deepEqual([...g], [[200, 3], [201, 3]]);

// a slice: trades between two samples land in the column, then reset
const md = D.model(0.5, 20), book = { asks: new Map([[101, 4]]), bids: new Map([[99, 6]]) };
md.trade({ price: 100, size: 1, buy: true }); md.trade({ price: 102, size: 3, buy: true }); md.trade({ price: 99, size: 2, buy: false });
let c = md.take(book, 1000);
assert.equal(c.mid, 100); assert.equal(c.buy, 4); assert.equal(c.bvw, 101.5); assert.equal(c.sell, 2); assert.equal(c.svw, 99); assert.equal(c.last, 99);
assert.deepEqual([...c.asks], [[202, 4]]); assert.deepEqual([...c.bids], [[198, 6]]);
c = md.take(book, 1100);
assert.equal(c.buy, 0); assert.equal(c.last, 99); // the price path carries the last trade on
assert.equal(md.cols.length, 2);

// an empty book with no trade yet gives no column
assert.equal(D.model(1).take({ asks: new Map(), bids: new Map() }, 0), null);

assert.equal(D.ref([5, 1, 3, 2, 4], 0.5), 3);
assert.equal(D.nice(0.37), 0.5); assert.equal(D.nice(12), 20);
console.log('depth ok');
// contrast: under lo dark, over hi full, a curve between
assert.equal(D.shade(1, 2, 10, 2), 0); assert.equal(D.shade(20, 2, 10, 2), 1); assert.equal(D.shade(6, 2, 10, 2), 0.25);
console.log('depth shade ok');
