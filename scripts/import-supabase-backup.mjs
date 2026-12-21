import { readFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';

const backupPath = process.argv[2];
if (!backupPath) {
  throw new Error('Usage: npm run import:supabase-backup -- <backup.json>');
}

const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceRoleKey) {
  throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.');
}

const backup = JSON.parse(await readFile(backupPath, 'utf8'));
if (!Array.isArray(backup.bookings) || !backup.responses || typeof backup.responses !== 'object') {
  throw new Error('Backup must contain a bookings array and responses object.');
}

const bookings = backup.bookings.map(booking => {
  if (!booking?.nbid) throw new Error('Every backup booking must have an NBID.');
  return { nbid: String(booking.nbid), booking_data: booking };
});

const responses = Object.entries(backup.responses).map(([key, response]) => {
  const nbid = String(response?.nbid || key.split('_', 1)[0]);
  const suite = String(response?.suite || key.slice(nbid.length + 1));
  if (!nbid || !suite || !response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error(`Invalid response record "${key}" in backup.`);
  }
  return {
    nbid,
    suite,
    response_data: response,
    status: response.Status === 'Complete' ? 'Complete' : 'Partial',
    updated_at: response.updatedAt || new Date().toISOString()
  };
});

const bookingIds = new Set(bookings.map(booking => booking.nbid));
const orphanedResponses = responses.filter(response => !bookingIds.has(response.nbid));
if (orphanedResponses.length) {
  throw new Error(`Backup has ${orphanedResponses.length} response records without a matching booking.`);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
});

async function upsertChunks(table, records, onConflict) {
  for (let offset = 0; offset < records.length; offset += 100) {
    const { error } = await supabase.from(table).upsert(records.slice(offset, offset + 100), { onConflict });
    if (error) throw new Error(`Could not import ${table}: ${error.message}`);
  }
}

await upsertChunks('bookings', bookings, 'nbid');
await upsertChunks('responses', responses, 'nbid,suite');
console.log(`Imported ${bookings.length} bookings and ${responses.length} guest responses.`);
