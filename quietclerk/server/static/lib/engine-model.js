// The summary-engine data and actions that the connect card (engine-connect.js), its Advanced fold (engine-advanced.js)
// and the screens that carry them (setup step 2, Settings, Home) share. One model per card, so a change made in the
// fold is seen by the connect part and the other way round.
// Data: GET /api/providers, GET/PUT /api/settings (providers.order, providers.consent, providers.allow_unverified,
// providers.local_only, providers.ollama.model), POST /api/providers/{name}/check (a synthetic test call, only inside
// the consent) and POST /api/providers/{name}/login (opens Terminal with the engine's own login; codex and claude only).
// An engine that does not have the login route answers 404: that is "sign in yourself" with the command shown, not an error.
import {get, put, post} from './api.js';
import {L} from './i18n.js';
import {announce} from './ui.js';
import {providerLabel} from './jobs.js';
import {timing} from './poll.js';

export const CANDIDATES = ['codex', 'claude', 'omp'];    // what the card recommends, in this order
export const LOGIN_ENGINES = ['codex', 'claude'];        // the engines the login route can open (jobs.js LOGIN_COMMAND is what each one runs)
export const INSTALL_COMMAND = {codex: 'npm i -g @openai/codex', claude: 'npm i -g @anthropic-ai/claude-code'};
// What turning an engine on agrees to: the three fields it cannot work without. The word list is optional (contract §10.7),
// so it stays off until it is ticked: the names in it may be as private as the transcript.
export const DEFAULT_FIELDS = ['transcript', 'source_name', 'project_list'];
const SHORT = {codex: 'Codex', claude: 'Claude Code', omp: 'omp', ollama: 'Ollama'};
export const shortName = (name) => SHORT[name] || providerLabel(name);

// The same rule the pipeline applies before it calls an engine: in the order, allowed the transcript, installed, not signed
// out, the tool block verified (or this one unverified engine allowed), and local when local-only is on.
export function isConnected(p, effective) {
  const order = effective['providers.order'] || [];
  const consent = (effective['providers.consent'] || {})[p.name] || [];
  const allowed = (effective['providers.allow_unverified'] || []).includes(p.name);
  return !!p.installed && p.logged_in !== false && order.includes(p.name) && consent.includes('transcript')
    && (p.tool_block === 'verified' || (p.tool_block === 'unverified' && allowed))
    && (!effective['providers.local_only'] || p.endpoint_class === 'local');
}

// Which engine the card is about and in which state. Signed-in engines come first (codex, claude, omp), then the ones that
// can be signed in from here, then the ones whose sign-in cannot be read. `chosen` is what the person picked under
// "other engines"; else the engine already in use, else one the order names, else the recommendation.
//   kind: 'none' (nothing installed), 'login' (installed, signed out), 'ready' (found, not connected), 'connected'.
export function describeEngines(providers, effective, chosen) {
  const by = Object.fromEntries((providers || []).map((p) => [p.name, p]));
  const order = effective['providers.order'] || [];
  const rank = (p) => (p.logged_in === true ? 0 : p.logged_in === false ? 1 : 2);
  const candidates = CANDIDATES.map((n) => by[n]).filter((p) => p && p.installed && p.tool_block !== 'unsupported')
    .sort((a, b) => rank(a) - rank(b) || CANDIDATES.indexOf(a.name) - CANDIDATES.indexOf(b.name));
  const inUse = order.find((n) => by[n] && isConnected(by[n], effective));
  const named = order.find((n) => by[n] && by[n].installed && by[n].tool_block !== 'unsupported' && CANDIDATES.includes(n));
  const name = (chosen && by[chosen] && by[chosen].installed ? chosen : null) || inUse || named || (candidates[0] && candidates[0].name) || null;
  if (!name) return {kind: 'none', name: null, p: null, others: []};
  const p = by[name];
  const kind = isConnected(p, effective) ? 'connected' : p.logged_in === false ? 'login' : 'ready';
  return {kind, name, p, others: candidates.filter((c) => c.name !== name)};
}

const plain = (error) => ({status: error.status, body: error.body && error.body.field ? {field: error.body.field} : null,
  reason: error.body && typeof error.body.reason === 'string' ? error.body.reason : null});

