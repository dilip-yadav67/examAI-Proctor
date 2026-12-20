// Thin fetch wrapper. Teacher endpoints send the admin key if one was entered.
const KEY = 'examai.adminKey';
const getKey = () => { try { return sessionStorage.getItem(KEY) || ''; } catch { return ''; } };

export async function api(url, { method = 'GET', body, form } = {}) {
  const headers = {};
  const key = getKey();
  if (key) headers['x-admin-key'] = key;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }

  let res = await fetch(url, { method, headers, body: payload });
  if (res.status === 401) {
    const entered = window.prompt('Admin key required (ADMIN_KEY from the server .env):');
    if (entered) {
      try { sessionStorage.setItem(KEY, entered); } catch {}
      headers['x-admin-key'] = entered;
      res = await fetch(url, { method, headers, body: payload });
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}
