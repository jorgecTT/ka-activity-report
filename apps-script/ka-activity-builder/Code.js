/**
 * KA Activity Builder v0.2.0 (Dec 4, 2026)
 * v0.2.2 - checkAccess() no longer leaves a test file in the folder.
 * v0.2.1 - Read me and data tabs link to the KA activity artifact.
 * v0.2.0 - saves to the KA Activity Report folder (Field Enablement > Content &
 *   Communications > Internal KA Content), limited to Jorge and Nichole.
 *   Search Term cleaning also fixes doubled quotes (""x"" -> "x") and a
 *   stray backslash at the end.
 * v0.1.0 (Nov 18, 2026) - first version.
 * Separate from the Content Index tools. Owner: Jorge Cardona. Used by Nichole Jensen.
 *
 * Receives the 3 Salesforce report reads from the "KA Activity Pull" Tampermonkey
 * script, cleans them and creates one Google Sheet per run:
 *   Read me | Article stats | Support Ops | KA Search Activity | Terms by Date | Archived KAs
 * Saves it in the KA activity shared folder and adds its link at the top of the
 * "Support Ops — Knowledge Article activity" Doc.
 *
 * Cleaning: drops the report's grand-total row; Search Term loses the "(n)" count
 * Salesforce adds to group rows and the backslashes it adds before punctuation;
 * "-" becomes an empty cell; numbers become numbers; dates become real dates
 * shown as YYYY-MM-DD (YYYY-MM-DD HH:MM when Salesforce shows a time);
 * Full Article URL is built from URL Name. Blank Search Term rows were already
 * filled with the term above by the Tampermonkey script.
 *
 * Test mode: set Script Property FOLDER_ID to another folder. Then sheets go there
 * and the index Doc is not touched. Delete the property to use the shared folder.
 *
 * Editor functions: testVersion() (logs the version), checkAccess() (checks the
 * folder and the Doc can be written).
 */

const VERSION = '0.2.2';
const SECRET = 'ka-activity-7Qm2vX9pL4';                      // same value in kaActivityPull.user.js
const SHARED_FOLDER_ID = '1I1ENdKmz5e8OfS27e0c22kbwIjWvPlJY';  // KA Activity Report folder (Internal KA Content)
const INDEX_DOC_ID = '1LvsdHJjVk5dKevXrzsZfduOl1CfB834pHjS_92qd8eM'; // Support Ops — Knowledge Article activity
const ARTIFACT_URL = 'https://claude.ai/artifact/XJUCLm1KhJxa8g4KBTrfF7';                                       // KA artifact link: empty = "coming soon"
const SF = 'https://thumbtack.lightning.force.com';
const CONTACTS = [
  ['Questions about the data or the KAs', 'Nichole Jensen'],
  ['Questions about the pull script', 'Jorge Cardona'],
];

