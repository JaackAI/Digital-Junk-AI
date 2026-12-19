/**
 * SAMPLE DATA — NOT REAL SCAN RESULTS.
 *
 * Everything in this file is fabricated placeholder content used to design
 * and validate the UI. It is intentionally kept in a dedicated module so
 * that it can never be confused with data returned by the Python backend.
 *
 * When the real API becomes available, `services/api/*` returns live data and
 * the screens switch to it automatically (see `useDashboardData`).
 */

import type {
  DuplicateGroup,
  NearDuplicateGroup,
  ScanRecord,
  StorageByCategory,
  StorageByExtension,
  StorageSummary,
} from '@/types';

export const SAMPLE_DATA_NOTICE =
  'Sample data — illustrative only. Not connected to a real scan.';

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const sampleStorageSummary: StorageSummary = {
  totalFiles: 128_430,
  totalSizeBytes: 68.4 * GB,
  fileTypes: 47,
  duplicateGroups: 1_284,
  duplicateFiles: 5_912,
  recoverableBytes: 22.6 * GB,
  nearDuplicateGroups: 736,
  nearDuplicateFiles: 3_108,
};

export const sampleStorageByExtension: StorageByExtension[] = [
  { extension: '.jpg', files: 38_210, sizeBytes: 24.1 * GB },
  { extension: '.png', files: 21_540, sizeBytes: 11.4 * GB },
  { extension: '.mp4', files: 3_280, sizeBytes: 9.7 * GB },
  { extension: '.pdf', files: 6_120, sizeBytes: 7.2 * GB },
  { extension: '.mov', files: 1_910, sizeBytes: 5.8 * GB },
  { extension: '.docx', files: 4_360, sizeBytes: 2.9 * GB },
  { extension: '.zip', files: 940, sizeBytes: 2.4 * GB },
];

export const sampleStorageByCategory: StorageByCategory[] = [
  { category: 'Images', files: 61_380, sizeBytes: 36.2 * GB },
  { category: 'Video', files: 5_190, sizeBytes: 15.5 * GB },
  { category: 'Documents', files: 14_720, sizeBytes: 9.8 * GB },
  { category: 'Audio', files: 6_210, sizeBytes: 4.1 * GB },
  { category: 'Archives', files: 1_240, sizeBytes: 2.4 * GB },
  { category: 'Other', files: 39_690, sizeBytes: 0.4 * GB },
];

export const sampleDuplicateGroups: DuplicateGroup[] = [
  {
    id: 1,
    fileCount: 14,
    totalSizeBytes: 3.2 * GB,
    duplicateSizeBytes: 3.0 * GB,
    files: [
      {
        id: 101,
        filePath: '/Users/you/Pictures/IMG_2041.jpg',
        fileName: 'IMG_2041.jpg',
        sizeBytes: 244 * MB,
        modifiedAt: '2026-11-02T09:12:00Z',
      },
      {
        id: 102,
        filePath: '/Users/you/Pictures/Photos/IMG_2041 (1).jpg',
        fileName: 'IMG_2041 (1).jpg',
        sizeBytes: 244 * MB,
        modifiedAt: '2026-10-18T17:40:00Z',
      },
    ],
  },
  {
    id: 2,
    fileCount: 9,
    totalSizeBytes: 1.8 * GB,
    duplicateSizeBytes: 1.6 * GB,
    files: [
      {
        id: 201,
        filePath: '/Users/you/Movies/holiday-2025.mov',
        fileName: 'holiday-2025.mov',
        sizeBytes: 640 * MB,
        modifiedAt: '2026-09-21T21:03:00Z',
      },
      {
        id: 202,
        filePath: '/Users/you/Movies/backup/holiday-2025.mov',
        fileName: 'holiday-2025.mov',
        sizeBytes: 640 * MB,
        modifiedAt: '2026-09-14T08:55:00Z',
      },
    ],
  },
  {
    id: 3,
    fileCount: 6,
    totalSizeBytes: 940 * MB,
    duplicateSizeBytes: 782 * MB,
    files: [
      {
        id: 301,
        filePath: '/Users/you/Documents/contract-final.pdf',
        fileName: 'contract-final.pdf',
        sizeBytes: 156 * MB,
        modifiedAt: '2026-12-01T11:20:00Z',
      },
    ],
  },
];

export const sampleNearDuplicateGroups: NearDuplicateGroup[] = [
  {
    groupId: 1,
    fileCount: 12,
    totalSizeBytes: 2.6 * GB,
    duplicateSizeBytes: 2.35 * GB,
    threshold: 6,
    representativeHash: '9f8c2ab1',
  },
  {
    groupId: 2,
    fileCount: 8,
    totalSizeBytes: 1.1 * GB,
    duplicateSizeBytes: 962 * MB,
    threshold: 4,
    representativeHash: '41d0e77b',
  },
  {
    groupId: 3,
    fileCount: 5,
    totalSizeBytes: 720 * MB,
    duplicateSizeBytes: 576 * MB,
    threshold: 8,
    representativeHash: 'b7a3f902',
  },
];

export const sampleScanHistory: ScanRecord[] = [
  {
    id: 7,
    directoryPath: '/Users/you/Downloads',
    filesFound: 12_480,
    filesProcessed: 12_412,
    filesFailed: 68,
    totalSizeBytes: 14.2 * GB,
    status: 'completed',
    startedAt: '2026-12-18T19:04:00Z',
  },
  {
    id: 6,
    directoryPath: '/Users/you/Pictures',
    filesFound: 48_120,
    filesProcessed: 48_006,
    filesFailed: 114,
    totalSizeBytes: 31.6 * GB,
    status: 'partial',
    startedAt: '2026-12-15T10:22:00Z',
  },
  {
    id: 5,
    directoryPath: '/Users/you/Movies',
    filesFound: 3_980,
    filesProcessed: 3_980,
    filesFailed: 0,
    totalSizeBytes: 12.9 * GB,
    status: 'completed',
    startedAt: '2026-12-09T20:41:00Z',
  },
  {
    id: 4,
    directoryPath: '/Users/you/Documents',
    filesFound: 9_240,
    filesProcessed: 9_113,
    filesFailed: 127,
    totalSizeBytes: 6.1 * GB,
    status: 'partial',
    startedAt: '2026-12-02T08:15:00Z',
  },
];

export const sampleStorageTrend: { label: string; value: number }[] = [
  { label: 'Jul', value: 41.2 },
  { label: 'Aug', value: 45.8 },
  { label: 'Sep', value: 47.1 },
  { label: 'Oct', value: 53.4 },
  { label: 'Nov', value: 61.7 },
  { label: 'Dec', value: 68.4 },
];
