import { api, modal, esc } from './common.js';

/** Forced password change for a temporary password. Resolves after success. */
export function forcePasswordChange() {
  return new Promise((resolve) => {
    modal(`
      <h2>בחירת סיסמה אישית</h2>
      <p class="muted">הסיסמה שקיבלת היא זמנית. יש לבחור סיסמה חדשה (לפחות 8 תווים).</p>
      <div class="alert hidden" id="pw-err"></div>
      <form id="pw-form">
        <div class="field"><label for="pw-cur">סיסמה זמנית</label><input class="input" id="pw-cur" type="password" dir="ltr" autocomplete="current-password" required></div>
        <div class="field"><label for="pw-new">סיסמה חדשה</label><input class="input" id="pw-new" type="password" dir="ltr" autocomplete="new-password" minlength="8" required></div>
        <div class="field"><label for="pw-new2">אימות סיסמה חדשה</label><input class="input" id="pw-new2" type="password" dir="ltr" autocomplete="new-password" required></div>
        <button class="btn teal block">שמירה</button>
      </form>`, {
      onMount: (m, close) => {
        m.querySelector('#pw-form').onsubmit = async (e) => {
          e.preventDefault();
          const errEl = m.querySelector('#pw-err');
          const cur = m.querySelector('#pw-cur').value, n1 = m.querySelector('#pw-new').value, n2 = m.querySelector('#pw-new2').value;
          const fail = (t) => { errEl.innerHTML = esc(t); errEl.classList.remove('hidden'); };
          if (n1.length < 8) return fail('הסיסמה החדשה חייבת להכיל לפחות 8 תווים');
          if (n1 !== n2) return fail('הסיסמאות אינן תואמות');
          try {
            await api('/auth/change-password', { method: 'POST', body: { currentPassword: cur, newPassword: n1 } });
            close(); resolve();
          } catch (ex) { fail(ex.message); }
        };
      },
      locked: true,
    });
  });
}
