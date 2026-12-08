<p align="center"><img src="assets/logo.svg" width="128" alt="AudioFlow logo"></p>

<h1 align="center">AudioFlow</h1>

**Record your lectures, get a transcript with speaker labels, and keep everything on your computer or your Google Drive. Free, open source, and no API keys.**

- 🎙️ **Record** lectures straight to **MP3** (pause, resume, and press **B** to bookmark important moments)
- 📝 **Accurate transcripts** on your own computer: NVIDIA's Parakeet model for English (very accurate, with punctuation), Whisper for 20+ other languages. Works offline after the first setup
- 🖥️ **Record your screen too**, only when you switch it on: slides, Excel demos or online classes are saved as MP4 with the sound, and the transcript jumps to the right moment in the video
- 👥 **Speaker labels**: "Speaker 1", "Speaker 2"... every time the speaker changes. Click a name to rename it ("Professor")
- ☁️ **Save where you want**: this computer, your Google Drive, or both. Just click "Sign in with Google"
- 🧠 **Free summaries**: a short summary and the key points of each lecture, made by a small AI model that runs **on your computer** (no account, no key, works offline)
- 💬 **Live captions** while you record, so you can follow along as the lecturer speaks
- 📚 **Courses**: group lectures by course ("Biology 101") and search inside one course
- 🤖 **Make study notes with your AI**: one click copies the transcript and opens ChatGPT, Claude, Gemini, Copilot, Perplexity or NotebookLM (free versions work). No key needed
- 🔎 **Search** all your lectures, click any line to jump to that moment in the audio
- 📤 **Export** as **PDF** or **Word**, with speaker names, summary and key points, or as text, Markdown, or subtitles (.srt). Import existing audio or video files too
- 🔔 **Updates**: AudioFlow tells you when a new version is out and installs it with one click

Works on **macOS** (Apple Silicon and Intel) and **Windows 10/11**.

## Install AudioFlow

### Step 1: Download the right file

Open the [**latest release**](https://github.com/gursimarsingh3103-hash/AudioFlow/releases/latest) and, under **Assets**, click the file for your computer:

| Your computer | File to download |
|---|---|
| Mac with an Apple chip (M1, M2, M3, M4…) | `AudioFlow-…-mac-arm64.dmg` |
| Mac with an Intel chip | `AudioFlow-…-mac-x64.dmg` |
| Windows 10 or 11 | `AudioFlow-…-windows-setup.exe` |

Not sure which Mac you have? Click the Apple menu  → **About This Mac**. If "Chip" says **Apple M…**, pick arm64. If it says "Processor … Intel", pick x64.

### Step 2 (Mac): Install

1. Double-click the downloaded `.dmg` file.
2. In the window that opens, drag the **AudioFlow** icon onto the **Applications** folder.
3. Open **Applications** in Finder and double-click **AudioFlow**.
4. The first time, macOS may say it can't check the app for malware (AudioFlow is free and isn't paid-signed by Apple yet). To allow it:
   - Click **Done** (not "Move to Bin").
   - Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to "AudioFlow was blocked". Enter your password, then click **Open Anyway** again.
   - On older macOS versions you can instead **right-click AudioFlow → Open → Open**.
5. If macOS says the app **"is damaged and can't be opened"**, open the **Terminal** app, paste this line and press Enter, then open AudioFlow again:
   ```
   xattr -cr /Applications/AudioFlow.app
   ```
6. When you record for the first time, click **Allow** so AudioFlow can use the microphone. (If you clicked "Don't Allow": System Settings → Privacy & Security → Microphone → turn on AudioFlow.)

Tip: right-click AudioFlow in the Dock → **Options → Keep in Dock**.

### Step 2 (Windows): Install

