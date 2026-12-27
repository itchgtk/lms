'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  validatePassword, isStrongEnough, getPasswordRequirements,
  resolveRules, LEVEL_RULES, randomNumericPassword, MIN_LENGTH,
} = require('../utils/security/password-policy');

describe('LEVEL_RULES', () => {
  test('basic: 8 символов, letter + digit', () => {
    const rules = LEVEL_RULES.basic;
    assert.strictEqual(rules.minLength, 8);
    assert.strictEqual(rules.requireLetter, true);
    assert.strictEqual(rules.requireDigit, true);
    assert.strictEqual(rules.requireUpper, false);
    assert.strictEqual(rules.requireSpecial, false);
  });

  test('medium: 8 символов, letter + digit + upper', () => {
    const rules = LEVEL_RULES.medium;
    assert.strictEqual(rules.minLength, 8);
    assert.strictEqual(rules.requireLetter, true);
    assert.strictEqual(rules.requireDigit, true);
    assert.strictEqual(rules.requireUpper, true);
    assert.strictEqual(rules.requireSpecial, false);
  });

  test('strong: 10 символов, letter + digit + upper + special', () => {
    const rules = LEVEL_RULES.strong;
    assert.strictEqual(rules.minLength, 10);
    assert.strictEqual(rules.requireLetter, true);
    assert.strictEqual(rules.requireDigit, true);
    assert.strictEqual(rules.requireUpper, true);
    assert.strictEqual(rules.requireSpecial, true);
  });
});

describe('validatePassword', () => {
  test('пустой пароль → ошибка', () => {
    assert.deepStrictEqual(validatePassword(''), ['Пароль не может быть пустым.']);
    assert.deepStrictEqual(validatePassword(null), ['Пароль не может быть пустым.']);
  });

  test('minLength', () => {
    const rules = LEVEL_RULES.medium;
    const errors = validatePassword('short', { level: 'medium' });
    assert.ok(errors.some(e => e.includes('Минимум')));
  });

  test('max 200 символов', () => {
    const long = 'a'.repeat(201);
    const errors = validatePassword(long, { level: 'basic' });
    assert.ok(errors.some(e => e.includes('превышать 200')));
  });

  test('letter requirement', () => {
    const errors = validatePassword('12345678', { level: 'medium' });
    assert.ok(errors.some(e => e.includes('букв')));
  });

  test('digit requirement', () => {
    const errors = validatePassword('abcdefgh', { level: 'medium' });
    assert.ok(errors.some(e => e.includes('цифр')));
  });

  test('upper requirement', () => {
    const errors = validatePassword('abcdefgh1', { level: 'medium' });
    assert.ok(errors.some(e => e.includes('заглавн')));
  });

  test('special requirement', () => {
    const errors = validatePassword('Abcdefg1', { level: 'strong' });
    assert.ok(errors.some(e => e.includes('спецсимвол')));
  });

  test('login match', () => {
    const errors = validatePassword('admin', { level: 'basic', login: 'admin' });
    assert.ok(errors.some(e => e.includes('совпадать с логином')));
  });

  test('pass: basic valid password', () => {
    const errors = validatePassword('password1', { level: 'basic' });
    assert.strictEqual(errors.length, 0);
  });

  test('pass: medium valid password', () => {
    const errors = validatePassword('Password1', { level: 'medium' });
    assert.strictEqual(errors.length, 0);
  });

  test('pass: strong valid password', () => {
    const errors = validatePassword('Password1!', { level: 'strong' });
    assert.strictEqual(errors.length, 0);
  });

  test('case insensitive login match', () => {
    const errors = validatePassword('Admin', { level: 'basic', login: 'admin' });
    assert.ok(errors.some(e => e.includes('совпадать с логином')));
    const errors2 = validatePassword('ADMIN', { level: 'basic', login: 'admin' });
    assert.ok(errors2.some(e => e.includes('совпадать с логином')));
  });
});

describe('isStrongEnough', () => {
  test('true если пароль валиден', () => {
    assert.strictEqual(isStrongEnough('Password1', { level: 'medium' }), true);
    assert.strictEqual(isStrongEnough('Password1!', { level: 'strong' }), true);
  });

  test('false если пароль не валиден', () => {
    assert.strictEqual(isStrongEnough('short', { level: 'medium' }), false);
    assert.strictEqual(isStrongEnough('password1', { level: 'medium' }), false);
    assert.strictEqual(isStrongEnough('Password1', { level: 'strong' }), false);
  });
});

describe('getPasswordRequirements', () => {
  test('basic возвращает length + letter + digit', () => {
    const items = getPasswordRequirements({ level: 'basic' });
    const keys = items.map(i => i.key);
    assert.ok(keys.includes('length'));
    assert.ok(keys.includes('letter'));
    assert.ok(keys.includes('digit'));
    assert.ok(!keys.includes('upper'));
    assert.ok(!keys.includes('special'));
  });

  test('strong возвращает все требования', () => {
    const items = getPasswordRequirements({ level: 'strong' });
    const keys = items.map(i => i.key);
    assert.ok(keys.includes('length'));
    assert.ok(keys.includes('letter'));
    assert.ok(keys.includes('digit'));
    assert.ok(keys.includes('upper'));
    assert.ok(keys.includes('special'));
  });
});

describe('resolveRules', () => {
  test('basic уровень', () => {
    const { rules } = resolveRules({ level: 'basic' });
    assert.strictEqual(rules.minLength, 8);
    assert.strictEqual(rules.requireLetter, true);
    assert.strictEqual(rules.requireDigit, true);
    assert.strictEqual(rules.requireUpper, false);
    assert.strictEqual(rules.requireSpecial, false);
  });

  test('medium уровень', () => {
    const { rules } = resolveRules({ level: 'medium' });
    assert.strictEqual(rules.minLength, 8);
    assert.strictEqual(rules.requireUpper, true);
  });

  test('strong уровень', () => {
    const { rules } = resolveRules({ level: 'strong' });
    assert.strictEqual(rules.minLength, 10);
    assert.strictEqual(rules.requireSpecial, true);
  });

  test('overrides minLength', () => {
    const { rules } = resolveRules({ minLength: 12 });
    assert.strictEqual(rules.minLength, 12);
  });
});

describe('randomNumericPassword', () => {
  test('возвращает строку из цифр', () => {
    const pwd = randomNumericPassword(8);
    assert.strictEqual(typeof pwd, 'string');
    assert.strictEqual(pwd.length, 8);
    assert.ok(/^[0-9]+$/.test(pwd));
  });

  test('разные длины', () => {
    assert.strictEqual(randomNumericPassword(4).length, 4);
    assert.strictEqual(randomNumericPassword(8).length, 8);
    assert.strictEqual(randomNumericPassword(12).length, 12);
  });

  test('по умолчанию 8 символов', () => {
    const pwd = randomNumericPassword();
    assert.strictEqual(pwd.length, 8);
  });
});

describe('MIN_LENGTH', () => {
  test('равен medium minLength по умолчанию', () => {
    assert.strictEqual(MIN_LENGTH, 8);
  });
});
