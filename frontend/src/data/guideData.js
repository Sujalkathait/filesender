import { Upload, Flame, Radio, ShieldCheck, Clock, Eye } from 'lucide-react';

/**
 * Concise, accurate feature explanations for FeatureGuideModal.
 */
export const FEATURE_EXPLANATIONS = [
  {
    id: 'auto_expiry',
    icon: Clock,
    title: 'Mandatory Expiry Countdown',
    badge: '15s – 3 min',
    badgeColor: 'badge-amber',
    whatIsIt: 'Every transfer requires choosing an exact expiration timer: 15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min.',
    whyUseIt: 'Ensures links automatically expire on a synchronized clock across sender and receiver.',
    howToUse: [
      'Select your files (up to 20 files, 1 GB total).',
      'Pick one of the 7 expiry durations (Send remains disabled until selected).',
      'Share the 6-digit OTP or QR code before the countdown reaches 0:00.'
    ],
    whatHappensNext: 'Both sender and receiver display the same server-synced countdown. Once 0:00 is reached, access closes and files purge.',
    important: 'Expiry selection is enforced on both frontend and backend.',
    whereStored: 'UTC expiration timestamp stored in session metadata.',
    whenDeleted: 'Purged immediately when countdown ends or upon Burn After Read completion.',
    example: 'Choosing 54s or 1 min when handing off credentials to a teammate.'
  },
  {
    id: 'p2p_transfer',
    icon: Radio,
    title: 'Direct P2P Streaming (WebRTC)',
    badge: 'Device-to-Device',
    badgeColor: 'badge-primary',
    whatIsIt: 'Streams encrypted chunks directly between sender and receiver over WebRTC DataChannels.',
    whyUseIt: 'Zero intermediate file storage and direct LAN/WAN transfer speed with automatic resume.',
    howToUse: [
      'Toggle Send Nearby (Direct P2P) on the Send page.',
      'Select an expiry countdown and click Send.',
      'Keep the tab open while the recipient connects with the 6-digit code or QR.'
    ],
    whatHappensNext: 'Signaling discovers the peer room and negotiates WebRTC ICE automatically, resuming missing batches if the network briefly changes.',
    important: 'Both devices must stay online during the active stream.',
    whereStored: 'Zero server file storage — only encrypted stream chunks in transit.',
    whenDeleted: 'Session closes and marks burned immediately on completion.',
    example: 'Sending a large video directly between your laptop and phone.'
  },
  {
    id: 'burn_after_read',
    icon: Flame,
    title: 'Burn After Read',
    badge: 'Always Active',
    badgeColor: 'badge-amber',
    whatIsIt: 'Files self-destruct permanently right after a completed download.',
    whyUseIt: 'Guarantees single-use delivery without leaving lingering copies.',
    howToUse: [
      'Burn After Read is enabled automatically on every transfer.',
      'Recipients can still inspect up to 2 in-memory previews without burning.',
      'Saving the file triggers immediate permanent deletion.'
    ],
    whatHappensNext: 'Any later attempt to open the code shows that the file self-destructed.',
    important: 'Active downloads finish cleanly even if the expiry timer approaches zero mid-stream.',
    whereStored: 'Encrypted ciphertext only until downloaded or expired.',
    whenDeleted: 'Unlinked from disk the moment download finishes.',
    example: 'Sharing an invoice or private key with one recipient.'
  },
  {
    id: 'zero_knowledge_crypto',
    icon: ShieldCheck,
    title: 'Zero-Knowledge AES-256-GCM',
    badge: 'Client-Side',
    badgeColor: 'badge-emerald',
    whatIsIt: 'Files are compressed and encrypted inside your browser with Web Crypto AES-256-GCM.',
    whyUseIt: 'The server never receives your encryption key or plaintext file contents.',
    howToUse: [
      'Runs automatically for both Cloud Relay and Direct P2P transfers.',
      'A random 256-bit key is wrapped using PBKDF2-SHA-256 (600,000 iterations) from your 6-digit OTP.'
    ],
    whatHappensNext: 'Only the recipient with the 6-digit code or link fragment can decrypt.',
    important: 'Lost codes cannot be recovered.',
    whereStored: 'Encryption key exists only in browser memory and URL hash.',
    whenDeleted: 'Cleared when the session closes.',
    example: 'Transferring sensitive documents over public networks.'
  },
  {
    id: 'previews_and_bundles',
    icon: Eye,
    title: 'In-Browser Preview & Bundles',
    badge: 'Up to 20 Files',
    badgeColor: 'badge-slate',
    whatIsIt: 'Send up to 20 files together and preview images, video, audio, PDFs, or text in browser memory.',
    whyUseIt: 'Lets recipients verify contents before saving to disk.',
    howToUse: [
      'Add up to 20 files (1 GB max total).',
      'On Receive, click Preview (up to 2 views) or Save & Download.'
    ],
    whatHappensNext: 'Multi-file transfers unpack individually or download cleanly as a ZIP bundle.',
    important: 'Previews never burn the transfer.',
    whereStored: 'Temporary browser memory revoked on modal close.',
    whenDeleted: 'Freed immediately when closing preview.',
    example: 'Sending a bundle of screenshots for quick review.'
  }
];
