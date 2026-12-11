import { createContext, useContext } from 'react';

/** 'fixture' when the local server serves generated sample data (DATA_MODE=fixture). */
export type DataMode = 'live' | 'fixture';

export const DataModeContext = createContext<DataMode>('live');

export function useIsSampleData(): boolean {
  return useContext(DataModeContext) === 'fixture';
}

/** Sample tape uses generated transaction ids that do not exist on Solscan. */
export function isSampleTxHash(txHash: string): boolean {
  return txHash.startsWith('sample-');
}
