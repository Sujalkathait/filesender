/**
 * Sub-packet WebRTC binary framing helpers.
 * Splits large logical packets (up to multi-MB batches) into SCTP-safe frames
 * (<= 16 KB default) and reassembles incoming frames transparently.
 */

export const FRAME_MAGIC = [0x46, 0x4e, 0x30, 0x31]; // "FN01"
export const FRAME_HEADER_SIZE = 16;
export const DEFAULT_MAX_FRAME_PAYLOAD = 16384; // 16 KB (safe across all WebRTC SCTP stacks)

export function hasFrameMagic(bytes) {
  return (
    bytes.length >= FRAME_HEADER_SIZE &&
    bytes[0] === FRAME_MAGIC[0] &&
    bytes[1] === FRAME_MAGIC[1] &&
    bytes[2] === FRAME_MAGIC[2] &&
    bytes[3] === FRAME_MAGIC[3]
  );
}

/**
 * Serialize [4-byte JSON length][UTF-8 JSON header][binary payload].
 */
export function buildLogicalPacket(headerObj, payload) {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  const payloadBytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const packet = new Uint8Array(4 + headerBytes.length + payloadBytes.byteLength);
  new DataView(packet.buffer).setUint32(0, headerBytes.length, false);
  packet.set(headerBytes, 4);
  packet.set(payloadBytes, 4 + headerBytes.length);
  return packet;
}

/**
 * Yield framed slices whose total wire size (FRAME_HEADER_SIZE + slice) fits
 * within maxFrameBytes:
 * [4B magic "FN01"][4B packetId BE][4B partIndex BE][4B totalParts BE][slice...]
 */
export function* splitPacketIntoFrames(logicalPacket, packetId, maxFrameBytes = DEFAULT_MAX_FRAME_PAYLOAD) {
  const bytes = logicalPacket instanceof Uint8Array ? logicalPacket : new Uint8Array(logicalPacket);
  const frameBudget = Math.max(512 + FRAME_HEADER_SIZE, Math.min(65536, maxFrameBytes || DEFAULT_MAX_FRAME_PAYLOAD));
  const safeSliceSize = frameBudget - FRAME_HEADER_SIZE;
  const totalParts = Math.max(1, Math.ceil(bytes.byteLength / safeSliceSize));

  for (let partIndex = 0; partIndex < totalParts; partIndex++) {
    const start = partIndex * safeSliceSize;
    const end = Math.min(start + safeSliceSize, bytes.byteLength);
    const slice = bytes.subarray(start, end);
    const frame = new Uint8Array(FRAME_HEADER_SIZE + slice.byteLength);

    frame[0] = FRAME_MAGIC[0];
    frame[1] = FRAME_MAGIC[1];
    frame[2] = FRAME_MAGIC[2];
    frame[3] = FRAME_MAGIC[3];

    const view = new DataView(frame.buffer);
    view.setUint32(4, packetId >>> 0, false);
    view.setUint32(8, partIndex >>> 0, false);
    view.setUint32(12, totalParts >>> 0, false);
    frame.set(slice, FRAME_HEADER_SIZE);

    yield frame;
  }
}

export class FrameReassembler {
  constructor(maxPendingPackets = 32) {
    this.pending = new Map();
    this.maxPendingPackets = maxPendingPackets;
  }

  /**
   * Accept an incoming binary frame (or legacy unframed packet).
   * Returns { complete: true, packet } once reassembled, else { complete: false }.
   */
  push(rawBytes) {
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);

    if (!hasFrameMagic(bytes)) {
      return { complete: true, packet: bytes };
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const packetId = view.getUint32(4, false);
    const partIndex = view.getUint32(8, false);
    const totalParts = view.getUint32(12, false);

    if (totalParts === 0 || partIndex >= totalParts) {
      throw new Error('Malformed frame header received');
    }

    const slice = bytes.subarray(FRAME_HEADER_SIZE);
    if (totalParts === 1) {
      return { complete: true, packet: slice };
    }

    let entry = this.pending.get(packetId);
    if (!entry) {
      if (this.pending.size >= this.maxPendingPackets) {
        const oldestKey = this.pending.keys().next().value;
        this.pending.delete(oldestKey);
      }
      entry = {
        totalParts,
        parts: new Array(totalParts),
        received: 0,
        totalLength: 0,
      };
      this.pending.set(packetId, entry);
    } else if (entry.totalParts !== totalParts) {
      throw new Error('Conflicting frame part count received');
    }

    if (!entry.parts[partIndex]) {
      entry.parts[partIndex] = new Uint8Array(slice);
      entry.received += 1;
      entry.totalLength += slice.byteLength;
    }

    if (entry.received < entry.totalParts) {
      return { complete: false, packet: null };
    }

    this.pending.delete(packetId);
    const assembled = new Uint8Array(entry.totalLength);
    let offset = 0;
    for (let i = 0; i < entry.parts.length; i++) {
      const part = entry.parts[i];
      if (!part) {
        throw new Error('Incomplete reassembled packet');
      }
      assembled.set(part, offset);
      offset += part.byteLength;
    }
    return { complete: true, packet: assembled };
  }

  clear() {
    this.pending.clear();
  }
}
