import { defineFunction } from '@aws-amplify/backend';

/** Nightly removal of exact scan locations and driven routes older than the retention period. */
export const retentionCleanup = defineFunction({
  name: 'retention-cleanup',
  entry: './handler.ts',
  resourceGroupName: 'data',
  runtime: 22,
  timeoutSeconds: 300,
  schedule: { cron: '0 3 * * *', timezone: 'Asia/Kolkata' },
  environment: {
    // About one semester
    RETENTION_DAYS: '183',
  },
});