// One entry per report: tab name, Salesforce report, and how to clean each column
// (by Salesforce API name, so a renamed or moved column still lands right).
// type: text | term | int | num | date | datetime | bool | url
const REPORTS = {
  article_stats: {
    tab: 'Article stats | Support Ops',
    reportId: '00O3q0000076UWFEA2',
    about: 'Every Support Ops KA with views: lifetime Total Views and the current Score, plus version, publish and edit dates. One row per KA.',
    cols: {
      'KnowledgeArticle.Title': ['Title', 'text'],
      'KnowledgeArticleViewStat.ViewCount': ['Total Views', 'int'],
      'KnowledgeArticleViewStat.NormalizedScore': ['Score', 'num'],
      'KnowledgeArticle.VersionNumber': ['Version Number', 'int'],
      'KnowledgeArticle.LastPublishedDate': ['Last Published Date', 'datetime'],
      'KnowledgeArticle.LastModifiedDate': ['Last Modified Date', 'date'],
      'KnowledgeArticle.LastModifiedBy.Name': ['Last Modified By: Full Name', 'text'],
      'KnowledgeArticleViewStat.Id': ['View Stat ID', 'text'],
      'KnowledgeArticle.Id': ['Knowledge Article ID', 'text'],
      'KnowledgeArticle.FirstPublishedDate': ['First Published Date', 'datetime'],
      'KnowledgeArticle.CreatedDate': ['Created Date', 'date'],
      'KnowledgeArticle.CreatedBy.Name': ['Created By: Full Name', 'text'],
      'KnowledgeArticleViewStat.Channel': ['Channel', 'text'],
      'KnowledgeArticle.ArticleType': ['Article Type', 'text'],
    },
  },
  search_activity: {
    tab: 'KA Search Activity | Terms by Date',
    reportId: '00O3q000007AiQYEA0',
    about: 'What reps searched for in Knowledge, by day, and which KA they clicked. One row per search term + date + clicked KA. Clicked Article Title is empty when nobody clicked.',
    dateCol: 'Search Date',
    cols: {
      'SearchActivity.SearchTerm': ['Search Term', 'term'],
      'SearchActivity.ClickedRecordName': ['Clicked Article Title', 'text'],
      'SearchActivity.CountQueries': ['Number of Searches', 'int'],
      'SearchActivity.ClickRank': ['Average Click Rank', 'num'],
      'SearchActivity.QueryDate': ['Search Date', 'date'],
      'SearchActivity.AvgNumResults': ['Number of Results', 'num'],
      'SearchActivity.Period': ['Duration', 'text'],
      'SearchActivity.CountUsers': ['Number of Users', 'int'],
      'SearchActivity.KbChannel': ['Channel', 'text'],
    },
  },
  archived_kas: {
    tab: 'Archived KAs',
    reportId: '00OVx000006E5ScMAK',
    about: 'Support KAs that have been archived, newest first, with who archived them and their last publish and edit dates.',
    dateCol: 'Archived Date',
    cols: {
      'Knowledge__kav.Title': ['Title', 'text'],
      'Knowledge__ka.ArchivedDate': ['Archived Date', 'datetime'],
      'Knowledge__ka.ArchivedBy.Name': ['Archived By: Full Name', 'text'],
      'Knowledge__ka.LastPublishedDate': ['Last Published Date', 'datetime'],
      'Knowledge__ka.LastModifiedDate': ['Last Modified Date', 'date'],
      'Knowledge__ka.LastModifiedBy.Name': ['Last Modified By: Full Name', 'text'],
      'Knowledge__ka.ArticleNumber': ['Article Number', 'text'],
      'Knowledge__ka.CreatedBy.Name': ['Created By: Full Name', 'text'],
      'Knowledge__kav.VersionNumber': ['Version Number', 'int'],
      'Knowledge__kav.IsLatestVersion': ['Is Latest Version', 'bool'],
      'Knowledge__kav.ValidationStatus': ['Validation Status', 'text'],
      'Knowledge__kav.UrlName': ['URL Name', 'text'],
      'Knowledge__kav.FullArticleURL__c': ['Full Article URL', 'url'],
    },
  },
};
const ORDER = ['article_stats', 'search_activity', 'archived_kas'];

// ---------------------------------------------------------------------------
// Web app
// ---------------------------------------------------------------------------
function doGet(e) {
  return json({ ok: true, app: 'KA Activity Builder', server: VERSION });
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.secret !== SECRET) return json({ ok: false, code: 'BAD_SECRET', error: 'Wrong key' });
    if (body.action === 'version') return json({ ok: true, server: VERSION });
    if (body.action !== 'build') return json({ ok: false, code: 'BAD_ACTION', error: 'Unknown action', server: VERSION });
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try { return json(build(body.pull || {})); } finally { lock.releaseLock(); }
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err), server: VERSION });
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Build the sheet
// ---------------------------------------------------------------------------
function build(pull) {
  const reports = pull.reports || {};
  for (const k of ORDER) {
    if (!reports[k] || !reports[k].rows) throw new Error('Missing report: ' + REPORTS[k].tab);
  }
  const tz = Session.getScriptTimeZone();
  const pulledAt = pull.finishedAt ? new Date(pull.finishedAt) : new Date();
  const testFolderId = PropertiesService.getScriptProperties().getProperty('FOLDER_ID');
  const folder = DriveApp.getFolderById(testFolderId || SHARED_FOLDER_ID);

  // File name: KA_activity (MM-DD-YYYY), with " - 2", " - 3"... if that day already has one.
  const base = 'KA_activity (' + Utilities.formatDate(pulledAt, tz, 'MM-dd-yyyy') + ')';
  let name = base;
  for (let n = 2; folder.getFilesByName(name).hasNext(); n++) name = base + ' - ' + n;

  // Clean every report first, so a problem stops the run before a sheet exists.
  const clean = {};
  for (const k of ORDER) clean[k] = cleanReport(k, reports[k]);

  const ss = SpreadsheetApp.create(name);
  ss.setSpreadsheetTimeZone(tz);
  const file = DriveApp.getFileById(ss.getId());
  file.moveTo(folder);

  const readme = ss.getSheets()[0].setName('Read me');
  for (const k of ORDER) writeDataTab(ss, k, clean[k]);
  writeReadme(readme, pull, clean, pulledAt, tz);
  ss.setActiveSheet(readme);
  SpreadsheetApp.flush();

  let indexNote = 'skipped (test folder)';
  if (!testFolderId) {
    try { addToIndexDoc(name, ss.getUrl(), pulledAt, tz); indexNote = 'added'; }
    catch (err) { indexNote = 'not added: ' + err.message; }
  }

  return {
    ok: true, server: VERSION, name: name, url: ss.getUrl(), index: indexNote,
    counts: ORDER.reduce((o, k) => (o[k] = clean[k].rows.length, o), {}),
    warnings: ORDER.reduce((a, k) => a.concat(clean[k].warnings), []),
  };
}

