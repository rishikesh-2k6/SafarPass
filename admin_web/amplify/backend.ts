import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { transitGateway } from './functions/transit-gateway/resource';
import { retentionCleanup } from './functions/retention-cleanup/resource';

export const backend = defineBackend({
  auth,
  data,
  transitGateway,
  retentionCleanup,
});

export { data };
