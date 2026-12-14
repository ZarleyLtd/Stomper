/* Reports: the bug and idea reports sent with the feedback report button (shared pattern, spec
   cursor-sites-shared/feedback/FEEDBACK_REPORT.md). A dialog lists them newest first with a status
   filter; opening one shows what was sent and, for admins, a Review section (status and a reply to the
   reporter). Reporters see their own reports; admins see everyone's. The feedback-review skill fills in
   the plan line. Report text, page text and field values are shown as text, never as HTML.
   Whoever may change a report (its reporter while it is new, admins always) gets it ready to edit: the
   kind, the description, yellow and red pens to draw on each picture (FeedbackReport.markPicture), and
   Attach a picture while it holds fewer than 3; one Save sends editFeedback and, for admins, the review. */
window.Reports = (function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUSES = ['new', 'planned', 'done', 'declined', 'duplicate'];
  const LABEL = { all: 'All', new: 'New', planned: 'Planned', done: 'Done', declined: 'Declined', duplicate: 'Duplicate' };
  const fmtWhen = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const PENS = [{ color: '#facc15', name: 'yellow' }, { color: '#e11d48', name: 'red' }];

  // marked: stored picture index -> marked JPEG data URL; added: pictures added in this dialog. Sent on Save.
  const st = { status: 'all', mine: false, reports: [], counts: {}, nextBefore: null, canReview: false, current: null,
    marked: {}, added: [] };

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

  const penButton = (pen) => `<button type="button" class="report-pen js-mark" data-color="${pen.color}"
    aria-label="Draw on it in ${pen.name}" title="Draw in ${pen.name}" data-help="reports.pens"><svg viewBox="0 0 24 24" width="18" height="18"
    aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z" fill="${pen.color}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>`;

  /** Stored pictures with the pens (shown marked once drawn on), added ones with the pens and Remove, and Attach while there is room. */
  function picturesHtml(r) {
    const max = (window.FeedbackReport && FeedbackReport.maxImages) || 3;
    const stored = (r.images || []).map((im, i) => {
      if (!im.url) return '<span class="muted">Picture unavailable</span>';
      const m = st.marked[i];
      const img = `<img src="${esc(m || im.url)}" alt="Picture ${i + 1}">`;
      return `<figure class="report-pic${m ? ' is-marked' : ''}" data-pic="s${i}">
        ${m ? `<a>${img}</a>` : `<a href="${esc(im.url)}" target="_blank" rel="noopener">${img}</a>`}
        <figcaption class="report-pens">${PENS.map(penButton).join('')}</figcaption></figure>`;
    }).join('');
    const added = st.added.map((u, i) => `<figure class="report-pic is-new" data-pic="a${i}"><a><img src="${esc(u)}" alt="Added picture ${i + 1}"></a>
      <figcaption class="report-pens">${PENS.map(penButton).join('')}<button type="button" class="report-pen js-remove"
        aria-label="Remove this picture" title="Remove"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path
        d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></figcaption></figure>`).join('');
    const attach = (r.images || []).length + st.added.length < max
      ? '<p class="report-attach"><button type="button" class="pill pill-small js-attach" data-help="reports.attach">Attach a picture</button></p>' : '';
    return stored + added + attach;
  }

  function editHtml(r) {
    const kind = (v, label) => `<label><input type="radio" name="editKind" value="${v}"${r.kind === v ? ' checked' : ''}> ${label}</label>`;
    return `<div class="report-kind" role="radiogroup" aria-label="Kind" data-help="reports.edit">${kind('bug', 'Bug')}${kind('idea', 'Idea')}</div>
      <label data-help="reports.edit">Description
        <textarea id="editDescription" class="dlg-input" rows="5" maxlength="5000">${esc(r.description)}</textarea></label>
      <div class="report-images" id="reportPics" data-help="reports.images">${picturesHtml(r)}</div>
      <input type="file" accept="image/*" hidden id="reportFile">`;
  }

  function renderReport(r) {
    const me = window.Account.account();
    const mine = me && me.handle === r.reporterHandle;
    const ctx = r.context || {};
    const { fields, ...rest } = ctx;
    const canDelete = st.canReview || (mine && r.status === 'new');
    const canEdit = canDelete && !!(window.FeedbackReport && FeedbackReport.markPicture);
    st.marked = {};
    st.added = [];
    $('reportHead').textContent = (r.kind === 'idea' ? 'Idea' : 'Bug') + ' report';
    $('reportBody').innerHTML = `
      <div class="report-tags" data-help="reports.status">
        <span class="report-tag kind-${esc(r.kind)}">${r.kind === 'idea' ? 'Idea' : 'Bug'}</span>
        <span class="report-tag status-${esc(r.status)}">${esc(LABEL[r.status] || r.status)}</span>
        <span class="muted">${esc(r.reporterHandle)} · ${esc(fmtWhen(r.createdAt))}</span>
      </div>
      ${canEdit ? '' : `<p class="report-desc">${esc(r.description)}</p>`}
      ${r.reviewNote && !st.canReview ? `<p class="report-reply" data-help="reports.reply"><b>Reply:</b> ${esc(r.reviewNote)}</p>` : ''}
      ${!canEdit && r.images && r.images.length ? `<div class="report-images" data-help="reports.images">${r.images.map((im, i) => im.url
        ? `<a href="${esc(im.url)}" target="_blank" rel="noopener"><img src="${esc(im.url)}" alt="Picture ${i + 1}"></a>`
        : '<span class="muted">Picture unavailable</span>').join('')}</div>` : ''}
      ${r.url ? `<p class="report-open"><a href="${esc(r.url)}" data-help="reports.openPage">Open this page</a>
        <span class="muted">(${esc(r.page || 'page')}${r.appVersion ? ' · ' + esc(r.appVersion) : ''})</span></p>` : ''}
      ${canEdit || st.canReview ? `<form id="reportForm" class="report-review acct-form">
        ${canEdit ? editHtml(r) : ''}
        ${st.canReview ? reviewHtml(r) : ''}
        <p id="reviewMsg" class="acct-msg" hidden></p>
        <div class="report-actions"><button class="pill" type="button" data-close>Cancel</button>
          <button class="pill accent" type="submit" data-help="reports.save">Save</button></div>
      </form>` : (r.planRef ? `<p class="report-plan"><b>Plan:</b> ${esc(r.planRef)}</p>` : '')}
      <details class="report-more" data-help="reports.captured"><summary>What was captured</summary>
        ${fieldsTable(fields)}
        <pre class="report-pre">${esc(JSON.stringify(rest, null, 2))}</pre>
        ${r.pageText ? `<h3 class="acct-section">Text on the page</h3><pre class="report-pre">${esc(r.pageText)}</pre>` : ''}
      </details>
      ${canDelete ? '<p class="report-del"><button type="button" class="pill" id="reportDelete" data-help="reports.delete">Delete report</button></p>' : ''}`;
  }

  function reviewHtml(r) {
    return `<h3 class="acct-section">Review</h3>
      <label data-help="reports.setStatus">Status
        <select id="reviewStatus" class="dlg-input">${STATUSES.map((s) =>
          `<option value="${s}"${s === r.status ? ' selected' : ''}>${LABEL[s]}</option>`).join('')}</select></label>
      <label id="reviewDupRow" data-help="reports.duplicateOf"${r.status === 'duplicate' ? '' : ' hidden'}>Duplicate of (report id)
        <input id="reviewDup" class="dlg-input" value="${esc(r.duplicateOf || '')}" autocomplete="off" spellcheck="false"></label>
      <label data-help="reports.reply">Reply to the reporter
        <textarea id="reviewNote" class="dlg-input" rows="3" maxlength="2000">${esc(r.reviewNote || '')}</textarea></label>
      <p class="report-plan" data-help="reports.plan"><b>Plan item or fix:</b> ${r.planRef ? esc(r.planRef) : '<span class="muted">none yet</span>'}</p>`;
  }

  async function saveReport(e) {
    e.preventDefault();
    const r = st.current;
    const btn = e.target.querySelector('[type="submit"]');
    const msg = $('reviewMsg');
    btn.disabled = true;
    msg.hidden = true;
    try {
      if ($('editDescription')) {
        const description = $('editDescription').value.trim();
        if (!description) throw new Error('Describe the bug or idea');
        const checked = e.target.querySelector('input[name="editKind"]:checked');
        const kind = checked ? checked.value : r.kind;
        const images = Object.keys(st.marked).map((i) => ({ index: Number(i), base64: st.marked[i], mimeType: 'image/jpeg' }));
        const addImages = st.added.map((u) => ({ base64: u, mimeType: 'image/jpeg' }));
        if (kind !== r.kind || description !== r.description || images.length || addImages.length) {
          const edit = { id: r.id, kind, description };
          if (images.length) edit.images = images;
          if (addImages.length) edit.addImages = addImages;
          await window.Account.call('editFeedback', edit);
        }
      }
      if (st.canReview) {
        const status = $('reviewStatus').value;
        await window.Account.call('setFeedbackStatus', {
          id: r.id, status, reviewNote: $('reviewNote').value,
          duplicateOf: status === 'duplicate' ? $('reviewDup').value.trim() : null,
        });
      }
      // Done with this report: close it and show "Saved" on its row in the refreshed list.
      $('reportDlg').close();
      if ($('reportsDlg').open) {
        await load(false);
        const row = $('reportsList').querySelector(`[data-id="${CSS.escape(r.id)}"]`);
        brief('Saved', row || $('reportsDlg').querySelector('.dlg-head'));
      } else {
        brief('Saved', $('accountBtn'));
      }
    } catch (err) {
      msg.textContent = err.message || 'Could not save the report';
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

  /** A pen (draw on the picture in its colour), Remove (an added picture) or Attach a picture. */
  function editPicture(btn) {
    const r = st.current;
    const redraw = () => { $('reportPics').innerHTML = picturesHtml(r); };
    if (btn.classList.contains('js-attach')) { $('reportFile').click(); return; }
    const key = btn.closest('[data-pic]').dataset.pic;
    const i = Number(key.slice(1));
    const stored = key[0] === 's';
    if (btn.classList.contains('js-remove')) { st.added.splice(i, 1); redraw(); return; }
    const src = stored ? (st.marked[i] || r.images[i].url) : st.added[i];
    FeedbackReport.markPicture(src, { color: btn.dataset.color }).then((u) => {
      if (!u) return;
      if (stored) st.marked[i] = u;
      else st.added[i] = u;
      redraw();
    }).catch((err) => brief(err.message || 'Could not open the picture', btn));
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
    $('reportBody').addEventListener('submit', (e) => { if (e.target.id === 'reportForm') saveReport(e); });
    $('reportBody').addEventListener('change', (e) => {
      if (e.target.id !== 'reportFile') return;
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      FeedbackReport.compressPicture(file).then((u) => {
        st.added.push(u);
        $('reportPics').innerHTML = picturesHtml(st.current);
      }).catch((err) => brief(err.message || 'Could not read the picture', $('reportPics')));
    });
    $('reportBody').addEventListener('click', (e) => {
      const b = e.target.closest('#reportDelete');
      if (b) del(b);
      const pic = e.target.closest('.js-mark, .js-remove, .js-attach');
      if (pic) editPicture(pic);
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