export function engineModel({onSaved} = {}) {
  const m = {
    providers: null, settings: null, loadError: null,
    busy: null,        // 'saving' | 'checking' while a connect is running
    result: null,      // the last connect: {name, ok, reason, status, version, safe}
    login: null,       // {name, state: 'opening' | 'waiting' | 'gave_up' | 'failed', how: 'terminal' | 'manual' | 'terminal_failed', status}
    chosen: null,      // the engine picked under "other engines"
    tick: null,        // {name, on}: the consent box, once it was touched
    tests: {},         // per engine, the test call of the Advanced fold: {busy} | {ok, reason, at}
    notice: null,      // a refused save of the Advanced fold: {status, body}
  };
  const subs = new Set();
  const emit = () => { for (const fn of [...subs]) fn(m); };
  let loads = 0, reads = 0, timer = null, watching = null;
  const effective = () => (m.settings ? m.settings.effective : {});
  const provider = (name) => ((m.providers || []).find((p) => p.name === name) || null);
  const locked = (key) => !!m.settings && m.settings.environment_keys.includes(key);

  async function load() {
    const mine = ++loads;
    try {
      const [providers, settings] = await Promise.all([get('/api/providers'), get('/api/settings')]);
      if (mine !== loads) return;
      m.providers = providers.items;
      m.settings = settings;
      m.loadError = null;
    } catch (error) {
      if (mine !== loads) return;
      m.loadError = plain(error);
    }
    emit();
  }

  // The sign-in state and the tool-block verdict again (a test or a login may have changed them).
  async function reloadProviders() {
    const mine = ++reads;
    try {
      const {items} = await get('/api/providers');
      if (mine === reads) m.providers = items;
    } catch (_) { /* keep the list we have */ }
    emit();
  }

  async function save(changes, quiet) {
    m.notice = null;
    try {
      m.settings = await put('/api/settings', changes);
      if (!quiet) announce(L('저장했어요.', 'Saved.'));
      if (onSaved) onSaved(m.settings, Object.keys(changes));
      emit();
      return true;
    } catch (error) {
      m.notice = plain(error);
      emit();
      return false;
    }
  }

  // ---- connect: save the consent and the order, then the safety check and the test call (one request) ----
  async function connect(name) {
    if (m.busy) return;
    m.chosen = name;   // the card keeps showing this engine while it is connected
    const s = effective();
    const order = [name, ...(s['providers.order'] || []).filter((n) => n !== name)];
    const consent = {...(s['providers.consent'] || {})};
    const have = consent[name] || [];
    // Keep what was chosen before (a word list tick, say); only an engine without the transcript gets the defaults.
    if (!have.includes('transcript')) consent[name] = [...new Set([...DEFAULT_FIELDS, ...have])];
    const changes = {};
    if (JSON.stringify(order) !== JSON.stringify(s['providers.order'] || [])) changes['providers.order'] = order;
    if (JSON.stringify(consent) !== JSON.stringify(s['providers.consent'] || {})) changes['providers.consent'] = consent;
    m.result = null;
    m.busy = 'saving';
    emit();
    if (Object.keys(changes).length && !(await save(changes, true))) {
      m.busy = null;
      m.result = {name, ok: false, saving: true, ...m.notice};
      m.notice = null;
      emit();
      return;
    }
    m.busy = 'checking';
    emit();
    let outcome;
    try {
      const answer = await post(`/api/providers/${encodeURIComponent(name)}/check`);
      outcome = {ok: !!(answer && answer.ok), reason: (answer && answer.reason) || null};
    } catch (error) {
      outcome = {ok: false, ...plain(error)};
    }
    await reloadProviders();   // the check may have verified (or refused) this version
    const p = provider(name);
    m.busy = null;
    m.result = {name, ...outcome, version: p ? p.version : '', safe: !!p && p.tool_block === 'verified'};
    emit();
    announce(outcome.ok ? L('연결했어요.', 'Connected.') : L('연결하지 못했어요.', 'Couldn\'t connect.'));
  }

  // ---- login: open Terminal with the engine's own login, then read the sign-in state until it flips ----
  function stopWaiting() {
    clearTimeout(timer);
    timer = null;
  }

  function watch(isOn) {
    stopWaiting();
    watching = isOn;
    let count = 0;
    const tick = async () => {
      timer = null;
      if (!m.login || m.login.state !== 'waiting') return;
      if (!isOn()) return;   // left the screen: nothing more is asked until it is back (resume)
      count += 1;
      await reloadProviders();
      const p = m.login && provider(m.login.name);
      if (!m.login || m.login.state !== 'waiting') return;
      if (p && p.logged_in === true) {
        m.login = null;
        emit();
        announce(L('로그인됐어요.', 'Signed in.'));
        return;
      }
      if (count >= timing.pollLimit) {
        m.login = {...m.login, state: 'gave_up'};
        emit();
        return;
      }
      timer = setTimeout(tick, timing.pollMs);
    };
    timer = setTimeout(tick, timing.pollMs);
  }

  async function openLogin(name, isOn) {
    if (m.login && m.login.state === 'opening') return;
    m.result = null;
    m.login = {name, state: 'opening'};
    emit();
    let how = 'terminal';
    try {
      await post(`/api/providers/${encodeURIComponent(name)}/login`);
    } catch (error) {
      const e = plain(error);
      if (e.status === 404 || (e.status === 400 && e.reason === 'no_login')) how = 'manual';        // this engine cannot open Terminal: say the command
      else if (e.status === 500 && e.reason === 'terminal_failed') how = 'terminal_failed';          // Terminal would not open: say the command
      else {
        m.login = {name, state: 'failed', ...e};
        emit();
        if (e.status === 409 && e.reason === 'not_installed') await reloadProviders();
        return;
      }
    }
    m.login = {name, state: 'waiting', how};
    emit();
    watch(isOn);
  }

  // One read now (the "check again" button), and the poll again after the panel it lives in was hidden.
  async function recheck() {
    await reloadProviders();
    const p = m.login && provider(m.login.name);
    if (p && p.logged_in === true && m.login) {
      stopWaiting();
      m.login = null;
      emit();
      announce(L('로그인됐어요.', 'Signed in.'));
    }
  }
  function resume() {
    if (m.login && m.login.state === 'waiting' && !timer && watching) watch(watching);
  }
  function stop() {
    stopWaiting();
    watching = null;
  }

  function choose(name) {
    m.chosen = name;
    m.result = null;
    m.tick = null;
    if (m.login && m.login.name !== name) {
      stopWaiting();
      m.login = null;
    }
    emit();
  }

  function tickConsent(name, on) {
    m.tick = {name, on};
    emit();
  }

  // ---- the Advanced fold: the same actions as the old step 4, each saved at once ----
  function enable(name, on) {
    const s = effective();
    const order = (s['providers.order'] || []).filter((n) => n !== name);
    const consent = {...(s['providers.consent'] || {})};
    if (on) {
      order.push(name);
      consent[name] = consent[name] && consent[name].length ? consent[name] : [...DEFAULT_FIELDS];
    } else {
      delete consent[name];
    }
    return save({'providers.order': order, 'providers.consent': consent});
  }

  function move(name, by) {
    const order = [...(effective()['providers.order'] || [])];
    const i = order.indexOf(name);
    order.splice(i, 1);
    order.splice(i + by, 0, name);
    return save({'providers.order': order});
  }

  function setField(name, field, on, allFields) {
    const s = effective();
    const current = new Set((s['providers.consent'] || {})[name] || []);
    if (on) current.add(field);
    else current.delete(field);
    const consent = {...(s['providers.consent'] || {}), [name]: allFields.filter((f) => current.has(f))};
    // Without the transcript nothing can be corrected or summarised, so the engine is not used.
    const order = consent[name].includes('transcript') ? (s['providers.order'] || []) : (s['providers.order'] || []).filter((n) => n !== name);
    if (!consent[name].includes('transcript')) delete consent[name];
    return save({'providers.consent': consent, 'providers.order': order});
  }

  function allowUnverified(name, on) {
    const s = effective();
    const list = (s['providers.allow_unverified'] || []).filter((n) => n !== name);
    if (on) list.push(name);
    const order = on ? (s['providers.order'] || []) : (s['providers.order'] || []).filter((n) => n !== name);
    return save({'providers.allow_unverified': list, 'providers.order': order});
  }

  async function test(name) {
    m.tests[name] = {busy: true};
    emit();
    try {
      const result = await post(`/api/providers/${encodeURIComponent(name)}/check`);
      m.tests[name] = {ok: !!result.ok, reason: result.reason || null, at: Date.now()};
    } catch (error) {
      m.tests[name] = {ok: false, reason: String(error.status), at: Date.now()};
    }
    await reloadProviders();   // the test may have verified (or refused) this version
  }
  // The screen that carries the card saved settings itself (its own Save): the card takes the new picture.
  function adopt(settings) {
    m.settings = settings;
    emit();
  }

  return {m, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); }, effective, provider, locked, load, reloadProviders, save, adopt,
    connect, openLogin, recheck, resume, stop, choose, tickConsent, enable, move, setField, allowUnverified, test};
}
