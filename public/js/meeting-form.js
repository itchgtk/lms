/**
 * @file Логика переключения режимов создания встречи.
 * @module public/js/meeting-form
 */
'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const radios = document.querySelectorAll('input[name="mode"]');
  const fieldsGroup = document.getElementById('fieldsGroup');
  const fieldsAll = document.getElementById('fieldsAll');
  const fieldsBroadcast = document.getElementById('fieldsBroadcast');
  const groupSelect = document.getElementById('group_id');
  const subjectSelect = document.getElementById('subject_id');
  const titleGroup = document.getElementById('titleGroup');
  const titleAll = document.getElementById('titleAll');
  const titleBroadcast = document.getElementById('titleBroadcast');
  const titleHidden = document.getElementById('titleHidden');
  const noModeHint = document.getElementById('noModeHint');
  const settingsSection = document.getElementById('settingsSection');

  // Предзаполнение из URL-параметра
  const urlParams = new URLSearchParams(window.location.search);
  const urlGroup = urlParams.get('group');
  const urlMode = urlParams.get('mode');

  if (urlMode) {
    setMode(urlMode);
  }

  if (urlMode === 'group' && subjectSelect) {
    // Для предмета — выбираем первый предмет из списка.
    const firstOpt = subjectSelect.options[1];
    if (firstOpt) {
      firstOpt.selected = true;
      syncVisible(firstOpt.textContent);
    }
  } else if (urlMode === 'all' && urlGroup && groupSelect) {
    const opt = groupSelect.querySelector(`option[value="${urlGroup}"]`);
    if (opt) {
      opt.selected = true;
      syncVisible(opt.textContent);
    }
  }

  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      setMode(radio.value);
    });
  });

  // Инициализация режима при загрузке страницы
  const checkedRadio = document.querySelector('input[name="mode"]:checked');
  if (checkedRadio) {
    setMode(checkedRadio.value);
  } else {
    setMode('all');
  }

  if (subjectSelect) {
    subjectSelect.addEventListener('change', () => {
      const opt = subjectSelect.options[subjectSelect.selectedIndex];
      if (opt && opt.value) {
        syncVisible(opt.textContent);
      } else {
        syncVisible('');
      }
    });
  }

  if (groupSelect) {
    groupSelect.addEventListener('change', () => {
      const opt = groupSelect.options[groupSelect.selectedIndex];
      if (opt && opt.value) {
        syncVisible(opt.textContent);
      } else {
        syncVisible('');
      }
    });
  }

  // Синхронизация ввода: любое видимое поле обновляет hidden
  const allTitleInputs = [titleGroup, titleAll, titleBroadcast].filter(Boolean);
  allTitleInputs.forEach((input) => {
    input.addEventListener('input', () => {
      syncHidden(input.value);
    });
  });

  function syncHidden(value) {
    if (titleHidden) titleHidden.value = value;
  }

  function syncVisible(value) {
    if (titleGroup) titleGroup.value = value;
    if (titleAll) titleAll.value = value;
    if (titleBroadcast) titleBroadcast.value = value;
    syncHidden(value);
  }

  function setMode(mode) {
    // Скрыть подсказку
    if (noModeHint) noModeHint.style.display = 'none';
    // Показать настройки
    if (settingsSection) settingsSection.style.display = 'block';

    if (fieldsGroup) fieldsGroup.classList.remove('active');
    if (fieldsAll) fieldsAll.classList.remove('active');
    if (fieldsBroadcast) fieldsBroadcast.classList.remove('active');

    switch (mode) {
      case 'group':
        if (fieldsGroup) fieldsGroup.classList.add('active');
        if (subjectSelect) subjectSelect.setAttribute('required', 'required');
        if (groupSelect) groupSelect.removeAttribute('required');
        break;
      case 'broadcast':
        if (fieldsBroadcast) fieldsBroadcast.classList.add('active');
        if (subjectSelect) subjectSelect.removeAttribute('required');
        if (groupSelect) groupSelect.removeAttribute('required');
        break;
      case 'all':
      default:
        if (fieldsAll) fieldsAll.classList.add('active');
        if (groupSelect) groupSelect.setAttribute('required', 'required');
        if (subjectSelect) subjectSelect.removeAttribute('required');
        break;
    }
  }
});
