/**
 * Entry point for every page (index.html, poweruser.html and feedback.html):
 * registers the service worker, starts the account session, then starts the page.
 * God Mode (poweruser) only starts for an admin account; others see a Connect prompt.
 */
(function () {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  if (typeof ConfessionalSession !== 'undefined') ConfessionalSession.init();

  var claimsRoot = document.getElementById('claims-root');
  if (claimsRoot && typeof ClaimsPage !== 'undefined') {
    ClaimsPage.init(claimsRoot);
  }

  var feedbackRoot = document.getElementById('feedback-root');
  if (feedbackRoot && typeof FeedbackPage !== 'undefined') {
    FeedbackPage.init(feedbackRoot);
  }

  var powerRoot = document.getElementById('poweruser-root');
  if (powerRoot && typeof PowerUserPage !== 'undefined') {
    var startedAsAdmin = ConfessionalSession.isAdmin();
    if (startedAsAdmin) PowerUserPage.init(powerRoot);
    else renderGodModeLocked(powerRoot);
    // Becoming (or ceasing to be) an admin on this page: reload so it starts cleanly.
    window.addEventListener(ConfessionalSession.EVENT_NAME, function () {
      if (ConfessionalSession.isAdmin() !== startedAsAdmin) location.reload();
    });
  }

  function renderGodModeLocked(root) {
    root.innerHTML =
      '<div class="claims-hero-bg" aria-hidden="true"></div>' +
      '<div class="godmode-locked">' +
      '<div class="godmode-locked__icon" aria-hidden="true">⚡</div>' +
      '<h1 class="godmode-locked__title">God Mode</h1>' +
      '<p class="godmode-locked__text">God Mode is for admins. Connect with an admin account to continue.</p>' +
      '<p class="godmode-locked__actions">' +
      '<button type="button" class="claims-share-btn claims-share-btn--primary" data-account-connect>Connect</button>' +
      '<a class="claims-share-btn" href="index.html">Back to claims</a></p>' +
      '</div>';
  }
})();
