'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const authz = require('../routes/shared/authz');

const {
  isAdmin, isTeacher, isStudent, currentRole,
  canAccessProtectedContent,
  isOwnerStudent, isAddresseeTeacher,
} = authz;

describe('isAdmin', () => {
  test('true если adminId в сессии', () => {
    assert.strictEqual(isAdmin({ session: { adminId: 1 } }), true);
    assert.strictEqual(isAdmin({ session: { adminId: 999 } }), true);
  });

  test('false если adminId отсутствует', () => {
    assert.strictEqual(isAdmin({ session: {} }), false);
    assert.strictEqual(isAdmin({ session: { teacherId: 1 } }), false);
    assert.strictEqual(isAdmin({ session: { studentId: 1 } }), false);
    assert.strictEqual(isAdmin({ session: null }), false);
    assert.strictEqual(isAdmin({}), false);
  });
});

describe('isTeacher', () => {
  test('true если teacherId в сессии', () => {
    assert.strictEqual(isTeacher({ session: { teacherId: 1 } }), true);
  });

  test('false если teacherId отсутствует', () => {
    assert.strictEqual(isTeacher({ session: {} }), false);
    assert.strictEqual(isTeacher({ session: { adminId: 1 } }), false);
    assert.strictEqual(isTeacher({ session: null }), false);
    assert.strictEqual(isTeacher({}), false);
  });
});

describe('isStudent', () => {
  test('true если studentId в сессии', () => {
    assert.strictEqual(isStudent({ session: { studentId: 1 } }), true);
  });

  test('false если studentId отсутствует', () => {
    assert.strictEqual(isStudent({ session: {} }), false);
    assert.strictEqual(isStudent({ session: { adminId: 1 } }), false);
    assert.strictEqual(isStudent({ session: null }), false);
    assert.strictEqual(isStudent({}), false);
  });
});

describe('currentRole', () => {
  test('возвращает admin', () => {
    assert.strictEqual(currentRole({ session: { adminId: 1 } }), 'admin');
  });

  test('возвращает teacher', () => {
    assert.strictEqual(currentRole({ session: { teacherId: 1 } }), 'teacher');
  });

  test('возвращает student', () => {
    assert.strictEqual(currentRole({ session: { studentId: 1 } }), 'student');
  });

  test('возвращает guest если нет сессии', () => {
    assert.strictEqual(currentRole({ session: {} }), 'guest');
    assert.strictEqual(currentRole({}), 'guest');
  });

  test('admin приоритетнее teacher и student', () => {
    const req = { session: { adminId: 1, teacherId: 2, studentId: 3 } };
    assert.strictEqual(currentRole(req), 'admin');
  });

  test('teacher приоритетнее student', () => {
    const req = { session: { teacherId: 2, studentId: 3 } };
    assert.strictEqual(currentRole(req), 'teacher');
  });
});

describe('canAccessProtectedContent', () => {
  test('admin всегда может', () => {
    assert.strictEqual(canAccessProtectedContent({ session: { adminId: 1 } }), true);
  });

  test('teacher может если currentTeacher активен', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { teacherId: 1 },
      currentTeacher: { deleted_at: null, status: 'active', must_change_password: 0 },
    }), true);
  });

  test('teacher НЕ может если deleted_at', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { teacherId: 1 },
      currentTeacher: { deleted_at: new Date(), status: 'active' },
    }), false);
  });

  test('teacher НЕ может если status !== active', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { teacherId: 1 },
      currentTeacher: { deleted_at: null, status: 'finished' },
    }), false);
  });

  test('teacher НЕ может если must_change_password', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { teacherId: 1 },
      currentTeacher: { deleted_at: null, status: 'active', must_change_password: 1 },
    }), false);
  });

  test('student может если approved и активен', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: {
        deleted_at: null, account_status: 'active', application_status: 'approved',
        group_deleted_at: null, approved_at: new Date(), must_change_password: 0,
      },
    }), true);
  });

  test('student НЕ может если deleted_at', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: { deleted_at: new Date() },
    }), false);
  });

  test('student НЕ может если application_status rejected', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: { account_status: 'active', application_status: 'rejected' },
    }), false);
  });

  test('student НЕ может если group_deleted_at', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: { group_deleted_at: new Date() },
    }), false);
  });

  test('student НЕ может если не approved', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: { approved_at: null },
    }), false);
  });

  test('student НЕ может если must_change_password', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: {
        deleted_at: null, account_status: 'active', application_status: 'approved',
        group_deleted_at: null, approved_at: new Date(), must_change_password: 1,
      },
    }), false);
  });

  test('guest не может', () => {
    assert.strictEqual(canAccessProtectedContent({ session: {} }), false);
    assert.strictEqual(canAccessProtectedContent({}), false);
  });

  test('teacher без currentTeacher не может', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { teacherId: 1 },
      currentTeacher: null,
    }), false);
  });

  test('student без currentStudent не может', () => {
    assert.strictEqual(canAccessProtectedContent({
      session: { studentId: 1 },
      currentStudent: null,
    }), false);
  });
});

describe('isOwnerStudent', () => {
  test('true если студент владелец', () => {
    const req = { session: { studentId: 42 } };
    const sub = { student_id: 42 };
    assert.strictEqual(isOwnerStudent(req, sub), true);
  });

  test('false если studentId не совпадает', () => {
    const req = { session: { studentId: 1 } };
    const sub = { student_id: 2 };
    assert.strictEqual(isOwnerStudent(req, sub), false);
  });

  test('false если не студент', () => {
    const req = { session: { teacherId: 1 } };
    const sub = { student_id: 1 };
    assert.strictEqual(isOwnerStudent(req, sub), false);
  });
});

describe('isAddresseeTeacher', () => {
  test('true если преподаватель адресат', () => {
    const req = { session: { teacherId: 42 } };
    const sub = { teacher_id: 42 };
    assert.strictEqual(isAddresseeTeacher(req, sub), true);
  });

  test('false если teacherId не совпадает', () => {
    const req = { session: { teacherId: 1 } };
    const sub = { teacher_id: 2 };
    assert.strictEqual(isAddresseeTeacher(req, sub), false);
  });

  test('false если не преподаватель', () => {
    const req = { session: { studentId: 1 } };
    const sub = { teacher_id: 1 };
    assert.strictEqual(isAddresseeTeacher(req, sub), false);
  });
});
