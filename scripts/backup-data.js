'use strict';

const fs = require('fs');
const path = require('path');
const db = require('../lib/db');

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate())
  ].join('') + '-' + [
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds())
  ].join('');
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

db.ensure();

const outputRoot = process.env.BACKUP_DIR || path.join(db.DATA_DIR, 'backups');
const backupDir = path.join(outputRoot, 'backup-' + stamp());
fs.mkdirSync(backupDir, { recursive: true });

const dbTarget = path.join(backupDir, 'db.json');
fs.copyFileSync(db.DB_FILE, dbTarget);

const uploadDir = process.env.DATA_DIR
  ? path.join(process.env.DATA_DIR, 'uploads')
  : path.join(__dirname, '..', 'public', 'uploads');
copyDir(uploadDir, path.join(backupDir, 'uploads'));

console.log('Backup created: ' + backupDir);
