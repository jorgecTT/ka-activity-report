// ==UserScript==
// @name         KA Activity Pull
// @namespace    https://thumbtack.com/ka-activity
// @version      0.3.2
// @updateURL    https://raw.githubusercontent.com/jorgecTT/ka-activity-report/main/tampermonkey/kaActivityPull.user.js
// @downloadURL  https://raw.githubusercontent.com/jorgecTT/ka-activity-report/main/tampermonkey/kaActivityPull.user.js
// @description  One click: opens the 3 Support Ops KA activity reports, reads every row, and sends them to KA Activity Builder, which creates the KA_activity sheet in the shared folder. Separate from KA Refresh.
// @author       jcardona@thumbtack.com
// @match        https://thumbtack.lightning.force.com/*
// @noframes
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-idle
// ==/UserScript==

/*
 * KA Activity Pull
 * v0.3.2 (Dec 4, 2026) - checkbox cells with no visible text (Is Latest Version)
 *   are read from their hidden helper text or icon name as TRUE/FALSE.
 * v0.3.1 (Dec 4, 2026) - connected to the KA Activity Builder web app.
 * v0.3.0 (Nov 18, 2026) - sends the pull to KA Activity Builder (Apps Script),
 *   which creates the sheet, and shows its link. Column names come from the
 *   header label (v0.2 lost them). Checkbox columns read as TRUE/FALSE.
 *   Reads each report's Filters panel text for the Read me (best effort).
 *   If Google fails, the pull is downloaded as JSON so nothing is lost.
 * v0.2.0 (Nov 18, 2026) - reads the Lightning report grid by cell position.
 *   Salesforce draws a report as 4 stacked tables (corner, header row, left
 *   column, full grid) and only keeps ~30 rows on screen while scrolling.
 *   Every cell carries its row (aria-rowindex on the row) and column
 *   (aria-colindex), so we scroll step by step and collect cells by position
 *   from all 4 tables. Columns = header cells that have data-column-name.
 *   The grid's aria-rowcount gives the real total, so we know when we have
 *   every row. Grouped reports (Search Activity) draw the group cell only on
 *   the first row of the group: missing cells are filled from the row above.
 *   One click runs the 3 reports in a row (state kept in Tampermonkey storage
 *   across page loads) and downloads ka_activity_pull_YYYY-MM-DD.json.
 * v0.1.0 (Nov 18, 2026) - first reader test (read the wrong table).
 * Read-only: changes nothing in Salesforce and sends nothing anywhere yet.
 */

