// Setup step 2: the summary engine (design: docs/ui/redesign-0.0.17.html ②). One card: it finds an installed engine, asks for one
// consent and connects it with one button (lib/engine-connect.js); an engine that is signed out gets a button that opens its login
// in Terminal. Everything the old step 4 showed per engine (status lines, order, what is sent, local-only, the exception, the
// Ollama model) is in the card's "Advanced" fold. Every change is saved at once: this step has no save button.
import {h, replace} from '../lib/dom.js';
import {L, onLang} from '../lib/i18n.js';
import {btn} from '../lib/ui.js';
import {engineCard} from '../lib/engine-connect.js';
import {footerBar, modelBar} from './setup.js';

export async function mount({content, footer}) {
  const bar = modelBar();
  const card = engineCard({variant: 'wizard', next: () => ({href: '/setup/3', label: L('다음: 폰 연결', 'Next: connect phone')})});

  function frame() {
    replace(content, bar.el, h('h1', null, L('2. 요약 엔진', '2. Summary engine')), card.el);
    // The next step is the card's own button once the engine is connected; "later" is the way on without one.
    footerBar(footer, {step: 2, next: false, later: btn({kind: 'ghost', href: '/setup/3', label: L('나중에 연결하기', 'Connect later')})});
  }

  onLang(frame);
  frame();
  await Promise.all([card.load(), bar.load()]);
}
