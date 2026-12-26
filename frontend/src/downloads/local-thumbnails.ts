// Only the local build serves posters next to the app. The hosted Vite entry
// replaces this module before asset collection so no protected image is emitted.
export const localThumbnails = import.meta.glob<string>('./thumbnails/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});

export const localDevicePreviews = import.meta.glob<string>('./device-previews/*.glb', {
  eager: true,
  query: '?url',
  import: 'default',
});
