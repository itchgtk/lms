/**
 * @file Копирование ссылок на странице встреч преподавателя.
 * @module public/js/meetings-copy
 */
'use strict';

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const url = btn.getAttribute('data-copy');
      navigator.clipboard.writeText(url).then(() => {
        btn.textContent = '✓ Скопировано';
        setTimeout(() => { btn.textContent = 'Копировать'; }, 1500);
      });
    });
  });
});
