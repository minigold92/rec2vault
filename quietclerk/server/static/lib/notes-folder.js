// Where the minutes go: an Obsidian vault from GET /api/setup/vaults (and a folder inside it), or any folder. Shared by setup
// step 1 and the "Change" of Settings → Basic; the caller saves it (PUT /api/settings {output}) and puts the engine's refusal
// back with setError(). Typing only moves the example line, so the box keeps the keyboard.
import {h, replace} from './dom.js';
import {L, onLang} from './i18n.js';
import {code} from './ui.js';
import {syncEngineControls} from './shell.js';

const trim = (path) => path.replace(/\/+$/, '');
const join = (base, sub) => (sub.trim() ? `${trim(base)}/${sub.trim().replace(/^\/+|\/+$/g, '')}` : base);

// `output`: the folder now; `fresh`: it was never chosen (the engine's own default), so a vault found on this Mac is recommended
// with a "회의록" folder inside it. `locked`: the environment fixes it (QC_OUTPUT). `onChange()`: something was picked or typed.
export function notesFolder({vaults, output, fresh = false, locked = false, prefix = 'nf-', onChange = () => {}}) {
  const st = {choice: 'other', other: output, sub: '', error: null};
  const inside = vaults.findIndex((v) => v.exists && (output === v.path || output.startsWith(trim(v.path) + '/')));
  const first = fresh ? vaults.findIndex((v) => v.exists) : -1;
  if (inside >= 0) {
    st.choice = inside;
    st.sub = output.slice(trim(vaults[inside].path).length + 1);
  } else if (first >= 0) {
    st.choice = first;
    st.sub = '회의록';
  }
  const base = () => (st.choice === 'other' ? st.other : (vaults[st.choice] || {}).path || '');
  const target = () => join(base(), st.sub);
  const example = () => `${target() || '…'}/2026-11-10_제목_1000.md`;
  const host = h('div', {class: 'stack'});

  function paint() {
    const error = st.error;
    replace(host,
      h('fieldset', {class: 'stack fieldset-plain'}, h('legend', {class: 'sr-only'}, L('볼트 고르기', 'Choose a vault')),
        vaults.map((vault, index) => h('label', {class: 'option'},
          h('input', {type: 'radio', name: `${prefix}vault`, checked: st.choice === index, disabled: !vault.exists || locked, 'data-engine': vault.exists ? '' : null,
            on: {change: () => { st.choice = index; paint(); onChange(); }}}),
          h('span', {class: 'grow'}, h('b', null, vault.path.split('/').filter(Boolean).pop() || vault.path), h('span', {class: 'help mono-sm'}, vault.path),
            h('span', {class: 'help'}, vault.exists ? L('Obsidian에서 찾은 볼트', 'Vault found in Obsidian') : L('이 폴더를 찾을 수 없어요', 'This folder can\'t be found'))))),
        h('label', {class: 'option'},
          h('input', {type: 'radio', name: `${prefix}vault`, checked: st.choice === 'other', disabled: locked, 'data-engine': '', on: {change: () => { st.choice = 'other'; paint(); onChange(); }}}),
          h('span', {class: 'grow'}, h('b', null, L('다른 폴더', 'Another folder')), h('span', {class: 'help'}, L('Obsidian 없이 마크다운 폴더로 써도 돼요.', 'A plain Markdown folder works too.')),
            st.choice === 'other' ? h('input', {class: 'input', id: `${prefix}other`, value: st.other, disabled: locked, 'aria-label': L('폴더 경로', 'Folder path'), placeholder: '~/Notes',
              'data-engine': '', on: {input: (event) => { st.other = event.target.value; preview(); }}}) : null))),
      h('div', {class: 'field'},
        h('div', {class: 'lab'}, h('label', {for: `${prefix}sub`}, L('볼트 안 폴더', 'Folder inside the vault')), h('span', {class: 'help'}, L('없으면 만들어요.', 'Created if missing.'))),
        h('div', {class: 'ctl'},
          h('input', {class: 'input', id: `${prefix}sub`, value: st.sub, disabled: locked, 'aria-invalid': error ? 'true' : null, 'aria-describedby': error ? `${prefix}err ${prefix}prev` : `${prefix}prev`, 'data-engine': '',
            on: {input: (event) => { st.sub = event.target.value; preview(); }}}),
          error ? h('p', {class: 'err-text', id: `${prefix}err`}, error.status === 400 ? L('이 폴더로 정할 수 없어요: ', 'Can\'t use this folder: ') + String((error.body && error.body.error) || '') : L('저장하지 못했어요.', 'Not saved.'), ' ', code(`${error.status} output`)) : null,
          locked ? h('p', {class: 'small muted'}, L('환경 변수 QC_OUTPUT으로 정해져 있어 여기서 바꿀 수 없어요.', 'Fixed by the environment variable QC_OUTPUT, so it can\'t be changed here.')) : null,
          h('p', {class: 'small muted', id: `${prefix}prev`}, L('예: ', 'e.g. '), h('code', {id: `${prefix}example`}, example())))),
      h('p', {class: 'small muted'}, L('폴더 선택 창은 Mac 앱에서만 열려요. 브라우저에서는 위 후보를 고르거나 경로를 직접 적어 주세요.', 'The folder picker opens only in the Mac app. In a browser, pick a candidate above or type a path.')));
    syncEngineControls(host);
  }

  function preview() {
    const node = document.getElementById(`${prefix}example`);
    if (node) node.textContent = example();
    onChange();
  }

  onLang(paint);
  paint();
  return {el: host, target, base, same: () => target() === output, valid: () => !!base().trim(), locked,
    setError: (error) => { st.error = error; paint(); }};
}
