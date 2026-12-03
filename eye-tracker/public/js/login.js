'use strict';
(function () {
  const { api } = window.ReadingApp;
  const form = document.getElementById('login');
  const msg = document.getElementById('msg');

  // Already signed in: go straight to the list.
  api.get('/api/me', { noRedirect: true }).then(() => { location.href = '/children.html'; }, () => {});

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    msg.hidden = true;
    try {
      await api.post('/api/login', {
        email: document.getElementById('email').value,
        password: document.getElementById('password').value,
      }, { noRedirect: true });
      location.href = '/children.html';
    } catch (err) {
      if (err.status === 401) msg.textContent = '이메일 또는 비밀번호가 맞지 않아요.';
      else if (err.status === 429) msg.textContent = '시도가 너무 많아요. 잠시 뒤 다시 해 주세요.';
      else msg.textContent = err.message;
      msg.hidden = false;
    }
  });
})();
