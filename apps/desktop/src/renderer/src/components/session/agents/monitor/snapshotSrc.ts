// Which page pictures a monitor may load (ARCHITECTURE §5.8f). The renderer never builds a snapshot URL: it uses the one main put in
// the activity (PageSnapshotRef.src) only when it is exactly MuxCode's own snapshot path, or an inline image the dev mock draws. A
// value from anywhere else (a remote http URL, a file: path, a muxcode-image path to a tool image) is never loaded.

const SNAPSHOT_URL = /^muxcode-image:\/\/snapshot\/[0-9a-f]{32}\.jpg$/;
const DATA_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export function isSnapshotSrc(src: unknown): src is string {
  return typeof src === 'string' && (SNAPSHOT_URL.test(src) || DATA_IMAGE.test(src));
}
