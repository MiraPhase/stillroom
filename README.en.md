# Stillroom · SC-01

[Play online](https://miraphase.github.io/stillroom/) · [Extension ZIP](https://github.com/MiraPhase/stillroom/releases/latest/download/stillroom-extension.zip) · [中文](README.md) · [Tests & contributions](TESTING.md) · [Artwork & audio](ASSETS.md)

Five browser-synthesized channels for rain, wind, fire, brown noise and room tone. The cat supplies its own purr.

![SC-01 with five faders and a live oscilloscope](media/console.jpg)

Unzip the source and open `docs/index.html`. Lower your device volume, press **P2**, set **WIND** to 20% and leave **FIRE** at 72%. Keep the tab open. Press **STORE** then **P1**, **P2** or **P3** to overwrite a slot. Tap that slot to recall it. **TIMER** cycles through 15, 30, 60 minutes and off.

For background playback in Chrome 116+, enable Developer mode at `chrome://extensions`, choose **Load unpacked**, and select the extracted extension folder with `manifest.json` (or `extension/` in the source). Closing the popup keeps sound running. Use **PWR** to stop. Disable or remove the extension from the same page.

- **storage** saves settings locally, **offscreen** runs audio outside the popup and **alarms** handles the timer. No site or microphone access is requested.
- The web version uses local storage, which can be restricted for local files. [Serve it locally](TESTING.md) if needed. Web and extension presets are separate. Write down your mix before clearing site data or uninstalling.

Star the project or share a recipe in Issues with five percentages and a name. For bugs, include the edition, browser version and steps to reproduce.


[MIT](LICENSE) · [Mira](https://github.com/MiraPhase)
