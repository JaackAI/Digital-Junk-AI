/**
 * Shared domain types for the Digital Junk AI mobile client.
 *
 * These mirror the shape of the Python backend entities so that the
 * eventual API client can map responses onto them without reshaping.
 */

export type StorageCategory =
  | 'Images'
  | 'Video'
  | 'Audio'
  | 'Documents'
  | 'Archives'
  | 'Code'
  | 'Other';

export interface StorageByExtension {
  extension: string;
  files: number;
  sizeBytes: number;
}

export interface StorageByCategory {
  category: StorageCategory;
  files: number;
  sizeBytes: number;
}

export interface StorageSummary {
  totalFiles: number;
  totalSizeBytes: number;
  fileTypes: number;
  duplicateGroups: number;
  duplicateFiles: number;
  recoverableBytes: number;
  nearDuplicateGroups: number;
  nearDuplicateFiles: number;
}

export interface DuplicateFile {
  id: number;
  filePath: string;
  fileName: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface DuplicateGroup {
  id: number;
  fileCount: number;
  totalSizeBytes: number;
  duplicateSizeBytes: number;
  files: DuplicateFile[];
}

export interface NearDuplicateGroup {
  groupId: number;
  fileCount: number;
  totalSizeBytes: number;
  duplicateSizeBytes: number;
  threshold: number;
  representativeHash: string;
}

export type ScanStatus = 'completed' | 'partial' | 'failed' | 'running';

export interface ScanRecord {
  id: number;
  directoryPath: string;
  filesFound: number;
  filesProcessed: number;
  filesFailed: number;
  totalSizeBytes: number;
  status: ScanStatus;
  startedAt: string;
}

export interface ScanRequest {
  directoryPath: string;
  includeHidden: boolean;
  includeSystemFiles: boolean;
  computePerceptualHashes: boolean;
  extractContent: boolean;
}

export interface ScanProgress {
  processed: number;
  total: number;
  currentFile: string;
  phase: 'scanning' | 'hashing' | 'extracting' | 'indexing' | 'done';
}

/**
 * AI insights are intentionally NOT modelled as a real capability in this
 * milestone: the backend exposes no inference endpoint yet. The type exists
 * so the UI can show an honest "not connected" state.
 */
export interface AiInsight {
  id: string;
  title: string;
  body: string;
  confidence?: number;
}

export interface AppSettings {
  backendUrl: string;
  backendEnabled: boolean;
  hapticsEnabled: boolean;
  analyticsEnabled: boolean;
  defaultScanDepth: 'quick' | 'standard' | 'deep';
  theme: 'dark';
}
