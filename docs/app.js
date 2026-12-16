
(() => {
  "use strict";

  const SC01 = window.SC01;
  const STORAGE_KEY = "sc01_console_state_v1";
  const FADE_DURATION_SEC = 20;
  const TRACKS = ["rain", "wind", "fire", "brown", "room"];
  const TIMER_MINUTES = [0, 15, 30, 60];
  const STORE_HOLD_MS = 600;
  const PRESET_SLIDE_MS = 180;
  const PRESET_AUDIO_TAU = 0.085;
  const MASTER_DEFAULT = 0.75;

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

  function readState() {
    let saved = null;
    try {
      const data = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
      if (data?.version === 1) saved = data;
    } catch {
      // Storage can be blocked or contain invalid data under either protocol.
    }
    const activePreset = saved?.activePreset;
    return {
      version: 1,
      theme: saved?.theme === "charcoal" ? "charcoal" : "bone",
      masterVolume: safeLevel(saved?.masterVolume, MASTER_DEFAULT),
      activePreset: Number.isInteger(activePreset) && FACTORY_PRESETS[activePreset] ? activePreset : 0,
      currentMix: copyMix(saved?.currentMix),
      presets: FACTORY_PRESETS.map(factory => {
        const slot = Array.isArray(saved?.presets) ? saved.presets[factory.id] : null;
        return {
          ...factory,
          name: typeof slot?.name === "string" && slot.name ? slot.name : factory.name,
          masterVolume: safeLevel(slot?.masterVolume, factory.masterVolume),
          channels: copyMix(slot?.channels, factory.channels)
        };
      })
    };
  }

  function paintSlider(element, output, value) {
    const pct = Math.round(value * 100);
    element.setAttribute("aria-valuenow", pct);
    element.setAttribute("aria-valuetext", pct + "%");
    output.value = pct + "%";
  }

  function wireSlider(element, { read, write, reset, rail, drop }) {
    let drag = null;
    element.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      element.focus({ preventScroll: true });
      element.setPointerCapture(event.pointerId);
      const rect = rail?.getBoundingClientRect();
      drag = { id: event.pointerId, lastY: event.clientY, travel: rect?.height || 180 };
      element.classList.add("is-dragging");
      if (rect && !event.shiftKey && !event.target.closest(".fader-cap")) {
        element.classList.add("is-rail-seeking");
        write(clamp((rect.bottom - event.clientY) / rect.height), true);
      }
    });
    element.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      const delta = (drag.lastY - event.clientY) / drag.travel * (event.shiftKey ? 0.25 : 1);
      drag.lastY = event.clientY;
      if (delta) {
        element.classList.remove("is-rail-seeking");
        write(clamp(read() + delta), true);
      }
    });
    const finish = event => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      element.classList.remove("is-dragging", "is-rail-seeking");
      drop();
    };
    element.addEventListener("pointerup", finish);
    element.addEventListener("pointercancel", finish);
    element.addEventListener("lostpointercapture", finish);
    element.addEventListener("wheel", event => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      write(clamp(read() - Math.sign(event.deltaY) * (event.shiftKey ? 0.01 : 0.03)));
    }, { passive: false });
    element.addEventListener("dblclick", event => {
      if (rail) {
        const cap = element.querySelector(".fader-cap").getBoundingClientRect();
        const onCap = event.clientX >= cap.left && event.clientX <= cap.right &&
          event.clientY >= cap.top && event.clientY <= cap.bottom;
        if (!onCap) return;
      }
      event.preventDefault();
      write(reset);
    });
    element.addEventListener("keydown", event => {
      let next = read();
      const arrowStep = event.shiftKey ? 0.005 : 0.02;
      switch (event.key) {
        case "ArrowUp":
        case "ArrowRight": next += arrowStep; break;
        case "ArrowDown":
        case "ArrowLeft": next -= arrowStep; break;
        case "PageUp": next += 0.10; break;
        case "PageDown": next -= 0.10; break;
        case "Home": next = 0; break;
        case "End": next = 1; break;
        default: return;
      }
      event.preventDefault();
      write(clamp(next));
    });
  }

  class ConsoleApp {
    constructor() {
      const byId = id => document.getElementById(id);
      this.chassis = document.querySelector(".console-chassis");
      this.power = byId("power");
      this.theme = byId("theme");
      this.mute = byId("mute");
      this.muteSublabel = byId("mute-sublabel");
      this.timer = byId("timer");
      this.store = byId("store");
      this.master = byId("master-knob");
      this.masterValue = byId("master-value");
      this.knobTicks = this.master.querySelectorAll(".knob-tick");
      this.engineStatus = byId("engine-status");
      this.engineCode = byId("engine-code");
      this.timerStatus = byId("timer-status");
      this.memoryStatus = byId("memory-status");
      this.presetButtons = Array.from(document.querySelectorAll("[data-preset]"));
      this.timerLamps = document.querySelectorAll("[data-minutes]");
      this.strips = Object.fromEntries(Array.from(document.querySelectorAll("[data-channel]"), strip => [
        strip.dataset.channel, {
          strip,
          toggle: strip.querySelector(".track-toggle"),
          fader: strip.querySelector(".fader-unit"),
          rail: strip.querySelector(".fader-slot"),
          value: strip.querySelector(".track-value")
        }
      ]));

      this.state = readState();
      this.engine = new SC01.AudioEngine();
      this.visualizer = new SC01.Visualizer(byId("scope"), byId("peak-status"));
      this.powerRequested = false;
      this.powerRequest = 0;
      this.muted = false;
      this.storing = false;
      this.timerMinutes = 0;
      this.endTimestamp = 0;
      this.storeNotice = "";
      this.timerTick = 0;
      this.persistTimer = 0;
      this.morphTimer = 0;
      this.noticeTimer = 0;
      this.savedTimer = 0;
      this.applyMix();
      this.renderTheme();
      this.renderPower();
      this.renderMemory();
      this.renderTimer();
      this.bindControls();
    }

    persist() {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = 0;
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
        return true;
      } catch {
        return false;
      }
    }

    persistControl(dragging) {
      if (!dragging) {
        this.persist();
        return;
      }
      window.clearTimeout(this.persistTimer);
      this.persistTimer = window.setTimeout(() => this.persist(), 130);
    }

    bindControls() {
      this.power.addEventListener("click", () => this.togglePower());
      this.theme.addEventListener("click", () => this.toggleTheme());
      this.mute.addEventListener("click", () => this.toggleMute());
      this.timer.addEventListener("click", () => this.cycleTimer());
      this.store.addEventListener("click", () => this.toggleStore());

      for (const name of TRACKS) {
        const { fader, rail, toggle } = this.strips[name];
        wireSlider(fader, {
          read: () => this.state.currentMix[name].level,
          write: (value, dragging) => this.changeLevel(name, value, dragging),
          reset: DEFAULT_MIX[name].level,
          rail,
          drop: () => this.persist()
        });
        toggle.addEventListener("click", () => {
          this.engine.playSwitchClick("toggle");
          const channel = this.state.currentMix[name];
          channel.enabled = !channel.enabled;
          this.engine.setChannel(name, channel);
          this.renderChannel(name);
          this.renderMemory();
          this.persist();
        });
      }

      wireSlider(this.master, {
        read: () => this.state.masterVolume,
        write: (value, dragging) => this.changeMaster(value, dragging),
        reset: MASTER_DEFAULT,
        drop: () => this.persist()
      });
      for (const button of this.presetButtons) this.bindPreset(button);
      document.addEventListener("keydown", event => this.shortcut(event));
      document.addEventListener("visibilitychange", () => this.updateTimer());
      window.addEventListener("pagehide", () => {
        if (this.persistTimer) this.persist();
      });
      window.addEventListener("pageshow", () => this.updateTimer());
    }

    bindPreset(button) {
      const index = Number(button.dataset.preset);
      let pointer = null;
      let suppressedClick = false;
      let hold = 0;
      const cancel = () => {
        window.clearTimeout(hold);
        hold = 0;
        pointer = null;
      };
      button.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !event.isPrimary) return;
        suppressedClick = false;
        if (this.storing) return;
        button.setPointerCapture(event.pointerId);
        pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
        hold = window.setTimeout(() => {
          if (!pointer || this.storing) return;
          suppressedClick = true;
          this.savePreset(index);
        }, STORE_HOLD_MS);
      });
      button.addEventListener("pointermove", event => {
        if (pointer?.id !== event.pointerId) return;
        if (Math.hypot(pointer.x - event.clientX, pointer.y - event.clientY) > 10) {
          suppressedClick = true;
          cancel();
        }
      });
      button.addEventListener("pointerup", cancel);
      button.addEventListener("pointercancel", cancel);
      button.addEventListener("lostpointercapture", cancel);
      button.addEventListener("contextmenu", event => {
        if (pointer || suppressedClick) event.preventDefault();
      });
      button.addEventListener("click", event => {
        if (suppressedClick && event.detail !== 0) {
          suppressedClick = false;
          return;
        }
        this.selectPreset(index);
      });
    }

    shortcut(event) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
      const key = event.key.toLowerCase();
      if (key === " " || event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) {
          this.pulse(this.power);
          this.togglePower();
        }
        return;
      }
      if (event.repeat) return;
      if (key === "m") {
        this.pulse(this.mute);
        this.toggleMute();
      } else if (key === "t") {
        this.pulse(this.theme);
        this.toggleTheme();
      } else if (/^[1-3]$/.test(key)) {
        const index = Number(key) - 1;
        this.pulse(this.presetButtons[index]);
        this.selectPreset(index);
      } else if (key === "escape" && this.storing) {
        this.toggleStore();
      }
    }

    pulse(button) {
      button.classList.add("is-pressed");
      window.setTimeout(() => button.classList.remove("is-pressed"), 80);
    }

    applyMix(tau) {
      for (const name of TRACKS) {
        this.engine.setChannel(name, this.state.currentMix[name], tau);
        this.renderChannel(name);
      }
      this.engine.setMasterVolume(this.state.masterVolume, tau);
      this.renderMaster();
    }

    renderChannel(name) {
      const { enabled, level } = this.state.currentMix[name];
      const { strip, fader, toggle, value } = this.strips[name];
      strip.classList.toggle("is-muted", !enabled);
      fader.style.setProperty("--position", level);
      fader.classList.toggle("has-signal", enabled && level > 0);
      toggle.setAttribute("aria-pressed", enabled);
      paintSlider(fader, value, level);
    }

    renderMaster() {
      const level = this.state.masterVolume;
      this.master.style.setProperty("--angle", (-135 + 270 * level) + "deg");
      this.master.classList.toggle("has-signal", this.engine.engineState !== "STANDBY" && !this.muted);
      paintSlider(this.master, this.masterValue, level);
      this.knobTicks.forEach((tick, index) => {
        tick.classList.toggle("is-reached", index <= level * (this.knobTicks.length - 1));
      });
    }

    changeLevel(name, value, dragging) {
      const channel = this.state.currentMix[name];
      if (channel.level === value) return;
      this.chassis.classList.remove("is-morphing");
      channel.level = value;
      this.engine.setChannel(name, channel);
      this.renderChannel(name);
      this.renderMemory();
      this.persistControl(dragging);
    }

    changeMaster(value, dragging) {
      if (this.state.masterVolume === value) return;
      this.chassis.classList.remove("is-morphing");
      this.state.masterVolume = value;
      this.engine.setMasterVolume(value);
      this.renderMaster();
      this.renderMemory();
      this.persistControl(dragging);
    }

    toggleTheme() {
      this.engine.playSwitchClick("toggle");
      this.state.theme = this.state.theme === "bone" ? "charcoal" : "bone";
      this.renderTheme();
      this.persist();
    }

    renderTheme() {
      document.documentElement.dataset.theme = this.state.theme;
      this.theme.setAttribute("aria-checked", this.state.theme === "charcoal");
      this.visualizer.refreshTheme();
    }

    togglePower() {
      if (this.powerRequested) {
        this.engine.playSwitchClick("toggle");
        this.disengage();
      } else {
        void this.engage();
      }
    }

    async engage() {
      if (this.powerRequested) return;
      if (navigator.userActivation && !navigator.userActivation.isActive && !this.engine.ctx) return;
      const request = ++this.powerRequest;
      this.powerRequested = true;
      this.renderPower();

      const started = await this.engine.powerOn();
      if (request !== this.powerRequest) return;
      if (!started) {
        this.powerRequested = false;
        this.clearTimer();
        this.renderPower();
        return;
      }
      this.engine.playSwitchClick("toggle");
      this.scheduleTimerAudio();
      this.updateTimer();
      this.renderPower();
    }

    disengage(expired = false) {
      this.powerRequested = false;
      this.powerRequest++;
      this.clearTimer();
      this.engine.powerOff(expired);
      this.renderPower();
    }

    renderPower() {
      const engineState = this.engine.engineState;
      const state = engineState === "FADING" ? "fading"
        : engineState === "RUNNING" ? (this.muted ? "muted" : "running") : "standby";
      const code = { standby: "STBY", running: "RUN", muted: "MUTE", fading: "FADE" }[state];
      this.power.setAttribute("aria-pressed", this.powerRequested);
      this.power.classList.toggle("is-starting", this.powerRequested && engineState === "STANDBY");
      this.mute.setAttribute("aria-pressed", this.muted);
      this.muteSublabel.textContent = this.muted ? "BYPASSED" : "OUTPUT";
      this.engineStatus.dataset.state = state;
      if (this.engineCode.textContent !== code) this.engineCode.textContent = code;
      this.renderMaster();
      this.visualizer.setState(state, this.engine.analysers);
    }

    toggleMute() {
      this.engine.playSwitchClick("toggle");
      this.muted = !this.muted;
      this.engine.setMuted(this.muted);
      this.renderPower();
      if (!this.muted && !this.powerRequested) void this.engage();
    }

    renderMemory() {
      const index = this.state.activePreset;
      const preset = this.state.presets[index];
      const { currentMix, masterVolume } = this.state;
      const factoryMix = index === 0 && masterVolume === MASTER_DEFAULT && preset.masterVolume === MASTER_DEFAULT &&
        sameMix(currentMix, DEFAULT_MIX) && sameMix(preset.channels, FACTORY_PRESETS[0].channels);
      const changed = !factoryMix && (preset.masterVolume !== masterVolume || !sameMix(currentMix, preset.channels));
      this.presetButtons.forEach((button, slot) => {
        button.setAttribute("aria-pressed", slot === index);
        button.title = this.state.presets[slot].name;
      });
      this.store.setAttribute("aria-pressed", this.storing);
      this.memoryStatus.classList.toggle("is-storing", this.storing);
      const presetLabel = preset.code + (changed ? "*" : "") + " · " + preset.name;
      const message = this.storing ? "STORE → P1–P3" : this.storeNotice || presetLabel;
      if (this.memoryStatus.textContent !== message) this.memoryStatus.textContent = message;
    }

    toggleStore() {
      this.engine.playSwitchClick();
      this.storing = !this.storing;
      this.storeNotice = "";
      this.renderMemory();
    }

    selectPreset(index) {
      if (this.storing) {
        this.savePreset(index);
        return;
      }
      const preset = this.state.presets[index];
      this.state.activePreset = index;
      this.state.masterVolume = preset.masterVolume;
      this.state.currentMix = copyMix(preset.channels);
      this.storeNotice = "";
      window.clearTimeout(this.morphTimer);
      this.chassis.classList.add("is-morphing");
      this.morphTimer = window.setTimeout(() => this.chassis.classList.remove("is-morphing"), PRESET_SLIDE_MS);
      this.applyMix(PRESET_AUDIO_TAU);
      this.renderMemory();
      this.persist();
      if (this.powerRequested) this.engine.playSwitchClick();
      else void this.engage();
    }

    savePreset(index) {
      const preset = this.state.presets[index];
      preset.masterVolume = this.state.masterVolume;
      preset.channels = copyMix(this.state.currentMix);
      this.state.activePreset = index;
      this.storing = false;
      this.storeNotice = "STORED " + preset.code + (this.persist() ? "" : " (TEMP)");
      this.renderMemory();

      this.engine.playSwitchClick();
      this.engine.playSwitchClick("press", 0.09);
      window.clearTimeout(this.savedTimer);
      window.clearTimeout(this.noticeTimer);
      for (const button of this.presetButtons) button.classList.remove("is-saved");
      const button = this.presetButtons[index];
      void button.offsetWidth;
      button.classList.add("is-saved");
      this.savedTimer = window.setTimeout(() => button.classList.remove("is-saved"), 540);
      this.noticeTimer = window.setTimeout(() => {
        this.storeNotice = "";
        this.renderMemory();
      }, 1200);
    }

    cycleTimer() {
      const next = (TIMER_MINUTES.indexOf(this.timerMinutes) + 1) % TIMER_MINUTES.length;
      const minutes = TIMER_MINUTES[next];
      this.engine.playSwitchClick();
      if (minutes === 0) {
        this.clearTimer();
        this.engine.clearTimerFade();
        this.renderPower();
        return;
      }
      this.timerMinutes = minutes;
      this.endTimestamp = performance.now() + minutes * 60_000;
      this.engine.clearTimerFade();
      this.renderPower();
      if (!this.powerRequested) void this.engage();
      else this.scheduleTimerAudio();
      this.updateTimer();
    }

    scheduleTimerAudio() {
      if (this.endTimestamp === 0) return;
      const remaining = (this.endTimestamp - performance.now()) / 1000;
      if (remaining > 0) this.engine.setTimerDeadline(remaining, FADE_DURATION_SEC);
    }

    updateTimer() {
      window.clearTimeout(this.timerTick);
      this.timerTick = 0;
      if (!this.endTimestamp) return;
      const remaining = (this.endTimestamp - performance.now()) / 1000;
      if (remaining <= 0) {
        this.disengage(true);
        return;
      }
      if (remaining <= FADE_DURATION_SEC && this.engine.engineState !== "STANDBY") {
        const entersFade = this.engine.engineState !== "FADING";
        const factor = 0.5 * (1 + Math.cos(Math.PI * (1 - remaining / FADE_DURATION_SEC)));
        this.engine.setTimerFading(factor);
        if (entersFade) {
          this.engine.setTimerDeadline(remaining, FADE_DURATION_SEC);
          this.renderPower();
        }
      }
      this.renderTimer(remaining);
      this.timerTick = window.setTimeout(() => this.updateTimer(), Math.min(100, Math.ceil(remaining * 1000)));
    }

    clearTimer() {
      window.clearTimeout(this.timerTick);
      this.timerTick = 0;
      this.endTimestamp = 0;
      this.timerMinutes = 0;
      this.renderTimer();
    }

    renderTimer(remaining = 0) {
      const seconds = Math.ceil(remaining);
      const label = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
      const text = "TMR " + (this.timerMinutes ? label : "--:--");
      if (this.timerStatus.textContent !== text) this.timerStatus.textContent = text;
      this.timer.setAttribute("aria-label", this.timerMinutes
        ? "Focus timer, " + this.timerMinutes + " minutes" : "Focus timer, off");
      for (const lamp of this.timerLamps) {
        lamp.classList.toggle("is-lit", Number(lamp.dataset.minutes) === this.timerMinutes);
      }
    }
  }

  SC01.App = new ConsoleApp();
})();
