const PROJECT_ID = 'kishindo-reserve';
const DOCUMENTS_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const textEncoder = new TextEncoder();
let cachedAccessToken;
let cachedAccessTokenExpiresAt = 0;

function base64UrlEncode(value) {
  const bytes = typeof value === 'string' ? textEncoder.encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function decodePrivateKey(pem) {
  const encoded = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  const binary = atob(encoded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function getAccessToken(env) {
  if (cachedAccessToken && Date.now() < cachedAccessTokenExpiresAt - 60_000) {
    return cachedAccessToken;
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(env.FIREBASE_WORKER_SERVICE_ACCOUNT || '');
  } catch {
    throw new Error('Cloudflare Firestore service account is not configured.');
  }
  if (serviceAccount.project_id !== PROJECT_ID || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error('Cloudflare Firestore service account configuration is invalid.');
  }

  const now = Math.floor(Date.now() / 1000);
  const unsignedToken = [
    base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    base64UrlEncode(JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600
    }))
  ].join('.');
  const key = await crypto.subtle.importKey(
    'pkcs8',
    decodePrivateKey(serviceAccount.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    textEncoder.encode(unsignedToken)
  );
  const assertion = `${unsignedToken}.${base64UrlEncode(new Uint8Array(signature))}`;
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });
  if (!response.ok) {
    throw new Error(`Google OAuth token request failed (${response.status}).`);
  }

  const tokenData = await response.json();
  cachedAccessToken = tokenData.access_token;
  cachedAccessTokenExpiresAt = Date.now() + Number(tokenData.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

function decodeValue(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) {
    const number = Number(value.integerValue);
    return Number.isSafeInteger(number) ? number : value.integerValue;
  }
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields || {});
  if ('geoPointValue' in value) return value.geoPointValue;
  if ('referenceValue' in value) return value.referenceValue;
  return null;
}

function decodeFields(fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, decodeValue(value)])
  );
}

function encodeValue(value) {
  if (value === null) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.filter(item => item !== undefined).map(encodeValue) } };
  }
  if (typeof value === 'object') return { mapValue: { fields: encodeFields(value) } };
  throw new TypeError('Unsupported Firestore field value.');
}

function encodeFields(fields) {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, encodeValue(value)])
  );
}

class FirestoreRequestError extends Error {
  constructor(status) {
    super(`Firestore REST request failed (${status}).`);
    this.status = status;
  }
}

async function firestoreRequest(env, url, init = {}) {
  const accessToken = await getAccessToken(env);
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers
    }
  });
  if (!response.ok) throw new FirestoreRequestError(response.status);
  if (response.status === 204) return null;
  return response.json();
}

function documentUrl(collection, documentId) {
  return `${DOCUMENTS_URL}/${collection}/${encodeURIComponent(documentId)}`;
}

function decodeDocument(document) {
  return {
    id: document.name.split('/').pop(),
    name: document.name,
    updateTime: document.updateTime,
    data: decodeFields(document.fields || {})
  };
}

export async function getDocument(env, collection, documentId, transaction) {
  const query = transaction ? `?transaction=${encodeURIComponent(transaction)}` : '';
  try {
    const document = await firestoreRequest(env, `${documentUrl(collection, documentId)}${query}`);
    return decodeDocument(document);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

export async function listDocuments(env, collection) {
  const documents = [];
  let pageToken;
  do {
    const query = new URLSearchParams({ pageSize: '1000' });
    if (pageToken) query.set('pageToken', pageToken);
    const result = await firestoreRequest(env, `${DOCUMENTS_URL}/${collection}?${query}`);
    documents.push(...(result.documents || []).map(decodeDocument));
    pageToken = result.nextPageToken;
  } while (pageToken);
  return documents;
}

export async function writeDocument(env, collection, documentId, fields) {
  return firestoreRequest(env, documentUrl(collection, documentId), {
    method: 'PATCH',
    body: JSON.stringify({ fields: encodeFields(fields) })
  });
}

export async function beginTransaction(env) {
  const result = await firestoreRequest(env, `${DOCUMENTS_URL}:beginTransaction`, {
    method: 'POST',
    body: JSON.stringify({ options: { readWrite: {} } })
  });
  return result.transaction;
}

export async function commitWrites(env, writes, transaction) {
  return firestoreRequest(env, `${DOCUMENTS_URL}:commit`, {
    method: 'POST',
    body: JSON.stringify({ writes, transaction })
  });
}

export function encodeFirestoreFields(fields) {
  return encodeFields(fields);
}

export function firestoreWrite(name, fields, updateMask, currentDocument) {
  return {
    update: { name, fields: encodeFields(fields) },
    ...(updateMask ? { updateMask: { fieldPaths: updateMask } } : {}),
    ...(currentDocument ? { currentDocument } : {})
  };
}

export function firestoreDocumentName(collection, documentId) {
  return `${DOCUMENTS_URL}/${collection}/${encodeURIComponent(documentId)}`;
}
