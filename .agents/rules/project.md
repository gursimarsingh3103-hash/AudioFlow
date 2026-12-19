# AudioFlow: notes for the AI agent

This is an Electron desktop app (macOS + Windows) written in plain JavaScript, no build step.

- `src/main/main.js`: main process. Settings, recording save (webm -> MP3 with bundled ffmpeg), transcription queue, Google Drive, "Send to my AI".
- `src/main/transcriber.js`: local transcription. sherpa-onnx (Parakeet for English, Whisper for other languages, pyannote speaker diarization). Against "random words": skips empty stretches (TEN VAD on a volume-boosted copy, loose settings because strict ones lose noisy speech), drops chatter 15 dB quieter than the lecturer, and drops sentences Parakeet scores as guesses (`ys_log_probs`). Bigger models (Whisper Turbo) made random words worse: they transcribe background students. Runs in `transcribe-worker.js` (an Electron utilityProcess) so the UI never freezes.
- `src/main/models.js`: downloads free models from the sherpa-onnx GitHub releases on first use.
- `src/main/summarizer.js` + `summarize-worker.js`: free on-device summaries with node-llama-cpp and a small GGUF model (Qwen2.5 1.5B, downloaded on first use by models.js). Long lectures: key points per part, then one summary.
- `src/main/captions-worker.js`: live captions while recording (silero VAD + Whisper tiny/base). The window sends 16 kHz audio through `pcm-worklet.js` -> `api.sendPcm`.
- `src/main/updates.js`: update check against the GitHub "latest release" of this repo; downloads the installer and opens it.
- `src/main/exporters.js`: txt, md, srt, PDF (HTML page -> printToPDF in main.js) and Word (.docx with the `docx` library).
- `src/main/drive.js`: Google sign-in (OAuth loopback + PKCE) and Drive uploads with the `drive.file` scope only.
- `src/renderer/`: the window (index.html, styles.css, app.js). It only talks to the main process through `window.api` from `preload.js`.

Hard rules:
1. App users must never need an API key, account, or paid service. Everything AI runs locally or opens the user's own AI website. Never call an online AI API (Gemini, OpenAI, etc.): models get retired and break the app. `test/no-hosted-ai.test.js` enforces this.
2. Never commit `.env` or `src/main/oauth-config.json`.
3. Keep the renderer sandboxed: no `nodeIntegration`, add new abilities through `preload.js` + `ipcMain.handle`.
4. Explain changes in simple words: the owner is new to programming.
5. Run `npm test` after changing `src/main/transcriber.js` or `src/main/exporters.js`.