// ---------------------------------------------------------------------------
// Cleaning
// ---------------------------------------------------------------------------
function cleanReport(key, rep) {
  const cfg = REPORTS[key];
  const api = rep.apiNames || [];
  const warnings = [];
  // Columns in the order Salesforce sends them. Unknown columns are kept as text.
  const cols = api.map((a, i) => {
    const c = cfg.cols[a];
    if (!c) warnings.push(cfg.tab + ': new column "' + (rep.headers[i] || a) + '" kept as text');
    return { api: a, label: c ? c[0] : (rep.headers[i] || a.split('.').pop()), type: c ? c[1] : 'text', i: i };
  });
  Object.keys(cfg.cols).forEach(a => { if (api.indexOf(a) === -1) warnings.push(cfg.tab + ': column "' + cfg.cols[a][0] + '" is no longer in the report'); });

  let rows = rep.rows.slice();
  // Grand-total row at the end: first cell empty, or "Total(1100)" in a grouped report.
  while (rows.length && (/^\s*$/.test(rows[rows.length - 1][0]) || /^Total\s*\(\d[\d,]*\)$/i.test(rows[rows.length - 1][0]))) rows.pop();

  const urlIdx = cols.findIndex(c => c.api === 'Knowledge__kav.UrlName');
  rows = rows.map(r => cols.map(c => cleanValue(c.type, r[c.i], urlIdx >= 0 ? r[cols[urlIdx].i] : '')));

  if (rep.rowsExpected >= 2000) warnings.push(cfg.tab + ': Salesforce shows at most 2,000 rows, so this report may be cut off.');
  if (rep.complete === false) warnings.push(cfg.tab + ': read ' + rep.rowsRead + ' of ' + rep.rowsExpected + ' rows.');

  // Date range of the data, for the Read me.
  let range = '';
  if (cfg.dateCol) {
    const di = cols.findIndex(c => c.label === cfg.dateCol);
    const ds = di < 0 ? [] : rows.map(r => r[di]).filter(d => d instanceof Date).sort((a, b) => a - b);
    if (ds.length) range = [ds[0], ds[ds.length - 1]];
  }
  return { cols: cols, rows: rows, warnings: warnings, range: range, filters: rep.filters || '' };
}

function cleanValue(type, v, urlName) {
  v = v === undefined || v === null ? '' : String(v).trim();
  if (type === 'url') return urlName ? SF + '/articles/Knowledge/' + urlName : '';
  if (v === '-' || v === '') return '';
  switch (type) {
    case 'term':
      return v.replace(/\s*\(\d[\d,]*\)$/, '').replace(/\\(.)/g, '$1').replace(/\\+$/, '')
        .replace(/""/g, '"').trim();
    case 'int':
    case 'num': {
      const n = Number(v.replace(/,/g, ''));
      return isNaN(n) ? v : n;
    }
    case 'date':
    case 'datetime':
      return parseSfDate(v) || v;
    case 'bool':
      if (/^(true|checked|yes|1)$/i.test(v)) return true;
      if (/^(false|not checked|unchecked|no|0)$/i.test(v)) return false;
      return v;
    default:
      return v;
  }
}

// "3/4/2026 6:02 PM" or "10/7/2026" as Salesforce shows them (no time zone change).
function parseSfDate(v) {
  const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP]M))?$/i);
  if (!m) return null;
  let h = m[4] ? parseInt(m[4], 10) % 12 : 0;
  if (m[6] && /pm/i.test(m[6])) h += 12;
  return new Date(+m[3], +m[1] - 1, +m[2], h, m[5] ? +m[5] : 0);
}

