export interface ISpeedControlProps {
  /** Which side of the button the panel opens on. Defaults to above. */
  readonly side?: 'top' | 'bottom';
}

/** View model for the speed button + popover. */
export interface ISpeedControlView {
  readonly side: 'top' | 'bottom';
  /** Accessible name and tooltip: "Speed", or what is on ("Speed 0.85×, reverb 50%"). */
  readonly label: string;
  /** Localized popover name. */
  readonly title: string;
  /** Speed or reverb is changing the song that is playing. */
  readonly active: boolean;
  /** Shown in place of the icon while the speed is not normal ("0.85×"). */
  readonly speedLabel: string | null;
}
