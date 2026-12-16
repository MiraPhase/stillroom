"use strict";

importScripts("state.js");

const { STORAGE_KEY, restoreState, stopPlayback, hasAudio, applyControl } = SC01;
const OFFSCREEN_URL = chrome.runtime.getURL("offscreen.html");
const POPUP_URL = chrome.runtime.getURL("popup.html");
const TIMER_ALARM = "sc01-focus-timer";

let pending = Promise.resolve();
let state;

function enqueue(work) {
  const result = pending.then(async () => {
    state ??= restoreState((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
    return work();
  });
  pending = result.catch(() => {});
  return result;
}

async function persist(next) {
  const saved = { ...next, revision: state.revision + 1 };
  await chrome.storage.local.set({ [STORAGE_KEY]: saved });
  state = saved;
}

async function getAudioDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [OFFSCREEN_URL]
  });
  return contexts.length > 0;
}

async function syncAudio(cue, expired = false) {
  // The worker serializes creation and mutations. The document may still time out between calls.
  const audible = hasAudio(state);
  for (let attempt = 0; attempt < 2; attempt++) {
    let created = false;
    if (!await getAudioDocument()) {
      if (!audible) return;
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["AUDIO_PLAYBACK"],
        justification: "Keep the SC-01 ambient mix and focus timer playing after the popup closes."
      });
      created = true;
    }
    let response;
    try {
      response = await chrome.runtime.sendMessage({
        target: "audio", type: "sync", state, cue, expired
      });
    } catch (error) {
      if (!await getAudioDocument()) continue;
      throw error;
    }
    if (!response?.ok) throw new Error(response?.error || "Audio engine did not respond.");
    if (created) {
      void chrome.runtime.sendMessage({ target: "popup", type: "audio-ready" }).catch(() => {});
    }
    return;
  }
  if (audible) throw new Error("Audio document closed during startup.");
}

async function refreshBadge() {
  const remaining = state.endTimestamp ? Math.max(0, state.endTimestamp - Date.now()) : 0;
  const text = !state.powered ? "" : state.muted ? "MUTE" : remaining ? Math.ceil(remaining / 60_000) + "m" : "ON";
  const label = !state.powered ? "Standby" : state.muted ? "Muted" : text === "ON" ? "Playing" : text + " remaining";
  await Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color: state.muted ? "#515052" : "#C43D00" }),
    chrome.action.setTitle({ title: "SC-01 · " + label })
  ]);
}

async function armTimer() {
  const remaining = state.endTimestamp - Date.now();
  if (!state.endTimestamp) {
    await chrome.alarms.clear(TIMER_ALARM);
    return;
  }
  const minutes = Math.ceil(remaining / 60_000);
  const when = state.endTimestamp - Math.max(0, minutes - 1) * 60_000;
  await chrome.alarms.create(TIMER_ALARM, { when: Math.max(when, Date.now()) });
}

async function expireTimer() {
  if (!state.endTimestamp || state.endTimestamp > Date.now()) return false;
  await persist(stopPlayback(state));
  await Promise.all([armTimer(), refreshBadge(), syncAudio(undefined, true)]);
  return true;
}

async function ensurePlayback(cue) {
  try {
    await syncAudio(cue);
  } catch (error) {
    if (hasAudio(state)) {
      await persist(stopPlayback(state));
      await Promise.all([armTimer(), refreshBadge()]);
    }
    throw error;
  }
}

async function handleControl(action) {
  await expireTimer();
  const previous = state;
  const next = applyControl(previous, action, Date.now());
  if (next === previous) return { state };

  const saved = action.type === "save-preset" || (action.type === "select-preset" && previous.storing);
  const recalled = action.type === "select-preset" && !previous.storing;
  const cue = saved ? "save" : recalled ? "recall"
    : ["toggle-power", "toggle-mute", "toggle-theme", "toggle-channel"].includes(action.type) ? "toggle"
    : ["cycle-timer", "toggle-store"].includes(action.type) ? "press" : undefined;

  await persist(next);
  const jobs = [];
  if (state.endTimestamp !== previous.endTimestamp) jobs.push(armTimer());
  if (state.powered !== previous.powered || state.muted !== previous.muted ||
      state.endTimestamp !== previous.endTimestamp) jobs.push(refreshBadge());
  // Drain every effect before allowing the next command to operate on the committed state.
  const results = await Promise.allSettled(jobs);
  const failure = results.find(result => result.status === "rejected");
  await ensurePlayback(cue);
  if (failure) throw failure.reason;
  return { state, saved: saved ? action.id : undefined };
}

function report(error) {
  console.error("SC-01", error);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== "background" || sender.id !== chrome.runtime.id) return;
  const popup = sender.url === POPUP_URL;
  const expired = sender.url === OFFSCREEN_URL && message.type === "timer-expired";
  if (!expired && (!popup || !["state", "control"].includes(message.type))) return;
  if (message.type === "control" && !message.action) return;

  enqueue(async () => {
    if (message.type === "control") return handleControl(message.action);
    await expireTimer();
    if (!expired) {
      if (state.endTimestamp && !await chrome.alarms.get(TIMER_ALARM)) await armTimer();
      await ensurePlayback();
    }
    return { state };
  }).then(result => respond({ ok: true, ...result }), error => {
    report(error);
    respond({ ok: false, state, error: error.message });
  });
  return true;
});

chrome.commands.onCommand.addListener(command => {
  if (command === "toggle-power" || command === "toggle-mute") {
    void enqueue(() => handleControl({ type: command })).catch(report);
  }
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== TIMER_ALARM) return;
  void enqueue(async () => {
    if (!await expireTimer()) await Promise.all([refreshBadge(), armTimer()]);
  }).catch(report);
});

chrome.runtime.onInstalled.addListener(() => {
  void enqueue(async () => {
    if (!await expireTimer()) {
      await Promise.all([refreshBadge(), armTimer()]);
      await ensurePlayback();
    }
  }).catch(report);
});

chrome.runtime.onStartup.addListener(() => {
  void enqueue(async () => {
    if (state.powered || state.storing) await persist({ ...stopPlayback(state), storing: false });
    await Promise.all([armTimer(), refreshBadge()]);
  }).catch(report);
});
