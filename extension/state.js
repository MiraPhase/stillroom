(() => {
  "use strict";

  const STORAGE_KEY = "sc01_console_state_v1";
  const FADE_DURATION_SEC = 20;
  const TRACKS = ["rain", "wind", "fire", "brown", "room"];
  const TIMER_MINUTES = [0, 15, 30, 60];
  const MASTER_DEFAULT = 0.75;
  const TELEMETRY_PORT = "sc01-telemetry";
  const TRACE_COUNT = 128;
  const clamp = value => Math.max(0, Math.min(1, value));

  function makeMix(levels, switches) {
    return Object.fromEntries(TRACKS.map((name, i) => [name, { level: levels[i], enabled: switches[i] }]));
  }

  const DEFAULT_MIX = makeMix([0.68, 0.28, 0, 0.32, 0.24], [true, true, false, true, true]);
  const FACTORY_PRESETS = [
    { id: 0, code: "P1", name: "RAIN STUDY", masterVolume: 0.75,
      channels: makeMix([0.68, 0.25, 0, 0.30, 0.24], [true, true, false, true, true]) },
    { id: 1, code: "P2", name: "ALPINE CABIN", masterVolume: 0.78,
      channels: makeMix([0.22, 0.56, 0.72, 0.18, 0.20], [true, true, true, true, true]) },
    { id: 2, code: "P3", name: "DEEP FOCUS", masterVolume: 0.72,
      channels: makeMix([0.18, 0, 0, 0.76, 0.38], [true, false, false, true, true]) }
  ];

  function safeLevel(value, fallback) {
    return Number.isFinite(value) ? clamp(value) : fallback;
  }

  function copyMix(source, fallback = DEFAULT_MIX) {
    return Object.fromEntries(TRACKS.map(name => {
      const settings = source?.[name];
      return [name, {
        level: safeLevel(settings?.level, fallback[name].level),
        enabled: typeof settings?.enabled === "boolean" ? settings.enabled : fallback[name].enabled
      }];
    }));
  }

  function sameMix(left, right) {
    return TRACKS.every(name => left[name].level === right[name].level && left[name].enabled === right[name].enabled);
  }

  function isPreset(index) {
    return Number.isInteger(index) && index >= 0 && index < FACTORY_PRESETS.length;
  }

  function restoreState(data) {
    const saved = data?.version === 1 ? data : null;
    const powered = saved?.powered === true;
    const hasTimer = powered && TIMER_MINUTES.includes(saved?.timerMinutes) &&
      saved.timerMinutes > 0 && Number.isFinite(saved.endTimestamp) && saved.endTimestamp > 0;
    return {
      version: 1,
      revision: Number.isSafeInteger(saved?.revision) && saved.revision >= 0 ? saved.revision : 0,
      theme: saved?.theme === "charcoal" ? "charcoal" : "bone",
      masterVolume: safeLevel(saved?.masterVolume, MASTER_DEFAULT),
      activePreset: isPreset(saved?.activePreset) ? saved.activePreset : 0,
      currentMix: copyMix(saved?.currentMix),
      powered,
      muted: saved?.muted === true,
      storing: saved?.storing === true,
      timerMinutes: hasTimer ? saved.timerMinutes : 0,
      endTimestamp: hasTimer ? saved.endTimestamp : 0,
      presets: FACTORY_PRESETS.map(factory => {
        const slot = Array.isArray(saved?.presets) ? saved.presets[factory.id] : null;
        return {
          ...factory,
          masterVolume: safeLevel(slot?.masterVolume, factory.masterVolume),
          channels: copyMix(slot?.channels, factory.channels)
        };
      })
    };
  }

  function stopPlayback(state) {
    return { ...state, powered: false, timerMinutes: 0, endTimestamp: 0 };
  }

  function hasAudio(state) {
    return state.powered && !state.muted && state.masterVolume > 0.001 &&
      TRACKS.some(name => state.currentMix[name].enabled && state.currentMix[name].level > 0.001);
  }

  function applyControl(state, action, now) {
    const { id, name, value } = action;
    switch (action.type) {
      case "toggle-power":
        return state.powered ? stopPlayback(state) : { ...state, powered: true };
      case "toggle-mute":
        return { ...state, muted: !state.muted, powered: state.powered || state.muted };
      case "toggle-theme":
        return { ...state, theme: state.theme === "bone" ? "charcoal" : "bone" };
      case "toggle-store":
        return { ...state, storing: !state.storing };
      case "toggle-channel": {
        if (!TRACKS.includes(name)) return state;
        const channel = state.currentMix[name];
        return { ...state, currentMix: { ...state.currentMix, [name]: { ...channel, enabled: !channel.enabled } } };
      }
      case "channel-level": {
        if (!TRACKS.includes(name) || !Number.isFinite(value)) return state;
        const channel = state.currentMix[name];
        const level = clamp(value);
        if (channel.level === level) return state;
        return { ...state, currentMix: { ...state.currentMix, [name]: { ...channel, level } } };
      }
      case "master-level": {
        if (!Number.isFinite(value) || state.masterVolume === clamp(value)) return state;
        return { ...state, masterVolume: clamp(value) };
      }
      case "select-preset":
      case "save-preset": {
        if (!isPreset(id)) return state;
        const preset = state.presets[id];
        if (state.storing || action.type === "save-preset") {
          const presets = [...state.presets];
          presets[id] = { ...preset, masterVolume: state.masterVolume, channels: copyMix(state.currentMix) };
          return { ...state, presets, activePreset: id, storing: false };
        }
        return { ...state, activePreset: id, powered: true,
          masterVolume: preset.masterVolume, currentMix: copyMix(preset.channels) };
      }
      case "cycle-timer": {
        const index = (TIMER_MINUTES.indexOf(state.timerMinutes) + 1) % TIMER_MINUTES.length;
        const timerMinutes = TIMER_MINUTES[index];
        return { ...state, powered: state.powered || timerMinutes > 0, timerMinutes,
          endTimestamp: timerMinutes ? now + timerMinutes * 60_000 : 0 };
      }
      default:
        return state;
    }
  }

  Object.assign(globalThis.SC01 ??= {}, {
    STORAGE_KEY, FADE_DURATION_SEC, TRACKS, MASTER_DEFAULT, TELEMETRY_PORT, TRACE_COUNT, clamp,
    DEFAULT_MIX, FACTORY_PRESETS, sameMix, restoreState, stopPlayback, hasAudio, applyControl
  });
})();
