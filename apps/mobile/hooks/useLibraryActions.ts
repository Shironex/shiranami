import { useCallback, useState } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { libraryDeps } from '@/lib/library-files';
import { importPicked, type ImportResult } from '@/lib/library-scan';
import { reloadLibrary } from '@/stores/useRemovalStore';
import { useDocumentPicker } from './useDocumentPicker';

/** Manual import: pick files, skip the ones already in the library, copy the rest. */
export function useLibraryActions() {
  const db = useSQLiteContext();
  const { pickFiles, picking } = useDocumentPicker();
  const [reading, setReading] = useState(false);

  const importFiles = useCallback(async (): Promise<ImportResult> => {
    const files = await pickFiles();
    if (files.length === 0) return { added: 0, skipped: 0 };
    setReading(true);
    try {
      const result = await importPicked(db, libraryDeps(), files);
      await reloadLibrary(db);
      return result;
    } finally {
      setReading(false);
    }
  }, [db, pickFiles]);

  return { importFiles, importing: picking || reading };
}
