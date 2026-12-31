import test from 'node:test';
import assert from 'node:assert/strict';
import { roomGain } from '../public/exposure.js';

const gray = (value, alpha = 255) => [value, value, value, alpha];
const repeat = (n, pixel) => Array(n).fill(pixel).flat();

test('a darker scan is brightened without counting the masked person or moving objects', () => {
  const scan = repeat(100, gray(100));
  const live = [...repeat(60, gray(0, 0)), ...repeat(30, gray(150)), ...repeat(10, gray(30))];
  assert.equal(roomGain(scan, live), 1.5);
  assert.equal(roomGain(scan, repeat(100, gray(80))), 0.8);
});

test('unreliable comparisons keep the original exposure', () => {
  const scan = repeat(100, gray(100));
  for (const pixel of [gray(255), gray(0), gray(90, 0), [34, 153, 68, 255]]) {
    assert.equal(roomGain(scan, repeat(100, pixel)), 1);
  }
});

test('extreme exposure changes are bounded', () => {
  assert.equal(roomGain(gray(40), gray(200)), 2);
  assert.equal(roomGain(gray(200), gray(40)), 0.5);
});
