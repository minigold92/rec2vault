// The engine connect card (design: docs/ui/redesign-0.0.17.html ②): one card for setup step 2, Settings → Basic and Home.
// It picks one installed engine (codex, claude, omp), asks for one consent, and does the rest with one button; an engine
// that is signed out gets a button that opens its login in Terminal and waits for it. Everything the old step 4 showed per
// engine (status lines, order, what is sent, local-only, the unverified exception, the Ollama model) sits in the "Advanced"
// fold of the same card (engine-advanced.js).
// States: found (not connected yet) / sign-in needed / connected, plus "nothing found" and "could not load".
// The card owns its model (engine-model.js) and its timers: the login poll stops when the card leaves the screen.
import {h, replace} from './dom.js';
import {L, onLang, getLang} from './i18n.js';
import {btn, chip, banner, say, announce} from './ui.js';
import {problemBanner} from './cards.js';
import {subscribe} from './live.js';
import {syncEngineControls} from './shell.js';
import {engineModel, describeEngines, shortName, LOGIN_ENGINES, INSTALL_COMMAND} from './engine-model.js';
import {LOGIN_COMMAND} from './jobs.js';
import {isShown} from './poll.js';
import {engineAdvanced} from './engine-advanced.js';

const VENDOR = {codex: 'OpenAI', claude: 'Anthropic'};
const PLAN = {codex: ['ChatGPT 구독', 'ChatGPT plan'], claude: ['Claude 구독', 'Claude plan']};
const FIELD_LINE = () => L('대화록 · 녹음 파일 이름 · 프로젝트 목록', 'transcript · recording file name · project list');

// ---- sentences: one plain sentence for each way a step can fail, never a code
function failure(r, name, effective, p) {
  const who = shortName(name);
  if (r.saving) {
    if (r.status === 409) return L('환경 변수로 정해진 설정이라 여기서 바꿀 수 없어요.', 'That setting is fixed by an environment variable, so it can\'t be changed here.');
    if (r.status === 0) return L('엔진에 닿지 못했어요. 엔진이 켜져 있는지 확인해 주세요.', 'Couldn\'t reach the engine. Check that it is running.');
    return L('설정을 저장하지 못했어요.', 'Couldn\'t save the settings.');
  }
  if (r.status === 0) return L('엔진에 닿지 못했어요. 엔진이 켜져 있는지 확인해 주세요.', 'Couldn\'t reach the engine. Check that it is running.');
  if (r.status === 404) return L('이 엔진 버전에서는 확인을 지원하지 않아요.', 'This version of the engine can\'t run the check.');
  if (r.status === 503) return L(`${who}를 실행하지 못했어요. 로그인이 풀렸는지 확인해 주세요.`, `Couldn\'t run ${who}. Check that it is still signed in.`);
  if (r.status) return L('요청을 받지 않았어요. 잠시 뒤에 다시 시도해 주세요.', 'The request was not accepted. Try again in a moment.');
  const reason = r.reason || '';
  if (reason === 'busy') return L('다른 확인이 진행 중이에요. 잠시 뒤에 다시 시도해 주세요.', 'Another check is running. Try again in a moment.');
  if (reason.startsWith('tool_check_failed')) {
    return L(`${who}의 이 버전은 안전 확인을 통과하지 못했어요. 다른 엔진을 쓰거나 ${who}를 업데이트한 뒤 다시 시도해 주세요.`,
      `This version of ${who} did not pass the safety check. Use another engine, or update ${who} and try again.`);
  }
  if (reason === 'consent_or_provider_policy') {
    if (effective['providers.local_only'] && p && p.endpoint_class !== 'local') {
      return L('로컬 전용 모드가 켜져 있어서 외부 엔진은 쓸 수 없어요. 아래 ‘고급’에서 끌 수 있어요.', 'Local-only mode is on, so external engines can\'t be used. You can turn it off under ‘Advanced’ below.');
    }
    if (p && p.logged_in === false) return L('로그인이 풀려 있어요. 로그인한 뒤 다시 시도해 주세요.', 'It is signed out. Sign in and try again.');
    if (p && p.tool_block === 'unverified') {
      return L('이 버전은 안전 확인을 할 수 없어서 쓸 수 없어요. 아래 ‘고급’에서 이 엔진만 예외로 허용할 수 있어요.', 'This version can\'t be safety-checked, so it can\'t be used. Under ‘Advanced’ below you can allow this one engine as an exception.');
    }
    return L('지금은 이 엔진을 쓸 수 없어요.', 'This engine can\'t be used right now.');
  }
  return L('시험 호출에 답이 오지 않았어요. 로그인이 풀렸는지 확인하고 다시 시도해 주세요.', 'The test call got no answer. Check that it is still signed in and try again.');
}

