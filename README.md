# Lecture Recorder

**Record your lectures, get a transcript with speaker labels, and keep everything on your computer or your Google Drive. Free, open source, and no API keys.**

- 🎙️ **Record** lectures straight to **MP3** (pause, resume, and press **B** to bookmark important moments)
- 📝 **Transcribe** on your own computer with Whisper. Works offline after the first setup, in 20+ languages
- 👥 **Speaker labels**: "Speaker 1", "Speaker 2"... every time the speaker changes. Click a name to rename it ("Professor")
- ☁️ **Save where you want**: this computer, your Google Drive, or both. Just click "Sign in with Google"
- 🤖 **Make study notes with your AI**: one click copies the transcript and opens ChatGPT, Claude, Gemini, Copilot, Perplexity or NotebookLM (free versions work). No key needed
- 🔎 **Search** all your lectures, click any line to jump to that moment in the audio
- 📤 **Export** as text, Markdown, or subtitles (.srt). Import existing audio or video files too

Works on **macOS** (Apple Silicon and Intel) and **Windows 10/11**.

## Download

Go to the [**Releases**](../../releases) page and download:

| Your computer | File |
|---|---|
| Mac with Apple chip (M1 and newer) | `Lecture-Recorder-…-mac-arm64.dmg` |
| Mac with Intel chip | `Lecture-Recorder-…-mac-x64.dmg` |
| Windows | `Lecture-Recorder-…-windows-setup.exe` |

**First time opening it**

- **Mac:** open the .dmg and drag the app to Applications. Because the app isn't signed by Apple yet, the first time **right-click the app → Open → Open**. If macOS says the app "is damaged", open Terminal and run `xattr -cr "/Applications/Lecture Recorder.app"`, then open it again.
- **Windows:** if you see "Windows protected your PC", click **More info → Run anyway**.

The first transcription downloads the free speech models once (about 250 MB for the default "Base" accuracy). After that everything works without internet, except Google Drive.

## Privacy

- Audio and transcripts are processed **only on your computer**.
- With Google Drive, the app can only see the files it created itself (in a "Lecture Recorder" folder). It cannot read the rest of your Drive.
- "Send to my AI" just copies text and opens a website. The app never sends your transcript anywhere by itself.

## For developers

You need [Node.js 22](https://nodejs.org) and Git.

```bash
git clone https://github.com/gursimarsingh3103-hash/lecture-recorder.git
cd lecture-recorder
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

- Fully offline AI summaries with a small local model (for example through [Ollama](https://ollama.com)), as an optional download
- Live captions while recording
- Record computer audio too (for online classes on Zoom/Teams/Meet)
- Auto-sync a folder of recordings to Drive, with retry when offline
- Flashcards and quizzes from bookmarks
- Slide/photo capture during a lecture, linked to the timestamp
- Courses/folders and tags to organise lectures
- Dark mode, more interface languages

## License

[MIT](LICENSE). FFmpeg (GPL), Whisper, sherpa-onnx and the speaker models keep their own open-source licenses.
