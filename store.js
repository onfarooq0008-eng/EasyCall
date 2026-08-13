const fs = require('fs');
const path = require('path');

// Where data is written. Point this at a mounted Koyeb Volume (env DATA_DIR)
// so accounts and messages survive redeploys/restarts. Without a Volume
// (e.g. on Koyeb's free Instance, which can't attach one), this still works
// but resets whenever the underlying instance is recycled — see README.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const MAX_HISTORY_PER_PAIR = 200;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, 'utf8');
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch (e) {
    console.error(`[store] Failed to read ${file}, starting fresh:`, e.message);
    return fallback;
  }
}

// Write-then-rename is atomic on POSIX filesystems, so a crash mid-write
// can't leave behind a half-written, corrupt JSON file.
function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

ensureDataDir();
let users = readJson(USERS_FILE, []);       // [{ id, username, passwordHash, name, avatarColor, createdAt }]
let messages = readJson(MESSAGES_FILE, {}); // pairKey -> [{ id, from, text, ts, system }]

console.log(`[store] Loaded ${users.length} account(s) from ${USERS_FILE}`);

function saveUsers() { writeJsonAtomic(USERS_FILE, users); }
function saveMessages() { writeJsonAtomic(MESSAGES_FILE, messages); }

function findUserByUsername(username) {
  const lower = username.toLowerCase();
  return users.find((u) => u.username.toLowerCase() === lower);
}
function findUserById(id) {
  return users.find((u) => u.id === id);
}
function createUser(user) {
  users.push(user);
  saveUsers();
  return user;
}
function updateUserName(id, name) {
  const u = findUserById(id);
  if (u) { u.name = name; saveUsers(); }
  return u;
}

function pairKey(a, b) {
  return [a, b].sort().join('::');
}
function getHistory(a, b) {
  return messages[pairKey(a, b)] || [];
}
function appendMessage(a, b, msg) {
  const key = pairKey(a, b);
  if (!messages[key]) messages[key] = [];
  messages[key].push(msg);
  if (messages[key].length > MAX_HISTORY_PER_PAIR) messages[key].shift();
  saveMessages();
  return msg;
}

module.exports = {
  findUserByUsername,
  findUserById,
  createUser,
  updateUserName,
  getHistory,
  appendMessage,
};
