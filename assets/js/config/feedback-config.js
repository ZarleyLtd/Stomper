/**
 * Stomper's settings for the shared feedback report button (assets/js/components/feedback-report.js,
 * synced from cursor-sites-shared/feedback/). Loaded before it. Spec:
 * cursor-sites-shared/feedback/FEEDBACK_REPORT.md.
 */
var FeedbackReportConfig = {
  cachePrefix: 'stomper-shell-',
  accountEvent: 'stomper-session-changed',
  /** Keep in step with mayReport() in supabase/functions/stomper-api/feedback.ts. */
  canReport: function () {
    return !!(window.Account && window.Account.isAdmin());
  },
  submit: function (payload) {
    return window.Account.call('submitFeedback', payload);
  },
  /** The Reports list is a dialog (assets/js/components/reports.js), not a page. */
  reportsUrl: function () { return '#reports'; },
  openReports: function () { window.Reports.open(); },
  /** The dialog uses Stomper's dialog, input and pill styles (feedback section of style.css). */
  ui: {
    card: 'feedback-card',
    head: 'feedback-head',  /* not dlg-head: the report mounts inside open dialogs, whose head rules would reach it */
    title: 'feedback-title',
    aside: 'feedback-aside',
    body: 'dlg-body feedback-body',
    hint: 'acct-note',
    error: 'acct-msg err feedback-error',
    actions: 'feedback-actions',
    field: 'feedback-field',
    label: 'feedback-label',
    input: 'dlg-input',
    button: 'pill',
    primary: 'accent',
    quiet: 'pill-quiet',
    small: 'pill-small'
  }
};