(function () {
  'use strict';

  const SCRIPT_VERSION = '0.3.2';
  // KA Activity Builder web app (Deploy > Manage deployments > Web app URL).
  const BUILDER_URL = 'https://script.google.com/macros/s/AKfycbxfK3xo_pNSM4XJox4g2kHMX5MhbEvLLz_HJ20Zy4YD5ekswo1KPV1__HcBFJ7VejzM/exec';
  const SECRET = 'ka-activity-7Qm2vX9pL4';   // same value as SECRET in Code.js
  const SF_BASE = 'https://thumbtack.lightning.force.com';
  const REPORTS = [
    { key: 'article_stats',   reportId: '00O3q0000076UWFEA2', label: 'Article stats | Support Ops' },
    { key: 'search_activity', reportId: '00O3q000007AiQYEA0', label: 'KA Search Activity | Terms by Date' },
    { key: 'archived_kas',    reportId: '00OVx000006E5ScMAK', label: 'Archived KAs: Support' },
  ];
  const K_STATE = 'KAAP_state';
  const LOAD_TIMEOUT_MS = 90000;   // wait this long for a report to show its rows
  const STALL_MS = 15000;          // stop scrolling after this long with no new rows

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const id15 = id => String(id || '').slice(0, 15);

  function getState() { try { return JSON.parse(GM_getValue(K_STATE, '') || 'null'); } catch (e) { return null; } }
  function setState(s) { GM_setValue(K_STATE, s ? JSON.stringify(s) : ''); }

  function currentReportId() {
    const m = location.pathname.match(/\/lightning\/r\/Report\/(00O[0-9A-Za-z]{12,15})\//);
    return m ? m[1] : null;
  }

  // ---------- finding the report grid ----------
  function collectDocs(doc, out, depth) {
    out.push(doc);
    if (depth > 3) return;
    doc.querySelectorAll('iframe').forEach(f => {
      try { if (f.contentDocument) collectDocs(f.contentDocument, out, depth + 1); } catch (e) { /* cross-origin */ }
    });
  }
  function isShown(el) {
    for (let cur = el; cur; ) {
      const win = cur.ownerDocument && cur.ownerDocument.defaultView;
      const r = cur.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const cs = win && win.getComputedStyle(cur);
      if (cs && (cs.visibility === 'hidden' || cs.display === 'none')) return false;
      cur = win && win.frameElement;
    }
    return true;
  }
  // The report renders in an iframe whose address carries reportId=...
  function docIsReport(doc, reportId) {
    try {
      if ((doc.location && doc.location.href || '').indexOf(id15(reportId)) !== -1) return true;
      const fe = doc.defaultView && doc.defaultView.frameElement;
      if (fe && (fe.getAttribute('src') || '').indexOf(id15(reportId)) !== -1) return true;
    } catch (e) { /* cross-origin */ }
    return false;
  }
  // { doc, tables: [the 4 grid tables], full: the full-grid table, rowCount }
  function findGrid(reportId) {
    const docs = [];
    collectDocs(document, docs, 0);
    for (const d of docs) {
      if (!docIsReport(d, reportId)) continue;
      const tables = Array.from(d.querySelectorAll('table.data-grid-table'));
      const full = tables.find(t => t.classList.contains('data-grid-full-table') && isShown(t));
      if (!full) continue;
      const rowCount = parseInt(full.getAttribute('aria-rowcount') || '0', 10);
      if (!rowCount) continue;
      return { doc: d, tables, full, rowCount };
    }
    return null;
  }
  function scrollParent(el) {
    for (let cur = el; cur; cur = cur.parentElement) {
      const cs = cur.ownerDocument.defaultView.getComputedStyle(cur);
      if (/(auto|scroll)/.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 5) return cur;
    }
    return null;
  }

  // ---------- reading cells ----------
  function cellText(el) {
    // Checkbox columns (Is Latest Version) draw an icon, not text.
    const box = el.querySelector('input[type="checkbox"], [role="checkbox"], img[alt], [class*="checkbox"]');
    if (box) {
      const st = box.getAttribute('aria-checked') || (box.checked !== undefined && box.tagName === 'INPUT' ? String(box.checked) : '') ||
        box.getAttribute('alt') || box.getAttribute('title') || '';
      if (/^(true|checked)$/i.test(st)) return 'TRUE';
      if (/^(false|not checked|unchecked)$/i.test(st)) return 'FALSE';
    }
    const c = el.cloneNode(true);
    c.querySelectorAll('.slds-assistive-text, .assistiveText, button, [role="button"], input, svg, .data-grid-resize-slider').forEach(x => x.remove());
    const text = (c.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text;
    return iconValue(el);
  }

  // A cell with no visible text may still say true/false with an icon:
  // hidden helper text ("True"), an icon name (utility:check), or a label/title.
  function iconValue(el) {
    const bits = [];
    el.querySelectorAll('.slds-assistive-text, .assistiveText').forEach(x => bits.push(x.textContent || ''));
    el.querySelectorAll('[aria-label], [title], [alt], [data-key], [icon-name], [iconname]').forEach(x => {
      ['aria-label', 'title', 'alt', 'data-key', 'icon-name', 'iconname'].forEach(a => bits.push(x.getAttribute(a) || ''));
    });
    el.querySelectorAll('use').forEach(u => bits.push(u.getAttribute('href') || u.getAttribute('xlink:href') || ''));
    const all = bits.join(' ').toLowerCase();
    if (/\b(false|not checked|unchecked)\b/.test(all)) return 'FALSE';
    if (/\b(true|checked)\b|#check\b|utility:check\b|\bcheck\b/.test(all)) return 'TRUE';
    return '';
  }

  // The visible column name: a title/tooltip if there is one, else the text
  // without the "Column Actions" / "Sorted by..." helper text.
  function headerLabel(th) {
    for (const el of th.querySelectorAll('[title], [data-tooltip]')) {
      const t = (el.getAttribute('title') || el.getAttribute('data-tooltip') || '').trim();
      if (t && !/column actions|sorted by|resize/i.test(t)) return t;
    }
    const api = th.getAttribute('data-column-name') || '';
    return (th.textContent || '').replace(api, '').replace(/Column Actions/gi, '')
      .replace(/Sorted by[^]*$/i, '').replace(/\b(Ascending|Descending)\b/g, '').replace(/\s+/g, ' ').trim();
  }

  // Header cells with a data-column-name are the real columns (the row-number column has none).
  function readHeaders(grid) {
    const cols = new Map(); // colindex -> { name, api }
    for (const t of grid.tables) {
      t.querySelectorAll('th[data-fixed-row="true"][data-column-name]').forEach(th => {
        const ci = parseInt(th.getAttribute('aria-colindex') || '0', 10);
        if (!ci || cols.has(ci)) return;
        cols.set(ci, { name: headerLabel(th), api: th.getAttribute('data-column-name') });
      });
    }
    return Array.from(cols.entries()).sort((a, b) => a[0] - b[0]).map(([ci, h]) => Object.assign({ ci }, h));
  }

  // Add every data cell on screen to cells: Map(rowindex -> Map(colindex -> text)).
  function takeCells(grid, cells) {
    let added = 0;
    for (const t of grid.tables) {
      for (const tr of t.querySelectorAll('tr[aria-rowindex]')) {
        if (tr.classList.contains('data-grid-header-row')) continue;
        const ri = parseInt(tr.getAttribute('aria-rowindex'), 10);
        if (!ri) continue;
        let row = cells.get(ri);
        if (!row) { row = new Map(); cells.set(ri, row); added++; }
        for (const c of tr.children) {
          const ci = parseInt(c.getAttribute('aria-colindex') || '0', 10);
          if (!ci || row.has(ci)) continue;
          row.set(ci, cellText(c));
        }
      }
    }
    return added;
  }

  async function waitForGrid(reportId, onWait) {
    const start = Date.now();
    while (Date.now() - start < LOAD_TIMEOUT_MS) {
      const g = findGrid(reportId);
      if (g && g.full.querySelector('tr[aria-rowindex]:not(.data-grid-header-row)')) return g;
      if (onWait) onWait(Math.round((Date.now() - start) / 1000));
      await sleep(1000);
    }
    return null;
  }

  async function readReport(rep, onProgress) {
    let grid = await waitForGrid(rep.reportId, s => onProgress && onProgress('Waiting for the report to load… ' + s + ' s'));
    if (!grid) return { ok: false, why: 'The report did not show its rows within ' + (LOAD_TIMEOUT_MS / 1000) + ' seconds.' };
    await sleep(1500); // let the first rows settle

    const headerRows = grid.full.querySelectorAll('tr.data-grid-header-row').length || 1;
    const expected = grid.rowCount - headerRows;
    const cells = new Map();
    const scrollerOf = g => scrollParent(g.full) || g.doc.scrollingElement;
    let scroller = scrollerOf(grid);
    scroller.scrollTop = 0;
    await sleep(800);
    takeCells(grid, cells);

    for (let pass = 0; pass < 3 && cells.size < expected; pass++) {
      if (pass > 0) { scroller.scrollTop = 0; await sleep(1500); takeCells(grid, cells); }
      let lastNew = Date.now();
      while (cells.size < expected && Date.now() - lastNew < STALL_MS) {
        const before = scroller.scrollTop;
        scroller.scrollTop = before + Math.max(150, Math.floor(scroller.clientHeight * 0.6));
        await sleep(350);
        if (scroller.scrollTop === before) {
          await sleep(1200);
          scroller.scrollTop = Math.max(0, before - 300); await sleep(300);
          scroller.scrollTop = scroller.scrollHeight; await sleep(500);
        }
        const fresh = findGrid(rep.reportId);
        if (fresh && fresh.full !== grid.full) { grid = fresh; scroller = scrollerOf(grid); }
        if (takeCells(grid, cells) > 0) lastNew = Date.now();
        if (onProgress) onProgress(cells.size + ' of ' + expected + ' rows');
      }
    }
    try { scroller.scrollTop = 0; } catch (e) { /* gone */ }

    const headers = readHeaders(grid);
    // Rows in order; a cell Salesforce did not draw (group cell under the first
    // row of its group) takes the value of the row above. Empty cells stay empty.
    const order = Array.from(cells.keys()).sort((a, b) => a - b);
    const prev = {};
    const filledCols = {};
    const rows = order.map(ri => {
      const row = cells.get(ri);
      return headers.map(h => {
        if (row.has(h.ci)) { prev[h.ci] = row.get(h.ci); return row.get(h.ci); }
        filledCols[h.name] = (filledCols[h.name] || 0) + 1;
        return prev[h.ci] !== undefined ? prev[h.ci] : '';
      });
    });
    const filters = await readFilters(grid.doc);
    const pageText = ((grid.doc.body && grid.doc.body.innerText) || '');
    const tr = pageText.match(/Total Records\s*([\d,]+)/i);
    return {
      ok: true,
      label: rep.label, reportId: rep.reportId,
      headers: headers.map(h => h.name),
      apiNames: headers.map(h => h.api),
      rows,
      rowsRead: rows.length,
      rowsExpected: expected,
      complete: rows.length >= expected,
      totalRecordsOnPage: tr ? parseInt(tr[1].replace(/,/g, ''), 10) : null,
      filledFromRowAbove: filledCols,
      filters,
      reportSummaryText: pageText.slice(0, 600),
    };
  }

  // Opens the report's Filters panel, copies its text, closes it. Best effort:
  // if the panel is not found, the Read me just leaves the filters out.
  async function readFilters(doc) {
    try {
      const btn = Array.from(doc.querySelectorAll('button')).find(b =>
        /^filters$/i.test((b.getAttribute('title') || b.getAttribute('aria-label') || b.textContent || '').trim()));
      if (!btn) return '';
      const findPanel = () => Array.from(doc.querySelectorAll('div, section, aside')).filter(el =>
        isShown(el) && /Filtered By/i.test(el.innerText || '') && (el.innerText || '').length < 3000)
        .sort((a, b) => (a.innerText.length - b.innerText.length))[0];
      let panel = findPanel(), opened = false;
      if (!panel) {
        btn.click(); opened = true;
        for (let i = 0; i < 10 && !(panel = findPanel()); i++) await sleep(400);
      }
      const text = panel ? panel.innerText.replace(/\n{2,}/g, '\n').replace(/^Filters\n/i, '').trim() : '';
      if (opened) { btn.click(); await sleep(400); }
      return text.slice(0, 1500);
    } catch (e) { return ''; }
  }

  // Name of the Salesforce user who runs it (for the Read me). Best effort.
  async function whoAmI() {
    try {
      const r = await fetch('/services/data/v59.0/chatter/users/me', { credentials: 'include', headers: { Accept: 'application/json' } });
      if (!r.ok) return '';
      const j = await r.json();
      return j.name || j.displayName || '';
    } catch (e) { return ''; }
  }

  function postBuilder(payload) {
    return new Promise((resolve, reject) => {
      if (!BUILDER_URL) { reject(new Error('BUILDER_URL is not set in the script yet')); return; }
      GM_xmlhttpRequest({
        method: 'POST', url: BUILDER_URL, timeout: 300000,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        data: JSON.stringify(Object.assign({ secret: SECRET }, payload)),
        onload(resp) {
          try { resolve(JSON.parse(resp.responseText)); }
          catch (e) {
            reject(new Error(/<html|<!DOCTYPE/i.test(resp.responseText || '')
              ? 'Google answered with a sign-in or error page (HTTP ' + resp.status + ')'
              : 'Bad answer from Google (HTTP ' + resp.status + ')'));
          }
        },
        onerror() { reject(new Error('Could not reach Google')); },
        ontimeout() { reject(new Error('Google took too long to answer')); },
      });
    });
  }

  // ---------- one-click run across the 3 reports ----------
  function reportUrl(id) { return SF_BASE + '/lightning/r/Report/' + id + '/view'; }

  function start() {
    setState({ i: 0, startedAt: new Date().toISOString(), results: {} });
    step();
  }

  let _running = false;
  async function step() {
    const st = getState();
    if (!st || _running) return;
    const rep = REPORTS[st.i];
    if (!rep) return finish(st);
    if (id15(currentReportId()) !== id15(rep.reportId)) {
      msg((st.i + 1) + ' of 3: opening "' + rep.label + '"…');
      // Open it once; if the page has not changed after 30 s, try again.
      if (st.openedKey !== rep.key || Date.now() - (st.openedAt || 0) > 30000) {
        st.openedKey = rep.key; st.openedAt = Date.now(); setState(st);
        location.assign(reportUrl(rep.reportId));
      }
      return;
    }
    _running = true;
    setButton(true);
    try {
      const res = await readReport(rep, t => msg((st.i + 1) + ' of 3: "' + rep.label + '"\n' + t + '\nKeep this tab open.'));
      const s2 = getState(); if (!s2) return; // stopped
      if (!res.ok) { stop(res.why + '\nNothing was saved. Click the button to try again.'); return; }
      s2.results[rep.key] = res;
      s2.i++;
      setState(s2);   // the 1-second check opens the next report
    } catch (e) {
      stop('Something failed on "' + rep.label + '": ' + (e && e.message || e));
    } finally {
      _running = false;
    }
  }

  function downloadBackup(out) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
    a.download = 'ka_activity_pull_' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
  }

  function linesOf(st) {
    return REPORTS.map(r => {
      const x = st.results[r.key];
      return (x && x.complete ? '\u2713 ' : '\u26A0 ') + r.label + ': ' + (x ? x.rowsRead + ' of ' + x.rowsExpected + ' rows' : 'not read');
    }).join('\n');
  }

  let _finishing = false;
  async function finish(st) {
    if (_finishing) return;
    _finishing = true;
    const out = {
      script: 'KA Activity Pull ' + SCRIPT_VERSION, startedAt: st.startedAt, finishedAt: new Date().toISOString(),
      ranBy: await whoAmI(), browserTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, reports: st.results,
    };
    setState(null);
    msg('Read all 3 reports:\n' + linesOf(st) + '\n\nCreating the sheet in Google\u2026');
    try {
      const res = await postBuilder({ action: 'build', pull: out });
      if (!res || !res.ok) throw new Error((res && res.error) || 'no answer');
      showDone(res, st);
    } catch (e) {
      downloadBackup(out);
      msg('The reports were read, but the sheet was not created:\n' + e.message +
          '\n\nA backup file (ka_activity_pull_....json) was saved in your Downloads.');
    } finally {
      _finishing = false;
      setButton(false);
    }
  }

  function showDone(res, st) {
    let el = document.getElementById('kaap-msg');
    if (!el) { el = document.createElement('div'); el.id = 'kaap-msg'; document.body.appendChild(el); }
    el.textContent = '';
    const t = document.createElement('div');
    t.textContent = 'Done: ' + res.name + '\n' + linesOf(st) + (res.warnings && res.warnings.length ? '\n\nCheck: ' + res.warnings.join('\n') : '');
    const a = document.createElement('a');
    a.href = res.url; a.target = '_blank'; a.textContent = 'Open the sheet';
    a.style.cssText = 'display:inline-block;margin-top:8px;font-weight:600;color:#5B21B6';
    const x = document.createElement('div');
    x.textContent = '\u2715'; x.title = 'Close';
    x.style.cssText = 'position:absolute;top:6px;right:10px;cursor:pointer;color:#8A8D91';
    x.addEventListener('click', () => el.remove());
    el.style.position = 'fixed';
    el.append(x, t, a);
  }

  function stop(text) { setState(null); _running = false; setButton(false); msg(text); }

  // ---------- UI ----------
  GM_addStyle(`
    #kaap-btn{position:fixed;right:24px;bottom:72px;z-index:99999;background:#5B21B6;color:#fff;border:0;border-radius:6px;
      padding:10px 14px;font:600 13px/1.2 -apple-system,Segoe UI,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.25);cursor:pointer}
    #kaap-btn.busy{background:#7C3AED}
    #kaap-msg{position:fixed;right:24px;bottom:120px;z-index:99999;max-width:380px;background:#fff;color:#2F3033;border:1px solid #D3D4D5;
      border-radius:6px;padding:10px 12px;font:12px/1.5 -apple-system,Segoe UI,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15);white-space:pre-line}
  `);

  function msg(text) {
    let el = document.getElementById('kaap-msg');
    if (!text) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'kaap-msg'; document.body.appendChild(el); }
    el.textContent = text;
  }
  function setButton(busy) {
    const b = document.getElementById('kaap-btn'); if (!b) return;
    b.classList.toggle('busy', busy);
    b.textContent = busy ? 'KA Activity: stop' : 'KA Activity: pull all 3';
  }
  function ensureButton() {
    if (document.getElementById('kaap-btn')) return;
    const b = document.createElement('button');
    b.id = 'kaap-btn';
    b.addEventListener('click', () => {
      if (getState()) { stop('Stopped. Nothing was saved.'); return; }
      start();
    });
    document.body.appendChild(b);
    setButton(!!getState());
  }

  // Lightning changes its address without reloading: check every second and
  // continue a run that is in progress.
  setInterval(() => {
    ensureButton();
    if (getState() && !_running) step();
  }, 1000);

  console.log('[KA Activity Pull] v' + SCRIPT_VERSION + ' loaded');
})();