1. Double-click the downloaded `AudioFlow-…-windows-setup.exe`.
2. If a blue box says **"Windows protected your PC"**, click **More info → Run anyway** (this appears because the app isn't paid-signed yet).
3. Follow the installer: **Next → Install → Finish**. AudioFlow opens and gets a Start menu and desktop shortcut.
4. When you record for the first time, allow microphone access if Windows asks. (Settings → Privacy & security → Microphone → turn on "Let desktop apps access your microphone".)

### Step 3: Start using it

1. Click **Record**, type a title, and press the red button. Press **B** to bookmark important moments. Press the button again to stop.
2. The MP3 is saved, and the transcript appears in **Library** a few minutes later. The very first time, AudioFlow downloads its free speech models once (about 500 MB). After that it works without internet.
   - Want the screen too? Tick **Record my screen too** before pressing record, then pick your whole screen or one window (like Excel). On a Mac, the first time, allow AudioFlow under **System Settings → Privacy & Security → Screen & System Audio Recording**, then reopen AudioFlow.
3. In **Settings**, choose where to save (this computer, Google Drive, or both), the language, and the transcription accuracy.
4. Pick a **Course** on the Record page (or "+ New course…") so lectures stay organised. In Library, choose a course at the top to see and search only its lectures.
5. Open a lecture's **Summary** tab and click **Make summary**. The first time, AudioFlow downloads a free AI model once (about 1.1 GB); after that it works offline.
6. To make longer study notes, click **Send to my AI**, then paste (Cmd+V on Mac, Ctrl+V on Windows) into the AI that opens.
7. **Export → PDF or Word** to print or share a lecture with speaker names.

### Updating and uninstalling

- **Update:** when a new version is out, a box appears at the bottom left. Click **Download and install**. (On a Mac, drag AudioFlow into Applications and choose **Replace**.) You can also check in **Settings → Updates**, or download the newest file from Releases yourself. Your recordings and settings are kept.
- **Uninstall on Mac:** drag AudioFlow from Applications to the Bin. **On Windows:** Settings → Apps → AudioFlow → Uninstall.
- Your recordings stay in **Documents/AudioFlow** either way.

## Privacy

- Audio and transcripts are processed **only on your computer**.
- With Google Drive, the app can only see the files it created itself (in an "AudioFlow" folder). It cannot read the rest of your Drive.
- Summaries and live captions are made **on your computer** too. No online AI service is ever used.
- "Send to my AI" just copies text and opens a website. The app never sends your transcript anywhere by itself.
- The update check only asks GitHub which version is newest. Nothing about you or your recordings is sent.

## For developers

You need [Node.js 22](https://nodejs.org) and Git.

```bash
git clone https://github.com/gursimarsingh3103-hash/AudioFlow.git
cd AudioFlow
npm install
npm start          # opens the app
npm test           # runs the tests
npm run dist:mac   # builds a .dmg (on a Mac)
npm run dist:win   # builds a .exe (on Windows)
```

Installers for both systems are built automatically by GitHub Actions. See [docs/SETUP.md](docs/SETUP.md) for the one-time Google Drive setup, releases, code signing, and working on the app with Google Antigravity.

### How it works

| Part | Technology |
|---|---|
| Desktop app | [Electron](https://www.electronjs.org/) |
| Speech to text | [Whisper](https://github.com/openai/whisper) running locally through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) |
| Who spoke when | [pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0) + a WeSpeaker voice model, also via sherpa-onnx |
| MP3 encoding | [FFmpeg](https://ffmpeg.org/) (bundled through `ffmpeg-static`) |
| Google Drive | OAuth "Sign in with Google" with the minimal `drive.file` permission |

### Ideas for the future (pull requests welcome!)

- Auto-sync a folder of recordings to Drive, with retry when offline
- Flashcards and quizzes from bookmarks
- Slide/photo capture during a lecture, linked to the timestamp
- Tags, and flashcards made from the summary
- Dark mode, more interface languages

## License

[MIT](LICENSE). FFmpeg (GPL), Whisper, sherpa-onnx and the speaker models keep their own open-source licenses.
