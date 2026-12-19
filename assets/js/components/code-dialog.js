/**
 * CodeDialog: show a freshly made invite or reset code once, with a Share button that sends one
 * message holding everything the other person needs (the link, the code and what to do), and Copy
 * code / Copy link. Where the phone has no share sheet, Share copies the message instead.
 * Spec: cursor-sites-shared/account/USER_ACCOUNT.md, "Sending invites and reset codes" (Alex's
 * code-dialog.js is the reference). Uses BriefMessage for copy feedback.
 *
 * CodeDialog.show({ title, intro (html), code, expiresAt, link?, message? (text to share), shareLabel? })
 * CodeDialog.inviteLink(code) -> index.html?invite=<code>, which opens Register with the code filled in.
 * CodeDialog.inviteMessage({ name, level, link, code, expiresAt }) -> the text to send with an invite.
 * CodeDialog.resetLink(code, nickname) -> index.html?reset=<code>&handle=<nickname>, which opens
 *   Reset password with both filled in.
 * CodeDialog.resetMessage({ nickname, link, code, expiresAt }) -> the text to send with a reset code.
 */
(function (global) {
  'use strict';

  var APP = 'The Confessional';
  var ABOUT = 'the app for claiming your share of the bar bill';
  var dialog = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function dateTime(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function tell(msg, anchor) {
    if (global.BriefMessage) BriefMessage.show(msg, anchor, { durationMs: 1400 });
  }

  function copy(text, btn, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { tell(done || 'Copied', btn); },
        function () { tell('Select it and copy', btn); });
    } else {
      tell('Select it and copy', btn);
    }
  }

  function canShare() {
    return !!(navigator.share && global.isSecureContext !== false);
  }

  function share(text, btn) {
    if (!canShare()) return copy(text, btn, 'Message copied');
    navigator.share({ text: text }).catch(function (err) {
      if (err && err.name === 'AbortError') return;   // closed the share sheet
      copy(text, btn, 'Message copied');
    });
  }

  /** The app has one tenant: links point at the claims page. */
  function baseUrl() {
    return new URL('index.html', global.location.href);
  }

  function inviteLink(code) {
    var url = baseUrl();
    url.searchParams.set('invite', code);
    return url.href;
  }

  function resetLink(code, nickname) {
    var url = baseUrl();
    url.searchParams.set('reset', code);
    url.searchParams.set('handle', nickname);
    return url.href;
  }

  /** One tenant, so no "Already have an account?" paragraph. */
  function inviteMessage(o) {
    var what = 'claim your share of the bar bill as ' + o.name + (o.level === 'admin' ? ', as an admin' : '');
    return 'You\'re invited to ' + what + ' on ' + APP + ', ' + ABOUT + '.\n\n' +
      '1. Open this link: ' + o.link + '\n' +
      '2. Choose a nickname and a password, then tap Register.\n\n' +
      'If the invite code isn\'t filled in for you, tap Connect, then "Register with an invite code", and enter: ' + o.code + '\n\n' +
      'The code works once, until ' + dateTime(o.expiresAt) + '.';
  }

  function resetMessage(o) {
    return 'Here is how to choose a new password for your ' + APP + ' account, ' + o.nickname + '.\n\n' +
      '1. Open this link: ' + o.link + '\n' +
      '2. Choose a new password, then tap Reset.\n\n' +
      'If your nickname and the reset code aren\'t filled in for you, tap Connect, then "Forgot password", and enter your nickname (' + o.nickname + '), this code and a new password: ' + o.code + '\n\n' +
      'The code works once, until ' + dateTime(o.expiresAt) + '.';
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'account-dialog code-dialog';
    document.body.appendChild(dialog);
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    });
    return dialog;
  }

  function show(opts) {
    var dlg = ensureDialog();
    var shareLabel = canShare() ? (opts.shareLabel || 'Share invite') : 'Copy message';
    dlg.innerHTML =
      '<div class="account-dialog__inner">' +
      '<div class="account-dialog__header"><h2 class="account-dialog__title">' + esc(opts.title) + '</h2>' +
      '<button type="button" class="account-dialog__close" data-close aria-label="Close">×</button></div>' +
      '<div class="account-dialog__body">' +
      '<p class="account-dialog__note">' + opts.intro + '</p>' +
      '<div class="code-dialog__code">' + esc(opts.code) + '</div>' +
      '<div class="code-dialog__row">' +
      (opts.message ? '<button type="button" class="claims-share-btn claims-share-btn--primary js-share">' + esc(shareLabel) + '</button>' : '') +
      '<button type="button" class="claims-share-btn js-copy-code">Copy code</button></div>' +
      (opts.link
        ? '<p class="code-dialog__small">Link (fills in the code):</p>' +
          '<div class="code-dialog__row"><input class="account-dialog__input code-dialog__link" readonly value="' + esc(opts.link) + '" aria-label="Link">' +
          '<button type="button" class="claims-share-btn js-copy-link">Copy link</button></div>'
        : '') +
      '<p class="code-dialog__small">Works once, until ' + esc(dateTime(opts.expiresAt)) + '. It is shown only now: if it is lost, make a new one.</p>' +
      '</div>' +
      '<div class="account-dialog__footer"><button type="button" class="claims-share-btn" data-close>Done</button></div>' +
      '</div>';
    dlg.querySelector('.js-copy-code').addEventListener('click', function (ev) { copy(opts.code, ev.currentTarget); });
    var sh = dlg.querySelector('.js-share');
    if (sh) sh.addEventListener('click', function (ev) { share(opts.message, ev.currentTarget); });
    var cl = dlg.querySelector('.js-copy-link');
    if (cl) cl.addEventListener('click', function (ev) { copy(opts.link, ev.currentTarget); });
    if (!dlg.open) dlg.showModal();
    var done = dlg.querySelector('.account-dialog__footer [data-close]');
    if (done) done.focus();
    return dlg;
  }

  global.CodeDialog = {
    show: show,
    inviteLink: inviteLink,
    inviteMessage: inviteMessage,
    resetLink: resetLink,
    resetMessage: resetMessage
  };
})(typeof window !== 'undefined' ? window : this);