// ---------------------------------------------------------------------------
// Writing tabs
// ---------------------------------------------------------------------------
function artifactLine() {
  return ARTIFACT_URL ? 'KA activity artifact: ' + ARTIFACT_URL : 'KA activity artifact: coming soon';
}

function writeDataTab(ss, key, c) {
  const cfg = REPORTS[key];
  const sh = ss.insertSheet(cfg.tab);
  const width = c.cols.length;
  const nRows = c.rows.length;
  sh.getRange(1, 1).setValue(artifactLine()).setFontStyle('italic').setFontColor('#5B5D62');
  if (ARTIFACT_URL) sh.getRange(1, 1).setFormula('=HYPERLINK("' + ARTIFACT_URL + '","KA activity artifact")');
  sh.getRange(2, 1, 1, width).setValues([c.cols.map(x => x.label)])
    .setFontWeight('bold').setBackground('#EEF1F5');
  if (nRows) {
    // Text columns as plain text, so IDs like 000014282 and terms like "=..." stay as written.
    c.cols.forEach((col, j) => {
      const r = sh.getRange(3, j + 1, nRows, 1);
      if (col.type === 'date') r.setNumberFormat('yyyy-mm-dd');
      else if (col.type === 'datetime') r.setNumberFormat('yyyy-mm-dd hh:mm');
      else if (col.type === 'int') r.setNumberFormat('0');
      else if (col.type === 'num') r.setNumberFormat('0.0000');
      else if (col.type !== 'bool') r.setNumberFormat('@');
    });
    sh.getRange(3, 1, nRows, width).setValues(c.rows);
  }
  sh.setFrozenRows(2);
  sh.getRange(2, 1, Math.max(nRows, 1) + 1, width).createFilter();
  c.cols.forEach((col, j) => sh.setColumnWidth(j + 1, col.label === 'Title' || /Article Title|Search Term/.test(col.label) ? 360 : 150));
  // Trim the empty grid so the file stays small.
  if (sh.getMaxRows() > nRows + 2) sh.deleteRows(nRows + 3, sh.getMaxRows() - nRows - 2);
  if (sh.getMaxColumns() > width) sh.deleteColumns(width + 1, sh.getMaxColumns() - width);
}

function writeReadme(sh, pull, clean, pulledAt, tz) {
  const f = d => Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  const rows = [];
  const add = (a, b) => rows.push([a || '', b || '']);
  add('Support Ops Knowledge Article activity, ' + Utilities.formatDate(pulledAt, tz, 'MMM d, yyyy'));
  add();
  add('Pulled', Utilities.formatDate(pulledAt, tz, 'yyyy-MM-dd HH:mm') + ' (' + tz + ')' + (pull.ranBy ? ' by ' + pull.ranBy : ''));
  add('KA activity artifact', ARTIFACT_URL || 'Coming soon');
  add();
  add('Sources');
  for (const k of ORDER) {
    const cfg = REPORTS[k], c = clean[k];
    add(cfg.tab, SF + '/lightning/r/Report/' + cfg.reportId + '/view');
    add('   Rows', String(c.rows.length));
    if (c.range) add('   Date range in the data', f(c.range[0]) + ' to ' + f(c.range[1]));
    if (c.filters) add('   Report filters (as shown in Salesforce)', c.filters);
  }
  add();
  add('Tabs');
  for (const k of ORDER) add(REPORTS[k].tab, REPORTS[k].about);
  add();
  add('How to read Score and Total Views');
  add('Score', 'A recency-weighted measure of how often an article was viewed lately, not a quality rating. Each view adds weight that halves about every 15 days, so a high Score means reps are opening the article now. If views stop, the Score decays toward zero.');
  add('Total Views', 'Lifetime views since the article was created.');
  add('Score vs. Total Views', 'They answer different questions and often diverge: Score is "are reps pulling this up right now", Total Views is the lifetime footprint. Among scores near 0, ordering is mostly noise; compare Total Views instead.');
  add();
  add('How the data was cleaned');
  add('Search Term', 'Salesforce prints each term only on the first row of its group. Every row now has its term, so sorting and filtering keep it. The "(n)" count, the backslashes and the doubled quotes Salesforce adds were removed.');
  add('Empty cells', 'A "-" in Salesforce is an empty cell here (for example, no click).');
  add('Dates', 'Shown as YYYY-MM-DD (with HH:MM when Salesforce shows a time), in the Salesforce time zone of the person who ran the pull.');
  add('Totals', 'The report total rows were removed. Each data tab starts with the artifact link in row 1 and the column names in row 2.');
  add();
  add('Contact');
  CONTACTS.forEach(c => add(c[0], c[1]));

  sh.getRange(1, 1, rows.length, 2).setValues(rows).setNumberFormat('@').setWrap(true).setVerticalAlignment('top');
  sh.setColumnWidth(1, 300);
  sh.setColumnWidth(2, 700);
  sh.getRange(1, 1).setFontSize(14).setFontWeight('bold');
  rows.forEach((r, i) => {
    if (r[0] && !r[1] && i > 0) sh.getRange(i + 1, 1).setFontWeight('bold').setFontSize(11);
  });
  if (sh.getMaxRows() > rows.length) sh.deleteRows(rows.length + 1, sh.getMaxRows() - rows.length);
  if (sh.getMaxColumns() > 2) sh.deleteColumns(3, sh.getMaxColumns() - 2);
}

