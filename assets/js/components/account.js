/* User accounts (Connect-style): nickname (the "handle" in code and API) + password on any device,
   one-time invite codes to register, admin-issued reset codes for forgotten passwords. Accounts are
   regular users or admins; admins can issue invite and reset codes and change other accounts' type.
   Guests can use the whole player. Session: token + account summary in localStorage, restored with
   whoAmI on load. A new code is shown once in the code dialog, with a Share message holding a link:
   ?invite=<code> opens Register, ?reset=<code>&handle=<nickname> opens Reset password, filled in. */
window.Account = (function () {
  const TOKEN_KEY = 'stomper:sessionToken';
  const ACCOUNT_KEY = 'stomper:account';
  const EVENT = 'stomper-session-changed';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /** Brief message next to el. The shared helper appends to <body>, which sits under an open modal
   *  dialog's top layer, so move it into the dialog (it is position: fixed, so it stays in place). */
  function brief(text, el, opts) {
    window.BriefMessage.show(text, el, opts);
    const dlg = el && el.closest('dialog[open]');
    const msgs = document.body.querySelectorAll(':scope > .brief-message');
    if (dlg && msgs.length) dlg.appendChild(msgs[msgs.length - 1]);
  }

  // ---------------------------------------------------------------- session
  function token() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }
  function account() {
    try {
      const a = JSON.parse(localStorage.getItem(ACCOUNT_KEY));
      return a && a.handle ? a : null;
    } catch { return null; }
  }
  const isSignedIn = () => !!(token() && account());
  const isAdmin = () => isSignedIn() && !!account().isAdmin;

  function changed() {
    refreshButton();
    window.dispatchEvent(new CustomEvent(EVENT, { detail: { account: isSignedIn() ? account() : null } }));
  }
  function store(tok, acct) {
    try {
      if (tok) localStorage.setItem(TOKEN_KEY, tok);
      localStorage.setItem(ACCOUNT_KEY, JSON.stringify(acct));
    } catch { /* storage unavailable: the session lasts until reload */ }
    changed();
  }
  function clearLocal() {
    try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ACCOUNT_KEY); } catch { /* ignore */ }
    changed();
  }

  /** Call an action that needs the session; a 401 means the session is gone, so drop it. */
  async function call(action, data) {
    try {
      return await window.StomperApi.post(action, Object.assign({ token: token() }, data));
    } catch (err) {
      if (err.status === 401) {
        clearLocal();
        $('accountDlg').close();
        openConnect('', 'Your session has expired. Connect again.');
      }
      throw err;
    }
  }

  async function restore() {
    if (!token()) { clearLocal(); return; }
    try {
      const r = await window.StomperApi.post('whoAmI', { token: token() });
      store(null, r.account);
    } catch (err) {
      if (err.status === 401) clearLocal(); // expired or disabled; offline keeps the stored session
    }
  }

  function signOut() {
    const tok = token();
    clearLocal();
    if (tok) window.StomperApi.post('signOut', { token: tok }).catch(() => {});
  }

  function refreshButton() {
    const a = isSignedIn() ? account() : null;
    const btn = $('accountBtn');
    const label = a ? `${a.handle} (${a.isAdmin ? 'Admin' : 'User'}): account` : 'Connect';
    btn.classList.toggle('signed-in', !!a);
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }

  // ---------------------------------------------------------------- dialogs
  function setMsg(id, text, kind) {
    const el = $(id);
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'acct-msg' + (kind ? ' ' + kind : '');
  }

  function openConnect(handle, notice) {
    setMsg('connectMsg', notice || '', notice ? 'ok' : '');
    $('connectPassword').value = '';
    if (handle) $('connectHandle').value = handle;
    $('connectDlg').showModal();
    (handle ? $('connectPassword') : $('connectHandle')).focus();
  }

  /** Never switch accounts silently: say so when someone else is connected on this device. */
  function connectedNotice(id, doing) {
    const a = isSignedIn() ? account() : null;
    setMsg(id, a ? `You are connected as ${a.handle} on this device; ${doing}.` : '');
  }

  /** code: from an invite link. Fills it in, previews what the invite is for, focuses the next empty field. */
  function openRegister(code) {
    setMsg('registerMsg', '');
    connectedNotice('registerNotice', 'registering connects you with the new account instead');
    if (code) $('registerCode').value = code;
    if (!$('registerDlg').open) $('registerDlg').showModal();
    (code ? $('registerHandle') : $('registerCode')).focus();
    if (code) previewInvite(code);
  }

  async function previewInvite(code) {
    try {
      const r = await window.StomperApi.post('previewInvite', { inviteCode: code });
      setMsg('registerMsg', `This invite is for ${r.isAdmin ? 'an Admin' : 'a User'} account. It works until ${fmtWhen(r.expiresAt)}.`, 'ok');
    } catch (err) {
      // Only a bad code is worth saying; offline (or an older server), Register still works.
      if (err.status === 404 || err.status === 429) setMsg('registerMsg', err.message, 'err');
    }
  }

  /** code: from a reset link, with the nickname; then only the new password is left to type. */
  function openReset(handle, code) {
    setMsg('resetMsg', '');
    const me = isSignedIn() ? account() : null;
    if (me && handle && me.handle === handle.toLowerCase()) setMsg('resetNotice', '');
    else connectedNotice('resetNotice', `resetting connects you as ${handle || 'that nickname'} instead`);
    if (handle) $('resetHandle').value = handle;
    if (code) $('resetCode').value = code;
    if (!$('resetDlg').open) $('resetDlg').showModal();
    (!handle ? $('resetHandle') : !code ? $('resetCode') : $('resetPassword')).focus();
  }

  /** Invite and reset links: take the code out of the address, then open the form filled in. */
  function openCodeFromLink() {
    let url;
    try { url = new URL(location.href); } catch { return; }
    const invite = (url.searchParams.get('invite') || '').trim();
    const reset = (url.searchParams.get('reset') || '').trim();
    const handle = (url.searchParams.get('handle') || '').trim();
    if (!invite && !reset) return;
    for (const k of ['invite', 'reset', 'handle']) url.searchParams.delete(k);
    try { history.replaceState(null, '', url.pathname + url.search + url.hash); } catch { /* ignore */ }
    if (reset) openReset(handle, reset);
    else openRegister(invite);
  }

  function openAccount() {
    const a = account();
    $('accountHandle').textContent = a.handle;
    $('accountType').textContent = a.isAdmin ? 'Admin' : 'User';
    $('accountType').classList.toggle('admin', !!a.isAdmin);
    $('adminPanel').hidden = !a.isAdmin;
    $('accountDlg').showModal();
    if (a.isAdmin) loadAdmin();
  }

  /** Run a form submit: show the busy text, and the server's message if it fails. */
  function onSubmit(formId, msgId, busy, fn) {
    $(formId).addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('[type="submit"]');
      setMsg(msgId, busy);
      btn.disabled = true;
      try { await fn(); } catch (err) { setMsg(msgId, err.message || 'Something went wrong', 'err'); }
      finally { btn.disabled = false; }
    });
  }

  function wireDialogs() {
    $('accountBtn').addEventListener('click', () => (isSignedIn() ? openAccount() : openConnect()));
    for (const id of ['connectDlg', 'registerDlg', 'resetDlg', 'accountDlg']) {
      const dlg = $(id);
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); // backdrop or ✕
      });
    }
    $('toRegister').addEventListener('click', () => { $('connectDlg').close(); openRegister(); });
    for (const id of ['codeDlg', 'resetConfirmDlg']) {
      const dlg = $(id);
      dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    }
    $('toReset').addEventListener('click', () => { $('connectDlg').close(); openReset($('connectHandle').value.trim()); });

    onSubmit('connectForm', 'connectMsg', 'Checking…', async () => {
      const r = await window.StomperApi.post('connect', {
        handle: $('connectHandle').value, password: $('connectPassword').value,
      });
      $('connectPassword').value = '';
      store(r.sessionToken, r.account);
      $('connectDlg').close();
      brief('Connected as ' + r.account.handle, $('accountBtn'));
    });

    onSubmit('registerForm', 'registerMsg', 'Registering…', async () => {
      if ($('registerPassword').value !== $('registerPassword2').value) throw new Error('Passwords do not match.');
      const r = await window.StomperApi.post('register', {
        inviteCode: $('registerCode').value, handle: $('registerHandle').value, password: $('registerPassword').value,
      });
      for (const id of ['registerCode', 'registerPassword', 'registerPassword2']) $(id).value = '';
      store(r.sessionToken, r.account);
      $('registerDlg').close();
      brief('Welcome, ' + r.account.handle, $('accountBtn'));
    });

    onSubmit('resetForm', 'resetMsg', 'Updating…', async () => {
      const handle = $('resetHandle').value.trim();
      const password = $('resetPassword').value;
      await window.StomperApi.post('resetPassword', { handle, resetCode: $('resetCode').value, newPassword: password });
      $('resetCode').value = ''; $('resetPassword').value = '';
      $('resetDlg').close();
      // Connect straight away with the new password, as after Connect.
      try {
        const r = await window.StomperApi.post('connect', { handle, password });
        store(r.sessionToken, r.account);
        brief('Password updated. Connected as ' + r.account.handle, $('accountBtn'));
      } catch {
        openConnect(handle, 'Password updated. Connect with your new password.');
      }
    });

    $('signOutBtn').addEventListener('click', () => {
      $('accountDlg').close();
      signOut();
      brief('Signed out', $('accountBtn'));
    });
    $('switchBtn').addEventListener('click', () => {
      $('accountDlg').close();
      openConnect();
    });
    wireAdmin();
  }

  // ---------------------------------------------------------------- admin: invites, reset codes, account types
  const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtWhen = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  async function loadAdmin() {
    $('userList').innerHTML = $('inviteList').innerHTML = $('queueList').innerHTML = '<li class="empty">Loading…</li>';
    try {
      const [u, i, q] = await Promise.all([call('listAccounts'), call('listInvites'), call('listQueue')]);
      renderUsers(u.accounts);
      renderInvites(i.invites);
      renderQueue(q.queue);
    } catch (err) {
      $('userList').innerHTML = `<li class="empty">${esc(err.message || 'Could not load users')}</li>`;
      $('inviteList').innerHTML = $('queueList').innerHTML = '';
    }
  }

  /** Songs waiting for the analyzer (it works through them whenever analyze.bat runs). */
  function renderQueue(list) {
    $('queueList').innerHTML = list.map((s) => {
      const name = (s.title || 'Untitled video') + (s.artist ? ' – ' + s.artist : '');
      const failed = s.status === 'failed';
      return `<li class="acct-row" data-song="${esc(s.id)}">
        <span class="acct-row-main"><b>${esc(name)}</b>
          <span class="acct-row-sub">asked by ${esc(s.handle || 'a removed account')} · ${esc(fmtWhen(s.requestedAt))}</span>
          ${failed ? `<span class="acct-row-sub queue-error">Failed${s.attempts > 1 ? ' ' + s.attempts + ' times' : ''}: ${esc(s.error || 'unknown error')}</span>` : ''}</span>
        ${failed ? '<button class="pill queue-retry" type="button" data-help="admin.queueRetry">Retry</button>' : ''}
        <button class="pill queue-remove" type="button" data-help="admin.queueRemove">Remove</button>
      </li>`;
    }).join('') || '<li class="empty">Nothing waiting</li>';
  }

  function renderUsers(list) {
    const me = account();
    $('userList').innerHTML = list.map((a) => {
      const self = a.id === me.id;
      const seen = a.lastSeenAt ? 'last seen ' + fmtDate(a.lastSeenAt) : 'never connected';
      return `<li class="acct-row" data-id="${esc(a.id)}" data-handle="${esc(a.handle)}">
        <span class="acct-row-main"><b>${esc(a.handle)}</b>${self ? ' <span class="muted">(you)</span>' : ''}
          ${a.disabled ? ' <span class="muted">· disabled</span>' : ''}
          <span class="acct-row-sub">${esc(seen)}</span></span>
        <select class="dlg-input type-select" data-help="admin.userType" aria-label="Account type for ${esc(a.handle)}" ${self ? 'disabled title="You can\'t change your own type"' : ''}>
          <option value="user"${a.isAdmin ? '' : ' selected'}>User</option>
          <option value="admin"${a.isAdmin ? ' selected' : ''}>Admin</option>
        </select>
        <button class="pill reset-code" type="button" data-help="admin.resetCode">Reset code</button>
      </li>`;
    }).join('') || '<li class="empty">No users yet</li>';
  }

  function renderInvites(list) {
    $('inviteList').innerHTML = list.map((i) => {
      const what = i.purpose === 'reset'
        ? `Reset code for <b>${esc(i.handle || '?')}</b>`
        : `${i.isAdmin ? 'Admin' : 'User'} invite${i.label ? ' for <b>' + esc(i.label) + '</b>' : ''}`;
      return `<li class="acct-row" data-invite="${esc(i.id)}">
        <span class="acct-row-main">${what}<span class="acct-row-sub">expires ${esc(fmtWhen(i.expiresAt))}</span></span>
        <button class="pill revoke" type="button" data-help="admin.revoke">Revoke</button>
      </li>`;
    }).join('') || '<li class="empty">No unused codes</li>';
  }

  // ---------------------------------------------------------------- code dialog: share a new invite or reset code
  const APP = 'Stomper';
  const ABOUT = 'play-along chords, beats and lyrics for YouTube songs';
  /** Links point at the player page, without the song or any other query. */
  function codeLink(params) {
    const url = new URL(location.pathname, location.origin);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.href;
  }
  // Button and link names must match the forms: Register, "Register with an invite code",
  // "Forgot password", Update password.
  const inviteMessage = (o) =>
    `You're invited to ${o.what} on ${APP}, ${ABOUT}.\n\n` +
    `1. Open this link: ${o.link}\n` +
    '2. Choose a nickname and a password, then tap Register.\n\n' +
    `If the invite code isn't filled in for you, tap Connect, then "Register with an invite code", and enter: ${o.code}\n\n` +
    `The code works once, until ${fmtWhen(o.expiresAt)}.`;
  const resetMessage = (o) =>
    `Here is how to choose a new password for your ${APP} account, ${o.handle}.\n\n` +
    `1. Open this link: ${o.link}\n` +
    '2. Choose a new password, then tap Update password.\n\n' +
    `If your nickname and the reset code aren't filled in for you, tap Connect, then "Forgot password", and enter your nickname (${o.handle}), this code and a new password: ${o.code}\n\n` +
    `The code works once, until ${fmtWhen(o.expiresAt)}.`;

  const canShare = () => !!(navigator.share && window.isSecureContext !== false);
  async function copyText(text, btn, done) {
    try { await navigator.clipboard.writeText(text); brief(done || 'Copied', btn); }
    catch { brief('Select it and copy', btn); }
  }
  let codeMessage = '';

  /** Shown once, right after the server makes the code. o: { title, intro, code, expiresAt, link, message, shareLabel } */
  function showCode(o) {
    $('codeHead').textContent = o.title;
    $('codeIntro').textContent = o.intro;
    $('codeBox').textContent = o.code;
    $('codeShare').textContent = canShare() ? o.shareLabel : 'Copy message';
    $('codeLink').value = o.link;
    $('codeExpiry').textContent = `Works once, until ${fmtWhen(o.expiresAt)}. It is shown only now: if it is lost, make a new one.`;
    codeMessage = o.message;
    $('codeDlg').showModal();
    $('codeShare').focus();
  }

  function wireCodeDialog() {
    $('codeShare').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      if (!canShare()) return copyText(codeMessage, btn, 'Message copied');
      navigator.share({ text: codeMessage }).catch((err) => {
        if (err && err.name === 'AbortError') return; // closed the share sheet
        copyText(codeMessage, btn, 'Message copied');
      });
    });
    $('codeCopy').addEventListener('click', (e) => copyText($('codeBox').textContent, e.currentTarget));
    $('codeCopyLink').addEventListener('click', (e) => copyText($('codeLink').value, e.currentTarget));
  }

  async function makeResetCode(accountId, handle) {
    const inv = await call('issueInvite', { purpose: 'reset', accountId });
    const link = codeLink({ reset: inv.code, handle });
    $('resetConfirmDlg').close();
    showCode({
      title: 'Reset code for ' + handle,
      intro: `Send this to ${handle}. The link opens Reset password with their nickname and the code filled in.`,
      code: inv.code, expiresAt: inv.expiresAt, link, shareLabel: 'Share code',
      message: resetMessage({ handle, link, code: inv.code, expiresAt: inv.expiresAt }),
    });
    renderInvites((await call('listInvites')).invites);
  }

  function wireAdmin() {
    $('inviteForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('[type="submit"]');
      const label = $('inviteLabel').value.trim();
      const admin = $('inviteType').value === 'admin';
      btn.disabled = true;
      try {
        const inv = await call('issueInvite', { purpose: 'register', isAdmin: admin, label });
        const link = codeLink({ invite: inv.code });
        showCode({
          title: `${admin ? 'Admin' : 'User'} invite${label ? ' for ' + label : ''}`,
          intro: 'Send this to the person. The link opens Register with the code filled in; they choose a nickname and password.',
          code: inv.code, expiresAt: inv.expiresAt, link, shareLabel: 'Share invite',
          message: inviteMessage({ what: admin ? 'create an admin account' : 'create an account', link, code: inv.code, expiresAt: inv.expiresAt }),
        });
        $('inviteLabel').value = ''; $('inviteType').value = 'user';
        renderInvites((await call('listInvites')).invites);
      } catch (err) { brief(err.message || 'Could not issue a code', btn); }
      finally { btn.disabled = false; }
    });

    wireCodeDialog();

    $('userList').addEventListener('change', async (e) => {
      const sel = e.target.closest('.type-select');
      if (!sel) return;
      const row = sel.closest('.acct-row');
      const makeAdmin = sel.value === 'admin';
      sel.disabled = true;
      try {
        await call('setAccountType', { accountId: row.dataset.id, isAdmin: makeAdmin });
        brief(`${row.dataset.handle} is now ${makeAdmin ? 'an Admin' : 'a User'}`, sel);
      } catch (err) {
        sel.value = makeAdmin ? 'user' : 'admin';
        brief(err.message || 'Could not change the type', sel);
      } finally { sel.disabled = false; }
    });

    // Reset code: ask first, then make it and show the code dialog.
    let resetFor = null;
    $('userList').addEventListener('click', (e) => {
      const btn = e.target.closest('.reset-code');
      if (!btn) return;
      const row = btn.closest('.acct-row');
      resetFor = { id: row.dataset.id, handle: row.dataset.handle, btn };
      $('resetConfirmText').textContent = `Make a reset code for ${resetFor.handle}? You send them a link that opens ` +
        'Reset password with their nickname and the code filled in. Their old password keeps working until they ' +
        'choose a new one, which signs them out on their other devices. The code works for 24 hours.';
      $('resetConfirmDlg').showModal();
    });
    $('resetConfirmYes').addEventListener('click', async (e) => {
      if (!resetFor) return;
      const yes = e.currentTarget;
      const { id, handle, btn } = resetFor;
      yes.disabled = true;
      try {
        await makeResetCode(id, handle);
        $('resetConfirmDlg').close();
      } catch (err) {
        $('resetConfirmDlg').close();
        brief(err.message || 'Could not issue a reset code', btn);
      } finally { yes.disabled = false; resetFor = null; }
    });

    $('queueList').addEventListener('click', async (e) => {
      const btn = e.target.closest('.queue-retry, .queue-remove');
      if (!btn) return;
      const row = btn.closest('.acct-row');
      const retry = btn.classList.contains('queue-retry');
      btn.disabled = true;
      try {
        await call(retry ? 'retryRequest' : 'removeRequest', { id: row.dataset.song });
        brief(retry ? 'Back in the queue' : 'Removed from the queue', btn);
        renderQueue((await call('listQueue')).queue);
      } catch (err) { brief(err.message || 'Could not change the queue', btn); btn.disabled = false; }
    });

    $('inviteList').addEventListener('click', async (e) => {
      const btn = e.target.closest('.revoke');
      if (!btn) return;
      btn.disabled = true;
      try {
        await call('revokeInvite', { inviteId: btn.closest('.acct-row').dataset.invite });
        btn.closest('.acct-row').remove();
        if (!$('inviteList').children.length) $('inviteList').innerHTML = '<li class="empty">No unused codes</li>';
      } catch (err) { brief(err.message || 'Could not revoke the code', btn); btn.disabled = false; }
    });
  }

  function init() {
    wireDialogs();
    refreshButton();
    restore();
    openCodeFromLink();
  }

  return { init, token, account, isSignedIn, isAdmin, signOut, call, openConnect: () => openConnect(), EVENT };
})();
