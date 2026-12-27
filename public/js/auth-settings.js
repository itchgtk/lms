/**
 * @file Связка переключателей регистрации в админке.
 * - Email → автоматически включает подтверждение
 * - Номер студенческого → подтверждение опционально
 * @module public/js/auth-settings
 */
'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const radioStudentId = document.getElementById('loginTypeStudentId');
  const radioEmail = document.getElementById('loginTypeEmail');
  const checkboxApproval = document.getElementById('registrationNeedsApproval');
  const hintApproval = document.getElementById('approvalHint');

  if (!radioStudentId || !radioEmail || !checkboxApproval || !hintApproval) return;

  const HINTS = {
    student_id: `
      <strong>Номер студенческого + подтверждение:</strong> студент заполняет ФИО → заявка → одобрение.<br>
      <strong>Номер студенческого без подтверждения:</strong> pre-registered по коду активации.
    `,
    email: `
      <strong>Email:</strong> всегда с подтверждением (независимо от переключателя).<br>
      При импорте с email — студент получает пароль и может войти сразу.
    `,
  };

  function update() {
    const isEmail = radioEmail.checked;

    // Email → всегда с подтверждением
    if (isEmail && !checkboxApproval.checked) {
      checkboxApproval.checked = true;
      checkboxApproval.dispatchEvent(new Event('change'));
      return;
    }

    // Обновляем подсказку
    hintApproval.innerHTML = isEmail ? HINTS.email : HINTS.student_id;
  }

  radioStudentId.addEventListener('change', update);
  radioEmail.addEventListener('change', update);
  checkboxApproval.addEventListener('change', () => {
    // При ручном снятии галочки при email — возвращаем
    if (radioEmail.checked && !checkboxApproval.checked) {
      checkboxApproval.checked = true;
    }
  });

  // Инициализация
  update();
});
