import { workflow, node, trigger } from '@n8n/workflow-sdk';

const daily = trigger({ type: 'n8n-nodes-base.scheduleTrigger', version: 1.2, config: { name: 'Daily 7:20am Sydney', parameters: { rule: { interval: [{ field: 'cronExpression', expression: '20 7 * * *' }] } } } });
const runNow = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Run Now' } });

const settings = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Settings', parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// PHH Clean Check - Owner Cleans Mark Done (Tori via Ian, 30 Nov 2026). STAGING: unpublished, DRY_RUN true.
// Owners who clean their own homes rarely mark the clean done in HomHero. When the property moves to a contracted
// housekeeper (Dolphin Cove -> Kylie G, Nov 2026) an old owner clean moves with it, looks outstanding and gets repeated.
// Each morning this marks yesterday's (and up to LOOKBACK_DAYS of) owner cleans as cleaned in HomHero, using HomHero's own
// "Mark cleaned" (PUT /admin/reservation/clean/mark), the same call Complete in HomHero uses, then reads it back.
// Only cleans whose HomHero cleaner ends in "(Owner)", guests Departed, not cancelled, not already cleaned, never TEST-.
// DRY_RUN = true: read-only. Reads each clean from HomHero and logs "would mark" in qa_owner_marks. Nothing is changed.
const DRY_RUN = true;
const LOOKBACK_DAYS = 14;
const MAX_PER_RUN = 25;
return [{ json: { DRY_RUN, LOOKBACK_DAYS, MAX_PER_RUN } }];` } } });

const readKey = node({ type: 'n8n-nodes-base.n8n', version: 1, config: { name: 'Read Sync Key', executeOnce: true, parameters: { resource: 'workflow', operation: 'get', workflowId: { __rl: true, mode: 'id', value: '8ueXETdv3gP06wjP' } }, credentials: { n8nApi: { id: 'CfYcc1eJMFt7MxiR', name: 'n8n account' } } } });

const due = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Owner Cleans Due', parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Reads the Clean Check sync key at run time (never stored here, never output). Nothing due = the run stops here.
const S = $('Settings').first().json;
let key = '';
for (const n of ($input.first().json.nodes || [])) {
  for (const h of ((((n.parameters || {}).headerParameters || {}).parameters) || [])) { if (h.name === 'x-sync-key' && String(h.value || '').startsWith('phhsync_')) { key = h.value; break; } }
  if (key) break;
}
if (!key) throw new Error('No sync key found. Nothing was changed.');
const SB = 'https://rxhpnowszmetjxbwylil.supabase.co';
const PUB = 'sb_publishable_JaFEZTFufkk0hrminCZdXQ_fQFJ0kLb';
const r = await this.helpers.httpRequest({ method: 'POST', url: SB + '/rest/v1/rpc/qa_owner_cleans_due', headers: { apikey: PUB, 'content-type': 'application/json' }, body: { sync_key: key, p_days: S.LOOKBACK_DAYS, p_include_dry: S.DRY_RUN === true }, json: true });
if (r && r.error) throw new Error('Clean Check refused: ' + r.error);
const rows = ((r && r.rows) || []).filter((x) => !String(x.res).startsWith('TEST')).slice(0, S.MAX_PER_RUN);
if (!rows.length) return [];
return [{ json: { rows } }];` } } });

const readToken = node({ type: 'n8n-nodes-base.n8n', version: 1, config: { name: 'Read HomHero Admin Token', executeOnce: true, parameters: { resource: 'workflow', operation: 'get', workflowId: { __rl: true, mode: 'id', value: '8LoX8PTwMabEBKNX' } }, credentials: { n8nApi: { id: 'CfYcc1eJMFt7MxiR', name: 'n8n account' } } } });

