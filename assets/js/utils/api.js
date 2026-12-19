/**
 * API wrappers for Bar Bill Claims backend (Supabase Edge Function).
 */

(function (global) {
  var CONFIG = global.CONFIRMATIONAL_CONFIG || {};
  var BASE = CONFIG.API_URL || '';

  // Session token from account-session.js (loaded after this file, so read it lazily).
  function sessionToken() {
    return global.ConfessionalSession ? global.ConfessionalSession.token() : '';
  }

  function parseJsonResponse(res) {
    return res.json().then(function (json) {
      if (!res.ok) {
        var msg = json && (json.error || json.message || json.msg);
        throw new Error(msg || ('Request failed (' + res.status + ')'));
      }
      if (json && json.error) throw new Error(json.error);
      return json.data;
    });
  }

  /** GET; pass withSession for admin-only actions so the token rides along as a query parameter. */
  function get(action, params, withSession) {
    var url = new URL(BASE);
    var token = withSession ? sessionToken() : '';
    if (token) url.searchParams.set('sessionToken', token);
    url.searchParams.set('action', action);
    if (params && typeof params === 'object') {
      Object.keys(params).forEach(function (k) {
        var v = params[k];
        if (v !== undefined && v !== null) url.searchParams.set(k, v);
      });
    }
    return fetch(url.toString(), {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' }
    }).then(parseJsonResponse);
  }

  function post(action, body) {
    var payload = Object.assign({ action: action }, body);
    var token = sessionToken();
    if (token) payload.sessionToken = token;
    return fetch(BASE, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'application/json' },
      body: JSON.stringify(payload)
    }).then(parseJsonResponse);
  }

  var api = {
    getDatesWithBills: function () { return get('dates'); },
    getBill: function (date) { return get('bill', { date: date }); },
    getClaims: function (date) { return get('claims', { date: date }); },
    getConfigNames: function () { return get('config'); },
    getProductIcons: function () { return get('productIcons'); },
    getBillImage: function (date) { return get('getBillImage', { date: date }); },
    submitClaims: function (payload) { return post('submitClaims', payload); },
    getAllBillsFull: function () { return get('getAllBillsFull', null, true); },
    getBillsSummary: function () { return get('getBillsSummary', null, true); },
    getBillFull: function (date) { return get('getBillFull', { date: date }, true); },
    analyzeBillImage: function (payload) { return post('analyzeBillImage', payload); },
    completeBillUpload: function (payload) { return post('completeBillUpload', payload); },
    updateBillTotalPaid: function (payload) { return post('updateBillTotalPaid', payload); },
    deleteBill: function (payload) { return post('deleteBill', payload); },
    setBillOpen: function (payload) { return post('setBillOpen', payload); },
    getFinancialOverview: function (billDate) {
      return get('getFinancialOverview', billDate ? { billDate: billDate } : undefined);
    },
    getUserBalanceInfo: function () { return get('getUserBalanceInfo', null, true); },
    getAllTransactions: function () { return get('getAllTransactions', null, true); },
    getUserStatement: function (userName) { return get('getUserStatement', { userName: userName }); },
    recordPayment: function (payload) { return post('recordPayment', payload); },
    updatePayment: function (payload) { return post('updatePayment', payload); },
    deletePayment: function (payload) { return post('deletePayment', payload); },

    // Accounts (Connect / Register / Reset) — see account-session.js
    connect: function (payload) { return post('connect', payload); },
    register: function (payload) { return post('register', payload); },
    resetPassword: function (payload) { return post('resetPassword', payload); },
    previewInvite: function (payload) { return post('previewInvite', payload); },
    changePassword: function (payload) { return post('changePassword', payload); },
    whoAmI: function () { return post('whoAmI', {}); },
    signOut: function () { return post('signOut', {}); },

    // Account admin (admin session required)
    listAccounts: function () { return post('listAccounts', {}); },
    createInvite: function (payload) { return post('createInvite', payload); },
    issueResetCode: function (payload) { return post('issueResetCode', payload); },
    revokeInvite: function (payload) { return post('revokeInvite', payload); },
    setAccountLevel: function (payload) { return post('setAccountLevel', payload); },
    setAccountDisabled: function (payload) { return post('setAccountDisabled', payload); },

    // Feedback reports (feedback-config.js, pages/feedback.js); session required
    submitFeedback: function (payload) { return post('submitFeedback', payload); },
    listFeedback: function (payload) { return post('listFeedback', payload); },
    getFeedback: function (payload) { return post('getFeedback', payload); },
    setFeedbackStatus: function (payload) { return post('setFeedbackStatus', payload); },
    editFeedback: function (payload) { return post('editFeedback', payload); },
    deleteFeedback: function (payload) { return post('deleteFeedback', payload); }
  };

  global.ClaimsAPI = api;
})(typeof window !== 'undefined' ? window : this);