function loginHow(name) {
  return name === 'claude'
    ? L('버튼을 누르면 터미널에서 Claude Code가 열려요. 처음 화면에서 /login 을 입력해 로그인해 주세요.', 'The button opens Claude Code in Terminal. In its first screen type /login and sign in.')
    : L('버튼을 누르면 터미널에 로그인이 열려요.', 'The button opens the sign-in in Terminal.');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    announce(L('복사했어요', 'Copied'));
  } catch (_) { /* clipboard blocked */ }
}

// `variant`: 'wizard' (with the character, and the next step in the connected state), 'settings' (a one-line summary
// while connected, "Change" opens the card) or 'home' (shown only while no engine works). `next()` -> {href, label}.
export function engineCard({variant = 'wizard', next = null, onSaved = null, onView = null} = {}) {
  const model = engineModel({onSaved});
  const m = model.m;
  const el = h('div', {class: 'stack engine-card', 'data-variant': variant});
  const state = {open: false, adv: typeof location !== 'undefined' && location.hash === '#adv', loadedAt: 0};
  let last = null;
  let view = null;
  const on = () => isShown(el);

  const consentOn = (name, effective) => (m.tick && m.tick.name === name ? m.tick.on : ((effective['providers.consent'] || {})[name] || []).includes('transcript'));

  // "Other engines": the other installed ones, to look at (and connect) instead of the one shown.
  const others = (v) => (v.others.length ? h('div', {class: 'row small'}, h('span', {class: 'muted'}, L('다른 엔진:', 'Other engines:')),
    v.others.map((p) => btn({small: true, kind: 'ghost', act: `pick:${p.name}`, label: shortName(p.name), on: {click: () => model.choose(p.name)}}))) : null);

  const installHelp = (name) => (INSTALL_COMMAND[name] ? h('details', {class: 'small'}, h('summary', {class: 'summary-link'}, L('설치가 안 돼 있나요? 설치 방법', 'Not installed? How to install')),
    h('div', {class: 'stack top-gap'}, h('span', null, L('터미널에서 ', 'In Terminal run ')), h('div', {class: 'row'}, h('code', {class: 'grow'}, INSTALL_COMMAND[name]),
      btn({small: true, icon: 'copy', label: L('복사', 'Copy'), on: {click: () => copyText(INSTALL_COMMAND[name])}})))) : null);

  // ---- none found
  function none() {
    return [
      h('h2', null, L('쓸 수 있는 요약 엔진을 찾지 못했어요', 'No usable summary engine found')),
      h('p', null, L('Codex나 Claude Code를 설치하고 로그인하면 여기서 바로 연결할 수 있어요.', 'Install and sign in to Codex or Claude Code and you can connect it right here.')),
      h('dl', {class: 'kv'}, ['codex', 'claude'].flatMap((name) => [h('dt', null, shortName(name)), h('dd', null, h('code', null, INSTALL_COMMAND[name]))])),
      h('div', {class: 'actions'}, btn({small: true, icon: 'refresh', engine: true, act: 'again', label: L('다시 찾기', 'Search again'), on: {click: () => model.load()}})),
      h('p', {class: 'small muted'}, L('글자를 이 Mac 밖으로 보내고 싶지 않다면 아래 ‘고급’에서 Ollama(이 Mac 안)를 쓸 수 있어요.', 'If you don\'t want text to leave this Mac, ‘Advanced’ below lets you use Ollama (on this Mac).')),
    ];
  }

  // ---- found, not connected: one consent, one button
  function found(v, effective) {
    const {name, p} = v;
    const who = shortName(name);
    const vendor = VENDOR[name];
    const blocked = !!effective['providers.local_only'] && p.endpoint_class !== 'local';
    const busy = !!m.busy;
    const failed = m.result && m.result.name === name && !m.result.ok ? m.result : null;
    const agreed = consentOn(name, effective);
    const plan = PLAN[name];
    return [
      h('h2', null, L(`요약은 ${who}로 해요`, `Summaries use ${who}`)),
      h('p', {class: 'small muted'}, plan ? L(`${plan[0]} · ${p.logged_in === true ? '설치·로그인 확인됨' : '설치 확인됨'}`, `${plan[1]} · ${p.logged_in === true ? 'installed and signed in' : 'installed'}`)
        : L('설치 확인됨 · 로그인 상태는 이 화면에서 알 수 없어요', 'Installed · the sign-in state can\'t be read from here')),
      blocked ? banner('warn', '!', L('로컬 전용 모드가 켜져 있어서 외부 엔진은 쓸 수 없어요. 아래 ‘고급’에서 끌 수 있어요.', 'Local-only mode is on, so external engines can\'t be used. You can turn it off under ‘Advanced’ below.')) : null,
      failed ? banner('err', '!', [h('b', null, L('연결하지 못했어요.', 'Couldn\'t connect.')), ' ', failure(failed, name, effective, p)]) : null,
      h('label', {class: 'check consent small'},
        h('input', {type: 'checkbox', checked: agreed, disabled: busy || blocked, 'data-engine': busy || blocked ? null : '', 'data-act': 'consent',
          on: {change: (event) => model.tickConsent(name, event.target.checked)}}),
        h('span', null, h('b', {class: 'ink'}, vendor ? L(`회의 대화록을 ${vendor}(${who})로 보내 회의록을 만드는 데 동의해요.`, `I agree to send the meeting transcript to ${vendor} (${who}) to make the minutes.`)
          : L(`회의 대화록을 ${who}로 보내 회의록을 만드는 데 동의해요.`, `I agree to send the meeting transcript to ${who} to make the minutes.`)),
        h('br'), h('span', {class: 'muted'}, L('음성은 보내지 않아요.', 'Audio is never sent.'), ' ', L('보내는 것: ', 'Sent: '), FIELD_LINE()))),
      h('div', {class: 'stack tight'},
        btn({kind: 'primary', engine: !busy && agreed && !blocked, disabled: busy || !agreed || blocked, act: 'connect', describedby: !agreed && !busy && !blocked ? 'consent-why' : null,
          label: busy ? L('연결하는 중…', 'Connecting…') : failed ? L('다시 시도', 'Try again') : L('연결하고 확인', 'Connect and check'), on: {click: () => model.connect(name)}}),
        !agreed && !busy && !blocked ? h('span', {class: 'why', id: 'consent-why'}, L('동의에 체크하면 연결할 수 있어요.', 'Tick the consent to connect.')) : null,
        busy ? h('div', {class: 'row small', role: 'status', 'aria-live': 'polite'}, chip('run', '●', m.busy === 'saving' ? L('설정을 저장하는 중…', 'Saving…') : L('안전 확인과 시험 호출을 하는 중이에요. 잠시 걸릴 수 있어요.', 'Running the safety check and a test call. This can take a moment.'))) : null),
      others(v),
    ];
  }

  // ---- signed out: open the login, wait for it
  function login(v, effective) {
    const {name} = v;
    const who = shortName(name);
    const canOpen = LOGIN_ENGINES.includes(name);
    const l = m.login && m.login.name === name ? m.login : null;
    const waiting = !!l && l.state === 'waiting';
    const blocked = !!effective['providers.local_only'] && v.p.endpoint_class !== 'local';
    const command = LOGIN_COMMAND[name];
    const manual = !canOpen || (l && (l.how === 'manual' || l.how === 'terminal_failed'));
    return [
      h('h2', null, L(`${who} 로그인이 필요해요`, `${who} needs you to sign in`)),
      blocked ? banner('warn', '!', L('로컬 전용 모드가 켜져 있어서 외부 엔진은 쓸 수 없어요. 아래 ‘고급’에서 끌 수 있어요.', 'Local-only mode is on, so external engines can\'t be used. You can turn it off under ‘Advanced’ below.')) : null,
      l && l.state === 'failed' ? banner('err', '!', l.status === 409 && l.reason === 'not_installed'
        ? L(`${who}가 설치돼 있지 않아요. 아래 설치 방법을 따라 해 주세요.`, `${who} isn't installed. Follow the install steps below.`)
        : [h('b', null, L('터미널을 열지 못했어요.', 'Couldn\'t open Terminal.')), ' ', l.status === 0 ? L('엔진에 닿지 못했어요.', 'Couldn\'t reach the engine.') : L('잠시 뒤에 다시 시도해 주세요.', 'Try again in a moment.')]) : null,
      manual && command ? h('div', {class: 'stack tight'},
        h('p', null, l && l.how === 'terminal_failed' ? L('터미널을 열지 못했어요. 터미널을 직접 열어 아래 명령을 실행하고 로그인해 주세요.', 'Terminal wouldn\'t open. Open it yourself, run this and sign in.')
          : L('터미널에서 아래 명령을 실행해 로그인해 주세요.', 'In Terminal run this and sign in.')),
        name === 'claude' ? h('p', {class: 'small muted'}, L('Claude Code가 열리면 /login 을 입력해요.', 'When Claude Code opens, type /login.')) : null,
        h('div', {class: 'row'}, h('code', {class: 'grow'}, command), btn({small: true, icon: 'copy', label: L('복사', 'Copy'), on: {click: () => copyText(command)}})))
        : manual ? h('p', null, L('터미널에서 로그인한 뒤 ‘다시 확인’을 눌러 주세요.', 'Sign in in Terminal, then press ‘Check again’.'))
          : h('p', null, loginHow(name)),
      canOpen ? btn({kind: 'primary', engine: l ? l.state !== 'opening' : true, disabled: !!l && l.state === 'opening', act: 'open-login',
        label: l && l.state === 'opening' ? L('여는 중…', 'Opening…') : L(`${who} 로그인 열기`, `Open ${who} sign-in`), on: {click: () => model.openLogin(name, on)}}) : null,
      waiting ? h('div', {class: 'row small', role: 'status', 'aria-live': 'polite'}, chip('run', '●', L('로그인 기다리는 중… 끝나면 저절로 넘어가요.', 'Waiting for the sign-in… this moves on by itself when it is done.'))) : null,
      l && l.state === 'gave_up' ? h('p', {class: 'small muted'}, L('로그인이 끝났는지 더 이상 확인하지 않아요. 로그인한 뒤 ‘다시 확인’을 눌러 주세요.', 'No longer checking for the sign-in. Sign in, then press ‘Check again’.')) : null,
      h('div', {class: 'row'}, btn({small: true, icon: 'refresh', engine: true, act: 'recheck', label: L('다시 확인', 'Check again'), on: {click: () => model.recheck()}}), installHelp(name)),
      others(v),
    ];
  }

  // ---- connected
  function connected(v, effective) {
    const {name, p} = v;
    const who = shortName(name);
    const r = m.result && m.result.name === name && m.result.ok ? m.result : null;
    const local = p.endpoint_class === 'local';
    const detail = [p.version ? `${who} ${p.version}` : who, p.tool_block === 'verified' ? L('안전 확인 통과', 'Safety check passed') : L('예외로 허용한 엔진', 'Allowed as an exception'),
      r ? L('시험 호출 성공', 'Test call passed') : null].filter(Boolean).join(' · ');
    const go = next ? next() : null;
    return [
      h('h2', null, chip('ok', '✓', L('연결됐어요', 'Connected'))),
      h('p', {class: 'small muted'}, detail),
      h('p', {class: 'promise small'}, local ? L(`녹음 → 이 Mac에서 받아쓰기 → 이 Mac의 ${who}로 요약 → 회의록`, `Recording → transcribed on this Mac → summarised by ${who} on this Mac → minutes`)
        : [L('녹음 → 이 Mac에서 받아쓰기 → ', 'Recording → transcribed on this Mac → '), h('b', null, L('글만', 'text only')), L(` ${who}로 → 회의록`, ` to ${who} → minutes`)]),
      go ? btn({kind: 'primary', href: go.href, label: go.label}) : null,
      others(v),
    ];
  }

  // ---- the fold: what the old step 4 had, behind "Advanced"
  function fold() {
    return h('details', {class: 'card tight', open: state.adv, on: {toggle: (event) => { state.adv = !!event.target.open; }}},
      h('summary', {class: 'summary-strong'}, L('고급 — 엔진 순서 · 보낼 항목 · 로컬 전용 모드 · 확인 안 된 엔진 예외 · Ollama 모델', 'Advanced — engine order · what is sent · local-only mode · unverified-engine exception · Ollama model')),
      h('div', {class: 'stack top-gap'}, engineAdvanced(model)));
  }

  // The words above the card (the character's bubble in the wizard).
  function bubble(v) {
    if (!v) return say('ok', L('설치된 요약 엔진을 찾는 중이에요…', 'Looking for installed summary engines…'));
    const who = v.name ? shortName(v.name) : '';
    if (v.kind === 'none') return say('worry', L('요약 엔진을 찾지 못했어요.', 'I couldn\'t find a summary engine.'), L('Codex나 Claude Code를 설치하면 연결할 수 있어요.', 'Install Codex or Claude Code and I can connect it.'));
    if (m.result && !m.result.ok && m.result.name === v.name) return say('worry', L('연결하지 못했어요.', 'I couldn\'t connect it.'), L('이유는 아래에 있어요.', 'The reason is below.'));
    if (v.kind === 'connected') return say('ok', L('연결됐어요! 이제 폰을 연결해 볼까요?', 'Connected! Shall we connect the phone now?'));
    if (v.kind === 'login') return say('ok', L(`${who}를 찾았어요. 로그인만 하면 돼요.`, `I found ${who}. You only need to sign in.`));
    return say('ok', L(`이 Mac에서 ${who}를 찾았어요. 동의하면 바로 연결할게요.`, `I found ${who} on this Mac. Agree and I'll connect it right away.`), L('요약은 글자만 보내고, 음성은 이 Mac을 떠나지 않아요.', 'Only text is sent for the summary; audio never leaves this Mac.'));
  }

  function paint() {
    const effective = m.settings ? m.settings.effective : null;
    const key = JSON.stringify([getLang(), m.providers, effective, m.settings && m.settings.environment_keys, m.loadError, m.busy, m.result, m.login, m.chosen, m.tick, m.tests, m.notice, state.open]);
    if (key === last) return;
    last = key;
    const focused = el.contains(document.activeElement) ? document.activeElement.getAttribute('data-act') : null;
    let body;
    view = null;
    if (!m.providers || !effective) {
      body = m.loadError ? [problemBanner(m.loadError), h('div', {class: 'actions'}, btn({small: true, icon: 'refresh', act: 'retry', label: L('다시 시도', 'Try again'), on: {click: () => model.load()}}))]
        : [h('p', {class: 'small muted', role: 'status'}, L('요약 엔진을 찾는 중이에요…', 'Looking for summary engines…'))];
    } else {
      view = describeEngines(m.providers, effective, m.chosen);
      // Not shown as connected while a connect runs, nor after one failed (a test call can fail after the settings were saved).
      if (view.kind === 'connected' && (m.busy || (m.result && m.result.name === view.name && !m.result.ok))) view = {...view, kind: 'ready'};
      body = {none: none, ready: found, login, connected}[view.kind](view, effective);
    }
    const summary = variant === 'settings' && view && view.kind === 'connected' && !state.open;
    const nodes = [];
    if (variant === 'wizard') nodes.push(bubble(view));
    if (summary) {
      nodes.push(h('div', {class: 'row'}, chip('ok', '✓', L(`${shortName(view.name)} 연결됨`, `${shortName(view.name)} connected`)),
        h('span', {class: 'small muted'}, view.p.version || ''), h('span', {class: 'spacer'}),
        btn({small: true, engine: true, act: 'change', label: L('바꾸기', 'Change'), on: {click: () => { state.open = true; paint(); }}})));
    } else {
      nodes.push(h('section', {class: 'card tight' + (variant === 'wizard' ? ' hero' : ''), 'aria-label': L('요약 엔진 연결', 'Connect a summary engine')}, body));
      if (m.providers && effective) {
        nodes.push(fold());
        if (variant === 'settings' && state.open && view && view.kind === 'connected') {
          nodes.push(h('div', {class: 'actions'}, btn({small: true, act: 'close', label: L('접기', 'Close'), on: {click: () => { state.open = false; paint(); }}})));
        }
      }
    }
    replace(el, nodes);
    syncEngineControls(el);
    if (focused) {
      const again = el.querySelector(`[data-act="${focused}"]`);
      if (again && !again.disabled) again.focus();
    }
    if (onView) onView(view, m);
  }

  model.subscribe(paint);
  onLang(paint);
  subscribe(() => syncEngineControls(el));
  paint();

  async function load() {
    await model.load();
    state.loadedAt = Date.now();
  }

  // A host that shows the card again after it was away: read the engines once more if the picture is old.
  function activate() {
    if (!m.providers) return load();
    if (Date.now() - state.loadedAt > 15000) {
      state.loadedAt = Date.now();
      return model.reloadProviders();
    }
    model.resume();
    return null;
  }

  return {el, model, paint, load, activate, resume: model.resume, destroy: model.stop, view: () => view,
    open: () => { state.open = true; paint(); }};
}
