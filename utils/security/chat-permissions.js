/**
 * @file Проверки прав на удаление сообщений в чатах.
 * @module utils/security/chat-permissions
 */
'use strict';

/**
 * Проверяет, может ли actor удалить сообщение submission.
 * @param {object} msg
 * @param {string} actorType — 'student' | 'teacher'
 * @param {number} actorId
 * @returns {boolean}
 */
function canDeleteSubmissionMessage(msg, actorType, actorId) {
  if (!msg) return false;
  // Преподаватель может удалить любое своё сообщение
  if (actorType === 'teacher' && msg.sender_type === 'teacher' && msg.sender_id === actorId) {
    return true;
  }
  // Студент может удалить своё сообщение
  if (actorType === 'student' && msg.sender_type === 'student' && msg.sender_id === actorId) {
    return true;
  }
  return false;
}

/**
 * Проверяет, может ли actor удалить сообщение group chat.
 * @param {object} msg
 * @param {string} actorType — 'student' | 'teacher'
 * @param {number} actorId
 * @returns {boolean}
 */
function canDeleteGroupMessage(msg, actorType, actorId) {
  if (!msg) return false;
  // Автор может удалить своё сообщение
  if (msg.sender_type === actorType && msg.sender_id === actorId) {
    return true;
  }
  return false;
}

/**
 * Проверяет, может ли actor удалить сообщение support chat.
 * @param {object} msg
 * @param {string} actorType — 'user' | 'admin'
 * @param {number} actorId
 * @returns {boolean}
 */
function canDeleteSupportMessage(msg, actorType, actorId) {
  if (!msg) return false;
  // Автор может удалить своё сообщение
  if (msg.sender_type === actorType && msg.sender_id === actorId) {
    return true;
  }
  return false;
}

module.exports = {
  canDeleteSubmissionMessage,
  canDeleteGroupMessage,
  canDeleteSupportMessage,
};
