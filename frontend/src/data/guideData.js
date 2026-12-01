import {
  ShieldCheck, Radio, Key, Eye, Clock, HardDrive
} from 'lucide-react';

/**
 * FileNexa P2P Feature Explanations (used by FeatureGuideModal)
 */
export const FEATURE_EXPLANATIONS = [
  {
    id: 'p2p_transfer',
    icon: Radio,
    title: 'Direct P2P Streaming (WebRTC)',
    badge: 'Zero Server Storage',
    badgeColor: 'badge-primary',
    whatIsIt: 'Browser-to-browser encrypted file streaming using WebRTC DataChannels, a 6-digit PIN, or QR code.',
    whyUseIt: 'Transfer files of any size or count directly between devices without uploading payloads to any cloud server.',
    howToUse: [
      'Drop one or more files of any size on the Upload page.',
      'Optionally select a Link Time Limit (or leave it on No Limit while your tab stays open).',
      'Share the generated 6-digit Transfer Code or QR code with your recipient.',
      'Keep your sender tab open while the recipient connects and saves directly to disk.'
    ],
    whatHappensNext: 'The backend relays only WebRTC SDP/ICE signaling messages. File bytes flow directly between the sender and recipient browsers.',
    important: 'Both sender and receiver tabs must remain open until the transfer finishes.',
    whereStored: 'Zero server file storage. Bytes exist only in memory/streams during transfer and on the two endpoint devices.',
    whenDeleted: 'No file cleanup is needed on the server because no ciphertext is ever uploaded to disk or database.',
    example: 'Sending multi-gigabyte video projects or folder bundles directly to a colleague across the office or internet.'
  },
  {
    id: 'time_limits',
    icon: Clock,
    title: 'Optional Link Time Limit (TTL)',
    badge: 'Configurable TTL',
    badgeColor: 'badge-amber',
    whatIsIt: 'An optional countdown timer (5 min, 15 min, 30 min, 1 hour, or 24 hours) or unlimited tab-lifetime sharing.',
    whyUseIt: 'Automatically closes an unattended transfer link after your chosen window, or stays open with no forced timeout when set to No Limit.',
    howToUse: [
      'Pick a Link Time Limit pill under Direct P2P Transfer Policy before clicking Send.',
      'Watch the live remaining countdown on the Sender Dashboard and Transfer History.',
      'If the countdown reaches zero, the signaling room closes automatically and late joins see a clear expired notice.'
    ],
    whatHappensNext: 'When set to No Limit, the room stays open for as long as the sender keeps the browser tab open.',
    important: 'Once a timed link expires, generate a new transfer to share the files again.',
    whereStored: 'Ephemeral room expiration timestamp held strictly in signaling server memory while the session is active.',
    whenDeleted: 'Automatically evicted immediately when the timer expires or both peers disconnect.',
    example: 'Sharing a sensitive archive with a 15-minute window so old codes cannot connect later.'
  },
  {
    id: 'zero_knowledge_crypto',
    icon: ShieldCheck,
    title: 'End-to-End AES-256-GCM Encryption',
    badge: 'Zero-Knowledge',
    badgeColor: 'badge-emerald',
    whatIsIt: 'Client-side AES-256-GCM encryption paired with DTLS transport encryption and a unique per-file initialization vector (IV).',
    whyUseIt: 'Guarantees that signaling servers, NAT relays (TURN), and network intermediaries cannot read filenames or file contents.',
    howToUse: [
      'No extra setup needed — every P2P transfer generates a fresh 6-digit PIN, salt, and per-file IV locally.',
      'Your decryption key stays inside your browser or the URL fragment (#key=...) and is never transmitted to the server.',
      'Only a peer proving knowledge of the PIN over WebRTC receives the transfer manifest and decrypts each batch.'
    ],
    whatHappensNext: 'Each batch is encrypted before leaving your device and verified via SHA-256 checksums before writing on the recipient side.',
    important: 'Because FileNexa never receives your keys, lost codes cannot be recovered.',
    whereStored: 'Derived in browser Web Crypto memory (PBKDF2-SHA-256 + AES-256-GCM); never uploaded.',
    whenDeleted: 'Discarded immediately when you close the tab or reset the transfer.',
    example: 'Sending private credentials, tax PDFs, or internal builds through untrusted networks.'
  },
  {
    id: 'direct_disk_streaming',
    icon: HardDrive,
    title: 'Direct-to-Disk Streaming & Multi-File Folders',
    badge: 'Unlimited Size',
    badgeColor: 'badge-primary',
    whatIsIt: 'Streams decrypted chunks straight onto your local drive using the browser File System Access API without exhausting RAM.',
    whyUseIt: 'Allows gigabyte-scale transfers on laptops and desktops with minimal memory footprint.',
    howToUse: [
      'Click Receive & Save to Disk after inspecting the incoming manifest.',
      'In Chromium browsers, choose a destination file (or destination folder when receiving multiple files).',
      'Browsers without File System Access fall back cleanly to in-memory Blob download or streaming ZIP bundling.'
    ],
    whatHappensNext: 'Batches are framed into small SCTP-safe WebRTC packets, reassembled, decrypted, and flushed incrementally.',
    important: 'Safari and Firefox automatically use safe fallback download/ZIP streaming when File System Access pickers are unavailable.',
    whereStored: 'Written directly to the recipient’s chosen local file or folder.',
    whenDeleted: 'You own the saved local files immediately once transfer finishes.',
    example: 'Receiving a 4 GB ISO or a folder of RAW photos without running out of browser memory.'
  },
  {
    id: 'previews_and_bundles',
    icon: Eye,
    title: 'Multi-File Transfers & In-Browser Previews',
    badge: 'Any Count',
    badgeColor: 'badge-slate',
    whatIsIt: 'Send single files or unlimited-count file batches together under one 6-digit Transfer Code and inspect received items right in the browser.',
    whyUseIt: 'Lets senders verify local files before sending and lets recipients preview images, video, audio, PDFs, or text when saved in memory.',
    howToUse: [
      'Select any number of files on the Upload screen; click a file card or View File Preview to inspect locally.',
      'After receiving Blob-backed files, click Preview to view inside a sandboxed modal or Download All as a streaming ZIP.'
    ],
    whatHappensNext: 'Preview object URLs are automatically revoked the instant you close the preview modal.',
    important: 'Direct-to-disk files are written straight to your chosen drive path so they do not need extra browser RAM.',
    whereStored: 'Temporary Object URLs in local browser memory until modal close or download reset.',
    whenDeleted: 'Revoked on modal close or page navigation.',
    example: 'Reviewing a batch of design exports or code files immediately after delivery.'
  }
];
