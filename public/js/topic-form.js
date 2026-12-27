/**
 * @file Форма создания/редактирования темы.
 * @module public/js/topic-form
 */
(() => {
  'use strict';

  // ─── Данные из EJS ────────────────────────────────────────────
  var typeSel = document.getElementById('t-assignment-mode');
  var form = document.getElementById('topicForm');
  if (!typeSel || !form) return;

  // formBase и hasQuiz читаем из data-атрибутов формы (установлены в EJS).
  function getFormBase() {
    return form.dataset.formBase || '';
  }
  function getHasQuiz() {
    return form.dataset.hasQuiz === '1';
  }

  // ─── Переключение режимов формы ──────────────────────────────
  function switchMode(mode) {
    var isQuiz = mode === 'quiz';
    var isInternal = mode === 'internal';
    var isNoHw = (mode === 'none_no_hw' || isInternal || isQuiz);

    // Панели
    var selectors = [
      'data-lecture-quill',
      'data-source-url-panel',
      'data-homework-panel',
      'data-assignment-panel'
    ];
    selectors.forEach(function(sel) {
      document.querySelectorAll('[' + sel + ']').forEach(function(el) {
        el.hidden = false;
        // Применяем логику скрытия для соответствующих panel
        if (sel === 'data-lecture-quill' && (isInternal || isQuiz)) el.hidden = true;
        if (sel === 'data-source-url-panel' && (isInternal || isQuiz)) el.hidden = true;
        if (sel === 'data-homework-panel' && isNoHw) el.hidden = true;
        if (sel === 'data-assignment-panel' && !isInternal) el.hidden = true;
      });
    });

    // Панель конструктора теста
    document.querySelectorAll('[data-quiz-panel]').forEach(function(el) {
      el.hidden = !isQuiz;
    });

    // Лейблы заголовков
    document.querySelectorAll('[data-title-label]').forEach(function(el) {
      el.hidden = (el.dataset.titleLabel === 'internal') !== isInternal;
    });

    // Disable полей
    function setDisabled(id, disabled) {
      var el = document.getElementById(id);
      if (el) el.disabled = disabled;
    }
    setDisabled('t-content-url', isInternal || isQuiz);
    setDisabled('t-homework-text', isNoHw);
    setDisabled('t-homework-url', isNoHw);
    setDisabled('t-assignment-title', !isInternal);
    setDisabled('t-assignment-desc', !isInternal);
    setDisabled('t-assignment-deadline', !isInternal);

    // Обновляем action формы
    form.action = getFormBase() + ((isQuiz || getHasQuiz()) ? '?quiz=1' : '');
  }

  // ─── Drag-and-drop для карточек вопросов ──────────────────────
  var qsContainer = document.getElementById('quiz-questions');
  var dragSource = null;

  function clearDropMarks() {
    if (!qsContainer) return;
    qsContainer.querySelectorAll('.drop-above, .drop-below').forEach(function(n) {
      n.classList.remove('drop-above', 'drop-below');
    });
  }

  function renumberQuestions() {
    if (!qsContainer) return;
    Array.prototype.forEach.call(qsContainer.children, function(q, i) {
      var num = q.querySelector(':scope > .quiz-q-head > .quiz-q-num');
      if (num) num.textContent = String(i + 1) + '.';
    });
  }

  function moveBefore(target, source, above) {
    if (!source || source === target) return;
    if (above) qsContainer.insertBefore(source, target);
    else qsContainer.insertBefore(source, target.nextSibling);
    renumberQuestions();
  }

  if (qsContainer) {
    qsContainer.addEventListener('dragstart', function(e) {
      var card = e.target.closest ? e.target.closest('.quiz-q') : null;
      if (!card || !qsContainer.contains(card)) return;
      if (card.getAttribute('draggable') !== 'true') {
        e.preventDefault();
        return;
      }
      dragSource = card;
      card.classList.add('dragging');
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', '');
      } catch (err) { /* ignore */ }
    });

    qsContainer.addEventListener('dragover', function(e) {
      if (!dragSource) return;
      var card = e.target.closest ? e.target.closest('.quiz-q') : null;
      if (!card || card === dragSource || !qsContainer.contains(card)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
      var rect = card.getBoundingClientRect();
      var above = (e.clientY - rect.top) < rect.height / 2;
      clearDropMarks();
      card.classList.add(above ? 'drop-above' : 'drop-below');
    });

    qsContainer.addEventListener('drop', function(e) {
      if (!dragSource) return;
      var card = e.target.closest ? e.target.closest('.quiz-q') : null;
      if (!card || card === dragSource || !qsContainer.contains(card)) return;
      e.preventDefault();
      var rect = card.getBoundingClientRect();
      var above = (e.clientY - rect.top) < rect.height / 2;
      clearDropMarks();
      moveBefore(card, dragSource, above);
      dragSource = null;
    });

    qsContainer.addEventListener('dragend', function() {
      if (dragSource) dragSource.classList.remove('dragging');
      clearDropMarks();
      dragSource = null;
    });
  }

  // ─── Обработчики ──────────────────────────────────────────────
  typeSel.addEventListener('change', function() {
    switchMode(typeSel.value);
    if (window.UnsavedGuard) window.UnsavedGuard.markDirty();
  });
  switchMode(typeSel.value);

  // При отправке: если режим НЕ quiz — очищаем #quiz-questions и
  // отключаем скрытый input[name="quiz_json"], чтобы валидация
  // конструктора quiz-builder.js не блокировала отправку.
  form.addEventListener('submit', function() {
    var isQuiz = typeSel.value === 'quiz';
    var json = form.querySelector('input[name="quiz_json"]');
    if (!isQuiz) {
      var qs = document.getElementById('quiz-questions');
      if (qs) qs.innerHTML = '';
      if (json) json.disabled = true;
    } else if (json) {
      json.disabled = false;
    }
  });
})();
