/**
 * The dialogs `App.tsx` mounts at its root. They all load on every start, so
 * they share one lazy chunk: together they compress better than apart.
 */
export { default as ShareDialogManager } from './ShareDialogManager/ShareDialogManager';
export { default as TrackEnrichDialogManager } from './TrackEnrichDialogManager/TrackEnrichDialogManager';
export { default as EditTagsDialogManager } from './EditTagsDialogManager/EditTagsDialogManager';
export { default as ChapterSplitDialog } from '../search/ChapterSplitDialog/ChapterSplitDialog';
