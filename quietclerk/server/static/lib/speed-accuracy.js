// "Speed and accuracy" (design: docs/ui/redesign-0.0.17.html ④): three steps that set three settings together. Choosing one is
// one PUT /api/settings with exactly these keys; a current state that matches none of them is "custom" (something was set by
// hand under Advanced), and no step is shown as chosen then.
//   fast      second pass off, Codex fast (about 1.5x quicker, 2.5x of the Codex plan's usage), 3 correction pieces at once
//   balanced  second pass off, Codex standard, 3 pieces at once (the defaults)
//   accurate  Cohere 2 as the second pass (2.6 GB more to download), Codex standard, 3 pieces at once
export const KEYS = ['second_pass.model', 'providers.codex.speed', 'providers.parallel'];
export const PRESETS = [
  {id: 'fast', values: {'second_pass.model': 'off', 'providers.codex.speed': 'fast', 'providers.parallel': 3}},
  {id: 'balanced', values: {'second_pass.model': 'off', 'providers.codex.speed': 'standard', 'providers.parallel': 3}},
  {id: 'accurate', values: {'second_pass.model': 'cohere-2', 'providers.codex.speed': 'standard', 'providers.parallel': 3}},
];

// 'fast' | 'balanced' | 'accurate' | 'custom' for the settings the engine reports (effective values).
export function presetOf(effective) {
  const hit = PRESETS.find((preset) => KEYS.every((key) => effective[key] === preset.values[key]));
  return hit ? hit.id : 'custom';
}

// The body of the one PUT that applies a step.
export const bodyOf = (id) => ({...PRESETS.find((preset) => preset.id === id).values});
