/**
 * @file Content-Security-Policy: установка заголовка CSP per-request.
 * @module middleware/csp
 */
'use strict';

function buildCsp() {
  const directives = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'"]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['font-src', ["'self'", 'data:']],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['connect-src', ["'self'"]],
    ['worker-src', ["'self'", 'blob:']],
    ['frame-src', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
    ['form-action', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['manifest-src', ["'self'"]],
  ];
  return directives.map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}
module.exports = function csp(req, res, next) {
  try {
    res.setHeader('Content-Security-Policy', buildCsp());
  } catch (e) {
    console.error('[csp] build failed:', e.message);
  }
  next();
};