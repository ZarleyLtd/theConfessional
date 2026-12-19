/**
 * feedback.html: the Reports page (cursor-sites-shared/feedback/FEEDBACK_REPORT.md, "Reports page";
 * Alex's feedback.js is the reference). Bugs and ideas sent with the report button
 * (components/feedback-report.js). A reporter sees their own reports with their status and the
 * reviewer's reply; an admin sees every report, sets its status and reply, and can edit or delete it.
 * A reporter can edit or delete their own report while it is still New.
 * FeedbackPage.init(rootEl)
 */
var FeedbackPage = (function () {
  'use strict';

  var STATUSES = [
    { key: 'new', label: 'New' },
    { key: 'planned', label: 'Planned' },
    { key: 'done', label: 'Done' },
    { key: 'declined', label: 'Declined' },
    { key: 'duplicate', label: 'Duplicate' }
  ];
  var PENS = [
    { color: '#facc15', name: 'yellow' },
    { color: '#e11d48', name: 'red' }
  ];
  var rootEl = null;
  var dialog = null;
  var reports = [];
  var nextBefore = null;
  var canReview = false;
  var statusValue = 'all';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function dateTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  function shortDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function statusLabel(key) {
    for (var i = 0; i < STATUSES.length; i++) if (STATUSES[i].key === key) return STATUSES[i].label;
    return key;
  }

  function statusBadge(key) {
    return '<span class="feedback-badge feedback-badge--' + esc(key) + '">' + esc(statusLabel(key)) + '</span>';
  }

  function kindBadge(kind) {
    return '<span class="feedback-badge feedback-badge--' + (kind === 'idea' ? 'idea' : 'bug') + '">' +
      (kind === 'idea' ? 'Idea' : 'Bug') + '</span>';
  }

  function firstLine(text) {
    var line = String(text || '').split('\n')[0].trim();
    return line.length > 140 ? line.slice(0, 137) + '…' : line;
  }

  function safeUrl(url) {
    return /^https?:\/\//i.test(String(url || '')) ? String(url) : '';
  }

  /* ---------- list ---------- */

  function row(r) {
    var meta = [r.page || 'no page', dateTime(r.createdAt)];
    if (canReview) meta.push('by ' + r.reporterNickname);
    if (r.imageCount) meta.push(r.imageCount + (r.imageCount === 1 ? ' picture' : ' pictures'));
    return '<li class="feedback-row" data-id="' + esc(r.id) + '">' +
      '<button type="button" class="feedback-row__open">' +
      '<span class="feedback-row__badges">' + kindBadge(r.kind) + statusBadge(r.status) + '</span>' +
      '<span class="feedback-row__title">' + esc(firstLine(r.description)) + '</span>' +
      '<span class="feedback-row__meta">' + esc(meta.join(' · ')) + '</span>' +
      (r.reviewNote ? '<span class="feedback-row__note">Reply: ' + esc(r.reviewNote) + '</span>' : '') +
      '</button></li>';
  }

  function render() {
    var list = document.getElementById('feedback-list');
    if (!reports.length) {
      list.innerHTML = '<p class="poweruser-placeholder">No reports' + (statusValue !== 'all' ? ' with this status' : '') + ' yet.</p>';
    } else {
      list.innerHTML = '<ul class="feedback-rows">' + reports.map(row).join('') + '</ul>';
    }
    document.getElementById('feedback-more').hidden = !nextBefore;
  }

  function renderFilter(counts) {
    var sel = document.getElementById('feedback-status');
    var total = 0;
    STATUSES.forEach(function (s) { total += counts[s.key] || 0; });
    sel.innerHTML = '<option value="all">All (' + total + ')</option>' + STATUSES.map(function (s) {
      return '<option value="' + s.key + '">' + s.label + ' (' + (counts[s.key] || 0) + ')</option>';
    }).join('');
    sel.value = statusValue;
  }

  function load(more) {
    var data = { status: statusValue };
    if (more && nextBefore) data.before = nextBefore;
    return ClaimsAPI.listFeedback(data).then(function (res) {
      canReview = !!res.canReview;
      reports = more ? reports.concat(res.reports) : res.reports;
      nextBefore = res.nextBefore;
      renderFilter(res.counts || {});
      document.getElementById('feedback-intro').textContent = canReview
        ? 'Every report, newest first. Open one to read it, see its pictures and what was captured, and set its status.'
        : 'Your reports, newest first, and what has happened to them.';
      render();
    }).catch(function (err) {
      document.getElementById('feedback-list').innerHTML =
        '<p class="poweruser-error">' + esc(err.message || 'Could not load the reports.') + '</p>';
    });
  }

  /* ---------- one report ---------- */

  function factsHtml(r) {
    var c = r.context || {};
    var rows = [
      ['Sent', dateTime(r.createdAt)],
      ['By', r.reporterNickname + ' (' + r.reporterRole + ')' + (c.barBillName ? ', ' + c.barBillName : '')],
      ['Page', (r.page || 'none') + (c.title ? ' · ' + c.title : '')],
      ['Address', r.url || ''],
      ['Version', r.appVersion || 'unknown'],
      ['Screen', (c.viewport || '?') + ' at ' + (c.devicePixelRatio || 1) + 'x, scrolled ' + (c.scroll || '0,0') + (c.installedApp ? ', installed app' : '')],
      ['Device', c.userAgent || ''],
      ['Dialogs', (c.dialogs || []).map(function (d) { return d.title || '(untitled)'; }).join(', ') || 'none']
    ];
    var html = '<dl class="feedback-dialog__facts">' + rows.map(function (x) {
      return '<dt>' + esc(x[0]) + '</dt><dd>' + esc(x[1]) + '</dd>';
    }).join('') + '</dl>';
    if (c.fields && c.fields.length) {
      html += '<h3 class="feedback-detail__sub">What was filled in</h3><table class="feedback-detail__fields"><tbody>' +
        c.fields.map(function (f) {
          return '<tr><th>' + esc(f.label) + '<small>' + esc(f.where) + '</small></th><td>' + esc(f.value) + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    if (c.page) html += '<h3 class="feedback-detail__sub">Page details</h3><pre class="feedback-detail__pre">' + esc(JSON.stringify(c.page, null, 2)) + '</pre>';
    if (r.pageText) html += '<h3 class="feedback-detail__sub">Text on the page</h3><pre class="feedback-detail__pre">' + esc(r.pageText) + '</pre>';
    return html;
  }

  function reviewHtml(r) {
    return '<div class="feedback-detail__review">' +
      '<h3 class="feedback-detail__sub">Review</h3>' +
      '<label class="account-dialog__label" for="feedback-detail-status">Status</label>' +
      '<select class="account-dialog__input" id="feedback-detail-status" name="status">' +
      STATUSES.map(function (s) {
        return '<option value="' + s.key + '"' + (s.key === r.status ? ' selected' : '') + '>' + s.label + '</option>';
      }).join('') + '</select>' +
      '<label class="account-dialog__label" for="feedback-detail-note">Reply to the reporter</label>' +
      '<textarea class="account-dialog__input" id="feedback-detail-note" name="reviewNote" rows="3" maxlength="2000">' + esc(r.reviewNote || '') + '</textarea>' +
      '<p class="feedback-detail__hint">They see this on their Reports page.</p>' +
      '<p class="feedback-detail__planref"><strong>Plan item or fix:</strong> ' +
      (r.planRef ? '<code>' + esc(r.planRef) + '</code>' : '<span class="feedback-detail__muted">not planned yet</span>') +
      ' <span class="feedback-detail__muted">(filled in by the review)</span></p>' +
      '<div class="js-dup"' + (r.status === 'duplicate' ? '' : ' hidden') + '>' +
      '<label class="account-dialog__label" for="feedback-detail-dup">Duplicate of (report ID)</label>' +
      '<input class="account-dialog__input" id="feedback-detail-dup" name="duplicateOf" value="' + esc(r.duplicateOf || '') + '"></div>' +
      '</div>';
  }

  /** A small pen button that opens the mark view drawing in its colour. */
  function penButton(pen) {
    return '<button type="button" class="feedback-pen js-fb-mark" data-color="' + pen.color + '" aria-label="Draw on it in ' + pen.name + '" title="Draw in ' + pen.name + '">' +
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z" fill="' + pen.color + '" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>';
  }

  /**
   * The pictures, for whoever may change the report: each stored one with the pens (shown marked once
   * drawn on), the ones added in this dialog with the pens and Remove, and Attach while there is room.
   */
  function picturesHtml(r, marked, added) {
    var max = FeedbackReport.maxImages || 3;
    var html = r.images.map(function (im, i) {
      if (!im.url) return '<span class="feedback-detail__muted">Picture ' + (i + 1) + ' is missing</span>';
      var img = '<img src="' + esc(marked[i] || im.url) + '" alt="Picture ' + (i + 1) + '">';
      return '<figure class="feedback-detail__pic' + (marked[i] ? ' is-marked' : '') + '" data-pic="s' + i + '">' +
        (marked[i] ? '<a>' + img + '</a>' : '<a href="' + esc(im.url) + '" target="_blank" rel="noopener">' + img + '</a>') +
        '<figcaption class="feedback-detail__pens">' + PENS.map(penButton).join('') + '</figcaption></figure>';
    }).join('') + added.map(function (u, i) {
      return '<figure class="feedback-detail__pic is-new" data-pic="a' + i + '"><a><img src="' + esc(u) + '" alt="Added picture ' + (i + 1) + '"></a>' +
        '<figcaption class="feedback-detail__pens">' + PENS.map(penButton).join('') +
        '<button type="button" class="feedback-pen js-fb-remove" aria-label="Remove this picture" title="Remove">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>' +
        '</figcaption></figure>';
    }).join('');
    if (r.images.length + added.length < max) {
      html += '<p class="feedback-detail__attach"><button type="button" class="claims-share-btn claims-share-btn--small js-fb-attach">Attach a picture</button></p>';
    }
    return html;
  }

  /** The kind switch and description, editable, for whoever may change the report. */
  function editHtml(r) {
    function kind(value, label) {
      return '<label><input type="radio" name="editKind" value="' + value + '"' + (r.kind === value ? ' checked' : '') + '> ' + label + '</label>';
    }
    return '<div class="feedback-detail__edit">' +
      '<div class="feedback-dialog__kind" role="radiogroup" aria-label="Kind">' + kind('bug', 'Bug') + kind('idea', 'Idea') + '</div>' +
      '<label class="account-dialog__label" for="feedback-detail-desc">Description</label>' +
      '<textarea class="account-dialog__input" id="feedback-detail-desc" name="editDescription" rows="6" maxlength="5000">' + esc(r.description) + '</textarea>' +
      '</div>';
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'account-dialog feedback-detail';
    document.body.appendChild(dialog);
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    });
    return dialog;
  }

  function setMsg(text, isError) {
    var el = dialog && dialog.querySelector('.js-fb-msg');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'account-dialog__msg js-fb-msg' + (isError ? ' account-dialog__msg--error' : '');
  }

  function openReport(id) {
    var dlg = ensureDialog();
    dlg.innerHTML = '<div class="account-dialog__inner"><div class="account-dialog__body"><p class="poweruser-loading">Opening…</p></div></div>';
    if (!dlg.open) dlg.showModal();
    ClaimsAPI.getFeedback({ id: id }).then(function (res) {
      showReport(res.report);
    }).catch(function (err) {
      dlg.innerHTML = '<div class="account-dialog__inner"><div class="account-dialog__body">' +
        '<p class="poweruser-error">' + esc(err.message || 'Could not open the report.') + '</p></div>' +
        '<div class="account-dialog__footer"><button type="button" class="claims-share-btn" data-close>Close</button></div></div>';
    });
  }

  /** The reporter while New, or the reviewer: the same rule as deleteFeedback and editFeedback. */
  function mayChange(r) {
    return canReview || (r.status === 'new' && !!r.mine);
  }

  function showReport(r) {
    var dlg = ensureDialog();
    var url = safeUrl(r.url);
    var canChange = mayChange(r);
    var canMark = canChange && !!(window.FeedbackReport && FeedbackReport.markPicture);
    var marked = {};   // stored picture index -> marked JPEG data URL, sent on Save
    var added = [];    // pictures added in this dialog (JPEG data URLs), sent on Save
    var body =
      (canChange ? editHtml(r) : '<div class="feedback-detail__desc">' + esc(r.description) + '</div>') +
      (canMark
        ? '<div class="feedback-detail__images">' + picturesHtml(r, marked, added) + '</div>' +
          '<input type="file" accept="image/*" hidden class="js-fb-file">'
        : r.images && r.images.length
          ? '<div class="feedback-detail__images">' + r.images.map(function (im, i) {
            return im.url
              ? '<a href="' + esc(im.url) + '" target="_blank" rel="noopener"><img src="' + esc(im.url) + '" alt="Picture ' + (i + 1) + '"></a>'
              : '<span class="feedback-detail__muted">Picture ' + (i + 1) + ' is missing</span>';
          }).join('') + '</div>'
          : '') +
      (url ? '<p><a class="feedback-detail__link" href="' + esc(url) + '">Open this page</a></p>' : '') +
      (!canReview && r.reviewNote ? '<p class="feedback-detail__reply"><strong>Reply:</strong> ' + esc(r.reviewNote) + '</p>' : '') +
      (canReview ? reviewHtml(r) : '') +
      '<details class="feedback-detail__more"><summary>What was captured</summary>' + factsHtml(r) + '</details>';

    dlg.innerHTML =
      '<form class="account-dialog__inner" method="dialog" novalidate>' +
      '<div class="account-dialog__header"><h2 class="account-dialog__title">' +
      (r.kind === 'idea' ? 'Idea' : 'Bug') + ' · ' + esc(shortDate(r.createdAt)) + ' ' + statusBadge(r.status) + '</h2>' +
      '<button type="button" class="account-dialog__close" data-close aria-label="Close">×</button></div>' +
      '<div class="account-dialog__body">' + body + '<p class="account-dialog__msg js-fb-msg" hidden></p></div>' +
      '<div class="account-dialog__footer">' +
      (canChange ? '<button type="button" class="claims-share-btn claims-share-btn--quiet feedback-detail__delete js-fb-delete">Delete this report</button>' : '') +
      '<button type="button" class="claims-share-btn" data-close>' + (canChange ? 'Cancel' : 'Close') + '</button>' +
      (canChange ? '<button type="submit" class="claims-share-btn claims-share-btn--primary">Save</button>' : '') +
      '</div></form>';
    if (!dlg.open) dlg.showModal();
    var form = dlg.querySelector('form');
    // showModal focuses the first field; for a report that opens the phone keyboard over it.
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!canChange) return;
      var description = form.elements.editDescription.value.trim();
      if (!description) return setMsg('Describe the bug or idea', true);
      var checked = form.querySelector('input[name="editKind"]:checked');
      var kind = checked ? checked.value : r.kind;
      var images = Object.keys(marked).map(function (i) {
        return { index: Number(i), base64: marked[i], mimeType: 'image/jpeg' };
      });
      var addImages = added.map(function (u) { return { base64: u, mimeType: 'image/jpeg' }; });
      var work = Promise.resolve();
      if (kind !== r.kind || description !== r.description || images.length || addImages.length) {
        var edit = { id: r.id, kind: kind, description: description };
        if (images.length) edit.images = images;
        if (addImages.length) edit.addImages = addImages;
        work = ClaimsAPI.editFeedback(edit);
      }
      if (canReview) {
        var data = {
          id: r.id,
          status: form.elements.status.value,
          reviewNote: form.elements.reviewNote.value,
          duplicateOf: form.elements.duplicateOf.value.trim()
        };
        work = work.then(function () { return ClaimsAPI.setFeedbackStatus(data); });
      }
      setMsg('Saving…');
      work.then(function () {
        dlg.close();
        return load();
      }).catch(function (err) { setMsg(err.message || 'Could not save.', true); });
    });

    if (canReview) {
      form.elements.status.addEventListener('change', function () {
        form.querySelector('.js-dup').hidden = form.elements.status.value !== 'duplicate';
      });
    }

    if (canMark) {
      var pics = form.querySelector('.feedback-detail__images');
      var fileInput = form.querySelector('.js-fb-file');
      var redraw = function () { pics.innerHTML = picturesHtml(r, marked, added); };
      pics.addEventListener('click', function (ev) {
        var btn = ev.target.closest('.js-fb-mark, .js-fb-remove, .js-fb-attach');
        if (!btn) return;
        if (btn.classList.contains('js-fb-attach')) { fileInput.click(); return; }
        var key = btn.closest('[data-pic]').getAttribute('data-pic');
        var i = Number(key.slice(1));
        var stored = key.charAt(0) === 's';
        if (btn.classList.contains('js-fb-remove')) { added.splice(i, 1); redraw(); return; }
        var src = stored ? (marked[i] || r.images[i].url) : added[i];
        FeedbackReport.markPicture(src, { color: btn.getAttribute('data-color') }).then(function (dataUrl) {
          if (!dataUrl) return;
          if (stored) marked[i] = dataUrl;
          else added[i] = dataUrl;
          redraw();
        }).catch(function (err) { setMsg(err.message || String(err), true); });
      });
      fileInput.addEventListener('change', function () {
        var file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        setMsg('Preparing the picture…');
        FeedbackReport.compressPicture(file).then(function (dataUrl) {
          setMsg('');
          added.push(dataUrl);
          redraw();
        }).catch(function (err) { setMsg(err.message || String(err), true); });
      });
    }

    var del = form.querySelector('.js-fb-delete');
    if (del) {
      del.addEventListener('click', function () {
        if (!confirm('Delete this report? The report and its pictures are deleted for good.')) return;
        setMsg('Deleting…');
        ClaimsAPI.deleteFeedback({ id: r.id }).then(function () {
          dlg.close();
          return load();
        }).catch(function (err) { setMsg(err.message || 'Could not delete.', true); });
      });
    }
  }

  /* ---------- page ---------- */

  function renderLocked() {
    rootEl.innerHTML =
      '<div class="godmode-locked">' +
      '<div class="godmode-locked__icon" aria-hidden="true">📣</div>' +
      '<h1 class="godmode-locked__title">Reports</h1>' +
      '<p class="godmode-locked__text">Connect to see the bugs and ideas you have reported.</p>' +
      '<p class="godmode-locked__actions">' +
      '<button type="button" class="claims-share-btn claims-share-btn--primary" data-account-connect>Connect</button>' +
      '<a class="claims-share-btn" href="index.html">Back to claims</a></p>' +
      '</div>';
  }

  function renderPage() {
    rootEl.innerHTML =
      '<div class="feedback-page">' +
      '<h1 class="feedback-page__title">Reports</h1>' +
      '<p class="feedback-page__intro" id="feedback-intro">Bugs and ideas sent with the report button.</p>' +
      '<label class="feedback-page__filter">Status ' +
      '<select class="user-admin__select" id="feedback-status"><option value="all">All</option></select></label>' +
      '<div id="feedback-list"><p class="poweruser-loading">Loading…</p></div>' +
      '<p><button type="button" class="claims-share-btn" id="feedback-more" hidden>Show older reports</button></p>' +
      '</div>';
    document.getElementById('feedback-list').addEventListener('click', function (ev) {
      var li = ev.target.closest('.feedback-row');
      if (li) openReport(li.getAttribute('data-id'));
    });
    document.getElementById('feedback-status').addEventListener('change', function () {
      statusValue = this.value || 'all';
      load();
    });
    document.getElementById('feedback-more').addEventListener('click', function () { load(true); });
    load();
  }

  function init(el) {
    rootEl = el;
    var connected = !!ConfessionalSession.account();
    if (connected) renderPage();
    else renderLocked();
    // Signing in or out on this page: reload so it starts cleanly.
    window.addEventListener(ConfessionalSession.EVENT_NAME, function () {
      if (!!ConfessionalSession.account() !== connected) location.reload();
    });
  }

  return { init: init };
})();
