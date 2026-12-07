# Developer setup guide

This is everything **you, the developer**, set up once. People who download the app never do any of this: they just install it and click buttons.

1. [Run the app on your computer with Google Antigravity](#1-run-the-app-with-google-antigravity)
2. [Turn on "Sign in with Google" for Drive](#2-turn-on-sign-in-with-google-one-time)
3. [Publish installers on GitHub](#3-publish-installers-on-github)
4. [Optional: code signing (removes security warnings)](#4-optional-code-signing)

---

## 1. Run the app with Google Antigravity

**Install the tools (once)**

1. Install **Node.js 22 LTS** from <https://nodejs.org> (click the big LTS button, then Next → Next → Finish).
2. Install **Git** from <https://git-scm.com/downloads> (Mac: open Terminal and type `git --version`; if it asks to install developer tools, click Install).
3. Install **Antigravity** from <https://antigravity.google/product/antigravity-ide> and sign in with your Google account.
   On the setup screen choose **"Review-driven development"**, so the agent asks before running commands.

**Open the project**

1. In Antigravity, open the **Terminal** menu → **New Terminal**.
2. Download the code (only the first time):
   ```bash
   git clone https://github.com/gursimarsingh3103-hash/lecture-recorder.git
   ```
   (If the repository is private, Antigravity/Git will ask you to sign in to GitHub.)
3. **File → Open Folder…** and pick the `lecture-recorder` folder.
4. In the terminal, install the app's building blocks (takes 1–3 minutes):
   ```bash
   npm install
   ```
5. Start the app:
   ```bash
   npm start
   ```
   The Lecture Recorder window opens. Close it to stop.

**Using the AI agent in Antigravity**

- Open the agent panel with **Cmd + L** (Mac) or **Ctrl + L** (Windows).
- The file `.agents/rules/project.md` already tells the agent how this app is built and its rules (for example: users must never need an API key). You don't need to explain it again.
- Type `@` to point it at a file, for example `@src/renderer/app.js`.
- Good first requests to try:
  - "Add a dark mode that follows the system setting."
  - "Add a 'Course' field to each recording and let me filter the Library by course."
  - "When I press Pause, show a 'Paused' label under the timer."
- When the agent finishes, click **Review changes**, then **Accept all** (or **Reject all**). Run `npm start` again to try it.
- If something breaks, select the red error text in the terminal and press **Cmd/Ctrl + L** to send it to the agent, or use **"Undo changes up to this point"** in the chat.

**Saving your changes to GitHub**

```bash
git add -A
git commit -m "Describe what you changed"
git push
```

Each push to `main` makes GitHub build fresh installers (see step 3).

---

## 2. Turn on "Sign in with Google" (one time)

The app ships with *your* Google "OAuth client", so users only click **Sign in with Google**. It uses the `drive.file` permission, which Google classes as **non-sensitive**: the app can only see files it creates. That means **no expensive security audit** is needed.

1. Go to <https://console.cloud.google.com>, sign in, and create a project (top bar → project picker → **New project**, name it "Lecture Recorder").
2. **Turn on the Drive API:** search for "Google Drive API" in the top search bar → **Enable**.
3. **Set up the consent screen:** left menu → **Google Auth Platform** (older screens call it "OAuth consent screen") → **Get started**.
   - App name: `Lecture Recorder`. Support email: yours.
   - Audience: **External**.
   - Contact email: yours. Agree and **Create**.
4. **Data Access** → **Add or remove scopes** → tick `.../auth/drive.file`, plus `openid` and `.../auth/userinfo.email` → **Update** → **Save**.
5. **Clients** → **Create client** → Application type **Desktop app** → name it "Lecture Recorder desktop" → **Create**. Copy the **Client ID** and **Client secret**.
   (For desktop apps Google doesn't treat this "secret" as really secret: it's normal to ship it inside the app. Still, don't paste it in public chats.)
6. **Audience** → **Publish app** (moves from "Testing" to "In production").
   - While in *Testing*, only up to 100 test users you list by email can sign in, and their sign-in expires after 7 days.
   - In *production* with only non-sensitive scopes, anyone can sign in. Google may ask you to **verify your brand** (app name/logo) before showing your logo: you'll need a home page (your GitHub page works) and a **privacy policy** link. You can use [docs/PRIVACY.md](PRIVACY.md) from this repo, viewed on GitHub.
7. **Put the keys where the build can use them:**
   - On GitHub: your repository → **Settings → Secrets and variables → Actions → New repository secret**. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
   - On your computer (for `npm start`): copy `.env.example` to `.env` and paste the two values. Then run `npm run write-oauth` once. `.env` is never uploaded to GitHub.

---

## 3. Publish installers on GitHub

The workflow in `.github/workflows/build.yml` builds three installers on GitHub's own computers:
a Mac Apple-Silicon `.dmg`, a Mac Intel `.dmg`, and a Windows `.exe`.

- **Every push to `main`:** open the **Actions** tab → the latest run → download from **Artifacts** at the bottom (good for testing).
- **A public release:** create a version tag and push it:
  ```bash
  npm version patch      # 0.1.0 -> 0.1.1 (also makes the tag)
  git push --follow-tags
  ```
  After about 15 minutes the installers appear on the repository's **Releases** page for anyone to download.
- To let everyone see it, make the repository public: **Settings → General → Danger Zone → Change visibility → Public**.

---

## 4. Optional: code signing

Without signing, the app works, but Mac and Windows show a warning the first time (the README tells users how to get past it). To remove the warnings:

- **Mac:** join the Apple Developer Program (US$99/year), create a "Developer ID Application" certificate, export it as a `.p12`, and add GitHub secrets `CSC_LINK` (the .p12 file as base64) and `CSC_KEY_PASSWORD`. Then in `package.json` remove `"identity": "-"`, set `"hardenedRuntime": true`, and add notarization (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` secrets). electron-builder's guide: <https://www.electron.build/code-signing>.
- **Windows:** options are a certificate from a certificate authority, or **Azure Trusted Signing** (cheaper, about US$10/month). Microsoft SmartScreen warnings fade as more people download a signed app.
- **Free for open source:** [SignPath Foundation](https://signpath.org) signs Windows builds for qualifying open-source projects at no cost.

You can ship without signing first and add it later.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm` is not recognised | Reinstall Node.js, then close and reopen Antigravity. |
| "Google sign-in is not set up in this build" | Step 2.7: add the secrets / `.env`, then rebuild or `npm run write-oauth`. |
| "Access blocked: app has not completed verification" | Your app is still in *Testing*: add your email under **Audience → Test users**, or publish it (step 2.6). |
| Mac: no sound recorded | System Settings → Privacy & Security → Microphone → turn on Lecture Recorder. |
| Transcription is slow | Settings → Accuracy → choose "Tiny" or "Base". A 1-hour lecture takes roughly 5–20 minutes on a laptop. |
| Speakers are mixed up | Click **Transcribe again** and set the number of speakers. |
