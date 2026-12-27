/**
 * @file Подтверждение отвязки групп от предмета.
 * @module public/js/subject-groups-confirm
 */
(function () {
  'use strict';
  var form = document.getElementById('groupsForm');
  if (!form) return;
  var saveBtn = document.getElementById('groupsSaveBtn');

  // При сабмите проверяем снятые галочки: были привязаны (data-initial=1),
  // а сейчас не отмечены. Показываем детальное предупреждение.
  form.addEventListener('submit', async function (e) {
    if (form.dataset.confirmed === '1') return;
    var unchecked = [];
    form.querySelectorAll('input[name="group_ids"][data-initial="1"]').forEach(function (cb) {
      if (!cb.checked) {
        unchecked.push(cb.dataset.groupName || cb.value);
      }
    });
    if (unchecked.length === 0) return;
    e.preventDefault();
    var list = unchecked.join(', ');
    var msg = 'Предмет будет отвязан от ' + unchecked.length + ' '
      + (unchecked.length === 1 ? 'группы' : 'групп') + ': ' + list + '.\n\n'
      + 'Их содержимое станет readonly: студенты смогут смотреть темы и работы, '
      + 'но не смогут сдавать новые или писать в чат. История сохранится.\n\n'
      + 'Чтобы вернуть группу, отметьте её галочкой снова и сохраните.\n\n'
      + 'Продолжить?';
    var ok = await window.confirmAsync(msg, {
      title: 'Отвязать группы от предмета?',
      okText: 'Отвязать',
      okClass: 'warning',
    });
    if (!ok) return;
    form.dataset.confirmed = '1';
    form.requestSubmit();
  });
})();
