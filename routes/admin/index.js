/**
 * @file Реестр маршрутов админки.
 * @module routes/admin/index
 */
'use strict';
const express = require('express');
const router = express.Router();
const { adminIpWhitelist } = require('../../middleware/ip-whitelist');
const { adminRateLimit } = require('../../middleware/rateLimit');

router.use(adminRateLimit());

router.use(adminIpWhitelist);

router.use(require('./home'));
router.use(require('./account'));
router.use(require('./people'));
router.use(require('./groups'));
router.use(require('./content'));
router.use(require('./works'));
router.use(require('./messages'));
router.use(require('./settings'));
router.use(require('./system'));
router.use(require('./import-export'));
router.use(require('./import'));
router.use(require('./trash'));
router.use(require('./bulk'));
router.use(require('./detail'));

module.exports = router;
