
(() => {
  "use strict";

  const SC01 = window.SC01 ??= {};
  const { TRACE_COUNT } = SC01;
  const SEGMENT_COUNT = 18;
  const PEAK_HOLD_MS = 650;
  const FALL_PER_SECOND = 10;
  const TRACE_IDLE = "#4C504B";
  const SEGMENT_ON = "#DCD8CE";
  const SEGMENT_OFF = "rgba(230, 227, 220, 0.08)";
  const CENTER_GRID = "rgba(230, 227, 220, 0.14)";
  const MIN_DB = -48;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const dbfs = value => 20 * Math.log10(Math.max(value, 1e-5));

  function meterPosition(db) {
    return db <= -6 ? clamp((db - MIN_DB) / 42 * 14, 0, 14) : clamp(14 + (db + 6) / 6 * 4, 14, 18);
  }

  class Visualizer {
    constructor(canvas, peakStatus) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.peakStatus = peakStatus;
      this.state = "standby";
      this.pendingFrame = null;
      this.signal = false;
      this.scopePeak = 0;
      this.trace = new Float32Array(TRACE_COUNT);
      this.meters = ["L", "R"].map(label => ({
        label, level: 0, peak: 0, holdUntil: 0
      }));
      this.frameId = 0;
      this.lastFrame = 0;
      this.tick = now => this.frame(now);
      this.refreshTheme();
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas.parentElement);
      this.resize();
      window.addEventListener("resize", () => this.resize());
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.stop();
        else this.invalidate();
      });
    }

    refreshTheme() {
      const styles = getComputedStyle(document.documentElement);
      this.palette = {
        trace: styles.getPropertyValue("--screen-trace").trim(),
        grid: styles.getPropertyValue("--screen-grid").trim(),
        dim: styles.getPropertyValue("--screen-dim").trim(),
        orange: styles.getPropertyValue("--accent-orange").trim(),
        font: styles.getPropertyValue("--telemetry-font").trim()
      };
      this.invalidate();
    }

    resize() {
      const { width, height } = this.canvas.getBoundingClientRect();
      if (!width || !height) return;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = width;
      this.height = height;
      this.canvas.width = Math.round(width * this.dpr);
      this.canvas.height = Math.round(height * this.dpr);
      this.invalidate();
    }

    setState(state) {
      if (this.state === state) return;
      this.state = state;
      if (!this.isLive()) this.clearFrame();
      else this.invalidate();
    }

    pushFrame(frame) {
      if (document.hidden || (this.state !== "running" && this.state !== "fading")) return;
      this.signal = true;
      this.pendingFrame = frame;
      this.scheduleFrame();
    }

    clearFrame() {
      this.signal = false;
      this.pendingFrame = null;
      this.invalidate();
    }

    resetSignal() {
      this.trace.fill(0);
      for (const meter of this.meters) {
        meter.level = 0;
        meter.peak = 0;
        meter.holdUntil = 0;
      }
      this.setPeakStatus("PK −∞ dB");
    }

    isLive() {
      return this.signal && (this.state === "running" || this.state === "fading");
    }

    hasTail() {
      return this.trace.some(value => Math.abs(value) > 0.0005) ||
        this.meters.some(meter => meter.level > 0.04 || meter.peak >= 1);
    }

    invalidate() {
      if (!this.width || document.hidden) return;
      this.draw();
      if (this.pendingFrame || (!this.isLive() && this.hasTail())) this.scheduleFrame();
    }

    scheduleFrame() {
      if (this.width && !this.frameId) this.frameId = requestAnimationFrame(this.tick);
    }

    stop() {
      if (this.frameId) cancelAnimationFrame(this.frameId);
      this.frameId = 0;
      this.lastFrame = 0;
    }

    setPeakStatus(text) {
      if (this.peakStatus.textContent !== text) this.peakStatus.textContent = text;
    }

    frame(now) {
      this.frameId = 0;
      if (document.hidden) {
        this.stop();
        return;
      }
      const elapsed = this.lastFrame ? Math.max(0, (now - this.lastFrame) / 1000) : 0.036;
      const dt = Math.min(elapsed, 0.1);
      this.lastFrame = now;
      this.scopePeak = 0;
      let maxPeak = 0;
      const frame = this.pendingFrame;
      this.pendingFrame = null;
      if (frame && this.isLive()) {
        for (let i = 0; i < TRACE_COUNT; i++) {
          const sample = frame.trace[i] / 32767;
          this.trace[i] = sample;
          this.scopePeak = Math.max(this.scopePeak, Math.abs(sample));
        }

        frame.levels.forEach(({ rms, peak }, i) => {
          maxPeak = Math.max(maxPeak, peak);
          this.moveMeter(this.meters[i], meterPosition(dbfs(rms)), meterPosition(dbfs(peak)), now, elapsed, dt);
        });
      } else {
        const decay = Math.exp(-dt / 0.06);
        for (let i = 0; i < TRACE_COUNT; i++) this.trace[i] *= decay;
        for (const meter of this.meters) this.moveMeter(meter, 0, 0, now, elapsed, dt);
      }
      this.setPeakStatus(maxPeak > 1e-5 ? "PK " + dbfs(maxPeak).toFixed(1) + " dB" : "PK −∞ dB");

      if (this.isLive() || this.hasTail()) {
        this.draw();
        if (!this.isLive()) this.scheduleFrame();
      } else {
        this.resetSignal();
        this.draw();
        this.stop();
      }
    }

    moveMeter(meter, target, peak, now, elapsed, dt) {
      const tau = target > meter.level ? 0.035 : 0.16;
      meter.level += (target - meter.level) * (1 - Math.exp(-dt / tau));
      if (peak > 0 && peak >= meter.peak) {
        meter.peak = peak;
        meter.holdUntil = now + PEAK_HOLD_MS;
      } else if (now > meter.holdUntil) {
        const fallSeconds = Math.min(elapsed, (now - meter.holdUntil) / 1000);
        meter.peak = Math.max(peak, meter.peak - FALL_PER_SECOND * fallSeconds);
      }
    }

    draw() {
      const { ctx, width, height, dpr } = this;
      if (!ctx || !width) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const split = Math.round(width * 0.64 * dpr) / dpr;
      ctx.fillStyle = this.palette.grid;
      ctx.fillRect(split, 0, 1 / dpr, height);
      this.drawScope(split, height);
      this.drawMeters(split, width - split, height);
    }

    drawScope(width, height) {
      const { ctx, dpr } = this;
      const x = 9;
      const y = 9;
      const plotWidth = Math.max(1, width - 18);
      const plotHeight = Math.max(1, height - 18);
      const middle = y + plotHeight / 2;
      const line = 1 / dpr;
      const pixel = value => Math.round(value * dpr) / dpr;

      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, plotWidth, plotHeight);
      ctx.clip();
      ctx.fillStyle = this.palette.grid;
      for (let i = 0; i <= 8; i++) ctx.fillRect(pixel(x + plotWidth * i / 8), y, line, plotHeight);
      for (let i = 0; i <= 4; i++) ctx.fillRect(x, pixel(y + plotHeight * i / 4), plotWidth, line);
      ctx.fillStyle = CENTER_GRID;
      ctx.fillRect(x, pixel(middle), plotWidth, line);
      ctx.fillRect(pixel(x + plotWidth / 2) - 3, pixel(middle), 7, line);
      ctx.fillRect(pixel(x + plotWidth / 2), pixel(middle) - 3, line, 7);
      for (let i = 1; i < 8; i++) ctx.fillRect(pixel(x + plotWidth * i / 8), pixel(middle) - 2, line, 5);

      ctx.font = "7.5px " + this.palette.font;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = this.palette.dim;
      ctx.fillText("OSC // TIME", x + 3, y + 6);

      const live = this.isLive();
      const scale = plotHeight * 0.44;
      ctx.strokeStyle = live ? this.palette.trace : TRACE_IDLE;
      ctx.lineWidth = live ? 1.25 : 0.8;
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (let i = 0; i < TRACE_COUNT; i++) {
        const px = x + plotWidth * i / (TRACE_COUNT - 1);
        const py = middle - Math.tanh(this.trace[i] * 2.2) * scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      const muted = this.state === "muted";
      if (muted || (this.state === "standby" && !this.hasTail())) {
        ctx.font = "8.5px " + this.palette.font;
        ctx.textAlign = "center";
        ctx.fillStyle = muted ? "rgba(255, 79, 0, 0.65)" : "rgba(230, 227, 220, 0.34)";
        ctx.fillText(muted ? "OUTPUT MUTED" : "STANDBY · PRESS PWR OR SPACE",
          x + plotWidth / 2, middle - 10, plotWidth - 6);
      }

      if (live && (this.scopePeak > 0.72 || this.state === "fading")) {
        ctx.fillStyle = this.palette.orange;
        ctx.beginPath();
        ctx.arc(x + plotWidth - 4, y + 5, 1.65, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    drawMeters(split, width, height) {
      const { ctx, dpr } = this;
      const inset = width < 130 ? 6 : 10;
      const origin = split + inset + 11;
      const meterWidth = Math.min(158, width - inset * 2 - 11);
      const gap = 2;
      const step = (meterWidth + gap) / SEGMENT_COUNT;
      const rows = [Math.round(height * 0.33), Math.round(height * 0.56)];
      const px = value => Math.round(value * dpr) / dpr;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.font = "7.5px " + this.palette.font;
      ctx.fillStyle = this.palette.dim;
      ctx.fillText("VU // dBFS", split + inset, 11);
      ctx.font = "9px " + this.palette.font;
      for (let i = 0; i < this.meters.length; i++) {
        const { label, level, peak } = this.meters[i];
        const y = rows[i];
        ctx.textAlign = "left";
        ctx.fillStyle = this.palette.trace;
        ctx.fillText(label, split + inset, y + 5);
        for (let segment = 0; segment < SEGMENT_COUNT; segment++) {
          const start = px(origin + segment * step);
          const end = px(origin + (segment + 1) * step - gap);
          const held = segment === Math.ceil(peak) - 1 && peak >= 1;
          const active = segment < Math.round(level);
          ctx.fillStyle = held || (active && segment >= 14) ? this.palette.orange
            : active ? SEGMENT_ON : SEGMENT_OFF;
          ctx.fillRect(start, y, Math.max(1 / dpr, end - start), 10);
        }
      }
      const compact = width < 135;
      const scaleY = Math.round(height * 0.82);
      ctx.font = (compact ? "7.5px " : "8px ") + this.palette.font;
      ctx.fillStyle = this.palette.dim;
      if (compact) {
        ctx.textAlign = "left";
        ctx.fillText("dB", split + inset, scaleY);
        const labels = ["-36", "-24", "-12", "-6", "0"];
        const widths = labels.map(label => ctx.measureText(label).width);
        const gap = Math.max(0, (meterWidth - widths.reduce((total, pixels) => total + pixels, 0)) / (labels.length - 1));
        let x = origin;
        labels.forEach((label, index) => {
          ctx.fillText(label, x, scaleY);
          x += widths[index] + gap;
        });
        return;
      }
      const labels = [[-36, "-36"], [-24, "-24"], [-12, "-12"], [-6, "-6"], [0, "0 dB"]];
      labels.forEach(([value, label], index) => {
        const first = index === 0;
        const last = index === labels.length - 1;
        ctx.textAlign = first ? "left" : last ? "right" : "center";
        const position = first ? 0 : last ? 1 : meterPosition(value) / SEGMENT_COUNT;
        ctx.fillText(label, origin + meterWidth * position, scaleY);
      });
    }
  }

  SC01.Visualizer = Visualizer;
})();
