/**
 * @file Реестр утилит тестирования.
 * @module utils/quiz/index
 */
'use strict';

// Пространства имён, а не spread: у модулей пересекаются имена
// (loadQuestions/parse* и т.п.), плоский экспорт их бы затёр.
module.exports = {
  core: require('./quiz'),
  repo: require('./quiz-repo'),
  storage: require('./quiz-storage'),
  submit: require('./quiz-submit'),
  view: require('./quiz-view'),
};