# DSD — Drive Stream Downloader

**DSD — Drive Stream Downloader** is a clean, modern, and completely self-contained Google Chrome extension designed to capture, inspect, and download direct high-quality video and audio streams from Google Drive view pages. 

By analyzing the network packets of Google's player, it extracts the separate high-resolution video tracks and high-fidelity audio tracks, lets you download them natively in the browser, and generates custom local scripts to merge them instantly.

---

## 🌟 Key Features

* **Zero Build System & Dependencies:** Written in pure vanilla JavaScript and standard CSS. There is no `npm`, `tailwindcss` config, or node compilation steps. You can load it directly into Chrome as a developer extension immediately.
* **Auto-Detect File Names:** Automatically reads the actual video name from Google Drive's tab title (e.g., `Inception.mp4`) and generates clean, sanitized filenames on download:
  * Video stream: `Inception_1080p.mp4`
  * Audio stream: `Inception_128kbps_AAC.m4a`
* **Real-time Quality & Size Inspection:** Resolves Google Drive's player request parameters to show human-readable format sizes (e.g., `1.2 GB` / `24.5 MB`) and stream qualities (e.g., `1080p`, `720p`, `128kbps AAC`, `160kbps Opus`) instantly on player activity.
* **FFmpeg Command Builder:** Dynamically constructs the exact copy-paste command matching your custom filenames, so you can merge your streams locally in under two seconds with no quality loss:
  `ffmpeg -i "Inception_1080p.mp4" -i "Inception_128kbps_AAC.m4a" -c copy "Inception_merged.mp4"`
* **Native Header UI Integration:** Injects the toggle action button natively inside Google Drive's topbar next to your profile/account avatar, providing a seamless look.
* **Glassmorphic Sidebar Panel:** A modern, scrollable slide-out dashboard with blur overlays, dynamic badge colors, and checkmark clipboard copy micro-animations.

---

## 📁 File Structure

The project has been kept lightweight and clean, consisting of only **5 core files**:
```text
├── manifest.json       # Extension configuration (Manifest V3)
├── background.js       # Captures background network playback requests
├── injector.js         # Page-level network interceptor wrapper
├── content.js          # Renders sidebar, buttons, and handles download logic
└── styles.css          # Vanilla CSS styling rules
```

---

## 🚀 Installation

You can download the source code by cloning the git repository:
```bash
git clone https://github.com/iamadityamaurya/dvd_extension.git
```

Or you can download the files directly from the Google Drive backup:
👉 [DSD Code Folder - Google Drive](https://drive.google.com/drive/folders/148lG33yWUZCMRjr4oQzp1ACMO6MAe8Zi?usp=sharing)

Once you have the extension folder on your computer:
1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** by clicking the toggle switch in the top right corner.
3. Click **Load unpacked** in the top left.
4. Select the extension directory.

## 📖 How to Use

1. Go to any Google Drive video file page (e.g., `https://drive.google.com/file/d/.../view`).
2. Press **Play** on the video player so that Google starts fetching the video/audio stream tracks.
3. Click the **Detected Streams** button located at the top right header (next to your profile avatar).
4. Inside the **Streams Available** card, click the download icon next to the Video and Audio tracks.
5. Once both files are downloaded, click **Copy Local Merge Command**.
6. Open your terminal in your downloads folder, paste, and run the command.

---

## ⚡ Option: Ultra-Fast Segmented Downloads with Axel

If you have a slow download speed in your browser, you can use **Axel** (a lightweight command-line download accelerator). It splits the stream download into multiple parallel segments to maximize your internet bandwidth.

### Direct Download Link
👉 [Download Axel Precompiled Binaries directly from GitHub Releases](https://github.com/axel-download-accelerator/axel/releases)

### How to install Axel via Package Managers?

* **Linux (Ubuntu/Debian):**
  ```bash
  sudo apt install -y axel
  ```

* **macOS (via Homebrew):**
  ```bash
  brew install axel
  ```

* **Windows:**
  * **Via Scoop:**
    ```powershell
    scoop install axel
    ```
  * **Via Chocolatey (PowerShell Admin):**
    ```powershell
    choco install -y axel
    ```

### How to use Axel?
Copy the stream URL from the DSD panel and run:
```bash
axel -n 16 "PASTE_STREAM_URL"
```
*(This downloads the track using 16 simultaneous connections/threads).*

---

## 🛠️ Video & Audio Merging (Remuxing)

### Why are they separate?
Google Drive uses adaptive streaming (similar to YouTube) for resolutions higher than 360p/720p. To save bandwidth and adapt to your network speed, it delivers the high-quality **Video track** and **Audio track** as two independent data streams. 
* Downloading the video directly gives you a silent high-res file.
* Downloading the audio gives you a standalone audio track.

### How to merge them?
We merge them using **FFmpeg**, a powerful, free open-source media library. 
Because the merging script uses `-c copy` (codec copy), **no re-encoding takes place**. The process is instantaneous (takes under 2 seconds) and guarantees **zero quality loss**.

### How to install FFmpeg?

Select the command for your operating system:

* **Linux (Ubuntu/Debian):**
  ```bash
  sudo apt update && sudo apt install -y ffmpeg
  ```

* **macOS (via Homebrew):**
  ```bash
  brew install ffmpeg
  ```

* **Windows:**
  Run in PowerShell (Admin):
  ```powershell
  winget install FFmpeg
  ```
  *(Or via Chocolatey: `choco install -y ffmpeg`)*

