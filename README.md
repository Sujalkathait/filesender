<div align="center">

<a href="https://filenexa.vercel.app/">
  <img src="frontend/public/icons.png" alt="Filenexa Website Logo" width="110" />
</a>

# Filenexa

### Ultra-Fast, Zero-Knowledge Encrypted File Transfer
**Send files directly between devices with End-to-End Encryption, Stream Processing, and Self-Destruction**

[![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?style=for-the-badge&logo=python&logoColor=white)](https://www.python.org/)
[![Flask](https://img.shields.io/badge/Flask-3.0.2-000000?style=for-the-badge&logo=flask&logoColor=white)](https://flask.palletsprojects.com/)
[![React](https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-5-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)
[![Web Crypto](https://img.shields.io/badge/Web_Crypto_API-AES--256--GCM-4CAF50?style=for-the-badge)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API)
[![WebRTC](https://img.shields.io/badge/WebRTC-P2P_Direct-FF5722?style=for-the-badge&logo=webrtc&logoColor=white)](https://webrtc.org/)
[![SQLite WAL](https://img.shields.io/badge/SQLite-WAL_Mode-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://vercel.com/)

### 🌐 Live Application
**Website:** [https://filenexa.vercel.app/](https://filenexa.vercel.app/)  
**GitHub Repository:** [https://github.com/Sujalkathait/filesender](https://github.com/Sujalkathait/filesender)  
**Architected & Built by:** **Sujal Kathait**  

<a href="https://filenexa.vercel.app/">
  <img src="website_qr.png" alt="Scan QR Code to open Filenexa — https://filenexa.vercel.app/" width="220" />
</a>

<sub>Scan the QR code with your phone camera (Android / iOS) or click it to open <a href="https://filenexa.vercel.app/">filenexa.vercel.app</a></sub>

---

</div>

## 📚 Complete Project Documentation

We have prepared two in-depth guides for learning, viva questions, and technical presentations:

1. **[Master Architecture & Design Guide (HLD + LLD)](ARCHITECTURE_AND_DESIGN.md)**:
   - Covers all software engineering concepts: Requirements Analysis (FR & NFR), Noun-Verb Analysis, OOP Pillars (Encapsulation, Abstraction, Inheritance, Polymorphism), SOLID Principles with real code examples, 10 GoF Design Patterns, 6+ Mermaid Diagrams (UML Class, Sequence, Component, Activity, DFD), SQLite WAL Scalability, STRIDE Security Model, and PostgreSQL Enterprise Roadmap.
2. **[Technical Explanation & Viva Guide](TECHNICAL_EXPLANATION.md)**:
   - A complete 75-question question-and-answer breakdown explaining every single technology, protocol, encryption detail, and multi-user race-condition scenario in simple English.

---

## 📌 What is Filenexa? (Explained in Simple Points)

**Filenexa** is a secure, private, and high-speed web application for sending files over the internet.

- **Your Files Stay 100% Private:** Your files are locked (encrypted) inside your browser before they ever leave your computer or phone.
- **The Server Never Sees Your Data:** The server only holds scrambled binary code (ciphertext). The server does not have the key and cannot read your files.
- **Simple 6-Digit PIN & Share Links:** Receivers unlock files directly on `/download` by typing or pasting the 6-digit numeric PIN (like `839201`) or opening a shared link/QR URL — no receiver camera scanner needed.
- **Large Files up to 1 GB:** You can send large files (videos, archives, high-res photos) without freezing your browser or crashing your phone.
- **Up to 20 Files at Once:** You can select up to 20 files. They are packed together into one single encrypted bundle and downloaded as a clean `.zip` file.
- **Self-Destruct (Burn-After-Read):** Once downloaded, files permanently wipe from the server. Senders must select an expiry timer (**15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min**) before sending.
- **Unified Send with Instructions & Direct P2P / Cloud Relay:** Send from a single **Send Files** workspace (`/upload`) with step-by-step **How to Send** instructions, encrypted **WebRTC Direct P2P** (Socket.IO on persistent hosts or stateless HTTP signaling on Vercel serverless), and seamless **Cloud Relay** fallback.
- **Persistent Side History & 1–3 Min Auto-Wipe:** On `/upload`, view your own browser-scoped **Sent History** right beside the Send form (retained across page refreshes), complete with **Transfers / Files Shared / Total Data / Active** stats, individual **Delete**, **Clear History**, **Wipe Storage**, and **Auto-Wipe** presets (**`1 min`**, **`2 min`**, or **`3 min`**), plus a full `/history` view.

---

## 💡 Why Did We Build It? (The Real-World Problem)

| Traditional Cloud Drives (Google Drive, Dropbox, WeTransfer) | Filenexa |
| :--- | :--- |
| **Servers can read your files**: Files are stored unencrypted on company servers. Employees or hackers can inspect them. | **Zero-Knowledge**: Files are locked with AES-256-GCM in your browser. Nobody else has the key. |
| **Files stay online forever**: Files remain on their servers until you remember to manually delete them. | **Ephemeral & Self-Destructing**: Files auto-purge in 15s–180s or self-destruct after 1 download. |
| **Require User Accounts**: You must sign up with an email address, password, or phone number. | **100% Anonymous**: No login, no password, no tracking cookies, no personal details required. |
| **Heavy RAM Usage**: Uploading a 500 MB file often loads the entire 500 MB into browser memory, crashing mobile phones. | **Stream Processing**: Slices files into small chunks (~2–4 MB). Browser memory stays flat at ~4 MB. |

---

## 🚀 How It Works (Step-by-Step)

```mermaid
flowchart LR
    A["1. Select 1-20 Files<br/>(Up to 1 GB)"] --> B["2. Pick Required Expiry<br/>(15s to 3 min)"]
    B --> C["3. Client-Side Encrypt<br/>(AES-256-GCM)"]
    C --> D{"4. Unified Send Mode"}
    D -->|"Direct P2P (Socket.IO / HTTP)"| E["5a. WebRTC Stream"]
    D -->|"Cloud Relay / Fallback"| F["5b. Encrypted Relay Upload"]
    E --> G["6. Share 6-Digit PIN or Link<br/>(Side History + Synced Timer)"]
    F --> G
    G --> H["7. Receiver Previews or Saves<br/>(Atomic Burn & 1-3m Auto-Wipe)"]
```

1. **Step 1 — Select Files & Mandatory Expiry**: Follow the **How to Send** instructions on `/upload`, pick 1 to 20 files (up to 1 GB total), and choose a required countdown duration (**15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min**).
2. **Step 2 — Client-Side Encryption**:
   - The browser generates a random 256-bit AES encryption key and a 6-digit numeric PIN (e.g. `839201`).
   - The PIN is converted into a Wrapping Key using PBKDF2-SHA-256 (600,000 iterations).
   - Data is compressed and encrypted piece-by-piece using **AES-256-GCM**.
3. **Step 3 — Hybrid Transmission**:
   - **Direct P2P (WebRTC)**: Negotiates peers via Socket.IO WebSockets or serverless HTTP polling signaling, with seamless **Cloud Relay** fallback if signaling fails.
   - **Cloud Relay**: Uploads encrypted chunks to `/api/v1/transfers` or `/api/v1/files` alongside wrapped key metadata.
4. **Step 4 — Sharing & Persistent Side History**: Share the 6-digit PIN, link, or sender QR code with a server-synchronized countdown. Senders see their own device-isolated transfer stats, **Delete**, **Clear History**, and **`1 / 2 / 3 min` Auto-Wipe** controls directly in the `/upload` side panel (even after refreshing the page) as well as on `/history`.
5. **Step 5 — Receiver Preview, Save & Self-Destruct**:
   - The recipient enters or pastes the 6-digit code on `/download` (`Paste` + `Connect`), previews safely in memory (up to 2 non-destructive previews), or saves directly to disk.
   - Saving immediately triggers **Burn-After-Read**, permanently wiping encrypted payloads and closing P2P rooms.

---

## ✨ Key Features (Point-by-Point)

### 1. ⏱️ Mandatory Expiry Countdown (15 Seconds to 3 Minutes)
- Selecting an expiration duration is required before transmission: **15s, 30s, 45s, 54s, 1 min (60s), 2 min (120s), or 3 min (180s)**.
- Countdown timers are synchronized between sender and receiver against server time.
- When the timer reaches 0, both WebRTC rooms and Cloud Relay payloads are automatically purged.

### 2. 🔢 Easy 6-Digit OTP Transfer Codes
- Formatted just like a banking SMS OTP: `839201`.
- Senders can copy the code, copy complete instructions, generate a QR code, or share directly to WhatsApp in 1 click.
- Receivers enter or paste `839201`, `839-201`, `839 201`, or full links via the clean **Paste** + **Connect** controls on `/download` (with no receiver camera scanner clutter).

### 3. 📦 Smart Stream & Batch Processing
- **Stream Processing (Large Files up to 1 GB)**:
  - Instead of loading 1 GB into RAM, the browser reads 2 MB to 4 MB at a time using `File.slice()`.
  - It compresses with gzip, encrypts with AES, uploads, and immediately frees the memory.
  - Browser memory usage stays locked at **~4 MB** regardless of file size.
- **Batch Processing (Multiple Files up to 20)**:
  - When sending multiple photos or documents, Filenexa packs them into an internal binary bundle (`FSBUNDLE1`).
  - The entire batch is encrypted with one key, transferred in one session, and unpacked on the receiver's device into a standard `.zip` file using `fflate`.

### 4. 🌐 Unified Send & Hybrid Transfer Modes
- **Single Send Screen (`/upload`)**: Manage file selection, mandatory expiry, optimization, and delivery mode from one unified flow.
- **Direct WebRTC Peer-to-Peer**: Uses Socket.IO WebSockets on persistent servers and stateless **HTTP Polling Signaling** (`/api/v1/p2p/rooms/*`) on Vercel serverless, with automatic ICE restart and batch resume on network drops.
- **Automatic Cloud Relay Fallback**: If peer signaling is unavailable before transfer starts, uploads automatically switch to the encrypted Flask REST relay using the same selected expiry.

### 5. 👁️ In-Browser Preview (Safe Inspection)
- Receivers can preview images, videos, audio, PDF documents, text, and source code directly in the browser modal before saving to disk.
- Previewing **does not** count as a download and **does not** burn or delete the file.

### 6. 💾 Direct-to-Disk Saving (File System Access API)
- On supported modern browsers (Chrome, Edge, Opera), downloaded chunks are streamed directly into your local disk via `showSaveFilePicker()`.
- On mobile and other browsers, it falls back seamlessly to standard browser Blob downloads.

### 7. 🔥 Burn-After-Read Protection
- Once the receiver finishes downloading the file, the server executes an atomic lock, physically deletes the file from `/tmp/uploads`, and marks the record as burned.
- If someone tries to download it a second time, they receive an `HTTP 410 Gone` error.

### 8. 📜 Side History Panel, Share Stats, Timed Auto-Wipe & Instant Revocation
- **Send Workspace Side Panel (`/upload`) & Dedicated History Page (`/history`)**: Desktop `/upload` shows a 2-column layout with **How to Send** instructions and controls on the left and a persistent **Your Sent History** side panel on the right (stacking cleanly on mobile). Refreshing `/upload` resets the send form while preserving your own `clientId`-isolated history on the side.
- **Share Summary Metrics**: Displays live **Transfers**, **Files Shared**, **Total Data**, and **Active Now** counts alongside per-item burn, expiry, and cancellation status.
- **Timed Auto-Wipe Policy**: Choose automatic cleanup retention (`1 min`, `2 min`, or `3 min`, defaulting to `3 min`) to automatically purge un-deleted records and server uploads.
- **Instant Revocation, Clear History & Storage Wipe**: Senders can **Delete** individual active transfers using their cryptographic `owner_token`, **Clear History** locally, or **Wipe Storage** across their 1024 MB personal quota.

---

## 🏛️ System Architecture

```mermaid
flowchart TD
    subgraph SENDER["1. Sender Client (React + Vite)"]
        S1["Send Workspace + Instructions (/upload)"] --> S2["13-Tier Optimizer + 4 MB Slicer"]
        S2 --> S3["Web Crypto (AES-256-GCM + PBKDF2)"]
        S3 --> S4{"Delivery Mode"}
        S4 -->|"Direct P2P"| W1["WebRTC DataChannel (ICE Restart + Resume)"]
        S4 -->|"Cloud Relay / Auto-Fallback"| B1["Flask Chunked REST Upload"]
        S1 --> H1["Own Side History & 1-3m Auto-Wipe (/upload, /history)"]
    end

    subgraph SERVER["2. Ephemeral Backend (Flask + SQLite WAL)"]
        B1 --> DB[("SQLite WAL Database<br/>files, transfers, chunks, p2p_rooms")]
        B1 --> DISK[("Ephemeral Ciphertext Storage<br/>/tmp/uploads")]
        SIG["Hybrid Signaling<br/>(Socket.IO WebSocket + HTTP Polling)"] <-->|"Synced Clocks & SDP/ICE"| W1
        SIG <--> DB
        CS["CleanupService<br/>(Background Daemon / Serverless Sweep)"] -->|"Purges Expired <= 180s"| DB
        CS -->|"Unlinks Expired Blobs"| DISK
    end

    subgraph RECEIVER["3. Receiver Client (React + Vite)"]
        W1 --> R1["Decryption & Verification"]
        B1 -->|"Stream Decrypt"| R1
        SIG -->|"server_now Countdown Sync"| R1
        R1 --> R2{"Receiver Action"}
        R2 -->|"Step 1: Up to 2 Views"| R3["In-Browser Memory Preview"]
        R2 -->|"Step 2: Save to Disk"| R4["File System Access API / Blob"]
        R4 -->|"Completed"| R5["Atomic Burn-After-Read"]
    end
```

---

## 🛠️ Technology Stack Breakdown

### Frontend (User Interface & Cryptography)
| Technology | Version | Purpose in Filenexa |
| :--- | :---: | :--- |
| **React** | `v18.2.0` | Modular UI components, reactive telemetry cards, and transfer state machines. |
| **Vite** | `v5.x` | High-speed frontend development server and optimized production bundler. |
| **Web Crypto API** | Native | Hardware-accelerated client-side **AES-256-GCM** encryption and **PBKDF2** key wrapping. |
| **WebRTC + Hybrid Signaling** | `v4.x` | Direct peer data channels over Socket.IO WebSockets and HTTP polling signaling. |
| **fflate** | `v0.8.2` | High-speed, client-side ZIP generator for multi-file bundle downloads. |
| **QRCode.react** | `v3.1.0` | Dynamic SVG QR code generator for easy mobile phone scanning. |

### Backend (Coordination & Ephemeral Storage)
| Technology | Version | Purpose in Filenexa |
| :--- | :---: | :--- |
| **Python** | `3.12+` | Clean, robust core backend language. |
| **Flask** | `v3.0.2` | Lightweight REST API framework for chunk streaming and metadata coordination. |
| **SQLite (WAL Mode)** | `3.x` | High-performance relational database with Write-Ahead Logging and composite indexes. |
| **Vercel Serverless** | Latest | Serverless cloud execution environment for ephemeral API invocations and background cleanup. |
| **Pytest** | `8.0+` | Comprehensive test suite verifying database transactions, security, and crypto roundtrips. |

---

## 🔌 Complete REST API Reference

| Method | Endpoint | Headers / Parameters | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/system/health` | None | Reports server health, operational status, and storage type. |
| `GET` | `/api/v1/system/db-metrics` | None | Reports live SQLite database metrics (WAL mode, page counts, cache size, table counts). |
| `GET` | `/api/v1/system/network-info`| None | Returns STUN/TURN config and `signaling_transport` (`socketio` or `http`). |
| `GET` | `/api/v1/p2p/rooms/<id>` | None | Returns synchronized status, TTL, and remaining countdown for a WebRTC room. |
| `POST` | `/api/v1/p2p/rooms/<id>/join` | JSON: `role`, `ttl_seconds` | Joins or creates an HTTP-backed P2P signaling room (serverless support). |
| `POST` | `/api/v1/p2p/rooms/<id>/signal` | JSON: `peer_id`, `event`, `data` | Publishes SDP offer/answer, ICE candidate, meta, or burn signal via HTTP. |
| `GET` | `/api/v1/p2p/rooms/<id>/poll` | Query: `peer_id`, `after` | Polls peer WebRTC signaling events cleanly over HTTP. |
| `POST` | `/api/v1/files` | Form: `file`, `expiry_seconds`, `file_count` | Single-shot upload for smaller encrypted payloads. |
| `POST` | `/api/v1/transfers` | JSON: `file_count`, `expiry_seconds`, `total_chunks` | Initializes a multi-chunk large file upload session. |
| `PUT` | `/api/v1/transfers/<id>/chunks/<idx>` | Multipart Form: `chunk`, `checksum` | Uploads an individual file slice (< 4 MB). |
| `POST` | `/api/v1/transfers/<id>/complete` | JSON: `total_chunks`, `owner_token` | Finalizes chunk upload and stitches file together. |
| `GET` | `/api/v1/files/<id>` | Header: `X-Access-Proof` | Retrieves file metadata, expiry timer, and mime type without downloading payload. |
| `GET` | `/api/v1/files/<id>/content` | Header: `X-Access-Proof`, Optional `?preview=1` | Streams encrypted binary ciphertext to receiver. |
| `DELETE`| `/api/v1/files/<id>` | Header: `X-Owner-Token` | Sender cancels transfer and permanently deletes file from server. |
| `GET` | `/api/v1/user/storage` | Header: `X-Client-ID` | Returns active 1 GB quota usage and live `active_file_ids`. |
| `DELETE` | `/api/v1/user/storage` | Header: `X-Client-ID` | Wipes all active files uploaded by this user and resets quota to 0 MB (`POST /api/v1/user/clear-storage` alias supported). |
| `POST` | `/api/v1/system/cleanup` | Header: `Authorization: Bearer <SECRET_KEY>` | Manually triggers background cleanup pass (`/api/cleanup` cron alias). |

---

## 💻 Running Locally (Quick Start)

### Prerequisites
- **Python 3.12+**
- **Node.js 18+** and **npm**

### 1. Start the Backend API (Port 8000)
```bash
# Clone the repository
git clone https://github.com/Sujalkathait/filesender.git
cd filesender

# Create and activate virtual environment
python -m venv .venv
.venv\Scripts\Activate.ps1   # On Windows (On macOS/Linux: source .venv/bin/activate)

# Install Python dependencies
pip install -r requirements.txt

# Start backend server
python api/index.py
```

### 2. Start the Frontend (Port 5173)
```bash
# Open a new terminal and navigate to frontend
cd frontend

# Install Node dependencies
npm install

# Start Vite development server
npm run dev
```

Open your browser at: **`http://localhost:5173`**

---

## 🧪 Automated Testing & Verification

Filenexa includes a suite of **201 automated tests** covering cryptography, state machines, WebRTC framing, database transactions, and transfer optimization:

```bash
# 1. Run all Backend Pytest Suites (34 tests)
pytest -q

# 2. Run Cryptographic Roundtrip Tests (10 tests)
node tests/crypto-roundtrip.mjs

# 3. Run Preview Manager & State Machine Transitions Tests (71 tests)
node tests/preview-and-states.test.mjs

# 4. Run Smart Transfer Optimizer 13-Tier Matrix Tests (75 tests)
node tests/smart-optimizer.test.mjs

# 5. Run WebRTC Sub-Packet Framing & Resume Tests (11 tests)
node tests/webrtc-framing.test.mjs

# 6. Validate Production Frontend Build & Asset Sync
npm run build
```

**Overall Test Results: 201 / 201 Passed (100% Pass Rate)**

---

## 👨‍💻 Author & Project Architect

**Built by Sujal Kathait**  
*Filenexa — Send, Share and Done. Production-ready, zero-knowledge browser-encrypted file sharing.*  
**GitHub:** [https://github.com/Sujalkathait/filesender](https://github.com/Sujalkathait/filesender)

---

## 📄 License

This project is open source and available under the [MIT License](LICENSE).
