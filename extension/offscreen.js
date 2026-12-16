(() => {
  "use strict";

  const { AudioEngine, FADE_DURATION_SEC, TRACKS, TELEMETRY_PORT, TRACE_COUNT, hasAudio } = SC01;
  const engine = new AudioEngine();
  const SAMPLE_COUNT = 1024;
  const FRAME_INTERVAL_MS = 36;
  const mono = new Float32Array(SAMPLE_COUNT);
  const stereo = new Float32Array(SAMPLE_COUNT);
  const ports = new Set();

  let frameTimer = 0;
  let deadline = 0;
  let deadlineTimer = 0;
  let streaming = false;

  function measure(analyser) {
    analyser.getFloatTimeDomainData(stereo);
    let energy = 0;
    let peak = 0;
    for (const sample of stereo) {
      energy += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    return { rms: Math.sqrt(energy / SAMPLE_COUNT), peak };
  }

  function publishTelemetry() {
    if (engine.ctx?.state !== "running") return;
    const analysers = engine.analysers;
    analysers.mono.getFloatTimeDomainData(mono);
    let start = 0;
    for (let i = 1; i <= 256; i++) {
      if (mono[i - 1] <= 0 && mono[i] > 0) {
        start = i;
        break;
      }
    }

    // Average each group of three samples and quantize it before JSON serialization.
    const trace = new Array(TRACE_COUNT);
    for (let i = 0; i < TRACE_COUNT; i++) {
      const j = start + i * 3;
      const sample = Math.max(-1, Math.min(1, (mono[j] + mono[j + 1] + mono[j + 2]) / 3));
      trace[i] = Math.round(sample * 32767);
    }
    const frame = { trace, levels: [measure(analysers.left), measure(analysers.right)] };
    for (const port of ports) {
      try {
        port.postMessage(frame);
      } catch {
        ports.delete(port);
      }
    }
    updateTelemetry();
  }

  function updateTelemetry() {
    if (streaming && ports.size) {
      if (!frameTimer) frameTimer = setInterval(publishTelemetry, FRAME_INTERVAL_MS);
    } else {
      clearInterval(frameTimer);
      frameTimer = 0;
    }
  }

  function handleDeadline() {
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      deadlineTimer = setTimeout(handleDeadline, remaining);
      return;
    }
    engine.powerOff(true);
    streaming = false;
    updateTelemetry();
    void chrome.runtime.sendMessage({ target: "background", type: "timer-expired" }).catch(() => {});
  }

  function updateDeadline(next, started) {
    if (deadline === next && !started) return;
    clearTimeout(deadlineTimer);
    deadline = next;
    if (!next) {
      engine.clearTimerFade();
      return;
    }
    const remaining = next - Date.now();
    if (remaining <= 0) {
      handleDeadline();
      return;
    }
    engine.setTimerDeadline(remaining / 1000, FADE_DURATION_SEC);
    deadlineTimer = setTimeout(handleDeadline, remaining);
  }

  async function sync({ state, cue, expired }) {
    const audible = hasAudio(state) && (!state.endTimestamp || state.endTimestamp > Date.now());
    const wasRunning = engine.engineState !== "STANDBY";
    const tau = cue === "recall" ? 0.085 : undefined;
    for (const track of TRACKS) engine.setChannel(track, state.currentMix[track], tau);
    engine.setMasterVolume(state.masterVolume, tau);
    engine.setMuted(state.muted);

    const starting = audible && (!wasRunning || engine.ctx?.state !== "running");
    if (starting) {
      if (!await engine.powerOn()) throw new Error("AudioContext could not start.");
    }

    if (cue) {
      engine.playSwitchClick(cue === "toggle" ? "toggle" : "press");
      if (cue === "save") engine.playSwitchClick("press", 0.09);
    }

    if (!state.powered && wasRunning) engine.powerOff(expired);
    updateDeadline(state.endTimestamp, starting);
    streaming = audible;
    updateTelemetry();
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.target !== "audio" || message.type !== "sync" ||
        sender.url !== chrome.runtime.getURL("background.js")) return;
    sync(message).then(() => respond({ ok: true }), error => respond({ ok: false, error: error.message }));
    return true;
  });

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== TELEMETRY_PORT || port.sender?.url !== chrome.runtime.getURL("popup.html")) return;
    ports.add(port);
    updateTelemetry();
    port.onDisconnect.addListener(() => {
      ports.delete(port);
      updateTelemetry();
    });
  });
})();
