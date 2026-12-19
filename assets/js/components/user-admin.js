/**
 * God Mode → Users: invite people (name + level), change levels, disable accounts,
 * issue password reset codes and revoke unused codes. Admin session required (server-enforced).
 * UserAdmin.mount(el)
 */
(function (global) {
  var mountEl = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function shortDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function load() {
    if (!mountEl) return;
    mountEl.innerHTML = '<p class="poweruser-loading">Loading users…</p>';
    ClaimsAPI.listAccounts()
      .then(function (data) { render(data); })
      .catch(function (err) {
        mountEl.innerHTML = '<p class="poweruser-error">' + esc(err.message || 'Could not load users.') + '</p>';
      });
  }

  function render(data) {
    var me = (global.ConfessionalSession && ConfessionalSession.account()) || {};
    var html = '<div class="user-admin">';

    html += '<h2 class="user-admin__title">Invite someone</h2>';
    if (data.namesWithoutAccount.length) {
      html += '<form class="user-admin__invite" data-invite-form>' +
        '<select class="user-admin__select" name="name" required aria-label="Name">' +
        '<option value="">Choose a name</option>' +
        data.namesWithoutAccount.map(function (n) { return '<option>' + esc(n) + '</option>'; }).join('') +
        '</select>' +
        '<select class="user-admin__select" name="level" aria-label="Level">' +
        '<option value="user">User</option><option value="admin">Admin</option></select>' +
        '<button type="submit" class="claims-share-btn claims-share-btn--primary">Create invite</button>' +
        '</form>';
    } else {
      html += '<p class="poweruser-placeholder">Every name already has an account.</p>';
    }

    html += '<h2 class="user-admin__title">Accounts</h2>';
    if (!data.accounts.length) {
      html += '<p class="poweruser-placeholder">No accounts yet.</p>';
    } else {
      html += '<ul class="user-admin__list">';
      data.accounts.forEach(function (a) {
        var isMe = a.id === me.id;
        html += '<li class="user-admin__row' + (a.disabled ? ' user-admin__row--disabled' : '') + '">' +
          '<div class="user-admin__who"><strong>' + esc(a.name) + '</strong>' +
          '<span class="user-admin__meta">' + esc(a.nickname) +
          (a.disabled ? ' · disabled' : '') +
          (a.lastSeenAt ? ' · seen ' + esc(shortDate(a.lastSeenAt)) : '') + '</span></div>';
        if (isMe) {
          html += '<span class="user-admin__meta">You (admin)</span>';
        } else {
          html += '<div class="user-admin__actions">' +
            '<select class="user-admin__select" data-level="' + esc(a.id) + '" aria-label="Level for ' + esc(a.name) + '">' +
            '<option value="user"' + (a.level === 'user' ? ' selected' : '') + '>User</option>' +
            '<option value="admin"' + (a.level === 'admin' ? ' selected' : '') + '>Admin</option></select>' +
            '<button type="button" class="claims-share-btn" data-reset="' + esc(a.id) + '" data-who="' + esc(a.name + ' (' + a.nickname + ')') + '">Reset code</button>' +
            '<button type="button" class="claims-share-btn" data-disable="' + esc(a.id) + '" data-disabled="' + (a.disabled ? '1' : '') + '">' +
            (a.disabled ? 'Enable' : 'Disable') + '</button></div>';
        }
        html += '</li>';
      });
      html += '</ul>';
    }

    if (data.invites.length) {
      html += '<h2 class="user-admin__title">Unused codes</h2><ul class="user-admin__list">';
      data.invites.forEach(function (i) {
        var what = i.purpose === 'reset'
          ? 'Password reset for ' + esc(i.nickname || '?')
          : 'Invite for ' + esc(i.name) + ' (' + esc(i.level) + ')';
        html += '<li class="user-admin__row"><div class="user-admin__who">' + what +
          '<span class="user-admin__meta">expires ' + esc(shortDate(i.expiresAt)) + '</span></div>' +
          '<button type="button" class="claims-share-btn" data-revoke="' + esc(i.id) + '">Revoke</button></li>';
      });
      html += '</ul>';
    }

    html += '<p class="user-admin__msg" id="user-admin-msg" hidden></p></div>';
    mountEl.innerHTML = html;
  }

  function showError(err) {
    var el = document.getElementById('user-admin-msg');
    if (!el) return;
    el.textContent = (err && err.message) || 'Something went wrong.';
    el.hidden = false;
  }

  function bind() {
    mountEl.addEventListener('submit', function (e) {
      var form = e.target.closest('[data-invite-form]');
      if (!form) return;
      e.preventDefault();
      var name = form.elements.name.value;
      var level = form.elements.level.value;
      ClaimsAPI.createInvite({ name: name, level: level }).then(function (r) {
        load();
        var link = CodeDialog.inviteLink(r.code);
        CodeDialog.show({
          title: 'Invite for ' + r.name + (r.level === 'admin' ? ' (admin)' : ''),
          intro: 'Send it to ' + esc(r.name) + '. The link opens Register with the code filled in; they choose a nickname and a password.',
          code: r.code,
          expiresAt: r.expiresAt,
          link: link,
          message: CodeDialog.inviteMessage({ name: r.name, level: r.level, link: link, code: r.code, expiresAt: r.expiresAt }),
          shareLabel: 'Share invite'
        });
      }).catch(showError);
    });

    mountEl.addEventListener('change', function (e) {
      var sel = e.target.closest('[data-level]');
      if (!sel) return;
      ClaimsAPI.setAccountLevel({ accountId: sel.getAttribute('data-level'), level: sel.value })
        .then(function () { load(); })
        .catch(function (err) { showError(err); load(); });
    });

    mountEl.addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.hasAttribute('data-reset')) {
        var who = btn.getAttribute('data-who') || 'them';
        if (!confirm('Make a reset code for ' + who + '?\n\nYou send them a link that opens Reset password with their nickname and the code filled in. It works once, for 24 hours.')) return;
        ClaimsAPI.issueResetCode({ accountId: btn.getAttribute('data-reset') }).then(function (r) {
          load();
          var link = CodeDialog.resetLink(r.code, r.nickname);
          CodeDialog.show({
            title: 'Reset code for ' + r.nickname,
            intro: 'Send it to ' + esc(r.nickname) + '. The link opens Reset password with their nickname and the code filled in.',
            code: r.code,
            expiresAt: r.expiresAt,
            link: link,
            message: CodeDialog.resetMessage({ nickname: r.nickname, link: link, code: r.code, expiresAt: r.expiresAt }),
            shareLabel: 'Share code'
          });
        }).catch(showError);
      } else if (btn.hasAttribute('data-disable')) {
        ClaimsAPI.setAccountDisabled({
          accountId: btn.getAttribute('data-disable'),
          disabled: !btn.getAttribute('data-disabled')
        }).then(function () { load(); }).catch(showError);
      } else if (btn.hasAttribute('data-revoke')) {
        ClaimsAPI.revokeInvite({ inviteId: btn.getAttribute('data-revoke') })
          .then(function () { load(); }).catch(showError);
      }
    });
  }

  global.UserAdmin = {
    mount: function (el) {
      if (mountEl !== el) {
        mountEl = el;
        bind();
      }
      load();
    }
  };
})(typeof window !== 'undefined' ? window : this);
