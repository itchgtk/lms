/**
 * @file Реестр маршрутов преподавателя.
 * @module routes/teacher/index
 */
'use strict';
const express = require('express');
const router = express.Router();

router.use(require('./home'));
router.use(require('./people'));
router.use(require('./quiz'));
router.use(require('./quiz-results'));
router.use(require('./content'));
router.use(require('./works'));
router.use(require('./messages'));
router.use('/meetings', require('./meetings'));
router.use(require('./trash'));
router.use(require('./my-files'));

module.exports = router;