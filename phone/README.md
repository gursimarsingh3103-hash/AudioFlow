# AudioFlow for phones

The phone version of AudioFlow is a web app that people install from the website onto their home screen.
There is no app store: it lives in `docs/app/`, and GitHub Pages publishes it at

**https://gursimarsingh3103-hash.github.io/AudioFlow/app/**

## What it does

- Records lectures as MP3 (mono, 64 kbps: about 30 MB per hour). Pause, resume, bookmarks.
- Saves every few seconds on the phone, so a recording survives if the app is closed.
- Transcribes on the phone with Whisper (Transformers.js). The model downloads once
  (Fast: about 40 MB, Better: about 80 MB) and then works offline.
- Save or share the MP3 and transcript (iPhone: "Save to Files"), search, tap a sentence to jump there.
- "Send to my AI": copies the transcript and opens ChatGPT, Claude, Gemini and others. No key.
- Optional: save to the user's own Google Drive (same `drive.file` permission as the desktop app).
- Live captions while recording (Whisper tiny, about 40 MB), shown as a quick transcript until the full one is made.
- Free summaries and key points on the phone: Qwen2.5 0.5B Instruct via Transformers.js (about 500 MB, downloaded once,
  uses WebGPU when the phone has it). Same prompts as the desktop app (`docs/app/summarizer.js` mirrors `src/main/summarizer.js`).
- Courses (folders) and search across titles, summaries and transcripts, inside a course or everywhere.
- Export to PDF (through the phone's print screen, which handles every language) and Word (.docx), both with the summary.
- Works offline after the first visit. When a new version is published, the app shows "A new version is ready, Reload".

## Honest limits

- **iPhone can't install apps from outside the App Store.** The home-screen web app is the way to get AudioFlow on iPhone. It looks and works like an app.
- **Keep the app open with the screen on while recording.** AudioFlow keeps the screen awake by itself, but if you lock the phone or switch apps, iPhone (and some Android phones) pause the microphone. The app warns you when that happened.
- Transcribing on a phone is slower than on a computer, and the screen must stay on while it runs.
- No speaker labels on the phone yet (the desktop app has them).
- The phone's summary model is smaller than the desktop's (0.5B vs 1.5B), so summaries are simpler. Making one takes a few minutes and about 1 GB of free memory; older phones may not manage it.
- Live captions on slower phones skip some sentences to keep up. The full transcript afterwards has everything.
- Importing very long audio files (over about an hour) may run out of memory on older phones.

## Files

| File | What it is |
| --- | --- |
| `docs/app/index.html`, `app.css`, `app.js` | The screens and buttons |
| `docs/app/recorder-worklet.js`, `encoder-worker.js`, `audio-utils.js` | Recording and MP3 making |
| `docs/app/transcribe-worker.js` | Speech-to-text on the phone |
| `docs/app/db.js` | Storage on the phone (IndexedDB) |
| `docs/app/drive.js`, `config.js` | Optional Google Drive |
| `docs/app/sw.js`, `manifest.webmanifest`, icons | Offline use and "Add to Home Screen" |
| `docs/app/vendor/` | The free MP3 library (copied by `phone/build.mjs`). The speech engine, Transformers.js, loads from jsDelivr and is saved on the phone the first time |

`npm test` (in the main folder) also checks the phone app, including the rule that it never calls an online AI service.

## Turn on "Save to Google Drive" (one time, about 5 minutes)

The phone app needs its own Google sign-in setting, of the type "Web application"
(the desktop app's one is the "Desktop" type and doesn't work in a browser). Same Google Cloud project as before.

1. Open https://console.cloud.google.com/auth/clients and check the project at the top is your AudioFlow project.
2. Click **+ Create client**.
3. Application type: **Web application**. Name: `AudioFlow phone`.
4. Under **Authorized JavaScript origins**, click **+ Add URI** and paste: `https://gursimarsingh3103-hash.github.io`
5. Under **Authorized redirect URIs**, click **+ Add URI** and paste: `https://gursimarsingh3103-hash.github.io/AudioFlow/app/`
   (with the `/` at the end).
6. Click **Create**. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`). You don't need the secret.
7. Send the Client ID to Claude, or put it between the quotes in `docs/app/config.js` yourself. It is not a secret.

Your Google app is already "In production" with the `drive.file` permission, so nothing else needs approval.

## After changing anything in docs/app

```
cd phone
npm run stamp
```

This gives the app a new build number so installed phones see "A new version is ready". `npm test` fails if you forget.

## Updating the libraries (rarely needed)

```
cd phone
npm install --ignore-scripts
npm run build
```

Then change `LIBS = 'audioflow-libs-v1'` in `docs/app/sw.js` to `v2` (and so on), so phones fetch the new files.
To update Transformers.js, change its version number in `docs/app/transcribe-worker.js`.
