#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'supabase', 'migrations');

const EXT_FUNCS = [
  'gen_random_bytes', 'digest', 'hmac', 'gen_salt', 'crypt',
  'encrypt', 'decrypt', 'encrypt_iv', 'decrypt_iv',
  'pgp_sym_encrypt', 'pgp_sym_decrypt', 'pgp_sym_encrypt_bytea', 'pgp_sym_decrypt_bytea',
  'pgp_pub_encrypt', 'pgp_pub_decrypt', 'pgp_pub_encrypt_bytea', 'pgp_pub_decrypt_bytea',
  'uuid_generate_v1', 'uuid_generate_v1mc', 'uuid_generate_v3',
  'uuid_generate_v4', 'uuid_generate_v5',
];

const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const violations = [];
for (const file of files) {
  const lines = readFileSync(join(DIR, file), 'utf8').split('\n');
  lines.forEach((line, idx) => {
    if (line.trimStart().startsWith('--')) return;
    for (const fn of EXT_FUNCS) {
      const re = new RegExp(`(?<![\\w.])${fn}\\s*\\(`);
      if (re.test(line)) {
        violations.push(
          `${file}:${idx + 1}: bare ${fn}( must be extensions.${fn}(  ->  ${line.trim().slice(0, 120)}`,
        );
      }
    }
  });
}

if (violations.length) {
  console.error(`\nMIGRATION EXTENSION-QUALIFICATION CHECK FAILED (${violations.length}):\n`);
  for (const v of violations) console.error('  ' + v);
  console.error(
    '\nSchema-qualify each call as extensions.<fn> so a fresh managed Supabase project\n' +
    '(pgcrypto/uuid-ossp in `extensions`, off the migration search_path) can apply the chain.\n' +
    'gen_random_uuid() is a pg_catalog built-in and does not need qualification.\n',
  );
  process.exit(1);
}
console.log(`OK: all pgcrypto/uuid-ossp calls are schema-qualified across ${files.length} migrations.`);
