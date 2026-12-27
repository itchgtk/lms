'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  pickStr, pickStrOrNull,
  pickInt, pickIntOr, pickIntRange,
  pickIds, pickBool, requireFields,
} = require('../routes/shared/form');

describe('pickStr', () => {
  test('обрезает строку до max символов (дефолт 200)', () => {
    const long = 'a'.repeat(300);
    assert.strictEqual(pickStr(long).length, 200);
    assert.strictEqual(pickStr(long, 100).length, 100);
  });

  test('trim и пустые строки', () => {
    assert.strictEqual(pickStr('  hello  '), 'hello');
    assert.strictEqual(pickStr('   '), '');
  });

  test('null/undefined → пустая строка', () => {
    assert.strictEqual(pickStr(null), '');
    assert.strictEqual(pickStr(undefined), '');
    assert.strictEqual(pickStr(null, 50), '');
  });

  test('преобразует в строку', () => {
    assert.strictEqual(pickStr(42), '42');
    assert.strictEqual(pickStr(false), 'false');
  });
});

describe('pickStrOrNull', () => {
  test('возвращает trimmed строку', () => {
    assert.strictEqual(pickStrOrNull('hello'), 'hello');
    assert.strictEqual(pickStrOrNull('  hello  '), 'hello');
  });

  test('возвращает null для пустых строк', () => {
    assert.strictEqual(pickStrOrNull(''), null);
    assert.strictEqual(pickStrOrNull('   '), null);
    assert.strictEqual(pickStrOrNull(null), null);
    assert.strictEqual(pickStrOrNull(undefined), null);
  });
});

describe('pickInt', () => {
  test('возвращает положительное целое', () => {
    assert.strictEqual(pickInt(1), 1);
    assert.strictEqual(pickInt('42'), 42);
    assert.strictEqual(pickInt(999999), 999999);
  });

  test('возвращает null для невалидных', () => {
    assert.strictEqual(pickInt(0), null);
    assert.strictEqual(pickInt(-1), null);
    assert.strictEqual(pickInt(''), null);
    assert.strictEqual(pickInt(null), null);
    assert.strictEqual(pickInt('abc'), null);
    assert.strictEqual(pickInt(3.14), null);
  });
});

describe('pickIntOr', () => {
  test('возвращает fallback если pickInt вернул null', () => {
    assert.strictEqual(pickIntOr(0, 10), 10);
    assert.strictEqual(pickIntOr(null, 5), 5);
    assert.strictEqual(pickIntOr('', 7), 7);
    assert.strictEqual(pickIntOr('abc', 3), 3);
  });

  test('возвращает значение если pickInt валиден', () => {
    assert.strictEqual(pickIntOr(42, 10), 42);
    assert.strictEqual(pickIntOr('100', 5), 100);
  });
});

describe('pickIntRange', () => {
  test('возвращает значение в диапазоне', () => {
    assert.strictEqual(pickIntRange(5, 1, 10, 0), 5);
    assert.strictEqual(pickIntRange('7', 1, 10, 0), 7);
  });

  test('возвращает min если значение меньше', () => {
    assert.strictEqual(pickIntRange(0, 1, 10, 0), 1);
    assert.strictEqual(pickIntRange(-5, 1, 10, 0), 1);
  });

  test('возвращает max если значение больше', () => {
    assert.strictEqual(pickIntRange(11, 1, 10, 0), 10);
    assert.strictEqual(pickIntRange(999, 1, 10, 0), 10);
  });

  test('возвращает fallback для не-чисел', () => {
    assert.strictEqual(pickIntRange('abc', 1, 10, 1), 1);
    assert.strictEqual(pickIntRange(null, 1, 10, 1), 1);
    assert.strictEqual(pickIntRange(NaN, 1, 10, 1), 1);
  });

  test('допускает 0 если min=0', () => {
    assert.strictEqual(pickIntRange(0, 0, 10, 5), 0);
  });

  test('обрезает дробные числа', () => {
    assert.strictEqual(pickIntRange(5.9, 1, 10, 0), 5);
    assert.strictEqual(pickIntRange(5.1, 1, 10, 0), 5);
  });
});

describe('pickIds', () => {
  test('фильтрует массив id', () => {
    assert.deepStrictEqual(pickIds([1, 2, 3]), [1, 2, 3]);
    assert.deepStrictEqual(pickIds([0, -1, 3]), [3]);
    assert.deepStrictEqual(pickIds([1, 'abc', 3]), [1, 3]);
  });

  test('обрабатывает одиночное значение', () => {
    assert.deepStrictEqual(pickIds(42), [42]);
    assert.deepStrictEqual(pickIds('10'), [10]);
  });

  test('возвращает пустой массив для null/undefined/пустой строки', () => {
    assert.deepStrictEqual(pickIds(null), []);
    assert.deepStrictEqual(pickIds(undefined), []);
    assert.deepStrictEqual(pickIds(''), []);
  });
});

describe('pickBool', () => {
  test('возвращает true для валидных значений', () => {
    assert.strictEqual(pickBool('1'), true);
    assert.strictEqual(pickBool('true'), true);
    assert.strictEqual(pickBool(true), true);
  });

  test('возвращает false для остальных', () => {
    assert.strictEqual(pickBool('0'), false);
    assert.strictEqual(pickBool('false'), false);
    assert.strictEqual(pickBool('yes'), false);
    assert.strictEqual(pickBool(1), false);
    assert.strictEqual(pickBool(null), false);
    assert.strictEqual(pickBool(undefined), false);
  });
});

describe('requireFields', () => {
  test('возвращает null если все поля заполнены', () => {
    const result = requireFields({ name: 'Ivan', age: '25' }, ['name', 'age']);
    assert.strictEqual(result, null);
  });

  test('возвращает имя первого пустого поля', () => {
    assert.strictEqual(requireFields({ name: 'Ivan', age: '' }, ['name', 'age']), 'age');
    assert.strictEqual(requireFields({ name: '', age: '25' }, ['name', 'age']), 'name');
    assert.strictEqual(requireFields({ name: null, age: '25' }, ['name', 'age']), 'name');
    assert.strictEqual(requireFields({ name: '   ', age: '25' }, ['name', 'age']), 'name');
  });

  test('обрабатывает отсутствующие поля', () => {
    assert.strictEqual(requireFields({}, ['name']), 'name');
    assert.strictEqual(requireFields({ age: '25' }, ['name', 'age']), 'name');
  });
});
