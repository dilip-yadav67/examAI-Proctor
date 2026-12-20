// Tiny JSON-file store. All reads/writes are synchronous on purpose:
// three section generators finish concurrently, and sync load->modify->save
// guarantees they never overwrite each other.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', 'data');
const KINDS = ['exams', 'attempts', 'uploads'];
KINDS.forEach((k) => fs.mkdirSync(path.join(ROOT, k), { recursive: true }));

const newId = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
const file = (kind, id) => path.join(ROOT, kind, `${id}.json`);
const safe = (id) => /^[a-z]+_[a-f0-9]{10}$/.test(id);

function load(kind, id) {
  if (!safe(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(file(kind, id), 'utf8'));
  } catch {
    return null;
  }
}

function save(kind, obj) {
  fs.writeFileSync(file(kind, obj.id), JSON.stringify(obj, null, 2));
  return obj;
}

function list(kind) {
  return fs
    .readdirSync(path.join(ROOT, kind))
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(ROOT, kind, f), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// mutate(obj) runs synchronously between load and save.
function update(kind, id, mutate) {
  const obj = load(kind, id);
  if (!obj) return null;
  mutate(obj);
  return save(kind, obj);
}

const uploadPath = (id) => path.join(ROOT, 'uploads', `${id}.pdf`);

module.exports = { newId, load, save, list, update, uploadPath, safe };
