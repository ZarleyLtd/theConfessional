/**
 * theConfessional's settings for the shared feedback report button
 * (assets/js/components/feedback-report.js, synced from cursor-sites-shared/feedback/). Loaded after
 * sheets-config.js and before feedback-report.js. Spec: cursor-sites-shared/feedback/FEEDBACK_REPORT.md.
 */
var FeedbackReportConfig = {
  cachePrefix: 'theconfessional-shell-',
  accountEvent: 'confessional-session-changed',
  /** Keep in step with mayReport() in supabase/functions/theconfessional-api/feedback.ts. */
  canReport: function () {
    return typeof ConfessionalSession !== 'undefined' && ConfessionalSession.isAdmin();
  },
  submit: function (payload) {
    return ClaimsAPI.submitFeedback(payload);
  },
  /** The Reports page. */
  reportsUrl: function () {
    return 'feedback.html';
  },
  /** The dialog uses the app's account dialog and button styles (style.css). */
  ui: {
    card: 'account-dialog__inner feedback-dialog__card',
    head: 'account-dialog__header',
    title: 'account-dialog__title',
    aside: 'feedback-dialog__aside',
    body: 'account-dialog__body',
    hint: 'account-dialog__note',
    error: 'account-dialog__msg account-dialog__msg--error feedback-dialog__error',
    actions: 'account-dialog__footer',
    field: 'feedback-dialog__field',
    label: 'account-dialog__label',
    input: 'account-dialog__input',
    button: 'claims-share-btn',
    primary: 'claims-share-btn--primary',
    quiet: 'claims-share-btn--quiet',
    small: 'claims-share-btn--small'
  }
};
