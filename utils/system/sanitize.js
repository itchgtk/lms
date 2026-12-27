/**
 * @file Санитизация HTML из редактора и plain text → HTML.
 * @module utils/system/sanitize
 */
'use strict';
const sanitize = require('sanitize-html');

const ALIGN = [/^(left|right|center|justify)$/];
const COLOR = [/^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i];
const LENGTH = [/^\d{1,4}(px|%)$/];

// Классы Quill (ql-align-*, ql-indent-*, ql-font-*, ql-size-*).
const QL_CLASS = [/^ql-[a-z0-9-]+$/];

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'div', 'span',
  'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sub', 'sup',
  'blockquote', 'pre', 'code',
  'h1', 'h2', 'h3', 'h4',
  'ul', 'ol', 'li',
  'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
];

const CELL_ATTRS = ['class', 'style', 'colspan', 'rowspan'];

// Разрешённые пути для img — только локальные загрузчики.
const LOCAL_IMG_RE = /^(\/uploads\/|\/support\/image\/|data:image\/)/;

const OPTIONS = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height', 'class', 'style'],
    p: ['class', 'style'],
    div: ['class', 'style'],
    span: ['class', 'style'],
    h1: ['class', 'style'], h2: ['class', 'style'],
    h3: ['class', 'style'], h4: ['class', 'style'],
    li: ['class', 'style'],
    ol: ['class', 'style'], ul: ['class', 'style'],
    blockquote: ['class', 'style'],
    table: ['class', 'style'],
    td: CELL_ATTRS, th: CELL_ATTRS, tr: CELL_ATTRS,
    thead: CELL_ATTRS, tbody: CELL_ATTRS, tfoot: CELL_ATTRS,
  },
  allowedStyles: {
    '*': {
      color: COLOR,
      'background-color': COLOR,
      'text-align': ALIGN,
      'font-weight': [/^(normal|bold|[1-9]00)$/],
      'font-style': [/^(normal|italic)$/],
      'text-decoration': [/^(none|underline|line-through)$/],
      'font-size': LENGTH,
      width: LENGTH,
      height: LENGTH,
      'padding-left': LENGTH,
    },
  },
  allowedClasses: { '*': QL_CLASS },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https'] },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  enforceHtmlBoundary: true,
  transformTags: {
    a: (tagName, attribs) => ({
      tagName: 'a',
      attribs: { ...attribs, rel: 'noopener noreferrer' },
    }),
    img: (tagName, attribs) => {
      // Удаляем img с внешних доменов.
      if (!LOCAL_IMG_RE.test(attribs.src || '')) {
        return { tagName: null };
      }
      return { tagName: 'img', attribs };
    },
  },
};

/** HTML из редактора → безопасный HTML. */
function sanitizeHtml(html) {
  if (html == null || typeof html !== 'string') return '';
  return sanitize(html, OPTIONS);
}

const ESCAPE_MAP = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ESCAPE_MAP[c]);
}

/** Plain text → HTML с <br> между строками. */
function textToHtml(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return '';
  const lines = s.split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean);
  const escaped = lines.map((l) => escapeHtml(l)).join('<br>');
  return `<p>${escaped}</p>`;
}

/** Удалить все HTML-теги, оставив текст. */
function stripHtml(html) {
  if (html == null || typeof html !== 'string') return '';
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

module.exports = { sanitizeHtml, textToHtml, escapeHtml, stripHtml };
