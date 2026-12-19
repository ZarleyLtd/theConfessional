/**
 * Connect-style user accounts (cursor-sites-shared/account/USER_ACCOUNT.md).
 * Nickname + password on any device; registration needs a one-time invite code from an admin,
 * and a forgotten password needs a one-time reset code from an admin.
 * Guests can use the app without an account. A connected account carries its bar-bill name
 * (prefilled on the claims page) and a level: 'user' or 'admin'. Admins also see the ⚡ button.
 *
 * Load after api.js. Mounts the account bar into #account-bar when that element exists.
 */
(function (global) {
  var TOKEN_KEY = 'confessionalSessionToken';
  var ACCOUNT_KEY = 'confessionalSessionAccount';
  var EVENT_NAME = 'confessional-session-changed';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function readAccount() {
    try {
      var parsed = JSON.parse(localStorage.getItem(ACCOUNT_KEY) || 'null');
      return parsed && parsed.nickname && parsed.name ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function readToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  var Session = {
    EVENT_NAME: EVENT_NAME,

    token: readToken,

    /** { id, nickname, name, level } or null for a guest. */
    account: function () {
      return readToken() ? readAccount() : null;
    },

    isAdmin: function () {
      var a = this.account();
      return !!(a && a.level === 'admin');
    },

    store: function (token, account) {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
      changed();
    },

    clear: function () {
      try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(ACCOUNT_KEY);
      } catch (e) { /* ignore */ }
      changed();
    },

    /** Re-check the stored session with the server; refresh the cached account or drop it. */
    restore: function () {
      var self = this;
      if (!readToken()) return;
      ClaimsAPI.whoAmI()
        .then(function (account) {
          localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
          changed();
        })
        .catch(function (err) {
          if (/session expired|connect again|disabled/i.test(String(err && err.message))) self.clear();
        });
    },

    signOut: function () {
      var self = this;
      if (!readToken()) return self.clear();
      ClaimsAPI.signOut().then(function () { self.clear(); }, function () { self.clear(); });
    },

    openConnect: function (nickname, notice) { openConnect(nickname, notice); },

    init: function () {
      ensureDialogs();
      renderBar();
      this.restore();
      openCodeFromLink();
    }
  };

  function changed() {
    renderBar();
    global.dispatchEvent(new CustomEvent(EVENT_NAME));
  }

  // ---------- Account bar (chip + ⚡; ⚙️ tray in God Mode) ----------

  function renderBar() {
    var bar = document.getElementById('account-bar');
    if (!bar) return;
    var account = Session.account();
    var html = '';
    if (account && account.level === 'admin' && bar.getAttribute('data-page') !== 'poweruser') {
      html += '<a class="account-bar__god" href="poweruser.html" title="God Mode" aria-label="Open God Mode">' +
        '<span aria-hidden="true">⚡</span></a>';
    }
    if (bar.getAttribute('data-page') === 'poweruser') {
      // God Mode: a ⚙️ button that reveals Users, Reports and Back to claims to its right.
      html += '<div class="account-bar__tools">' +
        '<button type="button" class="account-bar__home account-bar__cog" data-account-tools aria-expanded="false" ' +
        'aria-controls="account-bar-tray" title="More" aria-label="More: users, reports, back to claims">' +
        '<span aria-hidden="true">⚙️</span></button>' +
        '<div class="account-bar__tray" id="account-bar-tray" hidden>' +
        '<a class="account-bar__home" href="poweruser.html?section=users" data-godmode-section="users" title="Users" aria-label="Users">' +
        '<span aria-hidden="true">👥</span></a>' +
        '<a class="account-bar__home" href="feedback.html" title="Reports" aria-label="Reports: bugs and ideas">' +
        '<span aria-hidden="true">📣</span></a>' +
        '<a class="account-bar__home" href="index.html" title="Back to claims" aria-label="Back to claims">' +
        '<span aria-hidden="true">🍺</span></a>' +
        '</div></div>';
    } else if (bar.getAttribute('data-page') === 'feedback') {
      html += '<a class="account-bar__home" href="index.html" title="Back to claims" aria-label="Back to claims">' +
        '<span aria-hidden="true">🍺</span></a>';
    }
    if (account) {
      html += '<button type="button" class="account-bar__chip account-bar__chip--signed-in" data-account-menu>' +
        esc(account.name) + '</button>';
    } else {
      html += '<button type="button" class="account-bar__chip" data-account-connect>Connect</button>';
    }
    bar.innerHTML = html;
  }

  function setTrayOpen(open) {
    var cog = document.querySelector('[data-account-tools]');
    var tray = document.getElementById('account-bar-tray');
    if (!cog || !tray) return;
    tray.hidden = !open;
    cog.setAttribute('aria-expanded', open ? 'true' : 'false');
    cog.classList.toggle('account-bar__cog--open', open);
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-account-connect]')) openConnect();
    else if (e.target.closest('[data-account-menu]')) openMenu();
    var cog = e.target.closest('[data-account-tools]');
    if (cog) {
      setTrayOpen(cog.getAttribute('aria-expanded') !== 'true');
      return;
    }
    var section = e.target.closest('[data-godmode-section]');
    if (section && global.PowerUserPage && PowerUserPage.showSection) {
      e.preventDefault();
      PowerUserPage.showSection(section.getAttribute('data-godmode-section'));
      window.scrollTo(0, 0);
    }
    // Any other tap, including one of the tray's buttons, closes the tray.
    setTrayOpen(false);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setTrayOpen(false);
  });

  // ---------- Dialogs ----------

  function field(id, label, attrs) {
    return '<label class="account-dialog__label" for="' + id + '">' + label + '</label>' +
      '<input class="account-dialog__input" id="' + id + '" ' + attrs + '>';
  }

  function dialogShell(id, title, body, actions) {
    return '<form class="account-dialog__inner" method="dialog" data-form="' + id + '">' +
      '<div class="account-dialog__header"><h2 class="account-dialog__title">' + title + '</h2>' +
      '<button type="button" class="account-dialog__close" data-close aria-label="Close">×</button></div>' +
      '<div class="account-dialog__body">' + body +
      '<p class="account-dialog__msg" id="' + id + '-msg" hidden></p></div>' +
      '<div class="account-dialog__footer">' + actions + '</div></form>';
  }

  var DIALOGS = {
    'account-connect': dialogShell('account-connect', 'Connect',
      '<p class="account-dialog__note">Connect to have your name filled in for you.</p>' +
      field('account-connect-nickname', 'Nickname', 'type="text" autocomplete="username" autocapitalize="none" required') +
      field('account-connect-password', 'Password', 'type="password" autocomplete="current-password" required') +
      '<p class="account-dialog__links">' +
      '<button type="button" class="account-dialog__link" data-goto="account-register">Register with an invite code</button>' +
      '<button type="button" class="account-dialog__link" data-goto="account-reset">Forgot password</button></p>',
      '<button type="button" class="claims-share-btn" data-close>Cancel</button>' +
      '<button type="submit" class="claims-share-btn claims-share-btn--primary">Connect</button>'),
    'account-register': dialogShell('account-register', 'Register',
      '<p class="account-dialog__note">An admin gives you a one-time invite code. Choose a nickname and password to connect with on any device.</p>' +
      '<p class="account-dialog__notice" id="account-register-notice" hidden></p>' +
      field('account-register-code', 'Invite code', 'type="text" autocomplete="one-time-code" autocapitalize="characters" required') +
      '<p class="account-dialog__invite" id="account-register-preview" hidden></p>' +
      field('account-register-nickname', 'Nickname', 'type="text" autocomplete="username" autocapitalize="none" required pattern="[A-Za-z0-9]{3,20}" title="3 to 20 letters or digits"') +
      field('account-register-password', 'Password', 'type="password" autocomplete="new-password" required minlength="8"') +
      field('account-register-password2', 'Confirm password', 'type="password" autocomplete="new-password" required minlength="8"'),
      '<button type="button" class="claims-share-btn" data-close>Cancel</button>' +
      '<button type="submit" class="claims-share-btn claims-share-btn--primary">Register</button>'),
    'account-reset': dialogShell('account-reset', 'Reset password',
      '<p class="account-dialog__note">Ask an admin for a one-time reset code, then choose a new password.</p>' +
      '<p class="account-dialog__notice" id="account-reset-notice" hidden></p>' +
      field('account-reset-nickname', 'Nickname', 'type="text" autocomplete="username" autocapitalize="none" required') +
      field('account-reset-code', 'Reset code', 'type="text" autocomplete="one-time-code" autocapitalize="characters" required') +
      field('account-reset-password', 'New password', 'type="password" autocomplete="new-password" required minlength="8"'),
      '<button type="button" class="claims-share-btn" data-close>Cancel</button>' +
      '<button type="submit" class="claims-share-btn claims-share-btn--primary">Reset</button>'),
    'account-change-password': dialogShell('account-change-password', 'Change password',
      field('account-chpw-current', 'Current password', 'type="password" autocomplete="current-password" required maxlength="72"') +
      field('account-chpw-new', 'New password', 'type="password" autocomplete="new-password" required minlength="8" maxlength="72"') +
      '<p class="account-dialog__hint">At least 8 characters.</p>' +
      field('account-chpw-new2', 'Type the new password again', 'type="password" autocomplete="new-password" required minlength="8" maxlength="72"') +
      '<p class="account-dialog__hint">Your other devices are signed out; this one stays connected.</p>',
      '<button type="button" class="claims-share-btn" data-close>Cancel</button>' +
      '<button type="submit" class="claims-share-btn claims-share-btn--primary">Change</button>'),
    'account-menu': dialogShell('account-menu', 'Account',
      '<p class="account-dialog__who" id="account-menu-who"></p>',
      '<button type="button" class="claims-share-btn" data-goto="account-change-password">Change password</button>' +
      '<button type="button" class="claims-share-btn" data-switch>Switch account</button>' +
      '<button type="button" class="claims-share-btn claims-share-btn--primary" data-signout>Sign out</button>')
  };

  function ensureDialogs() {
    if (document.getElementById('account-connect')) return;
    Object.keys(DIALOGS).forEach(function (id) {
      var dlg = document.createElement('dialog');
      dlg.id = id;
      dlg.className = 'account-dialog';
      dlg.innerHTML = DIALOGS[id];
      document.body.appendChild(dlg);
      dlg.addEventListener('click', function (e) {
        if (e.target === dlg || e.target.closest('[data-close]')) return dlg.close();
        var go = e.target.closest('[data-goto]');
        if (go) {
          var nick = (dlg.querySelector('input[autocomplete="username"]') || {}).value ||
            (Session.account() || {}).nickname || '';
          var target = go.getAttribute('data-goto');
          dlg.close();
          if (target === 'account-register') openRegister();
          else if (target === 'account-change-password') openChangePassword();
          else openReset(nick);
        } else if (e.target.closest('[data-switch]')) {
          dlg.close();
          openConnect();
        } else if (e.target.closest('[data-signout]')) {
          dlg.close();
          Session.signOut();
        }
      });
    });

    onSubmit('account-connect', function (val) {
      return ClaimsAPI.connect({
        nickname: val('account-connect-nickname'),
        password: val('account-connect-password')
      }).then(function (r) { Session.store(r.sessionToken, r.account); });
    }, 'Checking…');

    onSubmit('account-register', function (val) {
      if (val('account-register-password') !== val('account-register-password2')) {
        return Promise.reject(new Error('Passwords do not match.'));
      }
      return ClaimsAPI.register({
        inviteCode: val('account-register-code'),
        nickname: val('account-register-nickname'),
        password: val('account-register-password')
      }).then(function (r) { Session.store(r.sessionToken, r.account); });
    }, 'Registering…');

    onSubmit('account-reset', function (val) {
      var nickname = val('account-reset-nickname');
      return ClaimsAPI.resetPassword({
        nickname: nickname,
        resetCode: val('account-reset-code'),
        newPassword: val('account-reset-password')
      }).then(function (r) {
        // A reset signs out every device; this one is connected again with the new password.
        if (r && r.sessionToken) Session.store(r.sessionToken, r.account);
        else setTimeout(function () { openConnect(nickname, 'Password updated. Connect with your new password.'); }, 0);
      });
    }, 'Updating…');

    onSubmit('account-change-password', function (val) {
      if (val('account-chpw-new') !== val('account-chpw-new2')) {
        return Promise.reject(new Error('The new passwords do not match.'));
      }
      return ClaimsAPI.changePassword({
        currentPassword: val('account-chpw-current'),
        newPassword: val('account-chpw-new')
      }).then(function () {
        setTimeout(function () {
          openMenu();
          setMsg('account-menu', 'Password changed. Your other devices are signed out.', false, true);
        }, 0);
      });
    }, 'Changing…');

    // Register: say who the invite is for as soon as the code is in.
    var codeEl = document.getElementById('account-register-code');
    codeEl.addEventListener('change', function () { previewInvite(codeEl.value); });
  }

  function onSubmit(id, run, busyText) {
    var dlg = document.getElementById(id);
    dlg.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var val = function (fieldId) { return document.getElementById(fieldId).value; };
      setMsg(id, busyText, false);
      run(val).then(function () {
        dlg.querySelectorAll('input').forEach(function (i) { i.value = ''; });
        setMsg(id, '', false);
        dlg.close();
      }).catch(function (err) {
        setMsg(id, (err && err.message) || 'Something went wrong.', true);
      });
    });
  }

  function setMsg(id, text, isError, isSuccess) {
    var el = document.getElementById(id + '-msg');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'account-dialog__msg' +
      (isError ? ' account-dialog__msg--error' : isSuccess ? ' account-dialog__msg--success' : '');
  }

  function openDialog(id) {
    var dlg = document.getElementById(id);
    if (!dlg) return null;
    setMsg(id, '', false);
    if (!dlg.open) dlg.showModal();
    return dlg;
  }

  function openConnect(nickname, notice) {
    openDialog('account-connect');
    if (notice) setMsg('account-connect', notice, false, true);
    var nickEl = document.getElementById('account-connect-nickname');
    if (nickname) nickEl.value = nickname;
    (nickname ? document.getElementById('account-connect-password') : nickEl).focus();
  }

  function openReset(nickname, code) {
    openDialog('account-reset');
    if (nickname) document.getElementById('account-reset-nickname').value = nickname;
    if (code) document.getElementById('account-reset-code').value = code;
    var a = Session.account();
    var notice = document.getElementById('account-reset-notice');
    var target = nickname || 'that nickname';
    notice.innerHTML = a && a.nickname !== nickname
      ? 'You are connected as <strong>' + esc(a.nickname) + '</strong> on this device; resetting connects you as <strong>' + esc(target) + '</strong> instead.'
      : '';
    notice.hidden = !notice.innerHTML;
    focusFirstEmpty('account-reset', ['account-reset-nickname', 'account-reset-code', 'account-reset-password']);
  }

  function openRegister(code) {
    openDialog('account-register');
    var codeEl = document.getElementById('account-register-code');
    if (code) codeEl.value = code;
    var a = Session.account();
    var notice = document.getElementById('account-register-notice');
    notice.innerHTML = a
      ? 'You are connected as <strong>' + esc(a.nickname) + '</strong> on this device; registering connects you as the new account instead.'
      : '';
    notice.hidden = !a;
    showPreview('', false);
    if (codeEl.value) previewInvite(codeEl.value);
    focusFirstEmpty('account-register', ['account-register-code', 'account-register-nickname', 'account-register-password', 'account-register-password2']);
  }

  function openChangePassword() {
    if (!Session.account()) return openConnect();
    openDialog('account-change-password');
    document.getElementById('account-chpw-current').focus();
  }

  function focusFirstEmpty(id, fieldIds) {
    for (var i = 0; i < fieldIds.length; i++) {
      var el = document.getElementById(fieldIds[i]);
      if (el && !el.value) { el.focus(); return; }
    }
  }

  function showPreview(html, isError) {
    var el = document.getElementById('account-register-preview');
    if (!el) return;
    el.innerHTML = html || '';
    el.hidden = !html;
    el.className = 'account-dialog__invite' + (isError ? ' account-dialog__invite--error' : '');
  }

  /** Show who an invite is for (no sign-in needed). */
  function previewInvite(code) {
    var c = String(code || '').trim();
    if (!c) return showPreview('', false);
    ClaimsAPI.previewInvite({ inviteCode: c }).then(function (r) {
      if (document.getElementById('account-register-code').value.trim() !== c) return;
      showPreview('This invite is for <strong>' + esc(r.name) + '</strong>' + (r.level === 'admin' ? ', as an admin' : '') + '.', false);
    }).catch(function (err) {
      showPreview(esc((err && err.message) || 'This invite code could not be checked.'), true);
    });
  }

  /**
   * Invite and reset links from CodeDialog: ?invite=<code> opens Register, ?reset=<code>&handle=<nickname>
   * opens Reset password, both filled in. The parameters leave the address at once.
   */
  function openCodeFromLink() {
    var url;
    try { url = new URL(global.location.href); } catch (e) { return; }
    var invite = String(url.searchParams.get('invite') || '').trim();
    var reset = String(url.searchParams.get('reset') || '').trim();
    var handle = String(url.searchParams.get('handle') || '').trim().toLowerCase();
    if (!invite && !reset) return;
    ['invite', 'reset', 'handle'].forEach(function (k) { url.searchParams.delete(k); });
    try { global.history.replaceState(null, '', url.pathname + url.search + url.hash); } catch (e) { /* ignore */ }
    if (reset) openReset(handle, reset);
    else openRegister(invite);
  }

  function openMenu() {
    var a = Session.account();
    if (!a) return openConnect();
    document.getElementById('account-menu-who').innerHTML =
      'Connected as <strong>' + esc(a.name) + '</strong> (nickname <strong>' + esc(a.nickname) + '</strong>)' +
      (a.level === 'admin' ? ' · admin' : '');
    openDialog('account-menu');
  }

  global.ConfessionalSession = Session;
})(typeof window !== 'undefined' ? window : this);
