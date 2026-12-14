import test from 'node:test';
import assert from 'node:assert/strict';
import { findSecret, findSecretInPrompt, redact } from '../src/runtime/secrets.mjs';

// Assembled at run time so that no scanner mistakes these for real credentials.
const random = 'dXgL' + 'jw1m1cKG4aK5ctW3a' + '2l4JEEf5s0Jvb';
const jwt = (role) => ['{"alg":"HS256"}', JSON.stringify({ role })].map((p) => Buffer.from(p).toString('base64url')).join('.') + '.' + 'a1B2'.repeat(8);
const known = {
  github: 'gh' + 'p_' + 'a1B2c3D4'.repeat(5),
  anthropic: 'sk-' + 'ant-api03-' + 'a1B2c3D4'.repeat(5),
  aws: 'AK' + 'IA' + 'ABCDEFGH12345678',
  stripe: 'sk_' + 'live_' + 'a1B2c3D4'.repeat(3),
  pem: '-----BEGIN ' + 'PRIVATE KEY-----\nabc',
  serviceRole: jwt('service_role'),
  databaseUrl: 'postgres://admin:' + 'S3cretPass' + '@db.example.com/app',
};
for (const [name, value] of Object.entries(known)) test(`finds ${name}`, () => {
  assert.ok(findSecret(`x ${value} y`));
  assert.ok(!redact(`x ${value} y`).includes(value));
});

test('finds unlabelled keys in prompts only near a credential word', () => {
  assert.ok(findSecretInPrompt(`lanjutkan, saya beri apikey saya ada ${random}`));
  assert.ok(findSecretInPrompt(`private key 0x${'a1b2c3d4'.repeat(8)}`));
  assert.equal(findSecretInPrompt(`lihat build ${random}`), null);
  assert.equal(findSecretInPrompt(`transaksi 0x${'a1b2c3d4'.repeat(8)} gagal`), null);
});

test('ordinary prompts pass', () => {
  for (const text of [
    'tambahkan api key ke .env', 'token commit 46f080e1c2d3a4b5c6d7e8f90123456789abcdef',
    'apikey ada di https://plane.ayosatu.id/it-rich/projects/37e360ef-6168-4434-b9c9-3866e6ed0f85/issues/',
    'integrity token sha512-' + random + random, 'password reset: buat PasswordResetNotificationControllerTest2',
    'API_KEY=your-api-key-goes-here-please', 'postgres://user:password@localhost/db', `anon key ${jwt('anon')}`,
    'private key di env sama dengan 0xAb12Cd34Ef56Ab12Cd34Ef56Ab12Cd34Ef56Ab12',
    'secret di process.env.STRIPE_SECRET_KEY_V2', 'token src/Components/Auth2/TokenRefreshHandlerV3.tsx',
  ]) assert.equal(findSecretInPrompt(text), null, text);
});
