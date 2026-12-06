/**
 * Unit & integration tests for WebRTC sub-packet framing, SenderChannel -> ReceiverChannel
 * multi-chunk round-trip (< 16 KB wire frames), malformed frame rejection, and PBKDF2 deriveFileId.
 */

import {
  DEFAULT_MAX_FRAME_PAYLOAD,
  FrameReassembler,
  buildLogicalPacket,
  splitPacketIntoFrames
} from '../frontend/src/webrtc/packetFraming.js';
import { SenderChannel } from '../frontend/src/webrtc/SenderChannel.js';
import { ReceiverChannel } from '../frontend/src/webrtc/ReceiverChannel.js';
import { PeerManager } from '../frontend/src/webrtc/PeerManager.js';
import { deriveFileId, generateKey } from '../frontend/src/crypto.js';
import { bytesToHex } from '../frontend/src/hexUtils.js';

let passed = 0;
let failed = 0;

function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

async function runTests() {
  console.log('== 1. Sub-Packet Framing & Reassembly ==');
  const payload = new Uint8Array(640 * 1024); // 640 KB payload (exceeds SCTP maxMessageSize if unframed)
  for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
  const logical = buildLogicalPacket({ type: 'BATCH_DATA', batchIndex: 0 }, payload);
  const frames = Array.from(splitPacketIntoFrames(logical, 42, DEFAULT_MAX_FRAME_PAYLOAD));
  check('large payload splits into >1 SCTP-safe frames <= 16KB',
    frames.length > 35 && frames.every((f) => f.byteLength <= DEFAULT_MAX_FRAME_PAYLOAD));

  const smallFrames = Array.from(splitPacketIntoFrames(logical, 43, 8192));
  check('custom 8KB frame budget stays <= 8192 bytes including header',
    smallFrames.length > 75 && smallFrames.every((f) => f.byteLength <= 8192));

  const pmSmall = new PeerManager({});
  pmSmall.peerConnection = { sctp: { maxMessageSize: 8192 } };
  const pmLimit = pmSmall.getMaxFrameSize();
  check('PeerManager respects small negotiated maxMessageSize < 16KB',
    pmLimit >= 1024 && pmLimit < 8192);

  const reassembler = new FrameReassembler();
  let assembled = null;
  for (const frame of frames) {
    const res = reassembler.push(frame);
    if (res.complete) assembled = res.packet;
  }
  check('reassembled logical packet matches byte-for-byte',
    assembled !== null && assembled.byteLength === logical.byteLength && assembled.every((b, i) => b === logical[i]));

  // Legacy unframed packet passthrough
  const legacyRes = reassembler.push(new Uint8Array([0, 0, 0, 2, 123, 125]));
  check('unframed legacy packet passes through cleanly',
    legacyRes.complete === true && legacyRes.packet.byteLength === 6);

  // Malformed frame header rejection
  let rejectedFrame = false;
  try {
    const badFrame = new Uint8Array(16);
    badFrame.set([0x46, 0x4e, 0x30, 0x31], 0); // "FN01"
    new DataView(badFrame.buffer).setUint32(4, 99, false);
    new DataView(badFrame.buffer).setUint32(8, 5, false); // partIndex=5
    new DataView(badFrame.buffer).setUint32(12, 2, false); // totalParts=2 -> invalid!
    reassembler.push(badFrame);
  } catch (_) {
    rejectedFrame = true;
  }
  check('malformed frame header (partIndex >= totalParts) rejected', rejectedFrame);

  console.log('== 2. SenderChannel -> ReceiverChannel Mock DataChannel Transfer (1.5 MB) ==');
  const { key, iv, salt, password } = await generateKey();
  const sourceBytes = new Uint8Array(1536 * 1024);
  for (let i = 0; i < sourceBytes.length; i++) sourceBytes[i] = (i * 17) & 0xff;
  const sourceFile = new File([sourceBytes], 'large_p2p_test.bin', { type: 'application/octet-stream' });

  const sentFrames = [];
  let completedResult = null;
  let channelErr = null;

  const mockReceiverDC = {
    readyState: 'open',
    send: () => {}
  };
  const receiver = new ReceiverChannel({
    dataChannel: mockReceiverDC,
    fileMeta: {
      name: 'large_p2p_test.bin',
      size: sourceBytes.length,
      iv: bytesToHex(iv),
      salt: bytesToHex(salt),
      encryptionKey: key,
      useDirectDisk: false
    },
    attachListeners: false,
    onComplete: (res) => { completedResult = res; },
    onError: (err) => { channelErr = err; }
  });
  await receiver.initializeReceiver(password);

  const mockSenderDC = {
    readyState: 'open',
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    addEventListener: () => {},
    removeEventListener: () => {},
    send: (data) => {
      if (typeof data !== 'string') {
        sentFrames.push(new Uint8Array(data));
      }
    }
  };
  const sender = new SenderChannel({
    dataChannel: mockSenderDC,
    file: sourceFile,
    encryptionKey: key,
    keyMeta: { iv, salt, password },
    fileId: 'test_f0',
    transferId: 'test_tx',
    attachListeners: false
  });
  await sender.startSending();

  for (const f of sentFrames) {
    await receiver.handleIncomingPacket(f);
  }

  check('all frames sent stayed under 16 KB + header cap',
    sentFrames.length > 90 && sentFrames.every((f) => f.byteLength <= DEFAULT_MAX_FRAME_PAYLOAD + 16));
  check('no channel errors occurred', channelErr === null, channelErr || '');
  const receivedBytes = completedResult?.blob ? new Uint8Array(await completedResult.blob.arrayBuffer()) : null;
  check('1.5 MB streamed file decrypted byte-identical',
    receivedBytes !== null && receivedBytes.length === sourceBytes.length && receivedBytes.every((b, i) => b === sourceBytes[i]));

  console.log('== 3. PBKDF2 deriveFileId Consistency ==');
  const idA1 = await deriveFileId('839201');
  const idA2 = await deriveFileId('839201');
  const idB = await deriveFileId('839202');
  check('deriveFileId deterministic 32-hex', /^[0-9a-f]{32}$/.test(idA1) && idA1 === idA2);
  check('deriveFileId distinct for distinct PINs', idA1 !== idB);

  console.log(`\n== ${passed} passed, ${failed} failed ==`);
  process.exit(failed ? 1 : 0);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
