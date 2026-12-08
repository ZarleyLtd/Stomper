/* Reports: the bug and idea reports sent with the feedback report button (shared pattern, spec
   cursor-sites-shared/feedback/FEEDBACK_REPORT.md). A dialog lists them newest first with a status
   filter; opening one shows what was sent and, for admins, a Review section (status and a reply to the
   reporter). Reporters see their own reports; admins see everyone's. The feedback-review skill fills in
   the plan line. Report text, page text and field values are shown as text, never as HTML. */
window.Reports = (function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUSES = ['new', 'planned', 'done', 'declined', 'duplicate'];
  const LABEL = { all: 'All', new: 'New', planned: 'Planned', done: 'Done', declined: 'Declined', duplicate: 'Duplicate' };
  const fmtWhen = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const st = { status: 'all', mine: false, reports: [], counts: {}, nextBefore: null, canReview: false, current: null };

  function brief(text, el) {
    window.BriefMessage.show(text, el);
    const dlg = el && el.closest('dialog[open]');
    const msgs = document.body.querySelectorAll(':scope > .brief-message');
    if (dlg && msgs.length) dlg.appendChild(msgs[msgs.length - 1]);
  }

  // ---------------------------------------------------------------- list
  function open() {
    if (!window.Account.isSignedIn()) { window.Account.openConnect(); return; }
    if ($('accountDlg').open) $('accountDlg').close();
    if (!$('reportsDlg').open) $('reportsDlg').showModal();
    load(false);
  }

  async function load(more) {
    const list = $('reportsList');
    if (!more) list.innerHTML = '<li class="empty">Loading…</li>';
    $('reportsMore').disabled = true;
    try {
      const r = await window.Account.call('listFeedback', {
        status: st.status, mine: st.mine, before: more ? st.nextBefore : undefined,
      });
      st.reports = more ? st.reports.concat(r.reports) : r.reports;
      st.counts = r.counts || {};
      st.nextBefore = r.nextBefore;
      st.canReview = !!r.canReview;
      render();
    } catch (err) {
      list.innerHTML = `<li class="empty">${esc(err.message || 'Could not load the reports')}</li>`;
    } finally {
      $('reportsMore').disabled = false;
    }
  }

  function render() {
    const total = STATUSES.reduce((n, s) => n + (st.counts[s] || 0), 0);
    $('reportsFilter').innerHTML = ['all'].concat(STATUSES).map((s) => {
      const n = s === 'all' ? total : (st.counts[s] || 0);
      return `<button type="button" class="pill toggle" data-status="${s}" aria-pressed="${st.status === s}">${LABEL[s]} ${n}</button>`;
    }).join('');
    $('reportsMineRow').hidden = !st.canReview;
    $('reportsList').innerHTML = st.reports.map((r) => {
      const first = r.description.split('\n')[0];
      return `<li><button type="button" class="acct-row report-row" data-id="${esc(r.id)}">
        <span class="acct-row-main">
          <span class="report-tags"><span class="report-tag kind-${esc(r.kind)}">${r.kind === 'idea' ? 'Idea' : 'Bug'}</span>
            <span class="report-tag status-${esc(r.status)}">${esc(LABEL[r.status] || r.status)}</span>
            ${r.imageCount ? `<span class="muted">· ${r.imageCount} ${r.imageCount === 1 ? 'picture' : 'pictures'}</span>` : ''}</span>
          <b class="report-title">${esc(first.length > 140 ? first.slice(0, 140) + '…' : first)}</b>
          <span class="acct-row-sub">${esc(r.reporterHandle)} · ${esc(fmtWhen(r.createdAt))}</span>
          ${r.reviewNote ? `<span class="acct-row-sub report-note">${esc(r.reviewNote)}</span>` : ''}
        </span></button></li>`;
    }).join('') || `<li class="empty">${st.status === 'all' ? 'No reports yet' : 'No ' + LABEL[st.status].toLowerCase() + ' reports'}</li>`;
    $('reportsMore').hidden = !st.nextBefore;
  }

  // ---------------------------------------------------------------- one report
  async function show(id) {
    const body = $('reportBody');
    body.innerHTML = '<p class="acct-note">Loading…</p>';
    if (!$('reportDlg').open) $('reportDlg').showModal();
    try {
      const r = (await window.Account.call('getFeedback', { id })).report;
      st.current = r;
      renderReport(r);
    } catch (err) {
      body.innerHTML = `<p class="acct-msg err">${esc(err.message || 'Could not load the report')}</p>`;
    }
  }

  function fieldsTable(fields) {
    if (!fields || !fields.length) return '';
    return `<table class="report-fields"><tbody>${fields.map((f) =>
      `<tr><th>${esc(f.label)}<small>${esc(f.where)}</small></th><td>${esc(f.value)}</td></tr>`).join('')}</tbody></table>`;
  }

  function renderReport(r) {
    const me = window.Account.account();
    const mine = me && me.handle === r.reporterHandle;
    const ctx = r.context || {};
    const { fields, ...rest } = ctx;
    const canDelete = st.canReview || (mine && r.status === 'new');
    $('reportHead').textContent = (r.kind === 'idea' ? 'Idea' : 'Bug') + ' report';
    $('reportBody').innerHTML = `
      <div class="report-tags" data-help="reports.status">
        <span class="report-tag kind-${esc(r.kind)}">${r.kind === 'idea' ? 'Idea' : 'Bug'}</span>
        <span class="report-tag status-${esc(r.status)}">${esc(LABEL[r.status] || r.status)}</span>
        <span class="muted">${esc(r.reporterHandle)} · ${esc(fmtWhen(r.createdAt))}</span>
      </div>
      <p class="report-desc">${esc(r.description)}</p>
      ${r.reviewNote && !st.canReview ? `<p class="report-reply" data-help="reports.reply"><b>Reply:</b> ${esc(r.reviewNote)}</p>` : ''}
      ${r.images && r.images.length ? `<div class="report-images" data-help="reports.images">${r.images.map((im, i) => im.url
        ? `<a href="${esc(im.url)}" target="_blank" rel="noopener"><img src="${esc(im.url)}" alt="Picture ${i + 1}"></a>`
        : '<span class="muted">Picture unavailable</span>').join('')}</div>` : ''}
      ${r.url ? `<p class="report-open"><a href="${esc(r.url)}" data-help="reports.openPage">Open this page</a>
        <span class="muted">(${esc(r.page || 'page')}${r.appVersion ? ' · ' + esc(r.appVersion) : ''})</span></p>` : ''}
      ${st.canReview ? reviewHtml(r) : (r.planRef ? `<p class="report-plan"><b>Plan:</b> ${esc(r.planRef)}</p>` : '')}
      <details class="report-more" data-help="reports.captured"><summary>What was captured</summary>
        ${fieldsTable(fields)}
        <pre class="report-pre">${esc(JSON.stringify(rest, null, 2))}</pre>
        ${r.pageText ? `<h3 class="acct-section">Text on the page</h3><pre class="report-pre">${esc(r.pageText)}</pre>` : ''}
      </details>
      ${canDelete ? '<p class="report-del"><button type="button" class="pill" id="reportDelete" data-help="reports.delete">Delete report</button></p>' : ''}`;
  }

  function reviewHtml(r) {
    return `<form id="reviewForm" class="report-review acct-form">
      <h3 class="acct-section">Review</h3>
      <label data-help="reports.setStatus">Status
        <select id="reviewStatus" class="dlg-input">${STATUSES.map((s) =>
          `<option value="${s}"${s === r.status ? ' selected' : ''}>${LABEL[s]}</option>`).join('')}</select></label>
      <label id="reviewDupRow" data-help="reports.duplicateOf"${r.status === 'duplicate' ? '' : ' hidden'}>Duplicate of (report id)
        <input id="reviewDup" class="dlg-input" value="${esc(r.duplicateOf || '')}" autocomplete="off" spellcheck="false"></label>
      <label data-help="reports.reply">Reply to the reporter
        <textarea id="reviewNote" class="dlg-input" rows="3" maxlength="2000">${esc(r.reviewNote || '')}</textarea></label>
      <p class="report-plan" data-help="reports.plan"><b>Plan item or fix:</b> ${r.planRef ? esc(r.planRef) : '<span class="muted">none yet</span>'}</p>
      <p id="reviewMsg" class="acct-msg" hidden></p>
      <button class="pill accent acct-submit" type="submit" data-help="reports.save">Save review</button>
    </form>`;
  }

  async function saveReview(e) {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]');
    const msg = $('reviewMsg');
    const status = $('reviewStatus').value;
    btn.disabled = true;
    msg.hidden = true;
    try {
      await window.Account.call('setFeedbackStatus', {
        id: st.current.id, status, reviewNote: $('reviewNote').value,
        duplicateOf: status === 'duplicate' ? $('reviewDup').value.trim() : null,
      });
      brief('Saved', btn);
      await show(st.current.id);
      if ($('reportsDlg').open) load(false);
    } catch (err) {
      msg.textContent = err.message || 'Could not save the review';
      msg.className = 'acct-msg err';
      msg.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  let deleteArmed = 0;
  async function del(btn) {
    // Two taps: the first asks, the second deletes (no browser confirm box).
    if (Date.now() > deleteArmed) {
      deleteArmed = Date.now() + 4000;
      btn.textContent = 'Tap again to delete';
      btn.classList.add('accent');
      setTimeout(() => { if (btn.isConnected && Date.now() > deleteArmed) { btn.textContent = 'Delete report'; btn.classList.remove('accent'); } }, 4100);
      return;
    }
    deleteArmed = 0;
    btn.disabled = true;
    try {
      await window.Account.call('deleteFeedback', { id: st.current.id });
      $('reportDlg').close();
      if ($('reportsDlg').open) { load(false); brief('Report deleted', $('reportsList')); }
    } catch (err) {
      brief(err.message || 'Could not delete the report', btn);
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- wiring
  function init() {
    for (const id of ['reportsDlg', 'reportDlg']) {
      const dlg = $(id);
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); // backdrop or ✕
      });
    }
    $('reportsBtn').addEventListener('click', open);
    $('reportsFilter').addEventListener('click', (e) => {
      const b = e.target.closest('[data-status]');
      if (!b) return;
      st.status = b.dataset.status;
      load(false);
    });
    $('reportsMine').addEventListener('change', (e) => { st.mine = e.target.checked; load(false); });
    $('reportsMore').addEventListener('click', () => load(true));
    $('reportsList').addEventListener('click', (e) => {
      const row = e.target.closest('.report-row');
      if (row) show(row.dataset.id);
    });
    $('reportBody').addEventListener('change', (e) => {
      if (e.target.id === 'reviewStatus') $('reviewDupRow').hidden = e.target.value !== 'duplicate';
    });
    $('reportBody').addEventListener('submit', (e) => { if (e.target.id === 'reviewForm') saveReview(e); });
    $('reportBody').addEventListener('click', (e) => {
      const b = e.target.closest('#reportDelete');
      if (b) del(b);
      // Open this page: the address carries the song (#v=…), so close the dialogs to show it.
      if (e.target.closest('.report-open a')) { $('reportDlg').close(); $('reportsDlg').close(); }
    });
    // The Reports button in the account panel: shown to whoever may report or review (admins).
    const sync = () => { $('reportsBtn').hidden = !window.Account.isAdmin(); };
    window.addEventListener(window.Account.EVENT, sync);
    sync();
  }

  return { init, open };
})();