// ---------------------------------------------------------------------------
// Index Doc: new date heading + link above the newest pull
// ---------------------------------------------------------------------------
function addToIndexDoc(name, url, pulledAt, tz) {
  const doc = DocumentApp.openById(INDEX_DOC_ID);
  const body = doc.getBody();
  const n = body.getNumChildren();
  let at = -1;
  for (let i = 0; i < n; i++) {
    const el = body.getChild(i);
    if (el.getType() !== DocumentApp.ElementType.PARAGRAPH) continue;
    const p = el.asParagraph();
    if (p.getHeading() === DocumentApp.ParagraphHeading.HEADING1 &&
        /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},\s*\d{4}/i.test(p.getText().trim())) { at = i; break; }
  }
  if (at < 0) at = n;
  const h = body.insertParagraph(at, Utilities.formatDate(pulledAt, tz, 'MMMM d, yyyy'));
  h.setHeading(DocumentApp.ParagraphHeading.HEADING1);
  h.editAsText().setBold(true);
  const p = body.insertParagraph(at + 1, name);
  p.setHeading(DocumentApp.ParagraphHeading.NORMAL);
  p.editAsText().setBold(false).setLinkUrl(url);
  doc.saveAndClose();
}

// ---------------------------------------------------------------------------
// Editor helpers
// ---------------------------------------------------------------------------
function testVersion() { Logger.log('KA Activity Builder ' + VERSION); }

function checkAccess() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID') || SHARED_FOLDER_ID;
  const out = [];
  try {
    // Only opens the folder: Contributors on a shared drive can add files but not
    // trash them, so a test file would be left behind. The first pull checks writing.
    const f = DriveApp.getFolderById(id);
    out.push('Folder "' + f.getName() + '": can open' + (props.getProperty('FOLDER_ID') ? ' (TEST folder)' : '') + '. Writing is checked on the first pull.');
  } catch (e) { out.push('Folder ' + id + ': CANNOT write (' + e.message + ')'); }
  try {
    const d = DocumentApp.openById(INDEX_DOC_ID);
    out.push('Index Doc "' + d.getName() + '": can open' + (props.getProperty('FOLDER_ID') ? ' (not touched in test mode)' : ''));
  } catch (e) { out.push('Index Doc: CANNOT open (' + e.message + ')'); }
  Logger.log(out.join('\n'));
  return out;
}

// Run once to test: creates "KA activity (test)" in your My Drive and sends sheets there.
function useTestFolder() {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty('FOLDER_ID');
  if (!id) {
    const it = DriveApp.getFoldersByName('KA activity (test)');
    id = it.hasNext() ? it.next().getId() : DriveApp.createFolder('KA activity (test)').getId();
    props.setProperty('FOLDER_ID', id);
  }
  Logger.log('TEST mode: sheets go to https://drive.google.com/drive/folders/' + id + ' and the index Doc is not touched.');
}

// Run when you have edit access to the shared folder: back to the real folder + index Doc.
function useSharedFolder() {
  PropertiesService.getScriptProperties().deleteProperty('FOLDER_ID');
  Logger.log('LIVE mode: sheets go to the KA Activity Report folder (https://drive.google.com/drive/folders/' + SHARED_FOLDER_ID + ') and get added to the index Doc.');
  checkAccess();
}
