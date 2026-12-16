
(() => {
  "use strict";

  const SC01 = window.SC01;
  const {
    STORAGE_KEY, FADE_DURATION_SEC, TRACKS, MASTER_DEFAULT, TELEMETRY_PORT, clamp,
    DEFAULT_MIX, FACTORY_PRESETS, sameMix, restoreState, hasAudio
  } = SC01;
  const STORE_HOLD_MS = 600;
  const PRESET_SLIDE_MS = 180;

  function paintSlider(element, output, value) {
    const pct = Math.round(value * 100);
    element.setAttribute("aria-valuenow", pct);
    element.setAttribute("aria-valuetext", pct + "%");
    output.value = pct + "%";
  }

  function wireSlider(element, { read, write, reset, rail }) {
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
        write(clamp((rect.bottom - event.clientY) / rect.height));
      }
    });
    element.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      const delta = (drag.lastY - event.clientY) / drag.travel * (event.shiftKey ? 0.25 : 1);
      drag.lastY = event.clientY;
      if (delta) {
        element.classList.remove("is-rail-seeking");
        write(clamp(read() + delta));
      }
    });
    const finish = event => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      element.classList.remove("is-dragging", "is-rail-seeking");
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

      this.state = restoreState();
      this.visualizer = new SC01.Visualizer(byId("scope"), byId("peak-status"));
      this.pendingLevels = new Map();
      this.port = null;
      this.storeNotice = "";
      this.morphTimer = 0;
      this.noticeTimer = 0;
      this.savedTimer = 0;
      this.timerTick = 0;
      this.error = "";
      this.render();
      this.bindControls();

      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes[STORAGE_KEY]?.newValue) this.receive(changes[STORAGE_KEY].newValue);
      });
      chrome.runtime.onMessage.addListener(message => {
        if (message?.target === "popup" && message.type === "audio-ready") this.connectScope();
      });
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.disconnectScope();
        else void this.request({ type: "state" });
      });
      window.addEventListener("pagehide", () => this.disconnectScope());
      void this.request({ type: "state" });
    }

    receive(state) {
      if (!state || (this.loaded && state.revision <= this.state.revision)) return;
      this.loaded = true;
      const before = this.state;
      this.state = state;
      this.render();
      if (hasAudio(state) && !hasAudio(before)) this.connectScope();
      if (!hasAudio(state) && hasAudio(before)) this.visualizer.clearFrame();
    }

    async request(message) {
      try {
        const result = await chrome.runtime.sendMessage({ target: "background", ...message });
        this.receive(result?.state);
        if (!result?.ok) throw new Error(result?.error || "The background controller did not respond.");
        if (this.error) {
          this.error = "";
          this.renderPower();
        }
        if (Number.isInteger(result.saved)) this.flashSavedPreset(result.saved);
        this.connectScope();
      } catch (error) {
        this.error = error.message;
        this.renderPower();
      }
    }

    control(type, fields = {}) {
      return this.request({ type: "control", action: { type, ...fields } });
    }

    connectScope() {
      if (this.port || document.hidden || !hasAudio(this.state)) return;
      const port = chrome.runtime.connect({ name: TELEMETRY_PORT });
      this.port = port;
      port.onMessage.addListener(frame => this.visualizer.pushFrame(frame));
      port.onDisconnect.addListener(() => {
        // Reading lastError also covers a port opened just before the document was created.
        void chrome.runtime.lastError;
        if (this.port !== port) return;
        this.port = null;
        this.visualizer.clearFrame();
      });
    }

    disconnectScope() {
      const port = this.port;
      this.port = null;
      port?.disconnect();
      this.visualizer.clearFrame();
    }

    render() {
      this.renderTheme();
      for (const name of TRACKS) this.renderChannel(name);
      this.renderMemory();
      this.updateTimer();
    }

    level(name) {
      return this.pendingLevels.get(name)?.value ??
        (name === "master" ? this.state.masterVolume : this.state.currentMix[name].level);
    }

    async changeLevel(name, value) {
      if (this.level(name) === value) return;
      this.chassis.classList.remove("is-morphing");
      const change = { name, value };
      this.pendingLevels.set(name, change);
      this.renderLevel(name);
      await this.control(name === "master" ? "master-level" : "channel-level", change);
      if (this.pendingLevels.get(name) === change) {
        this.pendingLevels.delete(name);
        this.renderLevel(name);
      }
    }

    renderLevel(name) {
      if (name === "master") this.renderMaster();
      else this.renderChannel(name);
      this.renderMemory();
    }

    bindControls() {
      this.power.addEventListener("click", () => this.control("toggle-power"));
      this.theme.addEventListener("click", () => this.control("toggle-theme"));
      this.mute.addEventListener("click", () => this.control("toggle-mute"));
      this.timer.addEventListener("click", () => this.control("cycle-timer"));
      this.store.addEventListener("click", () => this.toggleStore());

      for (const name of TRACKS) {
        const { fader, rail, toggle } = this.strips[name];
        wireSlider(fader, {
          read: () => this.level(name),
          write: value => this.changeLevel(name, value),
          reset: DEFAULT_MIX[name].level,
          rail
        });
        toggle.addEventListener("click", () => this.control("toggle-channel", { name }));
      }

      wireSlider(this.master, {
        read: () => this.level("master"),
        write: value => this.changeLevel("master", value),
        reset: MASTER_DEFAULT
      });
      for (const button of this.presetButtons) this.bindPreset(button);
      document.addEventListener("keydown", event => this.shortcut(event));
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
        if (this.state.storing) return;
        button.setPointerCapture(event.pointerId);
        pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
        hold = window.setTimeout(() => {
          if (!pointer || this.state.storing) return;
          suppressedClick = true;
          void this.control("save-preset", { id: index });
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
          void this.control("toggle-power");
        }
        return;
      }
      if (event.repeat) return;
      if (key === "m") {
        this.pulse(this.mute);
        void this.control("toggle-mute");
      } else if (key === "t") {
        this.pulse(this.theme);
        void this.control("toggle-theme");
      } else if (/^[1-3]$/.test(key)) {
        const index = Number(key) - 1;
        this.pulse(this.presetButtons[index]);
        this.selectPreset(index);
      } else if (key === "escape" && this.state.storing) {
        this.toggleStore();
      }
    }

    pulse(button) {
      button.classList.add("is-pressed");
      window.setTimeout(() => button.classList.remove("is-pressed"), 80);
    }

    renderChannel(name) {
      const { enabled } = this.state.currentMix[name];
      const level = this.level(name);
      const { strip, fader, toggle, value } = this.strips[name];
      strip.classList.toggle("is-muted", !enabled);
      fader.style.setProperty("--position", level);
      fader.classList.toggle("has-signal", enabled && level > 0);
      toggle.setAttribute("aria-pressed", enabled);
      paintSlider(fader, value, level);
    }

    renderMaster() {
      const level = this.level("master");
      this.master.style.setProperty("--angle", (-135 + 270 * level) + "deg");
      this.master.classList.toggle("has-signal", this.state.powered && !this.state.muted);
      paintSlider(this.master, this.masterValue, level);
      this.knobTicks.forEach((tick, index) => {
        tick.classList.toggle("is-reached", index <= level * (this.knobTicks.length - 1));
      });
    }

    renderTheme() {
      if (document.documentElement.dataset.theme === this.state.theme) return;
      document.documentElement.dataset.theme = this.state.theme;
      this.theme.setAttribute("aria-checked", this.state.theme === "charcoal");
      this.visualizer.refreshTheme();
    }

    renderPower(remaining = this.state.endTimestamp - Date.now()) {
      const { powered, muted, endTimestamp } = this.state;
      const running = powered && (!endTimestamp || remaining > 0);
      const state = !running ? "standby" : muted ? "muted"
        : endTimestamp && remaining <= FADE_DURATION_SEC * 1000 ? "fading" : "running";
      const code = this.error ? "ERR" : { standby: "STBY", running: "RUN", muted: "MUTE", fading: "FADE" }[state];
      this.power.setAttribute("aria-pressed", running);
      this.mute.setAttribute("aria-pressed", muted);
      this.muteSublabel.textContent = muted ? "BYPASSED" : "OUTPUT";
      this.engineStatus.dataset.state = state;
      this.engineStatus.title = this.error;
      if (this.engineCode.textContent !== code) this.engineCode.textContent = code;
      this.renderMaster();
      this.visualizer.setState(state);
    }

    renderMemory() {
      const index = this.state.activePreset;
      const preset = this.state.presets[index];
      const { storing } = this.state;
      const masterVolume = this.level("master");
      const currentMix = Object.fromEntries(TRACKS.map(name => [name, {
        enabled: this.state.currentMix[name].enabled, level: this.level(name)
      }]));
      const factoryMix = index === 0 && masterVolume === MASTER_DEFAULT && preset.masterVolume === MASTER_DEFAULT &&
        sameMix(currentMix, DEFAULT_MIX) && sameMix(preset.channels, FACTORY_PRESETS[0].channels);
      const changed = !factoryMix && (preset.masterVolume !== masterVolume || !sameMix(currentMix, preset.channels));
      this.presetButtons.forEach((button, slot) => {
        button.setAttribute("aria-pressed", slot === index);
        button.title = this.state.presets[slot].name;
      });
      this.store.setAttribute("aria-pressed", storing);
      this.memoryStatus.classList.toggle("is-storing", storing);
      const presetLabel = preset.code + (changed ? "*" : "") + " · " + preset.name;
      const message = storing ? "STORE → P1–P3" : this.storeNotice || presetLabel;
      if (this.memoryStatus.textContent !== message) this.memoryStatus.textContent = message;
    }

    toggleStore() {
      this.storeNotice = "";
      void this.control("toggle-store");
    }

    selectPreset(index) {
      this.storeNotice = "";
      if (!this.state.storing) {
        window.clearTimeout(this.morphTimer);
        this.chassis.classList.add("is-morphing");
        this.morphTimer = window.setTimeout(() => this.chassis.classList.remove("is-morphing"), PRESET_SLIDE_MS);
      }
      void this.control("select-preset", { id: index });
    }

    flashSavedPreset(index) {
      this.storeNotice = "STORED " + this.state.presets[index].code;
      this.renderMemory();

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

    updateTimer() {
      window.clearTimeout(this.timerTick);
      const remaining = Math.max(0, this.state.endTimestamp - Date.now());
      this.renderTimer(remaining);
      this.renderPower(remaining);
      if (remaining > 0) this.timerTick = window.setTimeout(() => this.updateTimer(), (remaining % 1000 || 1000) + 5);
    }

    renderTimer(remaining) {
      const minutes = remaining > 0 ? this.state.timerMinutes : 0;
      const seconds = Math.ceil(remaining / 1000);
      const label = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
      const text = "TMR " + (minutes ? label : "--:--");
      if (this.timerStatus.textContent !== text) this.timerStatus.textContent = text;
      this.timer.setAttribute("aria-label", minutes
        ? "Focus timer, " + minutes + " minutes" : "Focus timer, off");
      for (const lamp of this.timerLamps) {
        lamp.classList.toggle("is-lit", Number(lamp.dataset.minutes) === minutes);
      }
    }
  }

  SC01.App = new ConsoleApp();
})();
