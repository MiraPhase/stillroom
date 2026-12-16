
(() => {
  "use strict";

  const SC01 = window.SC01 ??= {};
  const TRACKS = ["rain", "wind", "fire", "brown", "room"];
  const STANDBY = "STANDBY";
  const RUNNING = "RUNNING";
  const SILENCE = 0.0001;
  const TAU = Object.freeze({ fader: 0.018, master: 0.020, mute: 0.035, preset: 0.085, on: 0.12, off: 0.08 });

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const random = (min, max) => min + Math.random() * (max - min);

  function perceptualGain(value) {
    const norm = clamp(value, 0, 1);
    return norm <= 0.001 ? 0 : norm ** 2.2;
  }

  // Initial values and note envelopes share the same automation entry point as live controls.
  function smoothParam(param, target, now, tau = 0.018) {
    if (Array.isArray(target)) {
      for (const [time, value, shape] of target) {
        if (shape === "exponential") param.exponentialRampToValueAtTime(value, time);
        else if (shape === "linear") param.linearRampToValueAtTime(value, time);
        else param.setValueAtTime(value, time);
      }
      return;
    }
    if (tau === 0) {
      param.setValueAtTime(target, now);
      return;
    }
    if (typeof param.cancelAndHoldAtTime === "function") param.cancelAndHoldAtTime(now);
    else param.cancelScheduledValues(now);
    param.setTargetAtTime(target, now, tau);
  }

  function buildNoiseBuffers(ctx) {
    const length = 5 * ctx.sampleRate;
    const overlap = Math.floor(0.15 * ctx.sampleRate);
    const extended = length + overlap;
    const sine = new Float32Array(overlap);
    const cosine = new Float32Array(overlap);
    for (let i = 0; i < overlap; i++) {
      const angle = i / overlap * Math.PI / 2;
      sine[i] = Math.sin(angle);
      cosine[i] = Math.cos(angle);
    }

    const white = ctx.createBuffer(2, length, ctx.sampleRate);
    const pink = ctx.createBuffer(2, length, ctx.sampleRate);
    const brown = ctx.createBuffer(2, length, ctx.sampleRate);
    let brownPeak = 0;
    for (let ch = 0; ch < 2; ch++) {
      const rawWhite = new Float32Array(extended);
      const rawPink = new Float32Array(extended);
      const rawBrown = new Float32Array(extended);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      let lastOut = 0;

      for (let i = 0; i < extended; i++) {
        const w = Math.random() * 2 - 1;
        rawWhite[i] = w;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        rawPink[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
        lastOut = (lastOut + 0.02 * w) / 1.02;
        rawBrown[i] = lastOut * 3.2;
      }

      for (const [buffer, raw] of [[white, rawWhite], [pink, rawPink], [brown, rawBrown]]) {
        const samples = buffer.getChannelData(ch);
        samples.set(raw.subarray(0, length));
        for (let i = 0; i < overlap; i++) {
          samples[i] = raw[i] * sine[i] + raw[length + i] * cosine[i];
        }
      }

      const samples = brown.getChannelData(ch);
      for (let i = 0; i < length; i++) brownPeak = Math.max(brownPeak, Math.abs(samples[i]));
    }

    const brownScale = 0.85 / Math.max(brownPeak, Number.EPSILON);
    for (let ch = 0; ch < 2; ch++) {
      const samples = brown.getChannelData(ch);
      for (let i = 0; i < length; i++) samples[i] *= brownScale;
    }
    return { white, pink, brown };
  }

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.engineState = STANDBY;
      this.analysers = null;
      this.sessionToken = 0;
      this.suspendTimer = 0;
      this.muted = false;
      this.masterVolume = 0.75;
      this.timerScheduled = false;
      this.eventTimers = { rain: 0, fire: 0 };
      this.channels = Object.fromEntries(TRACKS.map(name => [name, { level: 0, enabled: false }]));
    }

    ensureInitialized() {
      if (this.ctx) return;
      const Context = window.AudioContext || window.webkitAudioContext;
      const ctx = this.ctx = new Context();
      this.buffers = buildNoiseBuffers(ctx);
      const mix = this.gain(0.64);
      const dcBlocker = this.filter("highpass", 20, 0.707);
      const limiter = ctx.createDynamicsCompressor();
      for (const [param, value] of [["threshold", -3], ["knee", 6], ["ratio", 12], ["attack", 0.003], ["release", 0.14]]) {
        smoothParam(limiter[param], value, ctx.currentTime, 0);
      }
      this.masterGain = this.gain(perceptualGain(this.masterVolume));
      this.masterMuteGain = this.gain(this.muted ? 0 : 1);
      this.timerGain = this.gain(1);
      this.outputGain = this.gain(0);
      this.switchBus = this.gain(0.075);
      this.chain(mix, dcBlocker, limiter, this.masterGain, this.masterMuteGain, this.timerGain, this.outputGain, ctx.destination);
      this.switchBus.connect(ctx.destination);

      const splitter = ctx.createChannelSplitter(2);
      const left = ctx.createAnalyser();
      const right = ctx.createAnalyser();
      const mono = ctx.createAnalyser();
      for (const analyser of [left, right, mono]) analyser.fftSize = 1024;
      mono.channelCount = 1;
      mono.channelCountMode = "explicit";
      this.outputGain.connect(mono);
      this.outputGain.connect(splitter);
      splitter.connect(left, 0);
      splitter.connect(right, 1);
      this.analysers = { left, right, mono };

      for (const name of TRACKS) {
        const channel = this.channels[name];
        channel.gain = this.gain(perceptualGain(channel.level));
        channel.muteGain = this.gain(channel.enabled ? 1 : 0);
        this.chain(channel.gain, channel.muteGain, mix);
      }

      this.buildRain();
      this.buildWind();
      this.buildFire();
      this.buildBrown();
      this.buildRoom();
    }

    async powerOn() {
      const token = ++this.sessionToken;
      window.clearTimeout(this.suspendTimer);
      let resumeTimeout;
      try {
        this.ensureInitialized();
        // A blocked resume must not stall the background command queue.
        await Promise.race([
          this.ctx.resume(),
          new Promise((_, reject) => {
            resumeTimeout = window.setTimeout(() => reject(new Error("Audio resume timed out.")), 2400);
          })
        ]);
        if (token !== this.sessionToken) return false;
        smoothParam(this.outputGain.gain, 1, this.ctx.currentTime, TAU.on);
        this.engineState = RUNNING;
        this.refreshEvents();
        return true;
      } catch {
        if (token === this.sessionToken) {
          this.engineState = STANDBY;
          const failedContext = this.ctx;
          this.ctx = null;
          this.analysers = null;
          if (failedContext && failedContext.state !== "closed") {
            await failedContext.close().catch(() => {});
          }
        }
        return false;
      } finally {
        window.clearTimeout(resumeTimeout);
      }
    }

    powerOff(expired = false) {
      const token = ++this.sessionToken;
      this.engineState = STANDBY;
      this.refreshEvents();
      window.clearTimeout(this.suspendTimer);
      const ctx = this.ctx;
      if (!ctx) return;
      const now = ctx.currentTime;
      const gain = this.outputGain.gain;
      if (expired) {
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(0, now);
      } else {
        smoothParam(gain, SILENCE, now, TAU.off);
      }
      smoothParam(gain, 0, now + 0.24, 0.01);
      smoothParam(gain, 0, now + 0.315, 0);
      this.suspendTimer = window.setTimeout(() => {
        if (this.sessionToken === token && ctx.state !== "closed") {
          void ctx.suspend().catch(() => {});
        }
      }, 320);
    }

    setChannel(name, settings, tau) {
      const channel = this.channels[name];
      const levelChanged = channel.level !== settings.level;
      const enabledChanged = channel.enabled !== settings.enabled;
      channel.level = settings.level;
      channel.enabled = settings.enabled;
      if (this.ctx) {
        const now = this.ctx.currentTime;
        if (levelChanged) smoothParam(channel.gain.gain, perceptualGain(channel.level), now, tau ?? TAU.fader);
        if (enabledChanged) smoothParam(channel.muteGain.gain, channel.enabled ? 1 : 0, now, tau ?? TAU.mute);
      }
      if ((name === "rain" || name === "fire") && (enabledChanged || levelChanged)) {
        this.scheduleEvent(name);
      }
    }

    setMasterVolume(value, tau = TAU.master) {
      if (this.masterVolume === value) return;
      this.masterVolume = value;
      if (this.ctx) smoothParam(this.masterGain.gain, perceptualGain(value), this.ctx.currentTime, tau);
    }

    setMuted(muted) {
      if (this.muted === muted) return;
      this.muted = muted;
      if (this.ctx) smoothParam(this.masterMuteGain.gain, muted ? 0 : 1, this.ctx.currentTime, TAU.mute);
    }

    setTimerDeadline(remaining, duration) {
      if (!this.ctx || this.engineState === STANDBY) return;
      const now = this.ctx.currentTime;
      const gain = this.timerGain.gain;
      const end = now + remaining;
      const start = Math.max(now, end - duration);
      const fade = time => 0.5 * (1 - Math.cos(Math.PI * Math.min(1, (end - time) / duration)));

      // Schedule the full fade on the audio clock, independently of the power and mute gates.
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(fade(now), now);
      const points = start > now ? [[start, 1]] : [];
      const steps = Math.max(1, Math.ceil((end - start) * 20));
      for (let step = 1; step <= steps; step++) {
        const time = start + (end - start) * step / steps;
        points.push([time, fade(time), "linear"]);
      }
      smoothParam(gain, points, now);
      this.timerScheduled = true;
    }

    clearTimerFade() {
      if (!this.timerScheduled) return;
      this.timerScheduled = false;
      smoothParam(this.timerGain.gain, 1, this.ctx.currentTime, TAU.mute);
    }

    gain(value) {
      const node = this.ctx.createGain();
      smoothParam(node.gain, value, this.ctx.currentTime, 0);
      return node;
    }

    filter(type, frequency, q = 0.707, gain = 0) {
      const node = this.ctx.createBiquadFilter();
      node.type = type;
      const now = this.ctx.currentTime;
      smoothParam(node.frequency, frequency, now, 0);
      smoothParam(node.Q, q, now, 0);
      smoothParam(node.gain, gain, now, 0);
      return node;
    }

    panner(value) {
      const node = this.ctx.createStereoPanner();
      smoothParam(node.pan, value, this.ctx.currentTime, 0);
      return node;
    }

    chain(...nodes) {
      for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
    }

    loop(color) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.buffers[color];
      source.loop = true;
      source.start(0, random(0, source.buffer.duration));
      return source;
    }

    lfo(frequency) {
      const osc = this.ctx.createOscillator();
      smoothParam(osc.frequency, frequency, this.ctx.currentTime, 0);
      osc.start();
      return osc;
    }

    modulate(osc, amount, param) {
      this.chain(osc, this.gain(amount), param);
    }

    buildRain() {
      this.chain(this.loop("pink"), this.filter("highpass", 240, 0.7),
        this.filter("lowpass", 3400, 0.65), this.filter("peaking", 1100, 0.9, -3),
        this.gain(0.55), this.channels.rain.gain);
    }

    buildWind() {
      const source = this.loop("pink");
      const wind = this.filter("bandpass", 340, 3.4);
      const gust = this.gain(0.58);
      const air = this.filter("bandpass", 920, 2.2);
      const drift = this.panner(0);
      const highpass = this.filter("highpass", 65);
      const lfo2 = this.lfo(0.131);
      this.modulate(this.lfo(0.073), 185, wind.frequency);
      this.modulate(lfo2, 95, wind.frequency);
      this.modulate(this.lfo(0.059), 0.22, gust.gain);
      this.modulate(lfo2, 240, air.frequency);
      this.modulate(this.lfo(0.047), 0.55, drift.pan);
      this.chain(source, wind, this.gain(0.65), gust, highpass);
      this.chain(source, air, drift, this.gain(0.18), highpass, this.channels.wind.gain);
    }

    buildFire() {
      const rumble = this.gain(0.78);
      this.modulate(this.lfo(0.37), 0.10, rumble.gain);
      this.modulate(this.lfo(1.13), 0.06, rumble.gain);
      this.chain(this.loop("brown"), this.filter("lowpass", 125, 0.85),
        this.filter("highpass", 32, 0.7), rumble, this.channels.fire.gain);
      this.chain(this.loop("pink"), this.filter("bandpass", 680, 1.1),
        this.gain(0.08), this.channels.fire.gain);
    }

    buildBrown() {
      this.chain(this.loop("brown"), this.filter("highpass", 28, 0.707),
        this.filter("lowpass", 360, 0.707), this.filter("peaking", 95, 0.8, 2.5),
        this.gain(0.88), this.channels.brown.gain);
    }

    buildRoom() {
      const resonance = this.filter("peaking", 240, 1.1, 3.0);
      const room = this.gain(0.24);
      const delay = this.ctx.createDelay(0.05);
      const split = this.ctx.createChannelSplitter(2);
      const merge = this.ctx.createChannelMerger(2);
      const wetLeft = this.gain(0.18);
      const wetRight = this.gain(-0.18);
      smoothParam(delay.delayTime, 0.017, this.ctx.currentTime, 0);
      this.chain(this.loop("pink"), this.filter("highpass", 85, 0.7),
        this.filter("lowpass", 1750, 0.6), resonance);
      this.chain(resonance, this.gain(0.85), room, this.channels.room.gain);
      this.chain(resonance, delay, split);
      split.connect(wetLeft, 0).connect(merge, 0, 0);
      split.connect(wetRight, 1).connect(merge, 0, 1);
      merge.connect(room);
    }

    refreshEvents() {
      this.scheduleEvent("rain", true);
      this.scheduleEvent("fire", true);
    }

    scheduleEvent(name, restart = false) {
      const channel = this.channels[name];
      const eligible = this.engineState === RUNNING && channel.enabled && channel.level > (name === "rain" ? 0.02 : 0);
      if (restart || !eligible) {
        window.clearTimeout(this.eventTimers[name]);
        this.eventTimers[name] = 0;
      }
      if (!eligible || this.eventTimers[name]) return;
      const delay = name === "rain"
        ? clamp(-Math.log1p(-Math.random()) * (140 + (1 - channel.level) * 180), 35, 650)
        : clamp(-Math.log1p(-Math.random()) * 210, 25, 900);
      const token = this.sessionToken;
      this.eventTimers[name] = window.setTimeout(() => {
        this.eventTimers[name] = 0;
        if (token !== this.sessionToken || this.engineState !== RUNNING) return;
        if (this.ctx.state === "running") {
          const time = this.ctx.currentTime + 0.002;
          if (name === "rain") this.drop(time);
          else {
            const pan = random(-0.65, 0.65);
            this.crackle(time, pan);
            if (Math.random() < 0.22) this.crackle(time + random(0.012, 0.038), pan);
          }
        }
        this.scheduleEvent(name);
      }, delay);
    }

    shapeEnvelope(node, time, peak, attack, decay, initial = SILENCE) {
      const points = [[time, SILENCE]];
      if (initial !== SILENCE) points.push([time + attack / 8, initial, "exponential"]);
      points.push([time + attack, peak, "exponential"], [time + attack + decay, SILENCE, "exponential"]);
      smoothParam(node.gain, points, time);
    }

    noisePulse({ time, duration, frequency, q, peak, attack, decay, initial, output, onEnd }) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.buffers.white;
      const band = this.filter("bandpass", frequency, q);
      const envelope = this.gain(SILENCE);
      this.shapeEnvelope(envelope, time, peak, attack, decay, initial);
      this.chain(source, band, envelope, output);
      const offset = random(0, source.buffer.duration - duration);
      source.start(time, offset, duration);
      // Give the resonant filter time to ring out after the source stops.
      const tail = Math.max(duration, attack + decay) + 0.012;
      const cleanup = this.ctx.createConstantSource();
      smoothParam(cleanup.offset, 0, this.ctx.currentTime, 0);
      cleanup.connect(band);
      cleanup.start(time);
      cleanup.stop(time + tail);
      cleanup.onended = () => {
        cleanup.disconnect();
        source.disconnect();
        band.disconnect();
        envelope.disconnect();
        onEnd?.();
      };
    }

    tonePulse({ time, type, from, to, sweep, peak, attack, decay, output, onEnd }) {
      const oscillator = this.ctx.createOscillator();
      oscillator.type = type;
      smoothParam(oscillator.frequency, [[time, from], [time + sweep, to, "exponential"]], time);
      const envelope = this.gain(SILENCE);
      this.shapeEnvelope(envelope, time, peak, attack, decay);
      this.chain(oscillator, envelope, output);
      oscillator.start(time);
      oscillator.stop(time + Math.max(sweep, attack + decay) + 0.001);
      oscillator.onended = () => {
        oscillator.disconnect();
        envelope.disconnect();
        onEnd?.();
      };
    }

    drop(time) {
      const pan = this.panner(random(-0.78, 0.78));
      pan.connect(this.channels.rain.gain);
      if (Math.random() < 0.75) {
        this.noisePulse({
          time, duration: 0.025, frequency: random(1800, 5200), q: random(3.5, 7.5),
          peak: random(0.06, 0.22), attack: 0.002, decay: random(0.018, 0.042), initial: 0.001, output: pan, onEnd: () => pan.disconnect()
        });
      } else {
        const from = random(950, 2100);
        this.tonePulse({
          time, type: "sine", from, to: from * 1.45, sweep: 0.028,
          peak: random(0.025, 0.07), attack: 0.002, decay: 0.032, output: pan, onEnd: () => pan.disconnect()
        });
      }
    }

    crackle(time, position) {
      const pan = this.panner(position);
      pan.connect(this.channels.fire.gain);
      this.noisePulse({
        time, duration: 0.015, frequency: random(2400, 6800), q: random(2.5, 6.5),
        peak: random(0.14, 0.42), attack: 0.001, decay: random(0.005, 0.016), output: pan, onEnd: () => pan.disconnect()
      });
      if (Math.random() < 0.35) {
        this.noisePulse({
          time, duration: 0.009, frequency: random(750, 1450), q: 5.5,
          peak: random(0.12, 0.28), attack: 0.001, decay: 0.008, output: pan
        });
      }
    }

    playSwitchClick(type = "press", delay = 0) {
      if (this.ctx?.state !== "running") return;
      const time = this.ctx.currentTime + 0.002 + delay;
      this.noisePulse({
        time, duration: 0.008, frequency: type === "toggle" ? 3200 : 2600, q: 3.2,
        peak: 0.32, attack: 0.0005, decay: 0.006, output: this.switchBus
      });
      this.tonePulse({
        time, type: "triangle", from: 210, to: 85, sweep: 0.014,
        peak: 0.045, attack: 0.0005, decay: 0.016, output: this.switchBus
      });
    }
  }

  SC01.AudioEngine = AudioEngine;
})();
