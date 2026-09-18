// A screenshot a tool returned, fetched over the encrypted channel (docs/REMOTE.md §2.4 step 5).
//
// Lazy in two senses. The list only mounts cells near the viewport, so a transcript of forty screenshots asks for none of them
// until it is scrolled to one — and the request goes out from an effect on mount, not from the row builder, so scrolling past
// quickly costs nothing. The ref is a content hash, so the store caches the bytes for ever and a second appearance is free.

import { memo, useEffect, useState } from 'react';
import { Image, StyleSheet, View, type LayoutChangeEvent } from 'react-native';

import { blobDigest, imageUri } from '../../session/blobs';
import { useRemoteStore } from '../../session/remote';
import { useTheme } from '../../theme/ThemeProvider';
import { Text } from '../Text';

/** Tall screenshots are capped so one image cannot become three screens of cell. */
const MAX_HEIGHT = 320;

export interface BlobImageProps {
  src: string;
  mediaType: string;
  /** Read by a screen reader, and shown while the bytes are on their way. */
  label: string;
}

export const BlobImage = memo(function BlobImage({ src, label }: BlobImageProps) {
  const store = useRemoteStore();
  const theme = useTheme();
  const digest = blobDigest(src);
  const [width, setWidth] = useState(0);
  const [ratio, setRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  // Subscribed rather than selected: a blob arrives once and never changes, so one re-render when it lands is the whole cost.
  const [uri, setUri] = useState(() => imageUri(src, digest ? store.blob(src) : undefined));
  const [asked, setAsked] = useState<boolean | null>(null);
  useEffect(() => {
    if (uri !== undefined || digest === undefined) return;
    setAsked(store.requestBlob(src));
    return store.subscribe(() => {
      const next = imageUri(src, store.blob(src));
      if (next !== undefined) setUri(next);
    });
  }, [store, src, digest, uri]);

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const height = uri && ratio ? Math.min(MAX_HEIGHT, width / ratio) : 120;

  return (
    <View
      onLayout={onLayout}
      style={[styles.frame, { height, backgroundColor: theme.colours.inset, borderColor: theme.colours.borderSoft, borderRadius: theme.radii.input }]}
      accessible
      accessibilityLabel={label}
    >
      {uri && !failed ? (
        <Image
          source={{ uri }}
          resizeMode="contain"
          style={StyleSheet.absoluteFill}
          onError={() => setFailed(true)}
          onLoad={(e) => {
            const { width: w, height: h } = e.nativeEvent.source;
            if (w > 0 && h > 0) setRatio(w / h);
          }}
        />
      ) : (
        <View style={styles.placeholder}>
          <Text variant="meta">{placeholderText(failed, digest !== undefined, asked)}</Text>
        </View>
      )}
    </View>
  );
});

/** Never a bare spinner: each of the four cases is a different sentence (docs/REMOTE.md §9). */
function placeholderText(failed: boolean, isRef: boolean, asked: boolean | null): string {
  if (failed) return 'This image could not be shown';
  if (!isRef) return 'This image is not on this phone';
  if (asked === false) return 'This screenshot stays on your Mac for now';
  return 'Loading…';
}

const styles = StyleSheet.create({
  frame: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  placeholder: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
});
