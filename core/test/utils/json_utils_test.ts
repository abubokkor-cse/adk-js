/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, expect, it} from 'vitest';
import {
  isJsonObject,
  isPlainObject,
  toJsonObject,
} from '../../src/utils/json_utils.js';

describe('isJsonObject', () => {
  it('returns true for plain objects', () => {
    expect(isJsonObject({})).toBe(true);
    expect(isJsonObject({a: 1, nested: {b: 'two'}})).toBe(true);
  });

  it('returns false for null, arrays, and primitives', () => {
    expect(isJsonObject(null)).toBe(false);
    expect(isJsonObject(undefined)).toBe(false);
    expect(isJsonObject([])).toBe(false);
    expect(isJsonObject(['a'])).toBe(false);
    expect(isJsonObject(' {} ')).toBe(false);
    expect(isJsonObject(42)).toBe(false);
    expect(isJsonObject(true)).toBe(false);
  });
});

describe('isPlainObject', () => {
  class SampleClass {
    readonly value = 1;
  }

  it('returns true for plain and null-prototype objects', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({a: 1, nested: {b: 'two'}})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
  });

  it('returns false for null, undefined, arrays, primitives, built-ins, and class instances', () => {
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(undefined)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(['a'])).toBe(false);
    expect(isPlainObject('text')).toBe(false);
    expect(isPlainObject(42)).toBe(false);
    expect(isPlainObject(true)).toBe(false);
    expect(isPlainObject(Symbol('s'))).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(/pattern/)).toBe(false);
    expect(isPlainObject(new Map())).toBe(false);
    expect(isPlainObject(new Set())).toBe(false);
    expect(isPlainObject(new Error('boom'))).toBe(false);
    expect(isPlainObject(new SampleClass())).toBe(false);
  });
});

describe('toJsonObject', () => {
  it('returns the same object when the input is a JSON object', () => {
    const input = {key: 'value'};
    expect(toJsonObject(input)).toBe(input);
  });

  it('returns an empty object for non-object inputs', () => {
    expect(toJsonObject(null)).toEqual({});
    expect(toJsonObject(undefined)).toEqual({});
    expect(toJsonObject([1, 2])).toEqual({});
    expect(toJsonObject('text')).toEqual({});
    expect(toJsonObject(123)).toEqual({});
  });
});
