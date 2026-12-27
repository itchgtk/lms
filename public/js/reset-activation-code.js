/**
 * @file Сброс кода активации студента.
 * @module public/js/reset-activation-code
 */
(() => {
  'use strict';
  const modal = document.getElementById('resetActivationCodeModal');
  if (!modal) return;
  const nameEl = document.getElementById('racStudentName');
  const codeEl = document.getElementById('racCode');
  const copyBtn = document.getElementById('racCopy');
  const closeBtn = document.getElementById('racClose');
  const backdrop = modal.querySelector('.modal-backdrop');

  function openModal(displayName, newCode) {
    if (nameEl) nameEl.textContent = displayName || '';
    if (codeEl) codeEl.textContent = newCode || '';
    modal.hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(() => closeBtn && closeBtn.focus(), 50);
  }

  function closeModal() {
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    if (nameEl) nameEl.textContent = '';
    if (codeEl) codeEl.textContent = '';
    if (copyBtn) copyBtn.textContent = 'Копировать';
  }

  document.querySelectorAll('.reset-activation-code-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const explicitUrl = btn.dataset.url;
      const studentId = btn.dataset.studentId;
      const groupId = btn.dataset.groupId;
      const displayName = btn.dataset.userName
        || btn.dataset.studentName
        || 'пользователю';
      let url;
      if (explicitUrl) {
        url = explicitUrl;
      } else if (studentId && groupId) {
        url = `/g/${groupId}/students/${studentId}/reset-activation-code`;
      } else {
        return;
      }
      const ok = await window.confirmAsync(
        `Сбросить код активации ${displayName}?\n\n` +
        `Старый код перестанет работать. Новый код будет показан один раз.`
      );
      if (!ok) return;
      btn.disabled = true;
      const originalText = btn.textContent;
      btn.textContent = 'Сброс…';
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
        });
        let data = {};
        try { data = await res.json(); } catch { /* ignore */ }
        if (!res.ok || data.ok === false) {
          throw new Error(
            (data && (data.message || data.error))
            || `Ошибка ${res.status}`
          );
        }
        if (!data.newCode) throw new Error('Сервер не вернул код.');
        openModal(displayName, data.newCode);
      } catch (e) {
        console.error('reset-activation-code error:', e);
        alert('Не удалось сбросить код: ' + (e.message || 'неизвестная ошибка'));
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    });
  });

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const text = (codeEl && codeEl.textContent) || '';
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const range = document.createRange();
          range.selectNodeContents(codeEl);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('copy');
          sel.removeAllRanges();
        }
        copyBtn.textContent = 'Скопировано!';
        setTimeout(() => { copyBtn.textContent = 'Копировать'; }, 1500);
      } catch (e) {
        console.error('copy error:', e);
        copyBtn.textContent = 'Не удалось';
        setTimeout(() => { copyBtn.textContent = 'Копировать'; }, 1500);
      }
    });
  }

  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (backdrop) backdrop.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) closeModal();
  });
})();
