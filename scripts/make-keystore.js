// Creates the Android release signing key as a PKCS#12 keystore, without needing Java.
//
//   npm run make-keystore
//
// Writes, inside the git-ignored .local/ folder:
//   atlas-release.p12          the keystore (keep a backup: every update must be signed with it)
//   github-secrets.txt         the values to paste into GitHub → Settings → Secrets → Actions
// Nothing is printed to the console except file paths. Refuses to overwrite an existing key.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

const DIR = path.join(__dirname, '..', '.local');
const P12 = path.join(DIR, 'atlas-release.p12');
const SECRETS = path.join(DIR, 'github-secrets.txt');
const ALIAS = 'atlas';

if (fs.existsSync(P12)) {
  console.error(`${P12} already exists. Not overwriting: apps signed with it could no longer be updated.`);
  process.exit(1);
}
fs.mkdirSync(DIR, { recursive: true });

const password = crypto.randomBytes(24).toString('base64url');
const keys = forge.pki.rsa.generateKeyPair({ bits: 3072, e: 0x10001 });
const cert = forge.pki.createCertificate();
cert.publicKey = keys.publicKey;
cert.serialNumber = '01' + crypto.randomBytes(15).toString('hex');
cert.validity.notBefore = new Date();
cert.validity.notAfter = new Date();
cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 30);
const subject = [{ name: 'commonName', value: 'Atlas' }, { name: 'organizationName', value: 'Atlas' }];
cert.setSubject(subject);
cert.setIssuer(subject);
cert.setExtensions([{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true }]);
cert.sign(keys.privateKey, forge.md.sha256.create());

const asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, {
  algorithm: 'aes256', friendlyName: ALIAS, generateLocalKeyId: true,
});
const der = Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary');
fs.writeFileSync(P12, der, { mode: 0o600 });

const fingerprint = crypto.createHash('sha256')
  .update(Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary'))
  .digest('hex').toUpperCase().match(/../g).join(':');

fs.writeFileSync(SECRETS, [
  'Add these as GitHub Actions secrets (repository → Settings → Secrets and variables → Actions).',
  'Keep this file and atlas-release.p12 private and backed up. Delete this file once the secrets are added.',
  '',
  'ATLAS_KEYSTORE_BASE64',
  der.toString('base64'),
  '',
  'ATLAS_KEYSTORE_PASSWORD',
  password,
  '',
  'ATLAS_KEY_ALIAS',
  ALIAS,
  '',
  `Certificate SHA-256 fingerprint (safe to publish, lets users verify the APK): ${fingerprint}`,
  '',
].join('\n'), { mode: 0o600 });

console.log(`Keystore:        ${P12}`);
console.log(`GitHub secrets:  ${SECRETS}`);
