import type { SpeedPresetId } from '@/stores/useSpeedStore';

/** One render-ready preset chip. */
export interface ISpeedPresetChip {
  readonly id: SpeedPresetId;
  readonly label: string;
  /** Whether both sliders sit where this preset puts them. */
  readonly selected: boolean;
}

/** One render-ready slider row. */
export interface ISpeedSliderRow {
  readonly id: 'speed' | 'reverb';
  readonly label: string;
  readonly value: number;
  readonly valueLabel: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** Marks the slider's middle, where the speed is normal. */
  readonly centered: boolean;
  readonly onChange: (value: number) => void;
  /** The pointer let go of the slider: nothing more is coming. */
  readonly onRelease?: () => void;
}

/** View model for the speed popover's content. */
export interface ISpeedPanelView {
  /** Localized name of the preset group. */
  readonly presetsLabel: string;
  readonly presets: readonly ISpeedPresetChip[];
  readonly rows: readonly ISpeedSliderRow[];
  /** Says why nothing changes while a stream plays, or null for a library song. */
  readonly streamNote: string | null;
  readonly onSelectPreset: (id: SpeedPresetId) => void;
}
