const startsWithBytes = (buffer, signature, offset = 0) => {
  if (!buffer || buffer.length < offset + signature.length) return false;
  return signature.every((byte, idx) => buffer[offset + idx] === byte);
};

const isLikelyPlainText = (buffer) => {
  if (!buffer || buffer.length === 0) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (let i = 0; i < sample.length; i += 1) {
    const byte = sample[i];
    // Reject NUL and non-whitespace ASCII control bytes
    if (byte === 0x00) return false;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) return false;
  }
  return true;
};

/**
 * Verify file magic bytes match the declared MIME type so spoofed Content-Type
 * headers (e.g., HTML/executable renamed to .png) are rejected.
 */
export const hasValidFileSignature = (buffer, mimeType) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;

  switch (mimeType) {
    case 'image/jpeg':
      return startsWithBytes(buffer, [0xff, 0xd8, 0xff]);
    case 'image/png':
      return startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/gif':
      return (
        startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
        startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
      );
    case 'image/webp':
      return (
        startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]) &&
        startsWithBytes(buffer, [0x57, 0x45, 0x42, 0x50], 8)
      );
    case 'application/pdf':
      return startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d]);
    case 'application/msword':
      // OLE Compound File Binary Format
      return startsWithBytes(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      // ZIP local file header
      return startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04]);
    case 'text/plain':
      return isLikelyPlainText(buffer);
    default:
      return false;
  }
};