const mark = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Mark Owner Cleans', parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// For each owner clean: read it from HomHero, check it is this booking, the cleaner is an owner and it is not cleaned yet.
// DRY_RUN: log "would mark" only. Live: HomHero "Mark cleaned", read back, log. The token and sync key are never output.
const S = $('Settings').first().json;
const rows = $('Owner Cleans Due').first().json.rows;
let token = '';
for (const n of ($input.first().json.nodes || [])) {
  for (const h of ((((n.parameters || {}).headerParameters || {}).parameters) || [])) { if (h.name === 'Authorization' && typeof h.value === 'string' && h.value.startsWith('eyJ')) { token = h.value; break; } }
  if (token) break;
}
if (!token) throw new Error('No HomHero admin token found. Nothing was changed.');
let key = '';
for (const n of ($('Read Sync Key').first().json.nodes || [])) {
  for (const h of ((((n.parameters || {}).headerParameters || {}).parameters) || [])) { if (h.name === 'x-sync-key' && String(h.value || '').startsWith('phhsync_')) { key = h.value; break; } }
  if (key) break;
}
const SB = 'https://rxhpnowszmetjxbwylil.supabase.co';
const PUB = 'sb_publishable_JaFEZTFufkk0hrminCZdXQ_fQFJ0kLb';
const H = { Authorization: token, 'x-account-reference': '33d1d3bc-6f92-46cf-8814-961eb370086e', 'x-account-portfolio': '-1', 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' };
const base = 'https://api.homhero.com.au';
const call = async (method, path, body) => {
  try { const r = await this.helpers.httpRequest({ method, url: base + path, headers: H, body, json: true, returnFullResponse: true, ignoreHttpStatusErrors: true }); return { status: r.statusCode, body: r.body }; }
  catch (e) { return { status: 0, error: String(e.message || e).slice(0, 200) }; }
};
const unwrap = (j) => { let b = Array.isArray(j) ? j[0] : j; b = b || {}; const d = b.data !== undefined ? b.data : b; return Array.isArray(d) ? (d[0] || {}) : (d || {}); };
const pick = (r) => ({ id: r.id, cleaned: r.cleaned, clean_id: r.clean_id, date_clean: r.date_clean, cleaner_id: r.cleaner_id, cleaner_name: r.cleaner_name, status: r.status });
const isCleaned = (r) => r.cleaned === true || Number(r.cleaned) === 1 || Number(r.clean_id) > 0;
const logs = []; const out = [];
for (const r of rows) {
  const o = { res: String(r.res), property: r.property, cleanDate: r.cleanDate, owner: r.owner, dry: S.DRY_RUN === true, ok: false };
  const before = unwrap((await call('GET', '/admin/reservation/clean/' + r.res)).body);
  const b = pick(before);
  if (String(before.id) !== String(r.res)) { o.result = 'HomHero did not return this booking, nothing changed'; }
  else if (!/\\(owners?\\)/i.test(String(before.cleaner_name || ''))) { o.result = 'HomHero cleaner is not an owner (' + (before.cleaner_name || 'none') + '), left alone'; }
  else if (String(before.status || '') === 'Cancelled') { o.result = 'booking cancelled, left alone'; }
  else if (isCleaned(before)) { o.ok = true; o.result = 'already cleaned in HomHero'; }
  else if (S.DRY_RUN === true) { o.result = 'would mark cleaned (dry run, nothing changed)'; }
  else {
    const m = await call('PUT', '/admin/reservation/clean/mark', { clean_ids: [Number(r.res)], field: 'cleaned', value: 1 });
    const after = unwrap((await call('GET', '/admin/reservation/clean/' + r.res)).body);
    o.ok = isCleaned(after);
    o.result = o.ok ? 'marked cleaned in HomHero (clean ' + (after.clean_id || '?') + ')' : 'HomHero did not show it as cleaned, will retry';
    o.detail = { mark: { status: m.status, success: m.body && m.body.success }, after: pick(after) };
    if (Number(after.clean_id) > 0) {
      const c = unwrap((await call('GET', '/admin/clean/' + after.clean_id)).body);
      o.detail.clean_record = { id: c.id, cleaner_id: c.cleaner_id, date_clean: c.date_clean, invoice_id: c.invoice_id, charge: c.charge };
    }
  }
  o.detail = Object.assign({ before: b }, o.detail || {});
  logs.push(o); out.push({ json: o });
}
if (key && logs.length) await this.helpers.httpRequest({ method: 'POST', url: SB + '/rest/v1/rpc/qa_owner_cleans_log', headers: { apikey: PUB, 'content-type': 'application/json' }, body: { sync_key: key, rows: logs }, json: true });
return out;` } } });

export default workflow('owner-cleans-mark', 'PHH Clean Check - Owner Cleans Mark Done', { settings: { timezone: 'Australia/Sydney', saveDataSuccessExecution: 'all' } })
  .add(daily)
  .to(settings)
  .to(readKey)
  .to(due)
  .to(readToken)
  .to(mark)
  .add(runNow)
  .to(settings)
  .group('Find owner cleans', [settings, readKey, due], { description: 'Settings (DRY_RUN), sync key read at run time, owner cleans due from Clean Check (rpc qa_owner_cleans_due).' })
  .group('Mark in HomHero', [readToken, mark], { description: 'Reads each clean from HomHero, checks it is an owner clean, marks it cleaned (or logs would-mark in dry run).' });
