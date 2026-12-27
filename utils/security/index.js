/**
 * @file Реестр утилит безопасности.
 * @module utils/security/index
 */
'use strict';

// Пространства имён, а не spread: password-policy и random-password оба
// отдают генераторы паролей, плоский экспорт затёр бы один другим.
module.exports = {
  activation: require('./activation'),
  chatPermissions: require('./chat-permissions'),
  loginValidation: require('./login-validation'),
  passwordHash: require('./password-hash'),
  passwordPolicy: require('./password-policy'),
  randomPassword: require('./random-password'),
  validation: require('./validation'),
};