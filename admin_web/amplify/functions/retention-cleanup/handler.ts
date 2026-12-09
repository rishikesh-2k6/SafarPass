import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import type { Schema } from '../../data/resource';

type DataClient = ReturnType<typeof generateClient<Schema>>;
type Page<T> = { data: T[] | null; nextToken?: string | null };

async function forEachPage<T>(
  fetchPage: (nextToken?: string) => Promise<Page<T>>,
  handle: (items: T[]) => Promise<void>,
) {
  let token: string | undefined;
  for (let page = 0; page < 10000; page++) {
    const res = await fetchPage(token);
    await handle(res.data ?? []);
    token = res.nextToken ?? undefined;
    if (!token) break;
  }
}

/**
 * Removes exact locations once they are older than RETENTION_DAYS:
 * - rides keep date, bus, trip and stop names, but lose scan and drop-off coordinates
 * - trips keep times, distance and totals, but lose the recorded driven route
 */
export async function runRetentionCleanup(client: DataClient, retentionDays: number, now = Date.now()) {
  const cutoff = new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  let rides = 0;
  let trips = 0;

  await forEachPage(
    (nextToken) =>
      client.models.AttendanceLog.list({
        filter: {
          scannedAt: { lt: cutoff },
          or: [
            { scanLat: { attributeExists: true } },
            { alightLat: { attributeExists: true } },
          ],
        },
        limit: 1000,
        nextToken,
      }),
    async (items) => {
      for (const r of items) {
        if (r.scanLat == null && r.alightLat == null) continue;
        const { errors } = await client.models.AttendanceLog.update({
          id: r.id,
          scanLat: null,
          scanLng: null,
          alightLat: null,
          alightLng: null,
        });
        if (errors?.length) console.error('Ride cleanup failed', r.id, errors[0].message);
        else rides++;
      }
    },
  );

  await forEachPage(
    (nextToken) =>
      client.models.Trip.list({
        filter: { startedAt: { lt: cutoff }, pathJson: { attributeExists: true } },
        limit: 1000,
        nextToken,
      }),
    async (items) => {
      for (const t of items) {
        if (!t.pathJson) continue;
        const { errors } = await client.models.Trip.update({ id: t.id, pathJson: null });
        if (errors?.length) console.error('Trip cleanup failed', t.id, errors[0].message);
        else trips++;
      }
    },
  );

  console.log(`Retention cleanup before ${cutoff}: ${rides} rides, ${trips} trips`);
  return { cutoff, rides, trips };
}

export const handler = async () => {
  type EnvArg = Parameters<typeof getAmplifyDataClientConfig>[0];
  const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(
    process.env as unknown as EnvArg,
  );
  Amplify.configure(resourceConfig, libraryOptions);
  const days = Number(process.env.RETENTION_DAYS ?? '183');
  return runRetentionCleanup(generateClient<Schema>(), Number.isFinite(days) && days > 0 ? days : 183);
};
