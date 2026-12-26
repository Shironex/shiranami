import list from './licenses.json';

/** An open source component of the app and the notice that comes with it. */
export interface License {
  id: string;
  name: string;
  version: string;
  license: string;
  text: string;
}

/** What modules/youtube-audio brings in. scripts/make-licenses.py writes the file. */
export const LICENSES: readonly License[] = list;
