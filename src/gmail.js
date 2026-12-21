// Gmail for buyer emails. Google OAuth (the consent popup lives in main.js) and the Gmail API send.
// No packages: plain fetch, with the message built as RFC 822 text here. The OAuth client is bundled
// with the app, so users never enter anything; this file never reads the store.

// Tagline's Google "Desktop app" OAuth client (project tagline-connect). It is kept out of git, in
// src/google-client.json ({ clientId, clientSecret }), which the release build writes from the
// GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET repo secrets. A desktop client's secret ships inside the app
// by design; keeping it out of the public source stops it being flagged and revoked.
let client = null;
const clientConfig = () => {
  if (!client) {
    try {
      client = require('./google-client.json');
    } catch {
      client = {};
    }
  }
  return { clientId: client.clientId || '', clientSecret: client.clientSecret || '' };
};

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
// gmail.send only: Tagline can send mail from the account, never read it.
const SCOPE = 'openid email https://www.googleapis.com/auth/gmail.send';

const crypto = require('crypto');
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');

// The consent page URL. access_type=offline + prompt=consent make Google hand back a refresh token every time.
function authUrl({ clientId, redirectUri }) {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent' });
  return `${AUTH}?${q}`;
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const j = await res.json().catch(() => ({}));
  if (j.error === 'invalid_grant') throw new Error('Google has revoked or expired this Gmail connection. Connect Gmail again.');
  if (!res.ok) throw new Error(j.error_description || j.error || `Google sign-in failed (${res.status}).`);
  return j;
}

// The Gmail address is the "email" claim of the id_token. It came straight from Google over TLS, so the
// signature isn't checked here.
function emailFromIdToken(jwt) {
  let email = '';
  try {
    email = JSON.parse(Buffer.from(String(jwt || '').split('.')[1] || '', 'base64url').toString('utf8')).email;
  } catch {}
  if (!email) throw new Error("Couldn't read the Gmail address from Google's sign-in.");
  return email;
}

// Swaps the popup's one-time code for a refresh token (kept for good) and the connected address.
async function exchangeCode({ clientId, clientSecret, code, redirectUri }) {
  const j = await tokenRequest({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri });
  if (!j.refresh_token) throw new Error("Google didn't send a refresh token. Connect Gmail again and click Allow.");
  return { refreshToken: j.refresh_token, accessToken: j.access_token, email: emailFromIdToken(j.id_token) };
}

// A short-lived access token, fetched fresh for each send run.
async function accessToken({ clientId, clientSecret, refreshToken }) {
  const j = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
  return j.access_token;
}

// Disconnect: tells Google to forget the link. Best effort; the local copy is removed either way.
async function revoke(refreshToken) {
  await fetch(`${REVOKE}?token=${encodeURIComponent(refreshToken)}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }).catch(() => {});
}

// Header text must stay on one line (no CR/LF injection from a template).
const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
// Non-ASCII headers use RFC 2047 encoded words; plain ASCII is left as it is.
const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);
const encodeWords = (s) => (isAscii(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const fromHeader = (name, email) => (name ? `${isAscii(name) ? `"${name.replace(/["\\]/g, '')}"` : encodeWords(name)} <${email}>` : email);

// A body as base64 in 76-character lines (so any UTF-8 text survives), CRLF line endings.
const b64Lines = (s) => (Buffer.from(String(s || ''), 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n');

// Without html: a plain-text message. With html: multipart/alternative, the text/plain part first, then text/html,
// so mail clients show the HTML and anything without HTML gets the text.
function buildMime({ fromName, fromEmail, to, subject, body, html }) {
  const head = [
    `From: ${fromHeader(oneLine(fromName), oneLine(fromEmail))}`,
    `To: ${oneLine(to)}`,
    `Subject: ${encodeWords(oneLine(subject))}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];
  if (!html) {
    return [...head, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64Lines(body)].join('\r\n');
  }
  const boundary = `tagline_${crypto.randomBytes(12).toString('hex')}`;
  const part = (type, text) => [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', b64Lines(text)];
  return [
    ...head,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    ...part('text/plain', body),
    ...part('text/html', html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

// Sends as the connected Gmail account ('me'). Gmail wants the whole message base64url-encoded in `raw`.
async function send({ accessToken, fromName, fromEmail, to, subject, body, html }) {
  if (!/^[^\s@,<>]+@[^\s@,<>]+$/.test(String(to || ''))) throw new Error("The buyer's email address doesn't look right.");
  const raw = b64url(buildMime({ fromName, fromEmail, to, subject, body, html }));
  const res = await fetch(SEND, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const err = new Error(j.error?.message || `Gmail send failed (${res.status}).`);
    // A 4xx means Gmail looked at the email and refused it, so it was not sent and is safe to retry. A 5xx, or no
    // answer at all (fetch throws), leaves it unknown: it may have gone out.
    err.rejected = res.status >= 400 && res.status < 500;
    throw err;
  }
  return res.json();
}

module.exports = { clientConfig, authUrl, exchangeCode, accessToken, revoke, send, buildMime, emailFromIdToken };
